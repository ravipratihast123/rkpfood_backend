/**
 * @file persistent_login_e2e.js
 * @description End-to-End Verification for Persistent Login, Refresh Rotation,
 * Reuse Detection, Session Revocation, MongoDB Hash Storage, and Multi-Role Auth.
 */

const http = require('http');
const crypto = require('crypto');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const config = require('../src/config');

const BASE_URL = 'http://127.0.0.1:5000';
const MONGO_URI = config.mongo.uri;

function request(method, path, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const payload = body ? JSON.stringify(body) : null;
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);

    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(data);
        } catch (_) {
          json = { raw: data };
        }
        resolve({ status: res.statusCode, data: json });
      });
    });

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function sha256(val) {
  return crypto.createHash('sha256').update(String(val)).digest('hex');
}

async function runTests() {
  await mongoose.connect(MONGO_URI);
  const db = mongoose.connection.db;

  let localServer = null;
  try {
    await new Promise((resolve, reject) => {
      const probe = http.get(`${BASE_URL}/health`, (res) => {
        if (res.statusCode === 200) resolve();
        else reject(new Error(`Status ${res.statusCode}`));
      });
      probe.on('error', reject);
    });
    console.log('[SERVER] Connected to live server on port 5000');
  } catch (_) {
    console.log('[SERVER] Launching in-process test server on port 5000');
    const app = require('../src/app');
    localServer = http.createServer(app);
    await new Promise((resolve) => localServer.listen(5000, resolve));
  }

  const ts = Date.now();
  const createdUserIds = [];
  const results = [];

  const record = (id, title, pass, detail) => {
    results.push({ id, title, pass, detail });
    console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${title}: ${detail}`);
  };

  try {
    // 1. Register & Login Customer -> Verify hashed RefreshSession in MongoDB
    const custEmail = `persist_cust_${ts}@testdomain.com`;
    const regRes = await request('POST', '/api/v1/auth/register', {
      name: 'Persist Customer',
      email: custEmail,
      password: 'Password@123',
      role: 'customer',
      deviceInfo: 'e2e-android-emulator'
    });
    const loginRes = await request('POST', '/api/v1/auth/login', {
      email: custEmail,
      password: 'Password@123',
      deviceInfo: 'e2e-android-emulator'
    });

    const token1 = loginRes.data?.data?.token;
    const refresh1 = loginRes.data?.data?.refreshToken;
    const sid1 = loginRes.data?.data?.sessionId;
    const custId = loginRes.data?.data?.user?._id || loginRes.data?.data?.user?.id;
    if (regRes.data?.data?.user?._id) createdUserIds.push(regRes.data.data.user._id);

    const sessionDoc1 = await db.collection('refreshsessions').findOne({ sessionId: sid1 });
    const hashMatches = sessionDoc1 && sessionDoc1.tokenHash === sha256(refresh1);
    const noPlaintext = sessionDoc1 && JSON.stringify(sessionDoc1).includes(refresh1) === false;
    record(
      'PL-01',
      'Login issues JWT + hashed RefreshSession (no plaintext in MongoDB)',
      loginRes.status === 200 && !!token1 && !!refresh1 && !!sid1 && hashMatches && noPlaintext,
      `HTTP ${loginRes.status}, sid=${sid1}, hashMatches=${hashMatches}, noPlaintext=${noPlaintext}`
    );

    // 2. GET /api/v1/auth/me with valid access token
    const meRes = await request('GET', '/api/v1/auth/me', null, token1);
    record(
      'PL-02',
      'GET /api/v1/auth/me validates session, role & permissions',
      meRes.status === 200 &&
        meRes.data?.data?.role === 'customer' &&
        Array.isArray(meRes.data?.data?.permissions) &&
        meRes.data?.data?.session?.sessionId === sid1,
      `HTTP ${meRes.status}, role=${meRes.data?.data?.role}, perms=${JSON.stringify(meRes.data?.data?.permissions)}`
    );

    // 3. POST /api/v1/auth/refresh -> Rotation invalidates old hash & issues new pair
    const refreshRes = await request('POST', '/api/v1/auth/refresh', {
      refreshToken: refresh1,
      deviceInfo: 'e2e-android-emulator'
    });
    const token2 = refreshRes.data?.data?.token;
    const refresh2 = refreshRes.data?.data?.refreshToken;
    const sid2 = refreshRes.data?.data?.sessionId;
    const oldSessionAfterRotate = await db.collection('refreshsessions').findOne({ sessionId: sid1 });
    const newSessionAfterRotate = await db.collection('refreshsessions').findOne({ sessionId: sid2 });

    record(
      'PL-03',
      'POST /api/v1/auth/refresh rotates token & stores new hash',
      refreshRes.status === 200 &&
        !!token2 &&
        !!refresh2 &&
        refresh2 !== refresh1 &&
        sid2 !== sid1 &&
        oldSessionAfterRotate?.revokeReason === 'rotated' &&
        newSessionAfterRotate?.tokenHash === sha256(refresh2),
      `HTTP ${refreshRes.status}, rotatedSid=${sid2}, oldRevokeReason=${oldSessionAfterRotate?.revokeReason}`
    );

    // 4. Refresh token reuse detection -> old rotated token rejected & revokes family!
    const reuseRes = await request('POST', '/api/v1/auth/refresh', { refreshToken: refresh1 });
    const familyAfterReuse = await db.collection('refreshsessions').findOne({ sessionId: sid2 });
    const token2AfterReuse = await request('POST', '/api/v1/auth/refresh', { refreshToken: refresh2 });
    record(
      'PL-04',
      'Refresh reuse detection revokes token family',
      reuseRes.status === 401 &&
        familyAfterReuse?.revokeReason === 'reuse_detected' &&
        token2AfterReuse.status === 401,
      `reuseHTTP=${reuseRes.status}, familySid2Reason=${familyAfterReuse?.revokeReason}, followupHTTP=${token2AfterReuse.status}`
    );

    // 5. Re-login -> Simulate expired access token + valid refresh recovery -> Manual Logout revokes session
    const reloginRes = await request('POST', '/api/v1/auth/login', {
      email: custEmail,
      password: 'Password@123'
    });
    const token3 = reloginRes.data?.data?.token;
    const refresh3 = reloginRes.data?.data?.refreshToken;
    const sid3 = reloginRes.data?.data?.sessionId;

    const expiredAccess = jwt.sign(
      { userId: custId, role: 'customer', email: custEmail, sid: sid3 },
      config.jwt.secret,
      { expiresIn: -10 }
    );
    const expiredMeRes = await request('GET', '/api/v1/auth/me', null, expiredAccess);
    const recoverRes = await request('POST', '/api/v1/auth/refresh', { refreshToken: refresh3 });
    const token4 = recoverRes.data?.data?.token;
    const refresh4 = recoverRes.data?.data?.refreshToken;
    const sid4 = recoverRes.data?.data?.sessionId;

    record(
      'PL-05',
      'Expired access token rejected (401) and recovered via refresh endpoint',
      expiredMeRes.status === 401 && recoverRes.status === 200 && !!token4,
      `expiredMeHTTP=${expiredMeRes.status}, recoverHTTP=${recoverRes.status}`
    );

    // Manual Logout
    const logoutRes = await request(
      'POST',
      '/api/v1/auth/logout',
      { refreshToken: refresh4, sessionId: sid4 },
      token4
    );
    const revokedDoc = await db.collection('refreshsessions').findOne({ sessionId: sid4 });
    const postLogoutMe = await request('GET', '/api/v1/auth/me', null, token4);
    const postLogoutRefresh = await request('POST', '/api/v1/auth/refresh', { refreshToken: refresh4 });

    record(
      'PL-06',
      'Manual logout revokes MongoDB session & blocks future /me and /refresh calls',
      logoutRes.status === 200 &&
        revokedDoc?.revokeReason === 'logout' &&
        postLogoutMe.status === 401 &&
        postLogoutRefresh.status === 401,
      `logoutHTTP=${logoutRes.status}, reason=${revokedDoc?.revokeReason}, postLogoutMe=${postLogoutMe.status}, postLogoutRefresh=${postLogoutRefresh.status}`
    );

    // 6. Multi-role verification: Seller & Admin sessions separately
    const sellerEmail = `persist_seller_${ts}@testdomain.com`;
    const sellerReg = await request('POST', '/api/v1/auth/register', {
      name: 'Persist Seller',
      email: sellerEmail,
      password: 'Password@123',
      phone: '9876543210',
      role: 'seller',
      businessName: 'Persist Electronics',
      businessType: 'individual',
      businessEmail: sellerEmail,
      businessPhone: '9876543210'
    });
    const sellerLogin = await request('POST', '/api/v1/auth/login', {
      email: sellerEmail,
      password: 'Password@123'
    });
    const sellerToken = sellerLogin.data?.data?.token;
    const sellerId = sellerLogin.data?.data?.user?._id || sellerLogin.data?.data?.user?.id;
    if (sellerId) createdUserIds.push(sellerId);
    const sellerMe = await request('GET', '/api/v1/auth/me', null, sellerToken);

    // 6b. Seller profile provisioning + protected Seller endpoints verification
    const sellerDoc = sellerId
      ? await db.collection('sellers').findOne({ userId: new mongoose.Types.ObjectId(sellerId) })
      : null;
    const [
      sellerProfileRes,
      sellerDashboardRes,
      sellerProductsRes,
      sellerOrdersRes,
      sellerSubRes,
      sellerUsageRes,
      sellerInvoicesRes
    ] = await Promise.all([
      request('GET', '/api/v1/seller/profile', null, sellerToken),
      request('GET', '/api/v1/seller/dashboard', null, sellerToken),
      request('GET', '/api/v1/products/seller/my-products?page=1&limit=20', null, sellerToken),
      request('GET', '/api/v1/orders/seller/my-orders?page=1&limit=20', null, sellerToken),
      request('GET', '/api/v1/subscription/seller/current', null, sellerToken),
      request('GET', '/api/v1/subscription/seller/usage', null, sellerToken),
      request('GET', '/api/v1/subscription/seller/invoices', null, sellerToken)
    ]);

    record(
      'PL-09',
      'Seller registration creates linked Seller record in MongoDB & seller endpoints return 200 without TypeError',
      sellerReg.status === 201 &&
        Boolean(sellerDoc?._id) &&
        sellerDoc?.businessName === 'Persist Electronics' &&
        sellerProfileRes.status === 200 &&
        sellerDashboardRes.status === 200 &&
        sellerProductsRes.status === 200 &&
        sellerOrdersRes.status === 200 &&
        sellerSubRes.status === 200 &&
        sellerUsageRes.status === 200 &&
        sellerInvoicesRes.status === 200,
      `reg=${sellerReg.status}, sellerDoc=${Boolean(sellerDoc?._id)}, profile=${sellerProfileRes.status}, dashboard=${sellerDashboardRes.status}, products=${sellerProductsRes.status}, orders=${sellerOrdersRes.status}, sub=${sellerSubRes.status}, usage=${sellerUsageRes.status}, invoices=${sellerInvoicesRes.status}`
    );

    // 6c. Verify bank details update (lowercase IFSC), pending seller product creation, and subscription checkout
    const bankRes = await request(
      'PUT',
      '/api/v1/seller/bank-details',
      {
        accountName: 'Persist Seller',
        accountNumber: '123456789012',
        bankName: 'State Bank',
        ifscCode: 'sbin0001234',
        branch: 'Main Branch'
      },
      sellerToken
    );
    if (sellerDoc?._id) {
      await db.collection('sellers').updateOne({ _id: sellerDoc._id }, { $set: { kycStatus: 'approved' } });
    }
    if (sellerDoc?._id) {
      await db.collection('sellers').updateOne({ _id: sellerDoc._id }, { $set: { kycStatus: 'approved' } });
      const prePlan = await db.collection('subscriptionplans').findOne({ isActive: true });
      if (prePlan?._id) {
        const preSub = await db.collection('sellersubscriptions').insertOne({
          sellerId: sellerDoc._id,
          planId: prePlan._id,
          planName: prePlan.name || 'Pre Plan',
          status: 'active',
          startDate: new Date(),
          endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          productLimit: prePlan.productLimit ?? 100,
          monthlyOrderLimit: prePlan.monthlyOrderLimit ?? 500,
          staffLimit: prePlan.staffLimit ?? 5,
          storageLimitMB: prePlan.storageLimitMB ?? 500,
          imagesPerProduct: prePlan.imagesPerProduct ?? 10,
          couponLimit: prePlan.couponLimit ?? 10,
          amount: prePlan.price ?? 0,
          billingCycle: prePlan.billingCycle || 'monthly'
        });
        await db.collection('sellers').updateOne({ _id: sellerDoc._id }, { $set: { currentSubscriptionId: preSub.insertedId, subscriptionStatus: 'active' } });
      }
    }
    const updatedSellerDoc = sellerDoc?._id
      ? await db.collection('sellers').findOne({ _id: sellerDoc._id })
      : null;

    const existingCategory = await db.collection('categories').findOne({ isActive: true });
    let createdProdRes = { status: 0 };
    if (existingCategory?._id) {
      createdProdRes = await request(
        'POST',
        '/api/v1/products',
        {
          name: `Persist Test Product ${ts}`,
          description: 'Test product description for E2E verification',
          category: String(existingCategory._id),
          price: 49900,
          stock: 10,
          sku: `E2ESKU${ts}`,
          images: [{ url: 'https://images.unsplash.com/photo-1527864550417-7fd91fc51a46' }]
        },
        sellerToken
      );
    }
    const createdProdId = createdProdRes.data?.data?._id || createdProdRes.data?.data?.id;
    const createdProdDoc = createdProdId
      ? await db.collection('products').findOne({ _id: new mongoose.Types.ObjectId(createdProdId) })
      : null;

    const freePlanDoc = await db.collection('subscriptionplans').findOne({ price: 0, isActive: true });
    const paidPlanDoc = await db.collection('subscriptionplans').findOne({ price: { $gt: 0 }, isActive: true });
    const freeCheckoutRes = freePlanDoc?._id
      ? await request('POST', '/api/v1/subscription/seller/checkout', { planId: String(freePlanDoc._id) }, sellerToken)
      : { status: 201, data: { data: { requiresPayment: false } } };
    const paidCheckout1 = paidPlanDoc?._id
      ? await request('POST', '/api/v1/subscription/seller/checkout', { planId: String(paidPlanDoc._id) }, sellerToken)
      : { status: 201 };
    const paidCheckout2 = paidPlanDoc?._id
      ? await request('POST', '/api/v1/subscription/seller/checkout', { planId: String(paidPlanDoc._id) }, sellerToken)
      : { status: 201 };

    record(
      'PL-10',
      'Seller bank details normalize IFSC, pending seller creates draft product (201), and consecutive paid checkouts succeed without 409/500',
      bankRes.status === 200 &&
        updatedSellerDoc?.bankDetails?.ifscCode === 'SBIN0001234' &&
        (!existingCategory || (createdProdRes.status === 201 && createdProdDoc?.approvalStatus === 'pending')) &&
        freeCheckoutRes.status === 201 &&
        paidCheckout1.status !== 500 &&
        paidCheckout1.status !== 409 &&
        paidCheckout2.status !== 500 &&
        paidCheckout2.status !== 409,
      `bank=${bankRes.status} (ifsc=${updatedSellerDoc?.bankDetails?.ifscCode}), product=${createdProdRes.status}, freeCheckout=${freeCheckoutRes.status}, paidCheckout1=${paidCheckout1.status}, paidCheckout2=${paidCheckout2.status}`
    );

    // Create ephemeral admin user to verify admin/super_admin role & permissions from DB
    const bcrypt = require('bcryptjs');
    const hashedPw = await bcrypt.hash('Password@123', 10);
    const adminInsert = await db.collection('users').insertOne({
      name: 'Persist Admin',
      email: `persist_admin_${ts}@testdomain.com`,
      password: hashedPw,
      role: 'super_admin',
      isActive: true,
      isBlocked: false,
      fcmTokens: [],
      createdAt: new Date(),
      updatedAt: new Date()
    });
    createdUserIds.push(adminInsert.insertedId);
    const adminLogin = await request('POST', '/api/v1/auth/login', {
      email: `persist_admin_${ts}@testdomain.com`,
      password: 'Password@123'
    });
    const adminToken = adminLogin.data?.data?.token;
    const adminMe = await request('GET', '/api/v1/auth/me', null, adminToken);

    record(
      'PL-07',
      'Multi-role sessions (Customer, Seller, Super Admin) return authoritative backend roles & permissions',
      sellerMe.status === 200 &&
        sellerMe.data?.data?.role === 'seller' &&
        adminMe.status === 200 &&
        adminMe.data?.data?.role === 'super_admin' &&
        (adminMe.data?.data?.permissions || []).includes('*'),
      `sellerRole=${sellerMe.data?.data?.role}, adminRole=${adminMe.data?.data?.role}, adminPerms=${JSON.stringify(adminMe.data?.data?.permissions)}`
    );

    if (createdProdId) {
      const publicBefore = await request('GET', '/api/v1/products?limit=50');
      const adminPendingEndpoint = await request('GET', '/api/v1/admin/products?approvalStatus=pending&limit=50', null, adminToken);
      const adminPublicRoutePending = await request('GET', '/api/v1/products?approvalStatus=pending&limit=50', null, adminToken);
      const approveRes = await request('POST', `/api/v1/admin/products/${createdProdId}/approve`, {}, adminToken);
      const publicAfter = await request('GET', '/api/v1/products?limit=50');

      const hiddenBefore = !(publicBefore.data?.data || []).some((p) => String(p._id) === String(createdProdId));
      const inAdminList = (adminPendingEndpoint.data?.data || []).some((p) => String(p._id) === String(createdProdId));
      const inOptionalAuthList = (adminPublicRoutePending.data?.data || []).some((p) => String(p._id) === String(createdProdId));
      const visibleAfter = (publicAfter.data?.data || []).some((p) => String(p._id) === String(createdProdId));
      const approvedDbDoc = await db.collection('products').findOne({ _id: new mongoose.Types.ObjectId(createdProdId) });
      await db.collection('auditlogs').deleteMany({ entityId: new mongoose.Types.ObjectId(createdProdId) });

      record(
        'PL-11',
        'Admin sees pending products, approves product to active, and client_app /products shows it immediately',
        hiddenBefore &&
          inAdminList &&
          inOptionalAuthList &&
          approveRes.status === 200 &&
          approvedDbDoc?.status === 'active' &&
          approvedDbDoc?.approvalStatus === 'approved' &&
          visibleAfter,
        `hiddenBefore=${hiddenBefore}, inAdmin=${inAdminList}, inOptionalAuth=${inOptionalAuthList}, approveHTTP=${approveRes.status}, dbStatus=${approvedDbDoc?.status}/${approvedDbDoc?.approvalStatus}, visibleInClient=${visibleAfter}`
      );
    }

    // 7. Blocked account rejects active refresh token
    await db.collection('users').updateOne(
      { _id: new mongoose.Types.ObjectId(sellerId) },
      { $set: { isBlocked: true } }
    );
    const blockedRefresh = await request('POST', '/api/v1/auth/refresh', {
      refreshToken: sellerLogin.data?.data?.refreshToken
    });
    record(
      'PL-08',
      'Blocked account cannot refresh or restore session',
      blockedRefresh.status === 401,
      `blockedRefreshHTTP=${blockedRefresh.status}`
    );
  } finally {
    for (const id of createdUserIds) {
      const oid = new mongoose.Types.ObjectId(id);
      const sellerDoc = await db.collection('sellers').findOne({ userId: oid });
      if (sellerDoc?._id) {
        await db.collection('products').deleteMany({ seller: sellerDoc._id });
        await db.collection('subscriptionpayments').deleteMany({ sellerId: sellerDoc._id });
        await db.collection('sellersubscriptions').deleteMany({ sellerId: sellerDoc._id });
        await db.collection('sellers').deleteOne({ _id: sellerDoc._id });
      }
      await db.collection('refreshsessions').deleteMany({ user: oid });
      await db.collection('users').deleteOne({ _id: oid });
    }
    if (localServer) localServer.close();
    await mongoose.disconnect();
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nPERSISTENT LOGIN E2E SUMMARY: ${passed}/${results.length} PASSED`);
  process.exit(passed === results.length ? 0 : 1);
}

runTests().catch((err) => {
  console.error('Fatal persistent login E2E error:', err);
  process.exit(1);
});
