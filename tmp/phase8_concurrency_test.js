/**
 * Phase 8 concurrency + payment idempotency test.
 * Uses real MongoDB and real Express routes. Razorpay network calls are simulated.
 * All test records are removed at the end.
 */
const http = require('http');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const mongoose = require('mongoose');

const config = require('../src/config');
const { connectDB } = require('../src/config/database');
const { getRazorpayClient } = require('../src/config/razorpay');
const {
  User, Address, Category, Seller, Product, Order, SubOrder, Payment,
  Transaction, Commission, IdempotencyKey, WebhookEvent, Notification, Cart, PlatformSettings
} = require('../src/models');
const orderService = require('../src/services/order.service');

const notifications = require('../src/services/notification.service');
notifications.sendOrderNotification = async () => {};
notifications.sendToUser = async () => {};
notifications.sendToRole = async () => {};

const sockets = require('../src/sockets');
sockets.emitToUser = () => {};
sockets.emitToAdmins = () => {};
sockets.emitToSellers = () => {};

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name}${detail ? ` | ${detail}` : ''}`);
};

// ---------- Simulated Razorpay gateway ----------
const rzpClient = getRazorpayClient();
const mockOrders = new Map();
const mockPayments = new Map();
let mockSeq = 0;
rzpClient.orders.create = async (opts) => {
  const id = `order_p8_${Date.now()}_${++mockSeq}`;
  const order = {
    id,
    entity: 'order',
    amount: Number(opts.amount),
    amount_paid: 0,
    amount_due: Number(opts.amount),
    currency: opts.currency || 'INR',
    receipt: opts.receipt,
    status: 'created',
    notes: opts.notes || {},
    created_at: Math.floor(Date.now() / 1000)
  };
  mockOrders.set(id, order);
  return { ...order };
};
rzpClient.orders.fetchPayments = async (rzpOrderId) => {
  const items = [...mockPayments.values()].filter((p) => p.order_id === rzpOrderId);
  return { entity: 'collection', count: items.length, items: items.map((p) => ({ ...p })) };
};
rzpClient.payments.fetch = async (paymentId) => {
  const payment = mockPayments.get(paymentId);
  if (!payment) {
    const err = new Error('Payment not found');
    err.statusCode = 404;
    err.error = { code: 'BAD_REQUEST_ERROR', description: 'Payment not found' };
    throw err;
  }
  return { ...payment };
};
rzpClient.payments.capture = async (paymentId) => {
  const payment = mockPayments.get(paymentId);
  payment.status = 'captured';
  return { ...payment };
};

const createMockPayment = (rzpOrderId, amount) => {
  const paymentId = `pay_p8_${Date.now()}_${++mockSeq}`;
  mockPayments.set(paymentId, {
    id: paymentId,
    entity: 'payment',
    order_id: rzpOrderId,
    amount: Number(amount),
    currency: 'INR',
    status: 'captured',
    method: 'upi',
    captured: true
  });
  return paymentId;
};
const signPayment = (rzpOrderId, paymentId) =>
  crypto.createHmac('sha256', config.razorpay.keySecret).update(`${rzpOrderId}|${paymentId}`).digest('hex');
const signWebhook = (rawBody) =>
  crypto.createHmac('sha256', config.razorpay.webhookSecret).update(rawBody).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const percentile = (sorted, p) => {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
};

(async () => {
  let server;
  const ts = Date.now();
  const userIds = [];
  const webhookEventIds = [];
  let sellerId = null;
  let sellerUserId = null;
  let productId = null;
  let categoryId = null;
  let oversellProductId = null;
  let stockTestSellerId = null;
  let allUsers = [];
  let allAddresses = [];

  try {
    await connectDB();
    // Ensure the partial index is live before testing.
    await Order.syncIndexes();
    await CounterSync();

    const indexes = await Order.collection.indexes();
    const idemIndex = indexes.find(
      (i) => i.key && i.key.user === 1 && i.key.idempotencyKey === 1 && i.unique
    );
    check(
      'Order idempotency unique index is partial on string keys',
      Boolean(idemIndex && idemIndex.partialFilterExpression && idemIndex.partialFilterExpression.idempotencyKey),
      idemIndex ? JSON.stringify({ name: idemIndex.name, partial: idemIndex.partialFilterExpression }) : 'missing'
    );
    const orderIdIndex = indexes.find((i) => i.key && i.key.orderId === 1 && i.unique);
    check('Order business orderId has a unique index', Boolean(orderIdIndex), orderIdIndex ? orderIdIndex.name : 'missing');

    // ---------- Test fixtures ----------
    const sellerUser = await User.create({
      firebaseUid: `p8_seller_${ts}`,
      name: 'Phase8 Seller',
      email: `p8_${ts}_seller@test.local`,
      phone: '9876500001',
      role: 'seller',
      isActive: true
    });
    sellerUserId = sellerUser._id;
    userIds.push(sellerUser._id);

    const cat = await Category.create({ name: `Phase8 Cat ${ts}`, description: 'phase8 test category' });
    categoryId = cat._id;
    const seller = await Seller.create({
      userId: sellerUser._id,
      businessName: `Phase8 Store ${ts}`,
      businessEmail: `p8_${ts}_store@test.local`,
      businessPhone: '9876500002',
      approvalStatus: 'approved',
      kycStatus: 'approved'
    });
    sellerId = seller._id;
    const product = await Product.create({
      name: `Phase8 Product ${ts}`,
      description: 'Phase8 concurrency test product',
      category: cat._id,
      seller: seller._id,
      sku: `P8SKU${ts}`,
      price: 10000,
      stock: 5000,
      status: 'active',
      approvalStatus: 'approved'
    });
    productId = product._id;
    const oversellProduct = await Product.create({
      name: `Phase8 Oversell ${ts}`,
      description: 'Phase8 oversell guard product',
      category: cat._id,
      seller: seller._id,
      sku: `P8OVER${ts}`,
      price: 10000,
      stock: 5,
      status: 'active',
      approvalStatus: 'approved'
    });
    oversellProductId = oversellProduct._id;

    const TOTAL_USERS = 1700;
    const userDocs = [];
    for (let i = 0; i < TOTAL_USERS; i++) {
      userDocs.push({
        firebaseUid: `p8_${ts}_${i}`,
        name: `Phase8 User ${i}`,
        email: `p8_${ts}_${i}@test.local`,
        phone: '9876500000',
        role: 'customer',
        isActive: true,
        isBlocked: false
      });
    }
    for (let i = 0; i < TOTAL_USERS; i += 500) {
      await User.insertMany(userDocs.slice(i, i + 500), { ordered: false });
    }
    allUsers = await User.find({ firebaseUid: { $regex: `^p8_${ts}_` } }).sort({ createdAt: 1 }).lean();
    allUsers = allUsers.filter((u) => String(u.role) === 'customer');
    if (allUsers.length !== TOTAL_USERS) throw new Error(`Expected ${TOTAL_USERS} users, got ${allUsers.length}`);
    userIds.push(...allUsers.map((u) => u._id));

    const addressDocs = allUsers.map((u, i) => ({
      user: u._id,
      name: `Phase8 User ${i}`,
      phone: '9876500000',
      street: `Phase8 Street ${i}`,
      city: 'Indore',
      state: 'Madhya Pradesh',
      pincode: '452001',
      country: 'India',
      type: 'home',
      isDefault: true
    }));
    for (let i = 0; i < addressDocs.length; i += 500) {
      await Address.insertMany(addressDocs.slice(i, i + 500), { ordered: false });
    }
    allAddresses = await Address.find({ user: { $in: allUsers.map((u) => u._id) } }).lean();
    const addrByUser = new Map(allAddresses.map((a) => [String(a.user), a]));

    const tokenFor = (userId) => jwt.sign({ userId: String(userId) }, config.jwt.secret, { expiresIn: '1h' });

    // ---------- In-process HTTP server ----------
    const app = require('../src/app');
    const PORT = 5099;
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
    const BASE = `http://127.0.0.1:${PORT}/api/v1`;
    const api = async (method, path, { token, body, headers = {} } = {}) => {
      const started = process.hrtime.bigint();
      const res = await fetch(`${BASE}${path}`, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...headers
        },
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) {}
      return { status: res.status, json, text, ms: Number(process.hrtime.bigint() - started) / 1e6 };
    };

    // ---------- TEST 0: same user, two normal orders without idempotency key ----------
    const u0 = allUsers[0];
    const addr0 = addrByUser.get(String(u0._id));
    const noKeyA = await orderService.createOrder(u0._id, {
      addressId: addr0._id, items: [{ productId, quantity: 1 }], paymentMethod: 'cod'
    });
    const noKeyB = await orderService.createOrder(u0._id, {
      addressId: addr0._id, items: [{ productId, quantity: 1 }], paymentMethod: 'cod'
    });
    check(
      'Same user can place two normal orders without idempotency key',
      noKeyA.orderId !== noKeyB.orderId && String(noKeyA._id) !== String(noKeyB._id),
      `${noKeyA.orderId} / ${noKeyB.orderId}`
    );

    // ---------- TEST 4 / 6: identical concurrent checkout (10 / 20 requests) ----------
    const idemUser = allUsers[1600];
    const idemAddr = addrByUser.get(String(idemUser._id));
    const idemToken = tokenFor(idemUser._id);
    const idemKey = `p8_idem_${ts}`;
    const idemBody = {
      addressId: String(idemAddr._id),
      items: [{ productId: String(productId), quantity: 1 }],
      paymentMethod: 'razorpay',
      idempotencyKey: idemKey
    };
    const tenStart = process.hrtime.bigint();
    const tenResponses = await Promise.all(
      Array.from({ length: 10 }, () => api('POST', '/orders', { token: idemToken, body: idemBody }))
    );
    const tenWallMs = Number(process.hrtime.bigint() - tenStart) / 1e6;
    const tenOk = tenResponses.filter((r) => r.status === 201 || r.status === 200);
    const tenOrderIds = new Set(tenOk.map((r) => r.json?.data?.order?._id).filter(Boolean));
    const tenRzpIds = new Set(tenOk.map((r) => r.json?.data?.razorpayOrderId).filter(Boolean));
    const idemOrderDb = await Order.find({ user: idemUser._id, idempotencyKey: idemKey }).lean();
    const idemPayDb = await Payment.find({ user: idemUser._id, orderId: idemOrderDb[0]?._id }).lean();
    check(
      '10 simultaneous identical checkout requests return one order and one Razorpay order',
      tenOk.length === 10 && tenOrderIds.size === 1 && tenRzpIds.size === 1 && idemOrderDb.length === 1 && idemPayDb.length === 1,
      `ok=${tenOk.length}/10 orders=${tenOrderIds.size} rzpOrders=${tenRzpIds.size} statuses=${tenResponses.map((r) => r.status).join(',')} wall=${tenWallMs.toFixed(0)}ms`
    );
    if (tenResponses.some((r) => r.status >= 400)) {
      console.log('First failed idempotent response:', JSON.stringify(tenResponses.find((r) => r.status >= 400)?.json));
    }

    // 20 concurrent double-clicks on Pay Now for a fresh key.
    const clickUser = allUsers[1601];
    const clickAddr = addrByUser.get(String(clickUser._id));
    const clickToken = tokenFor(clickUser._id);
    const clickKey = `p8_click_${ts}`;
    const clickBody = {
      addressId: String(clickAddr._id),
      items: [{ productId: String(productId), quantity: 1 }],
      paymentMethod: 'razorpay',
      idempotencyKey: clickKey
    };
    const clickResponses = await Promise.all(
      Array.from({ length: 20 }, () => api('POST', '/orders', { token: clickToken, body: clickBody }))
    );
    const clickOk = clickResponses.filter((r) => r.status === 201 || r.status === 200);
    const clickOrders = new Set(clickOk.map((r) => r.json?.data?.order?._id).filter(Boolean));
    const clickRzp = new Set(clickOk.map((r) => r.json?.data?.razorpayOrderId).filter(Boolean));
    const clickOrdersDb = await Order.countDocuments({ user: clickUser._id, idempotencyKey: clickKey });
    check(
      '20 simultaneous Pay Now taps create one order and one payment order',
      clickOk.length === 20 && clickOrders.size === 1 && clickRzp.size === 1 && clickOrdersDb === 1,
      `ok=${clickOk.length}/20 orders=${clickOrders.size} rzpOrders=${clickRzp.size} statuses=${clickResponses.map((r) => r.status).join(',')}`
    );

    // ---------- TEST 5: lost response followed by retry ----------
    const retryUser = allUsers[1602];
    const retryAddr = addrByUser.get(String(retryUser._id));
    const retryKey = `p8_retry_${ts}`;
    const retryFirst = await api('POST', '/orders', {
      token: tokenFor(retryUser._id),
      body: { addressId: String(retryAddr._id), items: [{ productId: String(productId), quantity: 1 }], paymentMethod: 'razorpay', idempotencyKey: retryKey }
    });
    const retrySecond = await api('POST', '/orders', {
      token: tokenFor(retryUser._id),
      body: { addressId: String(retryAddr._id), items: [{ productId: String(productId), quantity: 1 }], paymentMethod: 'razorpay', idempotencyKey: retryKey }
    });
    check(
      'Retry after a lost response returns the same order and Razorpay order',
      retryFirst.status === 201 && retrySecond.status === 201 &&
        retryFirst.json?.data?.order?._id === retrySecond.json?.data?.order?._id &&
        retryFirst.json?.data?.razorpayOrderId === retrySecond.json?.data?.razorpayOrderId,
      `orderIds=${retryFirst.json?.data?.order?._id} / ${retrySecond.json?.data?.order?._id}`
    );

    // Expired/stale processing claim (simulates a crashed request) must be recoverable.
    const staleUser = allUsers[1603];
    const staleAddr = addrByUser.get(String(staleUser._id));
    const staleKey = `p8_stale_${ts}`;
    await IdempotencyKey.create({
      user: staleUser._id,
      key: staleKey,
      status: 'processing',
      expiresAt: new Date(Date.now() - 60 * 1000)
    });
    const staleOrder = await orderService.createOrder(staleUser._id, {
      addressId: staleAddr._id, items: [{ productId, quantity: 1 }], paymentMethod: 'cod', idempotencyKey: staleKey
    });
    check(
      'Expired processing claim (crashed request) is taken over safely',
      Boolean(staleOrder && staleOrder.orderId),
      staleOrder?.orderId
    );

    // ---------- TEST 7: duplicate Razorpay verification callbacks ----------
    const payOrderId = tenOk[0]?.json?.data?.order?._id;
    const payRzpOrderId = tenOk[0]?.json?.data?.razorpayOrderId;
    const payAmount = tenOk[0]?.json?.data?.amount;
    const paymentId = createMockPayment(payRzpOrderId, payAmount);
    const signature = signPayment(payRzpOrderId, paymentId);
    const verifyBody = {
      orderId: payOrderId,
      razorpayOrderId: payRzpOrderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: signature
    };
    const verifyResponses = await Promise.all(
      Array.from({ length: 10 }, () => api('POST', '/orders/verify-payment', { token: idemToken, body: verifyBody }))
    );
    const verifyOk = verifyResponses.filter((r) => r.status === 200 && r.json?.success);
    await sleep(200);
    const paidOrder = await Order.findById(payOrderId).lean();
    const paidSubs = await SubOrder.find({ parentOrder: payOrderId }).lean();
    const subIds = paidSubs.map((s) => s._id);
    const ledgerCount = await Transaction.countDocuments({
      type: 'order_payment', entity: 'SubOrder', entityId: { $in: subIds }, status: 'success'
    });
    const commissionCount = await Commission.countDocuments({ order: payOrderId });
    check(
      '10 duplicate payment callbacks mark PAID once with one ledger entry',
      verifyOk.length === 10 &&
        paidOrder.paymentStatus === 'paid' &&
        paidOrder.status === 'confirmed' &&
        paidOrder.statusHistory.filter((s) => s.status === 'confirmed').length === 1 &&
        ledgerCount === paidSubs.length &&
        commissionCount === paidSubs.length,
      `ok=${verifyOk.length}/10 status=${paidOrder.paymentStatus}/${paidOrder.status} confirmedHistory=${paidOrder.statusHistory.filter((s) => s.status === 'confirmed').length} ledger=${ledgerCount}/${paidSubs.length} commission=${commissionCount}`
    );

    // ---------- TEST 8: duplicate webhook + webhook-only payment ----------
    const hookUser = allUsers[1604];
    const hookAddr = addrByUser.get(String(hookUser._id));
    const hookResp = await api('POST', '/orders', {
      token: tokenFor(hookUser._id),
      body: { addressId: String(hookAddr._id), items: [{ productId: String(productId), quantity: 1 }], paymentMethod: 'razorpay', idempotencyKey: `p8_hook_${ts}` }
    });
    const hookOrderId = hookResp.json?.data?.order?._id;
    const hookRzpOrderId = hookResp.json?.data?.razorpayOrderId;
    const hookPaymentId = createMockPayment(hookRzpOrderId, hookResp.json?.data?.amount);
    const eventId = `evt_p8_${ts}`;
    webhookEventIds.push(eventId);
    const hookRawBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: hookPaymentId,
            order_id: hookRzpOrderId,
            amount: hookResp.json?.data?.amount,
            currency: 'INR',
            status: 'captured'
          }
        }
      }
    });
    const hookSig = signWebhook(hookRawBody);
    const hookResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        api('POST', '/webhooks/razorpay', {
          body: hookRawBody,
          headers: { 'x-razorpay-signature': hookSig, 'x-razorpay-event-id': eventId }
        })
      )
    );
    await sleep(200);
    const hookOrderDb = await Order.findById(hookOrderId).lean();
    const hookLedger = await Transaction.countDocuments({
      type: 'order_payment', entity: 'Order', entityId: hookOrderId
    });
    const hookLedgerSub = await Transaction.countDocuments({
      type: 'order_payment', entity: 'SubOrder', entityId: { $in: (await SubOrder.find({ parentOrder: hookOrderId }).lean()).map((s) => s._id) }, status: 'success'
    });
    const hookEvents = await WebhookEvent.countDocuments({ eventId });
    check(
      '5 duplicate signed webhooks mark order PAID once and dedupe events',
      hookResponses.every((r) => r.status === 200) &&
        hookOrderDb.paymentStatus === 'paid' &&
        hookLedger === 0 &&
        hookLedgerSub === 1 &&
        hookEvents === 1,
      `order=${hookOrderDb.paymentStatus} ledgerSub=${hookLedgerSub} events=${hookEvents} statuses=${hookResponses.map((r) => r.status).join(',')}`
    );
    // Retry same webhook again after processing.
    const hookRetry = await api('POST', '/webhooks/razorpay', {
      body: hookRawBody,
      headers: { 'x-razorpay-signature': hookSig, 'x-razorpay-event-id': eventId }
    });
    check(
      'Repeated webhook delivery is acknowledged as duplicate',
      hookRetry.status === 200 && hookRetry.json?.duplicate === true,
      JSON.stringify(hookRetry.json)
    );

    // ---------- Cross-user payment protection ----------
    const crossA = allUsers[1605];
    const crossB = allUsers[1606];
    const crossAddrA = addrByUser.get(String(crossA._id));
    const crossAddrB = addrByUser.get(String(crossB._id));
    const crossRespA = await api('POST', '/orders', {
      token: tokenFor(crossA._id),
      body: { addressId: String(crossAddrA._id), items: [{ productId: String(productId), quantity: 1 }], paymentMethod: 'razorpay', idempotencyKey: `p8_crossA_${ts}` }
    });
    const crossRespB = await api('POST', '/orders', {
      token: tokenFor(crossB._id),
      body: { addressId: String(crossAddrB._id), items: [{ productId: String(productId), quantity: 1 }], paymentMethod: 'razorpay', idempotencyKey: `p8_crossB_${ts}` }
    });
    const crossAPaymentId = createMockPayment(crossRespA.json?.data?.razorpayOrderId, crossRespA.json?.data?.amount);
    const crossSig = signPayment(crossRespA.json?.data?.razorpayOrderId, crossAPaymentId);
    const crossAttack = await api('POST', '/orders/verify-payment', {
      token: tokenFor(crossB._id),
      body: {
        orderId: crossRespB.json?.data?.order?._id,
        razorpayOrderId: crossRespA.json?.data?.razorpayOrderId,
        razorpayPaymentId: crossAPaymentId,
        razorpaySignature: crossSig
      }
    });
    const crossOrderBDb = await Order.findById(crossRespB.json?.data?.order?._id).lean();
    const crossOrderADb = await Order.findById(crossRespA.json?.data?.order?._id).lean();
    check(
      'Payment from user A cannot be applied to user B order',
      crossAttack.status >= 400 && crossOrderBDb.paymentStatus !== 'paid' && crossOrderADb.paymentStatus !== 'paid',
      `attackStatus=${crossAttack.status} code=${crossAttack.json?.code || crossAttack.json?.message} B=${crossOrderBDb.paymentStatus} A=${crossOrderADb.paymentStatus}`
    );

    // ---------- TEST: stock oversell guard ----------
    const oversellResults = await Promise.all(
      Array.from({ length: 10 }, (_, i) => {
        const u = allUsers[1610 + i];
        const a = addrByUser.get(String(u._id));
        return orderService
          .createOrder(u._id, { addressId: a._id, items: [{ productId: oversellProductId, quantity: 1 }], paymentMethod: 'cod' })
          .then(() => true)
          .catch(() => false);
      })
    );
    const oversellProductDb = await Product.findById(oversellProductId).lean();
    check(
      '10 concurrent orders cannot oversell stock of 5',
      oversellResults.filter(Boolean).length === 5 && oversellProductDb.stock === 0,
      `success=${oversellResults.filter(Boolean).length}/10 remainingStock=${oversellProductDb.stock}`
    );

    // ---------- TEST 1-3: 100 / 500 / 1000 concurrent users ----------
    const runLoad = async (label, count, offset) => {
      const durations = [];
      let ok = 0;
      const failures = [];
      const orderIds = [];
      const wallStart = process.hrtime.bigint();
      const tasks = [];
      for (let i = 0; i < count; i++) {
        const idx = offset + i;
        const u = allUsers[idx];
        const addr = addrByUser.get(String(u._id));
        const started = process.hrtime.bigint();
        tasks.push(
          orderService
            .createOrder(u._id, {
              addressId: addr._id,
              items: [{ productId, quantity: 1 }],
              paymentMethod: 'cod'
            })
            .then((o) => {
              durations.push(Number(process.hrtime.bigint() - started) / 1e6);
              ok += 1;
              orderIds.push({ id: String(o._id), orderId: o.orderId });
              return o;
            })
            .catch((e) => {
              durations.push(Number(process.hrtime.bigint() - started) / 1e6);
              failures.push(e.message);
              return null;
            })
        );
      }
      await Promise.all(tasks);
      const wallMs = Number(process.hrtime.bigint() - wallStart) / 1e6;
      const sorted = [...durations].sort((a, b) => a - b);
      const uniqueIds = new Set(orderIds.map((x) => x.orderId));
      const uniqueObj = new Set(orderIds.map((x) => x.id));
      const dbOrders = await Order.countDocuments({ _id: { $in: orderIds.map((x) => new mongoose.Types.ObjectId(x.id)) } });
      check(
        `${label}: ${count} concurrent users create ${count} orders with unique IDs`,
        ok === count && failures.length === 0 && uniqueIds.size === count && uniqueObj.size === count && dbOrders === count,
        `ok=${ok}/${count} uniqueOrderIds=${uniqueIds.size} uniqueObjectIds=${uniqueObj.size} db=${dbOrders} wall=${wallMs.toFixed(0)}ms p50=${percentile(sorted, 50).toFixed(0)}ms p95=${percentile(sorted, 95).toFixed(0)}ms p99=${percentile(sorted, 99).toFixed(0)}ms${failures.length ? ` firstErr=${failures[0]}` : ''}`
      );
      return { durations: sorted, wallMs, ok, count };
    };

    const load100 = await runLoad('LOAD', 100, 0);
    const load500 = await runLoad('LOAD', 500, 100);
    const load1000 = await runLoad('LOAD', 1000, 600);

    // ---------- MongoDB verification ----------
    const dupOrderIds = await Order.aggregate([
      { $group: { _id: '$orderId', n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } }
    ]);
    const allTestOrders = await Order.find({ user: { $in: userIds } }).lean();
    const dupIdemGroups = await Order.aggregate([
      { $match: { user: { $in: userIds }, idempotencyKey: { $type: 'string' } } },
      { $group: { _id: { user: '$user', key: '$idempotencyKey' }, n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } }
    ]);
    const productAfter = await Product.findById(productId).lean();
    const expectedStock = 5000 - allTestOrders.filter((o) => o.status !== 'cancelled' && o.items.some((it) => String(it.product) === String(productId))).reduce((sum, o) => sum + o.items.reduce((s, it) => s + (String(it.product) === String(productId) ? it.quantity : 0), 0), 0);
    check(
      'Database-wide duplicate Order ID check',
      dupOrderIds.length === 0,
      `duplicates=${dupOrderIds.length} totalTestOrders=${allTestOrders.length}`
    );
    check(
      'No duplicate orders for the same user + idempotency key',
      dupIdemGroups.length === 0,
      `duplicateGroups=${dupIdemGroups.length}`
    );
    check(
      'Stock deduction matches successful test orders',
      productAfter.stock === expectedStock && productAfter.stock >= 0,
      `finalStock=${productAfter.stock} expected=${expectedStock}`
    );

    // Payment ledger duplicate check across test data.
    const ledgerDupes = await Transaction.aggregate([
      { $match: { user: { $in: userIds }, type: 'order_payment', status: 'success' } },
      { $group: { _id: { entityId: '$entityId' }, n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } }
    ]);
    const crossPaid = await Payment.find({
      user: { $in: userIds }, status: 'success', orderId: { $ne: null }
    }).populate('orderId', 'user').lean();
    const crossMismatch = crossPaid.filter((p) => p.orderId && String(p.orderId.user) !== String(p.user));
    check(
      'No duplicate payment ledger entries',
      ledgerDupes.length === 0,
      `duplicateLedgerGroups=${ledgerDupes.length}`
    );
    check(
      'No cross-user payment-to-order association',
      crossMismatch.length === 0,
      `checked=${crossPaid.length} mismatches=${crossMismatch.length}`
    );

    // ---------- TEST: server restart during order creation ----------
    // A separate child process allocates an order ID and exits. The parent then
    // creates another order; both must be unique and sequence must continue.
    const { execFileSync } = require('child_process');
    const childCode = `
      const { connectDB } = require('./src/config/database');
      const { Order, Product, Address, User } = require('./src/models');
      const orderService = require('./src/services/order.service');
      const notif = require('./src/services/notification.service');
      notif.sendOrderNotification = async () => {};
      notif.sendToUser = async () => {};
      notif.sendToRole = async () => {};
      (async () => {
        await connectDB();
        const user = await User.findOne({ firebaseUid: 'p8_${ts}_1607' }).lean();
        const addr = await Address.findOne({ user: user._id }).lean();
        const product = await Product.findOne({ sku: 'P8SKU${ts}' }).lean();
        const o = await orderService.createOrder(user._id, { addressId: addr._id, items: [{ productId: product._id, quantity: 1 }], paymentMethod: 'cod' });
        process.stdout.write(JSON.stringify({ orderId: o.orderId, id: String(o._id) }));
        process.exit(0);
      })().catch((e) => { console.error(e); process.exit(1); });
    `;
    const childOut = execFileSync(process.execPath, ['-e', childCode], { cwd: process.cwd(), encoding: 'utf8', timeout: 60000 });
    const childOrder = JSON.parse(childOut.trim().split('\n').pop());
    const restartUser = allUsers[1608];
    const restartAddr = addrByUser.get(String(restartUser._id));
    const afterRestartOrder = await orderService.createOrder(restartUser._id, {
      addressId: restartAddr._id, items: [{ productId, quantity: 1 }], paymentMethod: 'cod'
    });
    check(
      'Order ID sequence continues safely across a process restart',
      childOrder.orderId !== afterRestartOrder.orderId,
      `child=${childOrder.orderId} parent=${afterRestartOrder.orderId}`
    );

    // Summary latency report
    const allLatency = [...load100.durations, ...load500.durations, ...load1000.durations].sort((a, b) => a - b);
    console.log('\nLATENCY_SUMMARY', JSON.stringify({
      batches: [
        { users: 100, wallMs: Math.round(load100.wallMs), p50: Math.round(percentile(load100.durations, 50)), p95: Math.round(percentile(load100.durations, 95)), p99: Math.round(percentile(load100.durations, 99)) },
        { users: 500, wallMs: Math.round(load500.wallMs), p50: Math.round(percentile(load500.durations, 50)), p95: Math.round(percentile(load500.durations, 95)), p99: Math.round(percentile(load500.durations, 99)) },
        { users: 1000, wallMs: Math.round(load1000.wallMs), p50: Math.round(percentile(load1000.durations, 50)), p95: Math.round(percentile(load1000.durations, 95)), p99: Math.round(percentile(load1000.durations, 99)) }
      ],
      all: { count: allLatency.length, p50: Math.round(percentile(allLatency, 50)), p95: Math.round(percentile(allLatency, 95)), p99: Math.round(percentile(allLatency, 99)), max: Math.round(allLatency[allLatency.length - 1]) },
      maxConcurrentUsers: 1000,
      maxTestedRequestsInBatch: 1000
    }));
  } catch (err) {
    console.error('TEST RUN ERROR:', err);
    results.push({ name: 'Test harness completed', pass: false, detail: err.message });
  } finally {
    try {
      if (server) await new Promise((resolve) => server.close(resolve));
    } catch (_) {}

    // ---------- Cleanup test data ----------
    try {
      if (userIds.length) {
        const testOrders = await Order.find({ user: { $in: userIds } }).select('_id').lean();
        const orderIds = testOrders.map((o) => o._id);
        const testSubs = await SubOrder.find({ parentOrder: { $in: orderIds } }).select('_id').lean();
        const subIds = testSubs.map((s) => s._id);
        await Commission.deleteMany({ $or: [{ order: { $in: orderIds } }, { subOrder: { $in: subIds } }, ...(sellerId ? [{ seller: sellerId }] : [])] });
        await Transaction.deleteMany({ $or: [{ user: { $in: userIds } }, { entityId: { $in: subIds } }, ...(sellerId ? [{ seller: sellerId }] : [])] });
        await Payment.deleteMany({ user: { $in: userIds } });
        await SubOrder.deleteMany({ parentOrder: { $in: orderIds } });
        await Order.deleteMany({ _id: { $in: orderIds } });
        await IdempotencyKey.deleteMany({ user: { $in: userIds } });
        await Cart.deleteMany({ user: { $in: userIds } });
        await Notification.deleteMany({ user: { $in: userIds } }).catch(() => {});
        await Address.deleteMany({ user: { $in: userIds } });
      }
      if (webhookEventIds.length) await WebhookEvent.deleteMany({ eventId: { $in: webhookEventIds } });
      if (oversellProductId) await Product.deleteOne({ _id: oversellProductId });
      if (productId) await Product.deleteOne({ _id: productId });
      if (categoryId) await Category.deleteOne({ _id: categoryId });
      if (sellerId) await Seller.deleteOne({ _id: sellerId });
      if (userIds.length) await User.deleteMany({ _id: { $in: userIds } });
      console.log('CLEANUP_DONE', JSON.stringify({ users: userIds.length }));
    } catch (cleanupErr) {
      console.error('CLEANUP_ERROR:', cleanupErr.message);
    }

    const failed = results.filter((r) => !r.pass);
    console.log(`\nRESULT ${failed.length === 0 ? 'ALL_PASS' : 'HAS_FAILURES'} total=${results.length} passed=${results.length - failed.length} failed=${failed.length}`);
    try { await mongoose.connection.close(); } catch (_) {}
    process.exit(failed.length === 0 ? 0 : 1);
  }

  async function CounterSync() {
    const { Counter } = require('../src/models');
    await Counter.syncIndexes();
    await IdempotencyKey.syncIndexes();
  }
})();
