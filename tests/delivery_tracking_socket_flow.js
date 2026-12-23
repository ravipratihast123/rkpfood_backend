/**
 * Socket.IO verification for live delivery tracking (no database required).
 *
 * Starts the real Socket.IO server from src/sockets on a random local port and
 * connects real socket.io clients. Mongoose models and the tracking service
 * are stubbed so no test records touch any database.
 *
 * Requires the socket.io-client package (not a backend dependency). Install it
 * outside the project or run: npm i --no-save --package-lock=false socket.io-client
 * Run: node tests/delivery_tracking_socket_flow.js
 */
const http = require('http');
const assert = require('assert');
const jwt = require('jsonwebtoken');
const { io: ioClient } = require('socket.io-client');
const config = require('../src/config');
const sockets = require('../src/sockets');
const tracking = require('../src/services/deliveryTracking.service');
const { User, Order, SubOrder } = require('../src/models');

let passed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}\n        ${err.message}`);
    process.exitCode = 1;
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ackWithTimeout = (socket, event, payload, timeoutMs = 3000) =>
  new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ timeout: true });
      }
    }, timeoutMs);
    socket.emit(event, payload, (response) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(response || {});
    });
  });

(async () => {
  console.log('Socket.IO delivery tracking verification');

  const ownerCustomerId = '64b000000000000000000001';
  const otherCustomerId = '64b000000000000000000002';
  const partnerUserId = '64b000000000000000000003';
  const allowedOrderId = '64c000000000000000000001';
  const otherOrderId = '64c000000000000000000002';

  const users = new Map([
    [ownerCustomerId, { _id: ownerCustomerId, role: 'customer', isActive: true, isBlocked: false }],
    [otherCustomerId, { _id: otherCustomerId, role: 'customer', isActive: true, isBlocked: false }],
    [partnerUserId, { _id: partnerUserId, role: 'delivery_man', isActive: true, isBlocked: false }]
  ]);

  // Model stubs used by the socket handlers.
  User.findById = (id) => ({
    select: () => ({ lean: async () => users.get(String(id)) || null })
  });
  Order.exists = async (filter) => String(filter._id) === allowedOrderId;
  SubOrder.findById = () => ({
    select: () => ({ lean: async () => null })
  });
  Order.findById = (id) => ({
    select: () => ({ lean: async () => (String(id) === allowedOrderId ? { _id: allowedOrderId, user: ownerCustomerId } : null) })
  });
  SubOrder.find = () => ({
    select: () => ({ lean: async () => [] })
  });

  // Service stubs: real service authorization is covered by delivery_tracking_flow.js.
  const updateCalls = [];
  tracking.updatePartnerLocation = async (userId, payload) => {
    updateCalls.push({ userId, payload });
    return {
      accepted: true,
      location: { subOrderId: payload.subOrderId, lat: payload.lat, lng: payload.lng }
    };
  };
  tracking.getOrderTracking = async (orderId, user) => {
    const allowed = String(orderId) === allowedOrderId && String(user._id) === ownerCustomerId;
    if (!allowed) {
      const err = new Error('You are not authorized to view this order tracking');
      err.code = 'TRACKING_FORBIDDEN';
      err.statusCode = 403;
      throw err;
    }
    return {
      orderId,
      orderLabel: 'ORD-SOCKET',
      orderStatus: 'shipped',
      scope: 'customer',
      staleAfterSec: 90,
      serverTime: new Date().toISOString(),
      shipments: []
    };
  };

  const server = http.createServer();
  sockets.initializeSocket(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}`;

  const connect = (token) =>
    new Promise((resolve, reject) => {
      const socket = ioClient(url, {
        transports: ['websocket'],
        reconnection: false,
        auth: token ? { token } : {}
      });
      const timer = setTimeout(() => reject(new Error('socket connect timeout')), 4000);
      socket.on('connect', () => {
        clearTimeout(timer);
        resolve(socket);
      });
      socket.on('connect_error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

  const tokenFor = (userId, role) =>
    jwt.sign({ userId, role }, config.jwt.secret, { expiresIn: '10m' });

  const guest = await connect(null);
  const owner = await connect(tokenFor(ownerCustomerId, 'customer'));
  const other = await connect(tokenFor(otherCustomerId, 'customer'));
  const partner = await connect(tokenFor(partnerUserId, 'delivery_man'));

  try {
    await check('guest socket cannot send location updates', async () => {
      const res = await ackWithTimeout(guest, 'delivery:location:update', { subOrderId: allowedOrderId, lat: 1, lng: 2 }, 800);
      // Guests stop at the catalogue room, so the handler never answers and never writes.
      assert.ok(res.timeout === true);
      assert.strictEqual(updateCalls.length, 0);
    });

    await check('customer role is rejected for location updates', async () => {
      const res = await ackWithTimeout(owner, 'delivery:location:update', {
        subOrderId: allowedOrderId,
        lat: 28.61,
        lng: 77.2
      });
      assert.strictEqual(res.success, false);
      assert.strictEqual(res.code, 'FORBIDDEN');
      assert.strictEqual(updateCalls.length, 0);
    });

    await check('delivery partner location update reaches the service with JWT identity', async () => {
      const res = await ackWithTimeout(partner, 'delivery:location:update', {
        subOrderId: allowedOrderId,
        lat: 28.61,
        lng: 77.2,
        accuracy: 10,
        recordedAt: new Date().toISOString()
      });
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.location.lat, 28.61);
      assert.strictEqual(updateCalls.length, 1);
      assert.strictEqual(updateCalls[0].userId, partnerUserId);
      assert.strictEqual(updateCalls[0].payload.subOrderId, allowedOrderId);
    });

    await check('owning customer subscribes and receives the tracking snapshot', async () => {
      const snapshots = [];
      owner.on('delivery:location:snapshot', (data) => snapshots.push(data));
      const res = await ackWithTimeout(owner, 'delivery:location:subscribe', { orderId: allowedOrderId });
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.room, `tracking:order:${allowedOrderId}`);
      await sleep(100);
      assert.ok(snapshots.length >= 1, 'owner did not receive delivery:location:snapshot');
      assert.strictEqual(snapshots[0].orderId, allowedOrderId);
    });

    await check('another customer is refused the tracking room', async () => {
      const snapshots = [];
      other.on('delivery:location:snapshot', (data) => snapshots.push(data));
      const res = await ackWithTimeout(other, 'delivery:location:subscribe', { orderId: allowedOrderId });
      assert.strictEqual(res.success, false);
      assert.strictEqual(res.code, 'TRACKING_FORBIDDEN');
      await sleep(100);
      assert.strictEqual(snapshots.length, 0);
    });

    await check('location broadcast reaches only the authorized subscriber', async () => {
      const ownerEvents = [];
      const otherEvents = [];
      const guestEvents = [];
      owner.on('delivery:location:updated', (d) => ownerEvents.push(d));
      other.on('delivery:location:updated', (d) => otherEvents.push(d));
      guest.on('delivery:location:updated', (d) => guestEvents.push(d));
      sockets.emitToTracking(allowedOrderId, 'delivery:location:updated', {
        orderId: 'ORD-SOCKET',
        subOrderId: allowedOrderId,
        lat: 28.612,
        lng: 77.201
      });
      await sleep(150);
      assert.strictEqual(ownerEvents.length, 1);
      assert.strictEqual(ownerEvents[0].lat, 28.612);
      assert.strictEqual(otherEvents.length, 0);
      assert.strictEqual(guestEvents.length, 0);
    });

    await check('status updates are delivered only inside the authorized tracking room', async () => {
      const ownerStatus = [];
      const otherStatus = [];
      owner.on('delivery:status:updated', (d) => ownerStatus.push(d));
      other.on('delivery:status:updated', (d) => otherStatus.push(d));
      sockets.emitToTracking(allowedOrderId, 'delivery:status:updated', {
        orderId: 'ORD-SOCKET',
        deliveryStatus: 'arrived'
      });
      await sleep(150);
      assert.strictEqual(ownerStatus.length, 1);
      assert.strictEqual(ownerStatus[0].deliveryStatus, 'arrived');
      assert.strictEqual(otherStatus.length, 0);
    });

    await check('unsubscribe stops further location events', async () => {
      const before = [];
      owner.on('delivery:location:updated', (d) => before.push(d));
      await ackWithTimeout(owner, 'delivery:location:unsubscribe', { orderId: allowedOrderId });
      sockets.emitToTracking(allowedOrderId, 'delivery:location:updated', { lat: 1, lng: 2 });
      await sleep(150);
      assert.strictEqual(before.length, 0);
    });

    await check('legacy join:order is refused for a non-owning customer', async () => {
      const received = [];
      other.on('order_update', (d) => received.push(d));
      other.emit('join:order', allowedOrderId);
      await sleep(200);
      sockets.emitToOrder(allowedOrderId, 'order_update', { status: 'shipped' });
      await sleep(150);
      assert.strictEqual(received.length, 0);
    });

    await check('legacy join:order still works for the owning customer', async () => {
      const received = [];
      owner.on('order_update', (d) => received.push(d));
      owner.emit('join:order', allowedOrderId);
      await sleep(250);
      sockets.emitToOrder(allowedOrderId, 'order_update', { status: 'shipped' });
      await sleep(150);
      assert.strictEqual(received.length, 1);
    });
  } finally {
    for (const s of [guest, owner, other, partner]) s.disconnect();
    const ioServer = sockets.getIO();
    await new Promise((resolve) => ioServer.close(() => resolve()));
    await new Promise((resolve) => server.close(() => resolve()));
  }

  console.log(`\n${passed} socket checks passed${process.exitCode ? ' (with failures)' : ''}`);
  process.exit(process.exitCode || 0);
})();
