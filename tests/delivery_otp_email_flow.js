/**
 * Delivery OTP Email Flow regression test (live backend + MongoDB).
 * Run with: node tests/delivery_otp_email_flow.js
 * Requires backend on http://127.0.0.1:5000 and MongoDB localhost/ecommerce_platform.
 */
const mongoose = require('mongoose');
const crypto = require('crypto');
const config = require('../src/config');
const { Order, SubOrder, Seller, Product, User, DeliveryMan } = require('../src/models');
const emailService = require('../src/services/email.service');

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

async function seedOrder({ sellerId, customerId, tag }) {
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
    subtotal: 15000, total: 15000, paymentMethod: 'cod', paymentStatus: 'pending', status: 'confirmed'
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

  const sellerToken = await login('ravi@gmail.com', 'Ravi@123');
  const dmToken = await login('delivery@test.com', 'Delivery@123');
  const dmProfile = await api('GET', '/delivery/profile', { token: dmToken });
  const dmId = dmProfile.json.data._id;

  const sellerUser = await User.findOne({ email: 'ravi@gmail.com' }).select('_id').lean();
  const seller1 = await Seller.findOne({ userId: sellerUser._id }).lean();

  const custEmail = `reg.otpemail.${stamp.toLowerCase()}@test.com`;
  const customer = await User.create({
    name: 'OTP Email Customer', email: custEmail, password: 'Test@1234',
    role: 'customer', isEmailVerified: true
  });
  const customerToken = await login(custEmail, 'Test@1234');

  const sub1 = await seedOrder({ sellerId: seller1._id, customerId: customer._id, tag: `OTPEMAIL${stamp}` });

  // Assign delivery partner
  const assign = await api('POST', `/delivery/assign/${sub1._id}`, { token: sellerToken, body: { deliveryManId: dmId } });
  check('seller assigns delivery partner', assign.status === 200);

  // Seller marks shipped → OTP should be generated
  const shipRes = await api('PUT', `/orders/${sub1._id}/status`, { token: sellerToken, body: { status: 'shipped' } });
  check('seller marks shipped', shipRes.status === 200);

  const subAfterShip = await SubOrder.findById(sub1._id).lean();
  check('OTP hash generated on shipped', !!subAfterShip.deliveryOtpHash);
  check('OTP cipher generated on shipped', !!subAfterShip.deliveryOtpCipher);
  check('OTP expiry set on shipped', !!subAfterShip.deliveryOtpExpires);
  const otpHashAfterShip = subAfterShip.deliveryOtpHash;

  // Partner workflow: accept, pickup, out_for_delivery, arrived
  check('partner accept', (await api('POST', `/delivery/${sub1._id}/accept`, { token: dmToken })).status === 200);
  check('partner pickup', (await api('POST', `/delivery/${sub1._id}/pickup`, { token: dmToken })).status === 200);
  const out = await api('POST', `/delivery/${sub1._id}/status`, { token: dmToken, body: { status: 'out_for_delivery' } });
  check('partner out for delivery', out.status === 200);
  const arrive = await api('POST', `/delivery/${sub1._id}/status`, { token: dmToken, body: { status: 'arrived' } });
  const arrivedOtp = arrive.json.data?.otp;
  check('arrived returns 6-digit OTP', /^\d{6}$/.test(String(arrivedOtp || '')));

  // OTP NOT regenerated: hash should be same as after shipped
  const subAfterArrive = await SubOrder.findById(sub1._id).lean();
  check('OTP hash unchanged after arrived (not regenerated)', subAfterArrive.deliveryOtpHash === otpHashAfterShip);

  // Customer sees OTP
  const custOrder = await api('GET', `/orders/${sub1.parentOrder}`, { token: customerToken });
  const custSub = (custOrder.json.data?.subOrders || []).find(s => String(s._id) === String(sub1._id));
  check('customer sees active OTP', custSub && custSub.deliveryOtp === arrivedOtp);

  // Verify OTP completes delivery
  const verify = await api('POST', `/delivery/${sub1._id}/verify-otp`, { token: dmToken, body: { otp: arrivedOtp } });
  check('OTP verification succeeds', verify.status === 200);
  const deliveredDb = await SubOrder.findById(sub1._id).lean();
  check('delivery completed, OTP cleared', deliveredDb.deliveryStatus === 'delivered' && deliveredDb.deliveryOtpHash === null);

  // Customer no longer sees OTP
  const custAfter = await api('GET', `/orders/${sub1.parentOrder}`, { token: customerToken });
  const custSubAfter = (custAfter.json.data?.subOrders || []).find(s => String(s._id) === String(sub1._id));
  check('customer no longer sees OTP after delivery', custSubAfter && custSubAfter.deliveryOtp === null);

  // Email message includes app OTP authoritative note
  const emailResult = await emailService.sendDeliveryOtpEmail(
    { name: 'Test', email: 'test@test.com' }, '123456', 'TEST-ORDER'
  );
  check('email send succeeds', emailResult.success === true);

  console.log(`\n${results.filter(r => r.pass).length}/${results.length} checks passed`);
  if (results.some(r => !r.pass)) process.exit(1);
  process.exit(0);
}

main().catch((err) => {
  console.error('TEST ERROR:', err);
  process.exit(1);
});
