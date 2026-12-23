/**
 * Delivery tracking verification (no database required).
 *
 * Runs the real tracking service against stubbed Mongoose model calls so the
 * validation, authorization, persistence payload and socket emissions can be
 * checked without writing test records to any database.
 *
 * Run: node tests/delivery_tracking_flow.js
 */
const assert = require('assert');
const mongoose = require('mongoose');
const config = require('../src/config');
const {
  SubOrder,
  DeliveryMan,
  DeliveryLocation,
  Order,
  Seller
} = require('../src/models');
const sockets = require('../src/sockets');
const tracking = require('../src/services/deliveryTracking.service');

const oid = () => new mongoose.Types.ObjectId();
// Object that can be awaited directly and also supports .select().lean().
const chainableDoc = (obj) => Object.assign(obj, {
  select: () => ({ lean: async () => obj }),
  lean: async () => obj
});
// Query-like thenable supporting .select().populate().lean() and direct await.
const queryable = (value) => {
  const q = {
    select: () => q,
    populate: () => q,
    lean: async () => value,
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject)
  };
  return q;
};

let passed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}\n        ${err.message}\n        ${(err.stack || '').split('\n').slice(1, 4).join('\n        ')}`);
    process.exitCode = 1;
  }
};

(async () => {
  console.log('Delivery tracking service verification');

  // ── Validation ────────────────────────────────────────────────────────
  const basePayload = {
    subOrderId: oid().toString(),
    lat: 28.6139,
    lng: 77.209,
    accuracy: 12.5,
    speed: 4.2,
    heading: 90,
    recordedAt: new Date().toISOString()
  };

  await check('accepts valid coordinates and metadata', () => {
    const fix = tracking.validateLocationPayload(basePayload);
    assert.strictEqual(fix.lat, 28.6139);
    assert.strictEqual(fix.lng, 77.209);
    assert.strictEqual(fix.accuracy, 12.5);
    assert.strictEqual(fix.speed, 4.2);
    assert.strictEqual(fix.heading, 90);
    assert.ok(fix.recordedAt instanceof Date);
  });

  await check('rejects out-of-range coordinates', () => {
    assert.throws(
      () => tracking.validateLocationPayload({ ...basePayload, lat: 190 }),
      (e) => e.code === 'INVALID_COORDINATES'
    );
    assert.throws(
      () => tracking.validateLocationPayload({ ...basePayload, lng: -500 }),
      (e) => e.code === 'INVALID_COORDINATES'
    );
  });

  await check('rejects missing or invalid timestamp', () => {
    const { recordedAt, ...noTime } = basePayload;
    assert.throws(() => tracking.validateLocationPayload(noTime), (e) => e.code === 'INVALID_TIMESTAMP');
    assert.throws(
      () => tracking.validateLocationPayload({ ...basePayload, recordedAt: 'not-a-date' }),
      (e) => e.code === 'INVALID_TIMESTAMP'
    );
  });

  await check('rejects stale fixes (older than max age)', () => {
    const old = new Date(Date.now() - config.tracking.maxFixAgeMs - 5000).toISOString();
    assert.throws(
      () => tracking.validateLocationPayload({ ...basePayload, recordedAt: old }),
      (e) => e.code === 'STALE_LOCATION'
    );
  });

  await check('rejects future timestamps and poor accuracy', () => {
    const future = new Date(Date.now() + config.tracking.maxFutureSkewMs + 60000).toISOString();
    assert.throws(
      () => tracking.validateLocationPayload({ ...basePayload, recordedAt: future }),
      (e) => e.code === 'INVALID_TIMESTAMP'
    );
    assert.throws(
      () => tracking.validateLocationPayload({ ...basePayload, accuracy: config.tracking.maxAccuracyM + 1 }),
      (e) => e.code === 'LOCATION_INACCURATE'
    );
  });

  // ── updatePartnerLocation ─────────────────────────────────────────────
  const emits = [];
  sockets.emitToTracking = (roomId, event, payload) => emits.push({ roomId, event, payload });

  const dmId = oid();
  const customerId = oid();
  const parentOrderId = oid();
  const subOrderId = oid();
  const partnerUserId = oid();

  let activeSub = null;
  let upsertCalls = [];
  let dmLocationUpdates = [];
  let existingLocation = null;
  let trackingStopDoc = null;
  const latestLocDoc = {
    subOrder: subOrderId,
    parentOrder: parentOrderId,
    deliveryMan: dmId,
    lat: 28.62,
    lng: 77.21,
    accuracy: 10,
    recordedAt: new Date(),
    receivedAt: new Date(),
    isActive: true
  };

  const dmDoc = chainableDoc({
    _id: dmId,
    user: partnerUserId,
    name: 'Test Partner',
    phone: '9999999999',
    vehicleType: 'bike',
    vehicleNumber: 'DL01AB1234',
    isActive: true,
    isAvailable: true
  });
  const emptyQuery = { select: () => ({ lean: async () => null }), lean: async () => null };
  const findDm = (filter) => {
    if (filter && filter.user && String(filter.user) !== String(partnerUserId)) return emptyQuery;
    return dmDoc;
  };
  DeliveryMan.findOne = findDm;
  DeliveryMan.updateOne = async (filter, update) => {
    dmLocationUpdates.push({ filter, update });
    return { acknowledged: true };
  };
  SubOrder.findById = () => ({
    populate: async () => activeSub
  });
  DeliveryLocation.findOne = (filter) => {
    if (filter.recordedAt) {
      return { select: () => ({ lean: async () => existingLocation }) };
    }
    if (trackingStopDoc && filter.subOrder) {
      // stopTrackingForSubOrder case: the returned document is mutated + saved.
      trackingStopDoc.select = () => ({ lean: async () => latestLocDoc });
      trackingStopDoc.lean = async () => latestLocDoc;
      return trackingStopDoc;
    }
    // Regular query: .select('recordedAt').lean() reads the previous fix,
    // while .lean() (getDeliveryRoute) reads the latest stored location.
    return {
      select: () => ({ lean: async () => existingLocation }),
      lean: async () => latestLocDoc
    };
  };
  DeliveryLocation.findOneAndUpdate = async (filter, update, options) => {
    upsertCalls.push({ filter, update, options });
    return { ...update.$set };
  };

  config.tracking.minUpdateIntervalMs = 0;

  await check('rejects a partner who is not assigned to the order', async () => {
    activeSub = {
      _id: subOrderId,
      deliveryMan: oid(),
      user: customerId,
      status: 'shipped',
      deliveryStatus: 'out_for_delivery',
      parentOrder: { _id: parentOrderId, orderId: 'ORD-TEST', status: 'shipped' }
    };
    await assert.rejects(
      () => tracking.updatePartnerLocation(partnerUserId, basePayload),
      (e) => e.statusCode === 403 && e.code === 'NOT_ASSIGNED'
    );
  });

  await check('rejects location updates after delivery is closed', async () => {
    activeSub = {
      _id: subOrderId,
      deliveryMan: dmId,
      user: customerId,
      status: 'delivered',
      deliveryStatus: 'delivered',
      parentOrder: { _id: parentOrderId, orderId: 'ORD-TEST', status: 'delivered' }
    };
    await assert.rejects(
      () => tracking.updatePartnerLocation(partnerUserId, basePayload),
      (e) => e.statusCode === 409 && e.code === 'TRACKING_STOPPED'
    );
    activeSub.deliveryStatus = 'unassigned';
    activeSub.status = 'pending';
    activeSub.parentOrder.status = 'pending';
    await assert.rejects(
      () => tracking.updatePartnerLocation(partnerUserId, basePayload),
      (e) => e.code === 'TRACKING_NOT_ACTIVE'
    );
  });

  await check('accepts a valid active-delivery fix and saves latest + history + partner location', async () => {
    emits.length = 0;
    upsertCalls = [];
    dmLocationUpdates = [];
    existingLocation = null;
    activeSub = {
      _id: subOrderId,
      deliveryMan: dmId,
      user: customerId,
      status: 'shipped',
      deliveryStatus: 'out_for_delivery',
      parentOrder: { _id: parentOrderId, orderId: 'ORD-TEST', status: 'shipped' }
    };
    const result = await tracking.updatePartnerLocation(partnerUserId, {
      ...basePayload,
      subOrderId: subOrderId.toString()
    });
    assert.strictEqual(result.accepted, true);
    assert.strictEqual(upsertCalls.length, 1);
    const call = upsertCalls[0];
    assert.strictEqual(call.options.upsert, true);
    assert.strictEqual(String(call.filter.subOrder), String(subOrderId));
    assert.strictEqual(call.update.$set.lat, 28.6139);
    assert.strictEqual(call.update.$set.lng, 77.209);
    assert.strictEqual(call.update.$set.accuracy, 12.5);
    assert.strictEqual(call.update.$set.deliveryStatus, 'out_for_delivery');
    assert.strictEqual(call.update.$set.isActive, true);
    assert.ok(call.update.$set.expiresAt instanceof Date);
    assert.strictEqual(call.update.$set.parentOrder, parentOrderId);
    assert.strictEqual(call.update.$set.customer, customerId);
    // history uses $push with $each and a negative $slice cap
    const slice = call.update.$push.history.$slice;
    assert.ok(slice < 0 && Math.abs(slice) === config.tracking.historySize);
    // partner's currentLocation updated
    assert.strictEqual(dmLocationUpdates.length, 1);
    assert.strictEqual(dmLocationUpdates[0].update.$set.currentLocation.lat, 28.6139);
    // socket broadcast only to the order tracking room
    const locEvent = emits.find((e) => e.event === 'delivery:location:updated');
    assert.ok(locEvent, 'delivery:location:updated was not emitted');
    assert.strictEqual(String(locEvent.roomId), String(parentOrderId));
    assert.strictEqual(locEvent.payload.subOrderId, String(subOrderId));
    assert.strictEqual(locEvent.payload.lat, 28.6139);
    assert.strictEqual(locEvent.payload.orderId, 'ORD-TEST');
  });

  await check('rejects an older fix than the last saved one', async () => {
    existingLocation = { recordedAt: new Date(Date.now() - 1000).toISOString() };
    activeSub = {
      _id: subOrderId,
      deliveryMan: dmId,
      user: customerId,
      status: 'shipped',
      deliveryStatus: 'out_for_delivery',
      parentOrder: { _id: parentOrderId, orderId: 'ORD-TEST', status: 'shipped' }
    };
    const older = new Date(Date.now() - 60 * 1000).toISOString();
    await assert.rejects(
      () => tracking.updatePartnerLocation(partnerUserId, { ...basePayload, recordedAt: older }),
      (e) => e.code === 'STALE_LOCATION' && e.statusCode === 409
    );
  });

  await check('throttles rapid updates from the same partner', async () => {
    existingLocation = null;
    const throttledDm = oid();
    const throttledUser = oid();
    DeliveryMan.findOne = () => chainableDoc({
      _id: throttledDm,
      user: throttledUser,
      name: 'Throttle Partner',
      isActive: true
    });
    config.tracking.minUpdateIntervalMs = 60000;
    activeSub = {
      _id: subOrderId,
      deliveryMan: throttledDm,
      user: customerId,
      status: 'shipped',
      deliveryStatus: 'out_for_delivery',
      parentOrder: { _id: parentOrderId, orderId: 'ORD-TEST', status: 'shipped' }
    };
    try {
      await tracking.updatePartnerLocation(throttledUser, basePayload);
      await assert.rejects(
        () => tracking.updatePartnerLocation(throttledUser, basePayload),
        (e) => e.code === 'LOCATION_RATE_LIMITED' && e.statusCode === 429
      );
    } finally {
      config.tracking.minUpdateIntervalMs = 0;
      DeliveryMan.findOne = findDm;
    }
  });

  // ── Authorization and snapshots ───────────────────────────────────────
  const orderId = parentOrderId;
  const otherOrderId = oid();
  const sellerAUserId = oid();
  const sellerAId = oid();
  const sellerBId = oid();

  const makeOrder = (id) => ({
    _id: id,
    orderId: 'ORD-TEST',
    user: customerId,
    status: 'shipped',
    shippingAddress: {
      name: 'Customer',
      phone: '8888888888',
      street: '1 Test Road',
      city: 'Delhi',
      state: 'Delhi',
      pincode: '110001',
      country: 'India'
    },
    subOrders: [subOrderId]
  });

  const makeSub = () => ({
    _id: subOrderId,
    subOrderId: 'SUB-TEST',
    parentOrder: orderId,
    seller: sellerAId,
    user: customerId,
    deliveryMan: dmId,
    status: 'shipped',
    deliveryStatus: 'out_for_delivery'
  });

  Order.findById = (id) => queryable(
    String(id) === String(orderId) ? makeOrder(orderId) : null
  );
  SubOrder.find = (filter) => {
    if (filter.seller) {
      return queryable(String(filter.seller) === String(sellerAId) ? [makeSub()] : []);
    }
    if (filter.deliveryMan) {
      return queryable(String(filter.deliveryMan) === String(dmId) ? [makeSub()] : []);
    }
    return queryable([makeSub()]);
  };
  Seller.findOne = (filter) => queryable(
    String(filter.userId) === String(sellerAUserId) ? { _id: sellerAId } : null
  );
  DeliveryLocation.find = () => queryable([{
    subOrder: subOrderId,
    parentOrder: orderId,
    deliveryMan: dmId,
    lat: 28.62,
    lng: 77.21,
    accuracy: 10,
    recordedAt: new Date(),
    receivedAt: new Date(),
    isActive: true
  }]);
  DeliveryMan.find = () => queryable([{
    _id: dmId,
    name: 'Test Partner',
    phone: '9999999999',
    vehicleType: 'bike',
    vehicleNumber: 'DL01AB1234',
    email: 'partner@secret.test',
    user: { name: 'Test Partner', email: 'partner@secret.test', phone: '9999999999' }
  }]);

  await check('blocks another customer from reading the delivery location', async () => {
    const otherCustomer = { _id: oid(), role: 'customer' };
    await assert.rejects(
      () => tracking.getOrderTracking(orderId, otherCustomer),
      (e) => e.statusCode === 403 && e.code === 'TRACKING_FORBIDDEN'
    );
    await assert.rejects(
      () => tracking.getOrderTracking(otherOrderId, otherCustomer),
      (e) => e.statusCode === 403
    );
    assert.strictEqual(await tracking.canAccessOrderTracking(otherCustomer, orderId), false);
  });

  await check('allows the owning customer and hides partner private data', async () => {
    const customer = { _id: customerId, role: 'customer' };
    assert.strictEqual(await tracking.canAccessOrderTracking(customer, orderId), true);
    const snap = await tracking.getOrderTracking(orderId, customer);
    assert.strictEqual(snap.orderId, String(orderId));
    assert.strictEqual(snap.shipments.length, 1);
    const s = snap.shipments[0];
    assert.strictEqual(s.deliveryStatus, 'out_for_delivery');
    assert.strictEqual(s.trackingActive, true);
    assert.strictEqual(s.partner.name, 'Test Partner');
    assert.strictEqual(s.partner.phone, '9999999999');
    assert.strictEqual(s.partner.vehicleNumber, 'DL01AB1234');
    assert.ok(!('email' in s.partner));
    assert.ok(!JSON.stringify(snap).includes('partner@secret.test'));
    assert.strictEqual(s.location.lat, 28.62);
    assert.strictEqual(s.destination.city, 'Delhi');
  });

  await check('allows only the owning seller and assigned partner scoped access', async () => {
    const sellerA = { _id: sellerAUserId, role: 'seller' };
    const sellerB = { _id: oid(), role: 'seller' };
    assert.strictEqual(await tracking.canAccessOrderTracking(sellerA, orderId), true);
    assert.strictEqual(await tracking.canAccessOrderTracking(sellerB, orderId), false);
    const snap = await tracking.getOrderTracking(orderId, sellerA);
    assert.strictEqual(snap.scope, 'seller');
    assert.strictEqual(snap.shipments[0].destination.phone, null);
    assert.strictEqual(snap.shipments[0].destination.name, null);

    const partner = { _id: partnerUserId, role: 'delivery_man' };
    assert.strictEqual(await tracking.canAccessOrderTracking(partner, orderId), true);
    const strangerPartner = { _id: oid(), role: 'delivery_man' };
    assert.strictEqual(await tracking.canAccessOrderTracking(strangerPartner, orderId), false);
    // seller B has no sub-order in this order
    assert.strictEqual(await tracking.canAccessOrderRoom(sellerB, orderId), false);
    assert.strictEqual(await tracking.canAccessOrderRoom(sellerA, orderId), true);
    assert.strictEqual(await tracking.canAccessOrderRoom({ _id: oid(), role: 'customer' }, orderId), false);
  });

  // ── Directions proxy ──────────────────────────────────────────────────
  await check('returns MAPS_NOT_CONFIGURED when no Directions key is set', async () => {
    const originalKey = config.maps.apiKey;
    config.maps.apiKey = '';
    try {
      await assert.rejects(
        () => tracking.getDeliveryRoute(orderId, { _id: customerId, role: 'customer' }),
        (e) => e.statusCode === 503 && e.code === 'MAPS_NOT_CONFIGURED'
      );
    } finally {
      config.maps.apiKey = originalKey;
    }
  });

  await check('uses real Google Directions response for route, distance and ETA', async () => {
    const originalKey = config.maps.apiKey;
    const originalFetch = global.fetch;
    config.maps.apiKey = 'test-server-key';
    let requestedUrl = '';
    global.fetch = async (url) => {
      requestedUrl = url.toString();
      return {
        json: async () => ({
          status: 'OK',
          routes: [{
            overview_polyline: { points: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' },
            legs: [{
              end_location: { lat: 28.65, lng: 77.25 },
              end_address: '1 Test Road, Delhi',
              distance: { value: 4321 },
              duration: { value: 900 },
              duration_in_traffic: { value: 780 }
            }]
          }]
        })
      };
    };
    try {
      const route = await tracking.getDeliveryRoute(orderId, { _id: customerId, role: 'customer' });
      assert.ok(requestedUrl.includes('/maps/api/directions/json'));
      assert.ok(requestedUrl.includes('origin=28.62%2C77.21'));
      assert.ok(requestedUrl.includes('departure_time=now'));
      assert.ok(requestedUrl.includes('key=test-server-key'));
      assert.strictEqual(route.distanceMeters, 4321);
      assert.strictEqual(route.durationSeconds, 780);
      assert.strictEqual(route.destination.lat, 28.65);
      assert.strictEqual(route.provider, 'google_directions');
      assert.strictEqual(route.polyline, '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
      assert.ok(route.etaAt);
    } finally {
      config.maps.apiKey = originalKey;
      global.fetch = originalFetch;
    }
  });

  // ── Stop tracking ─────────────────────────────────────────────────────
  await check('closes tracking and notifies the room after delivery completion', async () => {
    emits.length = 0;
    let saved = false;
    trackingStopDoc = {
      parentOrder: orderId,
      subOrder: subOrderId,
      isActive: true,
      expiresAt: null,
      deliveryStatus: 'out_for_delivery',
      save: async () => { saved = true; }
    };
    existingLocation = null;
    await tracking.stopTrackingForSubOrder(subOrderId, 'delivered', { deliveryStatus: 'delivered' });
    assert.strictEqual(saved, true);
    assert.strictEqual(trackingStopDoc.isActive, false);
    assert.strictEqual(trackingStopDoc.deliveryStatus, 'delivered');
    assert.ok(trackingStopDoc.expiresAt instanceof Date);
    const stopped = emits.find((e) => e.event === 'delivery:location:stopped');
    assert.ok(stopped, 'delivery:location:stopped was not emitted');
    assert.strictEqual(stopped.payload.reason, 'delivered');
    assert.strictEqual(stopped.payload.deliveryStatus, 'delivered');
  });

  console.log(`\n${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
})();
