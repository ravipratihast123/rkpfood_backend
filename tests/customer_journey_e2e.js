/**
 * Customer journey E2E test against the live backend.
 * Covers: register, login, browse, variant select, cart, coupon, checkout,
 * order, invoice, cancel, refund guards, MongoDB verification and cleanup.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const {
  User, Product, Coupon, Order, SubOrder, Cart, Address, Seller, SellerSubscription,
  Invoice, Notification, AuditLog, Wallet, WalletTransaction, RefreshSession, Payment, Refund
} = require('../src/models');

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:5000/api/v1';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || 'admin@ecommerce.com';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || 'Admin@123456';
const SELLER_ID = '6b1408be37a6af4ab11d6894';
const CATEGORY_ID = '6b145c782fedd0454cdb92e5';
const RUN = Date.now().toString().slice(-8);

const results = [];
const ctx = {};

function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
  if (!cond) throw new Error(`Assertion failed: ${name} ${detail}`);
}

async function api(method, path, { token, body, raw } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${path}`, { method, headers, body: payload });
  if (raw) return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) };
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }
  return { status: res.status, json };
}

async function setupFixtures() {
  const sellerBefore = await Seller.findById(SELLER_ID).select('totalOrders currentSubscriptionId').lean();
  ctx.sellerBefore = sellerBefore || null;
  if (sellerBefore?.currentSubscriptionId) {
    const sub = await SellerSubscription.findById(sellerBefore.currentSubscriptionId).select('usedOrders').lean();
    ctx.subBefore = sub ? sub.usedOrders : null;
  }

  const product = await Product.create({
    name: `E2E Test Shirt ${RUN}`,
    description: 'Controlled test product for customer journey E2E',
    category: CATEGORY_ID,
    seller: SELLER_ID,
    images: [{ publicId: `e2e/test-${RUN}`, secureUrl: 'https://example.com/e2e-test.jpg', isPrimary: true }],
    sku: `E2E-PROD-${RUN}`,
    price: 50000,
    stock: 10,
    tax: { type: 'percentage', value: 18 },
    status: 'active',
    approvalStatus: 'approved',
    variants: [
      {
        name: 'Color',
        options: [
          { name: 'Red', sku: `E2E-RED-${RUN}`, price: 40000, stock: 5 },
          { name: 'Blue', sku: `E2E-BLUE-${RUN}`, price: 41000, stock: 1 }
        ]
      },
      {
        name: 'Size',
        options: [{ name: 'XL', sku: `E2E-XL-${RUN}`, price: 42000, stock: 2 }]
      }
    ]
  });
  ctx.productId = product._id;
  const red = product.variants[0].options[0];
  ctx.redOptionId = red._id.toString();
  ctx.redPrice = red.price;
  ctx.redStockStart = red.stock;

  const coupon = await Coupon.create({
    code: `E2EJ${RUN}`.toUpperCase(),
    description: 'Customer journey E2E coupon',
    type: 'percentage',
    value: 10,
    conditions: {
      minOrderAmount: 10000,
      maxDiscount: 5000,
      perUserLimit: 1,
      usageLimit: 5,
      startDate: new Date(Date.now() - 3600 * 1000),
      expiryDate: new Date(Date.now() + 24 * 3600 * 1000)
    },
    applicability: { seller: SELLER_ID },
    isActive: true
  });
  ctx.couponId = coupon._id;
  ctx.couponCode = coupon.code;
}

async function runJourney() {
  const email = `e2e_customer_${RUN}@example.com`;
  const password = 'TestPass@123';
  ctx.email = email;

  // 1. Register
  let r = await api('POST', '/auth/register', {
    body: { name: 'E2E Customer', email, password, phone: '+919876543210', role: 'customer' }
  });
  check('register returns 201', r.status === 201, `status=${r.status} ${r.json?.message || ''}`);
  ctx.userId = r.json?.data?.user?._id || r.json?.data?._id;
  check('register returns user id', !!ctx.userId);
  check('register creates customer role', (r.json?.data?.user?.role || r.json?.data?.role) === 'customer');

  // 2. Login
  r = await api('POST', '/auth/login', { body: { email, password } });
  check('login returns 200', r.status === 200, `status=${r.status}`);
  const token = r.json?.data?.token;
  check('login returns JWT token', typeof token === 'string' && token.length > 20);
  ctx.token = token;
  r = await api('GET', '/auth/me', { token });
  check('authenticated /auth/me returns the new customer', r.status === 200 && r.json?.data?.user?._id === ctx.userId);

  // duplicate registration must be rejected
  r = await api('POST', '/auth/register', { body: { name: 'E2E Customer', email, password, phone: '+919876543210' } });
  check('duplicate register rejected (409)', r.status === 409, `status=${r.status}`);

  // 3. Browse
  r = await api('GET', '/categories/with-subcategories');
  check('browse categories returns data', r.status === 200 && Array.isArray(r.json?.data) && r.json.data.length > 0);
  r = await api('GET', `/products?search=${encodeURIComponent(`E2E Test Shirt ${RUN}`)}&limit=5`);
  check('browse/search finds fixture product', r.status === 200 && (r.json?.data || []).some((p) => p._id === String(ctx.productId)));
  r = await api('GET', `/products/${ctx.productId}`);
  const productJson = r.json?.data;
  check('product detail returns variant groups', r.status === 200 && Array.isArray(productJson?.variants) && productJson.variants.length === 2);
  const redFromApi = productJson.variants?.[0]?.options?.[0];
  check('variant option has id, sku, price, stock', redFromApi && redFromApi._id === ctx.redOptionId && redFromApi.sku === `E2E-RED-${RUN}` && redFromApi.price === 40000 && redFromApi.stock === 5);

  // address
  r = await api('POST', '/addresses', {
    token,
    body: {
      name: 'E2E Customer', phone: '+919876543210', street: '123 Test Street',
      landmark: 'Near Test Park', city: 'Indore', state: 'Madhya Pradesh',
      pincode: '452001', country: 'India', addressType: 'home', isDefault: true
    }
  });
  check('create address returns 201', r.status === 201, `status=${r.status} ${r.json?.message || ''}`);
  ctx.addressId = r.json?.data?._id;
  check('address id returned', !!ctx.addressId);
  r = await api('GET', '/addresses', { token });
  check('list addresses includes new address', r.status === 200 && (r.json?.data || []).some((a) => a._id === ctx.addressId));

  // 4. Variant selection -> cart
  r = await api('POST', '/cart/add', { token, body: { productId: String(ctx.productId), quantity: 1, variantId: ctx.redOptionId } });
  check('add variant to cart returns 200', r.status === 200, `status=${r.status} ${r.json?.message || ''}`);
  let cart = r.json?.data;
  let cartItem = cart?.items?.[0];
  check('cart item stores selected variant (Color/Red)', cartItem?.variant?.name === 'Color' && cartItem?.variant?.option === 'Red', JSON.stringify(cartItem?.variant));
  check('cart uses variant price (40000)', cartItem?.price === 40000, `price=${cartItem?.price}`);
  check('cart totalPrice is variant price', cart?.totalPrice === 40000, `totalPrice=${cart?.totalPrice}`);

  // invalid variant id must be rejected
  r = await api('POST', '/cart/add', { token, body: { productId: String(ctx.productId), quantity: 1, variantId: '000000000000000000000000' } });
  check('invalid variant rejected (400)', r.status === 400, `status=${r.status}`);

  // update quantity
  r = await api('PUT', `/cart/item/${cartItem._id}`, { token, body: { quantity: 2 } });
  check('update cart quantity to 2', r.status === 200 && r.json?.data?.items?.[0]?.quantity === 2);
  r = await api('PUT', `/cart/item/${cartItem._id}`, { token, body: { quantity: 1 } });
  check('update cart quantity back to 1', r.status === 200 && r.json?.data?.items?.[0]?.quantity === 1);

  // cart validate
  r = await api('POST', '/cart/validate', { token });
  check('cart validates as ok', r.status === 200 && r.json?.data?.valid === true, JSON.stringify(r.json?.data?.invalidItems || []));

  // 5. Coupon
  r = await api('POST', '/coupons/validate', { token, body: { code: ctx.couponCode } });
  check('coupon validate returns 200', r.status === 200, `status=${r.status} ${r.json?.message || ''}`);
  r = await api('POST', '/coupons/apply', { token, body: { code: ctx.couponCode } });
  check('coupon apply returns discount 4000', r.status === 200 && r.json?.data?.discount === 4000, `discount=${r.json?.data?.discount}`);
  r = await api('POST', '/coupons/apply', { token, body: { code: 'NOPE404' } });
  check('invalid coupon rejected (404)', r.status === 404, `status=${r.status}`);

  // 6. Checkout + order (COD)
  r = await api('POST', '/orders', { token, body: { addressId: ctx.addressId, paymentMethod: 'cod', couponCode: ctx.couponCode } });
  check('place COD order returns 201', r.status === 201, `status=${r.status} ${r.json?.message || ''} ${JSON.stringify(r.json?.errors || '')}`);
  const order1 = r.json?.data?.order || r.json?.data;
  ctx.order1Id = order1?._id;
  check('order id present', !!ctx.order1Id);
  check('order subtotal = variant price 40000', order1?.subtotal === 40000, `subtotal=${order1?.subtotal}`);
  check('order coupon discount = 4000', order1?.couponDiscount === 4000, `couponDiscount=${order1?.couponDiscount}`);
  check('order GST tax = 7200', order1?.tax === 7200, `tax=${order1?.tax}`);
  check('order shipping = 4900', order1?.shippingCost === 4900, `shipping=${order1?.shippingCost}`);
  check('order total = 48100', order1?.total === 48100, `total=${order1?.total}`);
  check('order item carries variant + variant sku', order1?.items?.[0]?.variant?.option === 'Red' && order1?.items?.[0]?.sku === `E2E-RED-${RUN}`, JSON.stringify(order1?.items?.[0]?.variant));
  check('COD order status confirmed / payment pending', order1?.status === 'confirmed' && order1?.paymentStatus === 'pending');

  // MongoDB verification after order 1
  const dbOrder1 = await Order.findById(ctx.order1Id).lean();
  check('MongoDB has order 1', !!dbOrder1 && dbOrder1.orderId === order1.orderId);
  const dbSubs1 = await SubOrder.find({ parentOrder: order1._id }).lean();
  check('MongoDB has 1 sub-order for order 1', dbSubs1.length === 1 && dbSubs1[0].status === 'confirmed');
  const pAfter1 = await Product.findById(ctx.productId);
  const redAfter1 = pAfter1.variants[0].options[0];
  check('MongoDB variant stock decremented 5 -> 4', redAfter1.stock === 4, `stock=${redAfter1.stock}`);
  check('MongoDB product totalSold incremented to 1', pAfter1.totalSold === 1, `totalSold=${pAfter1.totalSold}`);
  const couponAfter1 = await Coupon.findById(ctx.couponId);
  check('MongoDB coupon usedCount = 1', couponAfter1.usedCount === 1, `usedCount=${couponAfter1.usedCount}`);
  check('MongoDB coupon per-user usage recorded', (couponAfter1.usedBy || []).some((u) => String(u.user) === String(ctx.userId) && u.count === 1));
  const cartAfter1 = await Cart.findOne({ user: ctx.userId }).lean();
  check('MongoDB cart cleared after order', !cartAfter1 || cartAfter1.items.length === 0);

  // order history
  r = await api('GET', '/orders/my-orders?page=1&limit=10', { token });
  check('order appears in customer order history', r.status === 200 && (r.json?.data || []).some((o) => o._id === ctx.order1Id));

  // 7. Invoice (generated when admin packs the order)
  r = await api('POST', '/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  check('admin login works', r.status === 200 && !!r.json?.data?.token);
  const adminToken = r.json.data.token;

  r = await api('PUT', `/orders/${ctx.order1Id}/status`, { token: adminToken, body: { status: 'packed' } });
  check('admin packs order 1', r.status === 200, `status=${r.status} ${r.json?.message || ''}`);
  const dbOrder1Packed = await Order.findById(ctx.order1Id).lean();
  check('MongoDB order 1 status packed', dbOrder1Packed.status === 'packed', `status=${dbOrder1Packed.status}`);

  r = await api('GET', `/invoices/order/${ctx.order1Id}`, { token });
  check('customer can fetch order invoices', r.status === 200 && Array.isArray(r.json?.data) && r.json.data.length >= 1, `status=${r.status}`);
  const invoice = r.json.data[0];
  ctx.invoiceId = invoice?._id;
  check('invoice has invoice number and positive grand total', !!invoice?.invoiceNumber && invoice?.grandTotal > 0, `grandTotal=${invoice?.grandTotal}`);
  r = await api('GET', `/invoices/${ctx.invoiceId}`, { token });
  check('customer can fetch invoice detail', r.status === 200 && r.json?.data?.invoiceNumber === invoice.invoiceNumber);
  r = await api('GET', `/invoices/${ctx.invoiceId}/download`, { token, raw: true });
  check('customer can download invoice PDF', r.status === 200 && String(r.headers.get('content-type') || '').includes('application/pdf') && r.buffer.slice(0, 4).toString() === '%PDF' && r.buffer.length > 1000, `bytes=${r.buffer?.length}`);
  const dbInvoice = await Invoice.findById(ctx.invoiceId).lean();
  check('MongoDB invoice exists for order', !!dbInvoice && String(dbInvoice.orderId) === String(ctx.order1Id));

  // 8. Second order + cancel
  r = await api('POST', '/cart/add', { token, body: { productId: String(ctx.productId), quantity: 1, variantId: ctx.redOptionId } });
  check('add variant again for order 2', r.status === 200);
  r = await api('POST', '/orders', { token, body: { addressId: ctx.addressId, paymentMethod: 'cod' } });
  check('place COD order 2 returns 201', r.status === 201, `status=${r.status} ${r.json?.message || ''}`);
  const order2 = r.json?.data?.order || r.json?.data;
  ctx.order2Id = order2?._id;
  check('order 2 total = 52100 (no coupon)', order2?.total === 52100, `total=${order2?.total}`);
  const pAfter2 = await Product.findById(ctx.productId);
  check('MongoDB variant stock 4 -> 3 after order 2', pAfter2.variants[0].options[0].stock === 3, `stock=${pAfter2.variants[0].options[0].stock}`);

  r = await api('POST', `/orders/${ctx.order2Id}/cancel`, { token, body: { reason: 'Customer journey E2E cancel' } });
  check('customer cancels order 2', r.status === 200, `status=${r.status} ${r.json?.message || ''}`);
  const dbOrder2 = await Order.findById(ctx.order2Id).lean();
  check('MongoDB order 2 status cancelled', dbOrder2.status === 'cancelled', `status=${dbOrder2.status}`);
  const dbSubs2 = await SubOrder.find({ parentOrder: order2._id }).lean();
  check('MongoDB sub-order 2 cancelled', dbSubs2.length === 1 && dbSubs2[0].status === 'cancelled');
  const pAfterCancel = await Product.findById(ctx.productId);
  check('MongoDB variant stock restored 3 -> 4', pAfterCancel.variants[0].options[0].stock === 4, `stock=${pAfterCancel.variants[0].options[0].stock}`);
  check('MongoDB product totalSold restored to 1', pAfterCancel.totalSold === 1, `totalSold=${pAfterCancel.totalSold}`);
  r = await api('POST', `/orders/${ctx.order2Id}/cancel`, { token, body: { reason: 'Duplicate cancel' } });
  check('second cancel rejected (400)', r.status === 400, `status=${r.status}`);

  // customer cannot access another user's order / admin routes
  r = await api('GET', '/orders/admin/all', { token });
  check('customer blocked from admin order list (403)', r.status === 403, `status=${r.status}`);
  r = await api('POST', '/payments/refund', { token, body: { paymentId: '000000000000000000000000', amount: 100 } });
  check('customer blocked from refund endpoint (403)', r.status === 403, `status=${r.status}`);
  r = await api('POST', '/payments/refund', { token: adminToken, body: { paymentId: '000000000000000000000000', amount: 100 } });
  check('refund with unknown payment returns 404', r.status === 404, `status=${r.status}`);

  // payment records for COD should not claim success
  const payments = await Payment.find({ orderId: { $in: [order1._id, order2._id] } }).lean();
  check('no fake successful payment records for COD orders', payments.every((p) => p.status !== 'success'), `count=${payments.length}`);
}

async function cleanup() {
  console.log('\n--- CLEANUP ---');
  const userId = ctx.userId;
  const orderIds = [ctx.order1Id, ctx.order2Id].filter(Boolean);
  const counts = {};

  counts.invoices = (await Invoice.deleteMany({ $or: [{ orderId: { $in: orderIds } }, { customerId: userId }] })).deletedCount;
  counts.suborders = (await SubOrder.deleteMany({ $or: [{ parentOrder: { $in: orderIds } }, { user: userId }] })).deletedCount;
  counts.orders = (await Order.deleteMany({ user: userId })).deletedCount;
  counts.carts = userId ? (await Cart.deleteMany({ user: userId })).deletedCount : 0;
  counts.addresses = userId ? (await Address.deleteMany({ user: userId })).deletedCount : 0;
  counts.refunds = (await Refund.deleteMany({ user: userId })).deletedCount;
  counts.payments = (await Payment.deleteMany({ user: userId })).deletedCount;
  counts.notifications = userId ? (await Notification.deleteMany({ user: userId })).deletedCount : 0;
  counts.auditLogs = userId ? (await AuditLog.deleteMany({ actorId: userId })).deletedCount : 0;
  counts.walletTx = userId ? (await WalletTransaction.deleteMany({ user: userId })).deletedCount : 0;
  counts.wallets = userId ? (await Wallet.deleteMany({ user: userId })).deletedCount : 0;
  counts.sessions = userId ? (await RefreshSession.deleteMany({ user: userId })).deletedCount : 0;
  counts.users = userId ? (await User.deleteMany({ _id: userId })).deletedCount : 0;
  counts.coupons = ctx.couponCode ? (await Coupon.deleteMany({ code: ctx.couponCode })).deletedCount : 0;
  counts.products = ctx.productId ? (await Product.deleteMany({ _id: ctx.productId })).deletedCount : 0;

  if (ctx.sellerBefore) {
    await Seller.findByIdAndUpdate(SELLER_ID, { $set: { totalOrders: ctx.sellerBefore.totalOrders } });
    if (ctx.sellerBefore.currentSubscriptionId && ctx.subBefore !== null && ctx.subBefore !== undefined) {
      await SellerSubscription.findByIdAndUpdate(ctx.sellerBefore.currentSubscriptionId, { $set: { usedOrders: ctx.subBefore } });
    }
  }

  for (const [k, v] of Object.entries(counts)) console.log(`deleted ${k}: ${v}`);

  const leftover = {
    users: await User.countDocuments({ email: ctx.email || '__none__' }),
    products: ctx.productId ? await Product.countDocuments({ _id: ctx.productId }) : 0,
    coupons: ctx.couponCode ? await Coupon.countDocuments({ code: ctx.couponCode }) : 0,
    orders: userId ? await Order.countDocuments({ user: userId }) : 0,
    subOrders: userId ? await SubOrder.countDocuments({ user: userId }) : 0,
    invoices: userId ? await Invoice.countDocuments({ customerId: userId }) : 0,
    addresses: userId ? await Address.countDocuments({ user: userId }) : 0,
    carts: userId ? await Cart.countDocuments({ user: userId }) : 0
  };
  const clean = Object.values(leftover).every((n) => n === 0);
  console.log(`${clean ? 'PASS' : 'FAIL'}  cleanup removed all test records`, JSON.stringify(leftover));
  return clean;
}

(async () => {
  await mongoose.connect(process.env.MONGO_URI || process.env.MONGODB_URI);
  let ok = false;
  try {
    await setupFixtures();
    await runJourney();
    ok = true;
  } catch (e) {
    console.error('\nJOURNEY ERROR:', e.message);
  } finally {
    try {
      const clean = await cleanup();
      console.log(`\nSUMMARY: ${results.filter((r) => r.pass).length}/${results.length} checks passed; cleanup ${clean ? 'OK' : 'INCOMPLETE'}`);
    } catch (e) {
      console.error('CLEANUP ERROR:', e.message);
    }
    await mongoose.disconnect();
    process.exit(ok ? 0 : 1);
  }
})();
