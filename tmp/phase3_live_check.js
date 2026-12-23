/* Phase 3 live integration + notification check against the running backend */
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const config = require('../src/config');
const { io } = require('socket.io-client');
const { Order, SubOrder, Seller, Product, User, Notification, AuditLog } = require('../src/models');

const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);
};

function req(method, urlPath, token, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const o = {
      hostname: '127.0.0.1', port: 5000, path: '/api/v1' + urlPath, method,
      headers: { 'Content-Type': 'application/json' }
    };
    if (token) o.headers.Authorization = 'Bearer ' + token;
    if (data) o.headers['Content-Length'] = Buffer.byteLength(data);
    const r = http.request(o, (res) => {
      let raw = '';
      res.on('data', (c) => raw += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); }
        catch { resolve({ status: res.statusCode, body: raw }); }
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connectSocket(token, label, allEvents) {
  const sock = io('http://127.0.0.1:5000', {
    auth: { token },
    transports: ['websocket'],
    reconnection: false
  });
  const received = {};
  for (const ev of allEvents) {
    sock.on(ev, (payload) => {
      received[ev] = received[ev] || [];
      received[ev].push(payload);
    });
  }
  await new Promise((resolve, reject) => {
    sock.on('connect', resolve);
    sock.on('connect_error', reject);
    setTimeout(() => reject(new Error('socket connect timeout ' + label)), 5000);
  });
  return { sock, received };
}

const hasEventFor = (sockObj, ev, subOrderId) => {
  const list = sockObj.received[ev] || [];
  return list.some((p) => !subOrderId || String(p.subOrderId) === String(subOrderId));
};

async function seedOrder({ sellerId, sellerUserId, customerId, tag, paymentMethod = 'cod' }) {
  const product = await Product.findOne({ seller: sellerId }).select('_id name').lean()
    || await Product.findOne({}).select('_id name').lean();
  if (!product) throw new Error('No product available to seed order');
  const item = {
    product: product._id, seller: sellerId, name: product.name || 'Phase3 Test Item',
    quantity: 1, price: 12000, total: 12000
  };
  const address = {
    name: 'Phase3 Customer', phone: '9876543210', street: '1 Test Street',
    city: 'Test City', state: 'Test State', pincode: '400001', country: 'India'
  };
  const order = await Order.create({
    orderId: `ORD-${tag}`, user: customerId, items: [item],
    shippingAddress: address, billingAddress: address,
    subtotal: 12000, total: 12000, paymentMethod, paymentStatus: 'pending', status: 'confirmed'
  });
  const sub = await SubOrder.create({
    subOrderId: `SUB-${tag}`, parentOrder: order._id, seller: sellerId, user: customerId,
    items: [item], subtotal: 12000, total: 12000, status: 'confirmed'
  });
  await Order.updateOne({ _id: order._id }, { $push: { subOrders: sub._id } });
  return { order, sub };
}

(async () => {
  await mongoose.connect('mongodb://localhost:27017/ecommerce_platform');

  const stamp = Date.now().toString(36).toUpperCase();
  const publicEvents = [
    'delivery_assigned', 'delivery_accepted', 'delivery_picked_up', 'delivery_out_for_delivery',
    'delivery_arrived', 'delivery_completed', 'cod_qr_created', 'cod_payment_success',
    'cod_qr_expired', 'delivery_failed'
  ];

  const adminLogin = await req('POST', '/auth/login', null, { email: 'admin@ecommerce.com', password: 'Admin@123456' });
  const adminToken = adminLogin.body?.data?.token;
  const sellerLogin = await req('POST', '/auth/login', null, { email: 'ravi@gmail.com', password: 'Ravi@123' });
  const sellerToken = sellerLogin.body?.data?.token;
  const dmLogin = await req('POST', '/auth/login', null, { email: 'delivery@test.com', password: 'Delivery@123' });
  const dmToken = dmLogin.body?.data?.token;
  check('logins admin/seller/delivery', !!adminToken && !!sellerToken && !!dmToken);

  // Customer + second seller for isolation checks
  const custEmail = `phase3.customer.${stamp.toLowerCase()}@test.com`;
  const customer = await User.create({
    name: 'Phase3 Customer', email: custEmail, password: 'Test@1234', role: 'customer', isEmailVerified: true
  });
  const custLogin = await req('POST', '/auth/login', null, { email: custEmail, password: 'Test@1234' });
  const customerToken = custLogin.body?.data?.token;

  const seller2Email = `phase3.seller2.${stamp.toLowerCase()}@test.com`;
  const seller2User = await User.create({
    name: 'Phase3 Seller Two', email: seller2Email, password: 'Test@1234', role: 'seller', isEmailVerified: true
  });
  const seller2 = await Seller.create({
    userId: seller2User._id, businessName: `Phase3 Seller2 ${stamp}`,
    businessEmail: seller2Email, businessPhone: '9876543211',
    approvalStatus: 'approved', kycStatus: 'approved'
  });
  const seller2Login = await req('POST', '/auth/login', null, { email: seller2Email, password: 'Test@1234' });
  const seller2Token = seller2Login.body?.data?.token;

  const seller1 = await Seller.findOne({ userId: (await User.findOne({ email: 'ravi@gmail.com' }).select('_id').lean())._id }).lean();
  const dmProfile = await req('GET', '/delivery/profile', dmToken);
  const dmId = dmProfile.body?.data?._id;

  // Seed fresh shipments
  const s1 = await seedOrder({ sellerId: seller1._id, sellerUserId: seller1.userId, customerId: customer._id, tag: `P3A${stamp}` });
  const s2 = await seedOrder({ sellerId: seller1._id, sellerUserId: seller1.userId, customerId: customer._id, tag: `P3B${stamp}` });
  const sOther = await seedOrder({ sellerId: seller2._id, sellerUserId: seller2User._id, customerId: customer._id, tag: `P3C${stamp}` });

  // Sockets
  const adminSock = await connectSocket(adminToken, 'admin', publicEvents);
  const sellerSock = await connectSocket(sellerToken, 'seller1', publicEvents);
  const seller2Sock = await connectSocket(seller2Token, 'seller2', publicEvents);
  const dmSock = await connectSocket(dmToken, 'dm', publicEvents);
  const custSock = await connectSocket(customerToken, 'customer', publicEvents);
  await sleep(300);

  // ---- Seller integration & ownership ----
  const partnersRes = await req('GET', '/delivery/partners', sellerToken);
  check('seller GET /delivery/partners', partnersRes.status === 200 && Array.isArray(partnersRes.body.data) && partnersRes.body.data.some(p => String(p._id) === String(dmId)),
    `status=${partnersRes.status}, count=${partnersRes.body?.data?.length}`);
  const partnerLeak = JSON.stringify(partnersRes.body?.data || []).includes('fcmTokens');
  check('seller partner list has minimal fields', !partnerLeak);

  const sellerOrdersRes = await req('GET', '/orders/seller/my-orders?limit=100', sellerToken);
  const sellerOrders = sellerOrdersRes.body?.data || [];
  check('seller orders list excludes other seller shipment', !sellerOrders.some(o => String(o._id) === String(sOther.sub._id)),
    `list=${sellerOrders.length}`);
  check('seller orders list exposes delivery fields', sellerOrders.some(o => String(o._id) === String(s1.sub._id) && 'deliveryStatus' in o && 'codPaymentStatus' in o));

  const crossAssign = await req('POST', `/delivery/assign/${sOther.sub._id}`, sellerToken, { deliveryManId: dmId });
  check('seller cannot assign another seller shipment', crossAssign.status === 403, `status=${crossAssign.status}`);
  const crossAssign2 = await req('POST', `/delivery/assign/${s1.sub._id}`, seller2Token, { deliveryManId: dmId });
  check('second seller cannot assign first seller shipment', crossAssign2.status === 403, `status=${crossAssign2.status}`);
  const sellerAdminBlocked = await req('GET', '/admin/delivery/overview', sellerToken);
  check('seller blocked from admin delivery overview', sellerAdminBlocked.status === 403, `status=${sellerAdminBlocked.status}`);

  // Seller assigns own shipment
  const assignRes = await req('POST', `/delivery/assign/${s1.sub._id}`, sellerToken, { deliveryManId: dmId });
  check('seller assigns own shipment', assignRes.status === 200 && assignRes.body?.data?.deliveryStatus === 'assigned' && assignRes.body?.data?.deliveryMan?.name,
    `status=${assignRes.status}, partner=${assignRes.body?.data?.deliveryMan?.name}`);
  await sleep(500);
  check('delivery_assigned emitted to dm/customer/seller/admin', hasEventFor(dmSock, 'delivery_assigned', s1.sub._id) && hasEventFor(custSock, 'delivery_assigned', s1.sub._id) && hasEventFor(sellerSock, 'delivery_assigned', s1.sub._id) && hasEventFor(adminSock, 'delivery_assigned', s1.sub._id));
  check('delivery_assigned NOT emitted to other seller', !hasEventFor(seller2Sock, 'delivery_assigned', s1.sub._id));

  const dmNotif = await req('GET', '/notifications?limit=50', dmToken);
  const sellerNotif = await req('GET', '/notifications?limit=50', sellerToken);
  const custNotif = await req('GET', '/notifications?limit=50', customerToken);
  const seller2Notif = await req('GET', '/notifications?limit=50', seller2Token);
  const findNotif = (res, action) => (res.body?.data || []).some(n => n.data?.action === action && String(n.data?.entityId) === String(s1.sub._id));
  check('in-app notifications created for assigned (dm/seller/customer)', findNotif(dmNotif, 'delivery_assigned') && findNotif(sellerNotif, 'delivery_assigned') && findNotif(custNotif, 'delivery_assigned'));
  check('other seller has no notification for shipment', !findNotif(seller2Notif, 'delivery_assigned'));

  // ---- Accept -> pickup -> out -> arrived -> OTP -> delivered ----
  const acceptRes = await req('POST', `/delivery/${s1.sub._id}/accept`, dmToken);
  check('partner accepts delivery', acceptRes.status === 200 && acceptRes.body?.data?.deliveryStatus === 'accepted');
  await sleep(300);
  check('delivery_accepted emitted to seller/customer/admin', hasEventFor(sellerSock, 'delivery_accepted', s1.sub._id) && hasEventFor(custSock, 'delivery_accepted', s1.sub._id) && hasEventFor(adminSock, 'delivery_accepted', s1.sub._id));

  const pickupRes = await req('POST', `/delivery/${s1.sub._id}/pickup`, dmToken);
  check('partner pickup updates shipped', pickupRes.status === 200 && pickupRes.body?.data?.deliveryStatus === 'picked_up' && pickupRes.body?.data?.status === 'shipped');
  await sleep(300);
  check('delivery_picked_up emitted to seller/customer/admin', hasEventFor(sellerSock, 'delivery_picked_up', s1.sub._id) && hasEventFor(custSock, 'delivery_picked_up', s1.sub._id) && hasEventFor(adminSock, 'delivery_picked_up', s1.sub._id));
  check('delivery_picked_up NOT emitted to other seller', !hasEventFor(seller2Sock, 'delivery_picked_up', s1.sub._id));

  const outRes = await req('POST', `/delivery/${s1.sub._id}/status`, dmToken, { status: 'out_for_delivery' });
  check('partner out_for_delivery', outRes.status === 200 && (outRes.body?.data?.sub?.deliveryStatus === 'out_for_delivery' || outRes.body?.data?.deliveryStatus === 'out_for_delivery'));
  await sleep(300);
  check('delivery_out_for_delivery emitted to seller/customer/admin', hasEventFor(sellerSock, 'delivery_out_for_delivery', s1.sub._id) && hasEventFor(custSock, 'delivery_out_for_delivery', s1.sub._id) && hasEventFor(adminSock, 'delivery_out_for_delivery', s1.sub._id));

  const arriveRes = await req('POST', `/delivery/${s1.sub._id}/status`, dmToken, { status: 'arrived' });
  const otp = arriveRes.body?.data?.otp;
  const arrivedStatus = arriveRes.body?.data?.sub?.deliveryStatus || arriveRes.body?.data?.deliveryStatus;
  check('partner arrived returns OTP in non-production', arriveRes.status === 200 && arrivedStatus === 'arrived' && /^\d{6}$/.test(String(otp || '')),
    `otp=${otp ? 'present' : 'missing'}`);
  await sleep(300);
  check('delivery_arrived emitted to seller/customer/admin', hasEventFor(sellerSock, 'delivery_arrived', s1.sub._id) && hasEventFor(custSock, 'delivery_arrived', s1.sub._id) && hasEventFor(adminSock, 'delivery_arrived', s1.sub._id));

  const verifyBeforeArrive = await req('POST', `/delivery/${s2.sub._id}/verify-otp`, dmToken, { otp: '123456' });
  check('verify OTP rejected when not arrived/assigned', verifyBeforeArrive.status >= 400 && verifyBeforeArrive.status < 500, `status=${verifyBeforeArrive.status}`);

  const custArrivedRes = await req('GET', `/orders/${s1.order._id}`, customerToken);
  const custArrivedSub = (custArrivedRes.body?.data?.subOrders || []).find(x => String(x._id) === String(s1.sub._id));
  check('customer order detail shows active delivery OTP', custArrivedRes.status === 200 && !!custArrivedSub && custArrivedSub.deliveryOtp === otp);
  check('customer order detail hides OTP hash/cipher', !JSON.stringify(custArrivedRes.body?.data || {}).includes('deliveryOtpHash') && !JSON.stringify(custArrivedRes.body?.data || {}).includes('deliveryOtpCipher'));
  const dmAssignedRes = await req('GET', '/delivery/assigned?limit=100', dmToken);
  const adminAssignAllRes = await req('GET', '/admin/delivery/assignments?limit=100', adminToken);
  check('seller/delivery/admin hide OTP secrets',
    !JSON.stringify(sellerOrdersRes.body?.data || []).includes('deliveryOtpHash') &&
    !JSON.stringify(sellerOrdersRes.body?.data || []).includes('deliveryOtpCipher') &&
    !JSON.stringify(dmAssignedRes.body?.data || {}).includes('deliveryOtpHash') &&
    !JSON.stringify(dmAssignedRes.body?.data || {}).includes('deliveryOtpCipher') &&
    !JSON.stringify(dmAssignedRes.body?.data || {}).includes('"deliveryOtp"') &&
    !JSON.stringify(adminAssignAllRes.body?.data || {}).includes('deliveryOtpHash') &&
    !JSON.stringify(adminAssignAllRes.body?.data || {}).includes('deliveryOtpCipher'));

  const wrongOtp = String(Number(otp) === 999999 ? '111111' : Number(otp) + 1).padStart(6, '0');
  const wrongRes = await req('POST', `/delivery/${s1.sub._id}/verify-otp`, dmToken, { otp: wrongOtp });
  const afterWrong = await SubOrder.findById(s1.sub._id).lean();
  check('wrong OTP rejected and attempts incremented', wrongRes.status === 400 && afterWrong.deliveryOtpAttempts === 1, `status=${wrongRes.status}, attempts=${afterWrong.deliveryOtpAttempts}`);

  const verifyRes = await req('POST', `/delivery/${s1.sub._id}/verify-otp`, dmToken, { otp });
  check('correct OTP completes delivery', verifyRes.status === 200 && verifyRes.body?.data?.deliveryStatus === 'delivered' && verifyRes.body?.data?.deliveredAt);
  await sleep(600);
  check('delivery_completed emitted to seller/customer/dm/admin', hasEventFor(sellerSock, 'delivery_completed', s1.sub._id) && hasEventFor(custSock, 'delivery_completed', s1.sub._id) && hasEventFor(dmSock, 'delivery_completed', s1.sub._id) && hasEventFor(adminSock, 'delivery_completed', s1.sub._id));
  check('delivery_completed NOT emitted to other seller', !hasEventFor(seller2Sock, 'delivery_completed', s1.sub._id));

  const deliveredDb = await SubOrder.findById(s1.sub._id).lean();
  check('OTP hash/cipher cleared and history recorded in DB', deliveredDb.deliveryOtpHash === null && deliveredDb.deliveryOtpCipher === null && Array.isArray(deliveredDb.deliveryHistory) && deliveredDb.deliveryHistory.length >= 5,
    `history=${deliveredDb.deliveryHistory?.length}`);
  check('backend auto-generated COD QR/payment link after OTP verification',
    deliveredDb.codPaymentStatus === 'pending' &&
    String(deliveredDb.codQrId || '').startsWith('plink_') &&
    String(deliveredDb.codQrImageUrl || '').startsWith('data:image/png;base64,') &&
    String(deliveredDb.codPaymentLinkUrl || '').startsWith('https://rzp.io/') &&
    deliveredDb.codPaymentProvider === 'razorpay_payment_link',
    `provider=${deliveredDb.codPaymentProvider}, qrId=${deliveredDb.codQrId}`);
  check('cod_qr_created emitted to seller/customer/dm/admin', hasEventFor(sellerSock, 'cod_qr_created', s1.sub._id) && hasEventFor(custSock, 'cod_qr_created', s1.sub._id) && hasEventFor(dmSock, 'cod_qr_created', s1.sub._id) && hasEventFor(adminSock, 'cod_qr_created', s1.sub._id));

  const custDeliveredRes = await req('GET', `/orders/${s1.order._id}`, customerToken);
  const custDeliveredSub = (custDeliveredRes.body?.data?.subOrders || []).find(x => String(x._id) === String(s1.sub._id));
  check('customer order detail shows COD QR/link and no OTP after delivery',
    !!custDeliveredSub && custDeliveredSub.deliveryOtp === null &&
    custDeliveredSub.codPaymentStatus === 'pending' &&
    String(custDeliveredSub.codQrImageUrl || '').startsWith('data:image/png;base64,') &&
    String(custDeliveredSub.codPaymentLinkUrl || '').startsWith('https://rzp.io/'));

  // Signed Razorpay payment_link.paid webhook
  const webhookBody = JSON.stringify({
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: deliveredDb.codQrId, amount_paid: deliveredDb.total } },
      payment: { entity: { id: `pay_live_${stamp}`, amount: deliveredDb.total, payment_link_id: deliveredDb.codQrId } }
    }
  });
  const webhookSig = crypto.createHmac('sha256', config.razorpay.webhookSecret).update(webhookBody).digest('hex');
  const webhookRes = await fetch('http://127.0.0.1:5000/api/v1/webhooks/razorpay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': webhookSig },
    body: webhookBody
  });
  const webhookJson = await webhookRes.json().catch(() => ({}));
  await sleep(600);
  const paidDb = await SubOrder.findById(s1.sub._id).lean();
  const paidParent = await Order.findById(s1.order._id).lean();
  check('signed payment_link.paid webhook marks COD and order paid',
    webhookRes.status === 200 && webhookJson.success === true &&
    paidDb.codPaymentStatus === 'paid' && paidDb.codPaymentId === `pay_live_${stamp}` && !!paidDb.codPaidAt &&
    paidDb.paymentStatus === 'paid' && paidParent.paymentStatus === 'paid',
    `status=${webhookRes.status}, cod=${paidDb.codPaymentStatus}, order=${paidParent.paymentStatus}`);
  check('cod_payment_success emitted to seller/customer/dm/admin', hasEventFor(sellerSock, 'cod_payment_success', s1.sub._id) && hasEventFor(custSock, 'cod_payment_success', s1.sub._id) && hasEventFor(dmSock, 'cod_payment_success', s1.sub._id) && hasEventFor(adminSock, 'cod_payment_success', s1.sub._id));

  const badSigBody = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: deliveredDb.codQrId } } } });
  const badSigRes = await fetch('http://127.0.0.1:5000/api/v1/webhooks/razorpay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': 'invalid' },
    body: badSigBody
  });
  check('webhook rejects invalid signature', badSigRes.status === 400);

  // Seller detail view after delivery
  const sellerOrdersAfter = await req('GET', '/orders/seller/my-orders?limit=100', sellerToken);
  const sellerView = (sellerOrdersAfter.body?.data || []).find(o => String(o._id) === String(s1.sub._id));
  check('seller view shows partner, delivered timestamp, paid COD',
    !!sellerView && sellerView.deliveryStatus === 'delivered' && !!sellerView.deliveredAt && sellerView.deliveryMan?.name && sellerView.codPaymentStatus === 'paid' && !!sellerView.codQrImageUrl,
    `partner=${sellerView?.deliveryMan?.name}, deliveredAt=${sellerView?.deliveredAt ? 'present' : 'missing'}, cod=${sellerView?.codPaymentStatus}`);

  // ---- Failure flow via admin assignment ----
  const adminAssignRes = await req('POST', `/admin/delivery/assign/${s2.sub._id}`, adminToken, { deliveryManId: dmId });
  check('admin assigns shipment via admin endpoint', adminAssignRes.status === 200 && adminAssignRes.body?.data?.deliveryStatus === 'assigned');
  await req('POST', `/delivery/${s2.sub._id}/accept`, dmToken);
  await req('POST', `/delivery/${s2.sub._id}/pickup`, dmToken);
  const shortFail = await req('POST', `/delivery/${s2.sub._id}/fail`, dmToken, { reason: 'no' });
  check('failed delivery rejects short reason', shortFail.status === 400);
  await sleep(200);
  const failRes = await req('POST', `/delivery/${s2.sub._id}/fail`, dmToken, { reason: 'Customer not available at address' });
  check('failed delivery saved with reason', failRes.status === 200 && failRes.body?.data?.deliveryStatus === 'failed' && failRes.body?.data?.deliveryFailureReason === 'Customer not available at address');
  await sleep(500);
  check('delivery_failed emitted to seller/customer/admin', hasEventFor(sellerSock, 'delivery_failed', s2.sub._id) && hasEventFor(custSock, 'delivery_failed', s2.sub._id) && hasEventFor(adminSock, 'delivery_failed', s2.sub._id));
  check('delivery_failed NOT emitted to other seller', !hasEventFor(seller2Sock, 'delivery_failed', s2.sub._id));

  // ---- History endpoint ----
  const historyRes = await req('GET', '/delivery/history?limit=100', dmToken);
  const historyIds = (historyRes.body?.data?.orders || []).map(o => String(o._id));
  check('delivery history endpoint returns delivered+failed with pagination/summary',
    historyRes.status === 200 && historyIds.includes(String(s1.sub._id)) && historyIds.includes(String(s2.sub._id)) && typeof historyRes.body?.data?.summary?.deliveredCount === 'number' && !!historyRes.body?.pagination,
    `count=${historyIds.length}, delivered=${historyRes.body?.data?.summary?.deliveredCount}, failed=${historyRes.body?.data?.summary?.failedCount}`);
  const historyDelivered = await req('GET', '/delivery/history?outcome=delivered&limit=100', dmToken);
  const histDelIds = (historyDelivered.body?.data?.orders || []).map(o => String(o._id));
  check('delivery history outcome filter works', histDelIds.includes(String(s1.sub._id)) && !histDelIds.includes(String(s2.sub._id)));
  const historyFailed = await req('GET', '/delivery/history?outcome=failed&limit=100', dmToken);
  const histFailIds = (historyFailed.body?.data?.orders || []).map(o => String(o._id));
  check('delivery history failed filter works', histFailIds.includes(String(s2.sub._id)) && !histFailIds.includes(String(s1.sub._id)));

  // ---- Admin monitoring ----
  const overviewRes = await req('GET', '/admin/delivery/overview', adminToken);
  const ov = overviewRes.body?.data;
  check('admin overview returns partners/deliveries/cod/qr stats',
    overviewRes.status === 200 && ov?.partners?.total >= 1 && ov?.deliveries?.delivered >= 1 && ov?.deliveries?.failed >= 1 && ov?.cod && ov?.qr,
    `delivered=${ov?.deliveries?.delivered}, failed=${ov?.deliveries?.failed}, codPending=${ov?.cod?.codPendingAmount}, qrTotal=${ov?.qr?.total}`);
  const assignListRes = await req('GET', `/admin/delivery/assignments?deliveryStatus=delivered&limit=100`, adminToken);
  const assignList = assignListRes.body?.data?.assignments || [];
  const adminAssignedView = assignList.find(a => String(a._id) === String(s1.sub._id));
  check('admin assignments list shows delivered shipment with history and partner',
    assignListRes.status === 200 && !!adminAssignedView && adminAssignedView.deliveryStatus === 'delivered' && adminAssignedView.deliveryMan?.name && Array.isArray(adminAssignedView.deliveryHistory) && adminAssignedView.deliveryHistory.length >= 5,
    `rows=${assignList.length}, history=${adminAssignedView?.deliveryHistory?.length}`);
  const failedListRes = await req('GET', `/admin/delivery/assignments?deliveryStatus=failed&limit=100`, adminToken);
  check('admin can filter failed deliveries', (failedListRes.body?.data?.assignments || []).some(a => String(a._id) === String(s2.sub._id)));
  const unassignedListRes = await req('GET', `/admin/delivery/assignments?deliveryStatus=unassigned&limit=100`, adminToken);
  check('admin can list unassigned shipments for assignment', (unassignedListRes.body?.data?.assignments || []).some(a => String(a._id) === String(sOther.sub._id)));
  const perfRes = await req('GET', '/admin/delivery/performance', adminToken);
  const dmPerf = (perfRes.body?.data || []).find(p => String(p._id) === String(dmId));
  check('admin partner performance includes delivered/failed/COD fields',
    perfRes.status === 200 && !!dmPerf && typeof dmPerf.delivered === 'number' && typeof dmPerf.failed === 'number' && typeof dmPerf.successRate === 'number' && 'codCollected' in dmPerf && 'codPending' in dmPerf,
    `delivered=${dmPerf?.delivered}, failed=${dmPerf?.failed}, rate=${dmPerf?.successRate}%`);

  const auditRes = await req('GET', '/admin/audit-logs?action=ASSIGN_DELIVERY&limit=20', adminToken);
  const audits = Array.isArray(auditRes.body?.data) ? auditRes.body.data : (auditRes.body?.data?.logs || auditRes.body?.data?.data || []);
  check('assignment writes audit log', auditRes.status === 200 && audits.some(l => l.action === 'ASSIGN_DELIVERY' && String(l.entityId) === String(s1.sub._id)),
    `auditRows=${audits.length}`);

  // close sockets
  for (const s of [adminSock, sellerSock, seller2Sock, dmSock, custSock]) s.sock.close();

  const failed = results.filter(r => !r.pass);
  console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) {
    console.log('FAILED CHECKS:');
    failed.forEach(f => console.log(` - ${f.name}${f.detail ? ' | ' + f.detail : ''}`));
  }
  await mongoose.disconnect();
  process.exit(failed.length ? 1 : 0);
})().catch(async (err) => {
  console.error('LIVE CHECK ERROR:', err);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
