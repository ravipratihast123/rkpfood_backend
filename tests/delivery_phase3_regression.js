/**
 * Delivery Phase 3 regression test (live backend + MongoDB).
 * Run with: node tests/delivery_phase3_regression.js
 * Requires backend on http://127.0.0.1:5000 and MongoDB localhost/ecommerce_platform.
 * Covers: seller ownership + assignment, partner workflow + OTP, COD QR failure safety,
 * delivery history, admin monitoring/performance/audit, notifications and cross-seller isolation.
 */
const mongoose = require('mongoose');
const crypto = require('crypto');
const config = require('../src/config');
const {
  Order, SubOrder, Seller, Product, User, Notification, AuditLog, DeliveryMan
} = require('../src/models');

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:5000/api/v1';
const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);
  if (!cond) throw new Error(`Assertion failed: ${name} ${detail}`);
};

async function api(method, urlPath, { token, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${urlPath}`, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }
  return { status: res.status, json };
}

async function login(email, password) {
  const res = await api('POST', '/auth/login', { body: { email, password } });
  if (res.status !== 200) throw new Error(`Login failed for ${email}: ${res.status}`);
  return res.json.data.token;
}

async function seedOrder({ sellerId, customerId, tag, paymentMethod = 'cod' }) {
  const product = await Product.findOne({ seller: sellerId }).select('_id name').lean()
    || await Product.findOne({}).select('_id name').lean();
  if (!product) throw new Error('No product available');
  const item = {
    product: product._id, seller: sellerId, name: product.name || 'Regression Item',
    quantity: 1, price: 15000, total: 15000
  };
  const address = {
    name: 'Regression Customer', phone: '9876543210', street: '1 Test Street',
    city: 'Test City', state: 'Test State', pincode: '400001', country: 'India'
  };
  const order = await Order.create({
    orderId: `ORD-${tag}`, user: customerId, items: [item],
    shippingAddress: address, billingAddress: address,
    subtotal: 15000, total: 15000, paymentMethod, paymentStatus: 'pending', status: 'confirmed'
  });
  const sub = await SubOrder.create({
    subOrderId: `SUB-${tag}`, parentOrder: order._id, seller: sellerId, user: customerId,
    items: [item], subtotal: 15000, total: 15000, status: 'confirmed'
  });
  await Order.updateOne({ _id: order._id }, { $push: { subOrders: sub._id } });
  return sub;
}

async function main() {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/ecommerce_platform');
  const stamp = Date.now().toString(36).toUpperCase();

  const adminToken = await login('admin@ecommerce.com', 'Admin@123456');
  const sellerToken = await login('ravi@gmail.com', 'Ravi@123');
  const dmToken = await login('delivery@test.com', 'Delivery@123');
  const dmProfile = await api('GET', '/delivery/profile', { token: dmToken });
  const dmId = dmProfile.json.data._id;

  const sellerUser = await User.findOne({ email: 'ravi@gmail.com' }).select('_id').lean();
  const seller1 = await Seller.findOne({ userId: sellerUser._id }).lean();

  const custEmail = `reg.customer.${stamp.toLowerCase()}@test.com`;
  const customer = await User.create({
    name: 'Regression Customer', email: custEmail, password: 'Test@1234',
    role: 'customer', isEmailVerified: true
  });
  const customerToken = await login(custEmail, 'Test@1234');

  const seller2Email = `reg.seller2.${stamp.toLowerCase()}@test.com`;
  const seller2User = await User.create({
    name: 'Regression Seller Two', email: seller2Email, password: 'Test@1234',
    role: 'seller', isEmailVerified: true
  });
  const seller2 = await Seller.create({
    userId: seller2User._id, businessName: `Regression Seller2 ${stamp}`,
    businessEmail: seller2Email, businessPhone: '9876543211',
    approvalStatus: 'approved', kycStatus: 'approved'
  });
  const seller2Token = await login(seller2Email, 'Test@1234');

  const sub1 = await seedOrder({ sellerId: seller1._id, customerId: customer._id, tag: `REG1${stamp}` });
  const sub2 = await seedOrder({ sellerId: seller1._id, customerId: customer._id, tag: `REG2${stamp}` });
  const subOther = await seedOrder({ sellerId: seller2._id, customerId: customer._id, tag: `REG3${stamp}` });

  // Seller partner list + ownership
  const partnersRes = await api('GET', '/delivery/partners', { token: sellerToken });
  check('seller can list active partners (minimal fields)',
    partnersRes.status === 200 && partnersRes.json.data.some(p => String(p._id) === String(dmId)) &&
    !JSON.stringify(partnersRes.json.data).includes('fcmTokens'));

  const sellerOrders = await api('GET', '/orders/seller/my-orders?limit=100', { token: sellerToken });
  check('seller order list excludes other seller and exposes delivery fields',
    !sellerOrders.json.data.some(o => String(o._id) === String(subOther._id)) &&
    sellerOrders.json.data.some(o => String(o._id) === String(sub1._id) && 'deliveryStatus' in o && 'codPaymentStatus' in o));

  const cross1 = await api('POST', `/delivery/assign/${subOther._id}`, { token: sellerToken, body: { deliveryManId: dmId } });
  const cross2 = await api('POST', `/delivery/assign/${sub1._id}`, { token: seller2Token, body: { deliveryManId: dmId } });
  const adminBlocked = await api('GET', '/admin/delivery/overview', { token: sellerToken });
  check('seller ownership isolation enforced', cross1.status === 403 && cross2.status === 403 && adminBlocked.status === 403);

  // Seller assignment + notifications
  const assign = await api('POST', `/delivery/assign/${sub1._id}`, { token: sellerToken, body: { deliveryManId: dmId } });
  check('seller assigns own shipment',
    assign.status === 200 && assign.json.data.deliveryStatus === 'assigned' && !!assign.json.data.deliveryMan?.name);

  const notifDm = await api('GET', '/notifications?limit=50', { token: dmToken });
  const notifSeller = await api('GET', '/notifications?limit=50', { token: sellerToken });
  const notifCustomer = await api('GET', '/notifications?limit=50', { token: customerToken });
  const notifSeller2 = await api('GET', '/notifications?limit=50', { token: seller2Token });
  const hasNotif = (res, action) => (res.json.data || []).some(n =>
    n.data?.action === action && String(n.data?.entityId) === String(sub1._id));
  check('assignment creates notifications for dm/seller/customer only',
    hasNotif(notifDm, 'delivery_assigned') &&
    hasNotif(notifSeller, 'delivery_assigned') &&
    hasNotif(notifCustomer, 'delivery_assigned') &&
    !hasNotif(notifSeller2, 'delivery_assigned'));

  // Workflow + OTP
  check('partner accept', (await api('POST', `/delivery/${sub1._id}/accept`, { token: dmToken })).json.data.deliveryStatus === 'accepted');
  check('partner pickup', (await api('POST', `/delivery/${sub1._id}/pickup`, { token: dmToken })).json.data.deliveryStatus === 'picked_up');
  const out = await api('POST', `/delivery/${sub1._id}/status`, { token: dmToken, body: { status: 'out_for_delivery' } });
  check('partner out for delivery', out.status === 200);
  const arrive = await api('POST', `/delivery/${sub1._id}/status`, { token: dmToken, body: { status: 'arrived' } });
  const otp = arrive.json.data?.otp;
  check('arrived returns 6-digit test OTP', /^\d{6}$/.test(String(otp || '')));

  // Customer sees active OTP only in own order detail; sensitive fields never leak
  const custOrder = await api('GET', `/orders/${sub1.parentOrder}`, { token: customerToken });
  const custSub = (custOrder.json.data?.subOrders || []).find(s => String(s._id) === String(sub1._id));
  check('customer order detail shows active delivery OTP',
    custOrder.status === 200 && !!custSub && custSub.deliveryOtp === otp);
  check('customer order detail hides OTP hash and cipher',
    !JSON.stringify(custOrder.json.data || {}).includes('deliveryOtpHash') &&
    !JSON.stringify(custOrder.json.data || {}).includes('deliveryOtpCipher'));
  const sellerLeakRes = await api('GET', '/orders/seller/my-orders?limit=100', { token: sellerToken });
  const sellerLeakJson = JSON.stringify(sellerLeakRes.json.data || []);
  const dmAssignedLeakRes = await api('GET', '/delivery/assigned?limit=100', { token: dmToken });
  const adminLeakRes = await api('GET', '/admin/delivery/assignments?limit=100', { token: adminToken });
  check('seller/delivery/admin APIs hide OTP hash, cipher and plaintext OTP',
    !sellerLeakJson.includes('deliveryOtpHash') && !sellerLeakJson.includes('deliveryOtpCipher') &&
    !JSON.stringify(dmAssignedLeakRes.json.data || {}).includes('deliveryOtpHash') &&
    !JSON.stringify(dmAssignedLeakRes.json.data || {}).includes('deliveryOtpCipher') &&
    !JSON.stringify(dmAssignedLeakRes.json.data || {}).includes('"deliveryOtp"') &&
    !JSON.stringify(adminLeakRes.json.data || {}).includes('deliveryOtpHash') &&
    !JSON.stringify(adminLeakRes.json.data || {}).includes('deliveryOtpCipher'));

  const wrong = String(Number(otp) === 999999 ? '111111' : Number(otp) + 1).padStart(6, '0');
  const wrongRes = await api('POST', `/delivery/${sub1._id}/verify-otp`, { token: dmToken, body: { otp: wrong } });
  const wrongDb = await SubOrder.findById(sub1._id).lean();
  check('wrong OTP rejected and attempts incremented', wrongRes.status === 400 && wrongDb.deliveryOtpAttempts === 1);

  const verify = await api('POST', `/delivery/${sub1._id}/verify-otp`, { token: dmToken, body: { otp } });
  const deliveredDb = await SubOrder.findById(sub1._id).lean();
  check('correct OTP completes delivery and clears OTP hash',
    verify.status === 200 && deliveredDb.deliveryStatus === 'delivered' && deliveredDb.deliveryOtpHash === null && !!deliveredDb.deliveredAt);
  check('backend generated COD payment QR automatically after OTP verification',
    deliveredDb.codPaymentStatus === 'pending' &&
    !!deliveredDb.codQrId &&
    !!deliveredDb.codQrImageUrl &&
    !!deliveredDb.codPaymentLinkUrl &&
    deliveredDb.codPaymentProvider === 'razorpay_payment_link' &&
    String(deliveredDb.codQrId).startsWith('plink_') &&
    String(deliveredDb.codQrImageUrl).startsWith('data:image/png;base64,') &&
    String(deliveredDb.codPaymentLinkUrl).startsWith('https://rzp.io/'),
    `provider=${deliveredDb.codPaymentProvider}, qrId=${deliveredDb.codQrId}`);
  check('delivery history recorded', Array.isArray(deliveredDb.deliveryHistory) && deliveredDb.deliveryHistory.length >= 5);

  // Customer sees QR/link after delivery and no OTP
  const custAfter = await api('GET', `/orders/${sub1.parentOrder}`, { token: customerToken });
  const custSubAfter = (custAfter.json.data?.subOrders || []).find(s => String(s._id) === String(sub1._id));
  check('customer order detail shows COD QR and payment link after delivery, hides OTP',
    !!custSubAfter && custSubAfter.deliveryOtp === null &&
    custSubAfter.codPaymentStatus === 'pending' &&
    String(custSubAfter.codQrImageUrl || '').startsWith('data:image/png;base64,') &&
    String(custSubAfter.codPaymentLinkUrl || '').startsWith('https://rzp.io/'));

  // Signed Razorpay payment_link.paid webhook marks COD paid
  const webhookBody = JSON.stringify({
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: deliveredDb.codQrId, amount_paid: deliveredDb.total } },
      payment: { entity: { id: `pay_test_${stamp}`, amount: deliveredDb.total, payment_link_id: deliveredDb.codQrId } }
    }
  });
  const webhookSig = crypto.createHmac('sha256', config.razorpay.webhookSecret).update(webhookBody).digest('hex');
  const webhookRes = await fetch(`${BASE}/webhooks/razorpay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': webhookSig },
    body: webhookBody
  });
  const webhookJson = await webhookRes.json().catch(() => ({}));
  const paidDb = await SubOrder.findById(sub1._id).lean();
  const paidOrder = await Order.findById(sub1.parentOrder).lean();
  const paidNotif = await Notification.countDocuments({
    user: customer._id, 'data.action': 'cod_payment_success', 'data.entityId': sub1._id
  });
  check('signed payment_link.paid webhook marks COD paid and order paid',
    webhookRes.status === 200 && webhookJson.success === true &&
    paidDb.codPaymentStatus === 'paid' && paidDb.codPaymentId === `pay_test_${stamp}` &&
    !!paidDb.codPaidAt && paidDb.paymentStatus === 'paid' && paidOrder.paymentStatus === 'paid' &&
    paidNotif === 1,
    `status=${webhookRes.status}, cod=${paidDb.codPaymentStatus}, order=${paidOrder.paymentStatus}`);

  // Invalid signature must be rejected and must not change payment
  const badSigBody = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: deliveredDb.codQrId } } } });
  const badSigRes = await fetch(`${BASE}/webhooks/razorpay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': 'invalid' },
    body: badSigBody
  });
  check('webhook rejects invalid signature', badSigRes.status === 400);

  // Seller view after delivery
  const sellerOrdersAfter = await api('GET', '/orders/seller/my-orders?limit=100', { token: sellerToken });
  const sellerView = sellerOrdersAfter.json.data.find(o => String(o._id) === String(sub1._id));
  check('seller sees partner, delivered timestamp and COD status',
    !!sellerView && sellerView.deliveryStatus === 'delivered' && !!sellerView.deliveredAt &&
    !!sellerView.deliveryMan?.name && sellerView.codPaymentStatus === 'paid' &&
    !!sellerView.codQrImageUrl && !!sellerView.codPaymentLinkUrl);

  // Failure flow via admin assignment
  const adminAssign = await api('POST', `/admin/delivery/assign/${sub2._id}`, { token: adminToken, body: { deliveryManId: dmId } });
  check('admin assigns shipment', adminAssign.status === 200 && adminAssign.json.data.deliveryStatus === 'assigned');
  await api('POST', `/delivery/${sub2._id}/accept`, { token: dmToken });
  await api('POST', `/delivery/${sub2._id}/pickup`, { token: dmToken });
  const shortFail = await api('POST', `/delivery/${sub2._id}/fail`, { token: dmToken, body: { reason: 'no' } });
  const fail = await api('POST', `/delivery/${sub2._id}/fail`, { token: dmToken, body: { reason: 'Customer not available at address' } });
  check('failure requires valid reason and saves it',
    shortFail.status === 400 && fail.status === 200 && fail.json.data.deliveryStatus === 'failed' &&
    fail.json.data.deliveryFailureReason === 'Customer not available at address');

  // History endpoint
  const history = await api('GET', '/delivery/history?limit=100', { token: dmToken });
  const histIds = (history.json.data?.orders || []).map(o => String(o._id));
  check('delivery history returns delivered+failed with summary/pagination',
    history.status === 200 && histIds.includes(String(sub1._id)) && histIds.includes(String(sub2._id)) &&
    typeof history.json.data?.summary?.deliveredCount === 'number' && !!history.json.pagination);
  const histDel = await api('GET', '/delivery/history?outcome=delivered&limit=100', { token: dmToken });
  const histFail = await api('GET', '/delivery/history?outcome=failed&limit=100', { token: dmToken });
  check('delivery history outcome filter',
    histDel.json.data.orders.some(o => String(o._id) === String(sub1._id)) &&
    !histDel.json.data.orders.some(o => String(o._id) === String(sub2._id)) &&
    histFail.json.data.orders.some(o => String(o._id) === String(sub2._id)));

  // Admin monitoring
  const overview = await api('GET', '/admin/delivery/overview', { token: adminToken });
  check('admin overview stats present',
    overview.status === 200 && overview.json.data.partners.total >= 1 &&
    overview.json.data.deliveries.delivered >= 1 && overview.json.data.deliveries.failed >= 1 &&
    !!overview.json.data.cod && !!overview.json.data.qr);
  const assignments = await api('GET', '/admin/delivery/assignments?deliveryStatus=delivered&limit=100', { token: adminToken });
  const assignedView = (assignments.json.data?.assignments || []).find(a => String(a._id) === String(sub1._id));
  check('admin assignment list shows partner + history',
    !!assignedView && assignedView.deliveryMan?.name && Array.isArray(assignedView.deliveryHistory) && assignedView.deliveryHistory.length >= 5);
  const unassigned = await api('GET', '/admin/delivery/assignments?deliveryStatus=unassigned&limit=100', { token: adminToken });
  check('admin can list unassigned shipments', (unassigned.json.data?.assignments || []).some(a => String(a._id) === String(subOther._id)));
  const perf = await api('GET', '/admin/delivery/performance', { token: adminToken });
  const dmPerf = (perf.json.data || []).find(p => String(p._id) === String(dmId));
  check('admin performance fields present', !!dmPerf && 'delivered' in dmPerf && 'failed' in dmPerf && 'codCollected' in dmPerf && 'codPending' in dmPerf);
  const audit = await api('GET', '/admin/audit-logs?action=ASSIGN_DELIVERY&limit=20', { token: adminToken });
  const auditRows = Array.isArray(audit.json.data) ? audit.json.data : (audit.json.data?.logs || audit.json.data?.data || []);
  check('assignment audit log persisted', auditRows.some(l => l.action === 'ASSIGN_DELIVERY' && String(l.entityId) === String(sub1._id)));

  // Provider isolation DB check
  const dmNotifications = await Notification.countDocuments({ user: seller2User._id, 'data.action': 'delivery_assigned' });
  const dmDocs = await DeliveryMan.countDocuments({ _id: dmId });
  check('no cross-seller delivery notification and partner persisted', dmNotifications === 0 && dmDocs === 1);

  // Simulated COD QR gateway callbacks (live Razorpay QR is blocked on the test account)
  const deliveryService = require('../src/services/delivery.service');
  const simSub = await seedOrder({ sellerId: seller1._id, customerId: customer._id, tag: `REGPAY${stamp}` });
  simSub.deliveryMan = dmId;
  simSub.deliveryStatus = 'delivered';
  simSub.deliveredAt = new Date();
  simSub.codQrId = `qr_sim_${stamp}`;
  simSub.codQrImageUrl = 'https://example.test/sim-qr.png';
  simSub.codQrExpiresAt = new Date(Date.now() + 30 * 60 * 1000);
  simSub.codPaymentStatus = 'pending';
  await simSub.save();

  const dmBeforePay = await DeliveryMan.findById(dmId).lean();
  const paid1 = await deliveryService.markCodPaymentSuccess(simSub.codQrId, `pay_sim_${stamp}`, { amount: simSub.total });
  const paid2 = await deliveryService.markCodPaymentSuccess(simSub.codQrId, `pay_sim_${stamp}`, { amount: simSub.total });
  const dmAfterPay = await DeliveryMan.findById(dmId).lean();
  const simSubAfter = await SubOrder.findById(simSub._id).lean();
  const parentOrderAfter = await Order.findById(simSub.parentOrder).lean();
  const payNotif = await Notification.countDocuments({
    user: customer._id, 'data.action': 'cod_payment_success', 'data.entityId': simSub._id
  });
  const codPaidHistoryCount = (simSubAfter.deliveryHistory || []).filter(h => h.status === 'cod_paid').length;
  const collectedDelta = (dmAfterPay.stats?.codCollected || 0) - (dmBeforePay.stats?.codCollected || 0);
  check('simulated COD QR payment marks paid and notifies',
    paid1.codPaymentStatus === 'paid' && paid2.codPaymentStatus === 'paid' &&
    simSubAfter.paymentStatus === 'paid' && !!simSubAfter.codPaidAt &&
    !!simSubAfter.codPaymentId && parentOrderAfter.paymentStatus === 'paid' && payNotif === 1);
  check('COD payment idempotent (no duplicate history/stats)',
    codPaidHistoryCount === 1 && collectedDelta === simSub.total);

  const expiredAfterPaid = await deliveryService.markCodQrExpired(simSub.codQrId);
  check('COD QR expiry does not overwrite a paid QR', expiredAfterPaid.codPaymentStatus === 'paid');

  const expSub = await seedOrder({ sellerId: seller1._id, customerId: customer._id, tag: `REGEXP${stamp}` });
  expSub.deliveryMan = dmId;
  expSub.deliveryStatus = 'delivered';
  expSub.codQrId = `qr_exp_${stamp}`;
  expSub.codPaymentStatus = 'pending';
  expSub.codQrExpiresAt = new Date(Date.now() - 1000);
  await expSub.save();
  await deliveryService.markCodQrExpired(expSub.codQrId);
  const expAfter = await SubOrder.findById(expSub._id).lean();
  const expNotif = await Notification.countDocuments({
    user: customer._id, 'data.action': 'cod_qr_expired', 'data.entityId': expSub._id
  });
  const expHistoryCount = (expAfter.deliveryHistory || []).filter(h => h.status === 'cod_qr_expired').length;
  check('simulated COD QR expiry marks expired and notifies',
    expAfter.codPaymentStatus === 'expired' && expNotif >= 1 && expHistoryCount === 1);

  const failed = results.filter(r => !r.pass);
  console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} passed`);
  await mongoose.disconnect();
  process.exit(failed.length ? 1 : 0);
}

main().catch(async (err) => {
  console.error('REGRESSION ERROR:', err.message);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
