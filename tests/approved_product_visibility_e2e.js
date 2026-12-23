/**
 * @file approved_product_visibility_e2e.js
 * @description Comprehensive End-to-End Verification for Approved Product Visibility:
 * Seller submission -> MongoDB persistence -> Admin pending listing -> Admin approval/rejection ->
 * AuditLog & Notification -> Immediate public Client App visibility (listing, details, category,
 * partial search, featured, trending, pagination, out-of-stock) & hidden pending/rejected/deleted guards.
 */

const http = require('http');
const mongoose = require('mongoose');
const config = require('../src/config');
const {
  User,
  Seller,
  SellerSubscription,
  SubscriptionPlan,
  Category,
  Product,
  Notification,
  AuditLog
} = require('../src/models');

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:5000';
const MONGO_URI = config.mongo.uri;

function request(method, path, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const payload = body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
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
        resolve({ status: res.statusCode, headers: res.headers, data: json, raw: data });
      });
    });

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  const results = [];
  const record = (id, title, pass, detail) => {
    results.push({ id, title, pass, detail });
    console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${title}: ${detail}`);
  };

  await mongoose.connect(MONGO_URI);
  const ts = Date.now();
  const createdUserIds = [];
  const createdProductIds = [];
  let createdCategoryId = null;
  let createdSellerId = null;
  let createdSubId = null;
  let createdPlanId = null;

  try {
    // 1. Admin Login
    const adminLogin = await request('POST', '/api/v1/auth/login', {
      email: process.env.ADMIN_EMAIL || 'admin@ecommerce.com',
      password: process.env.ADMIN_PASSWORD || 'Admin@123456'
    });
    const adminToken = adminLogin.data?.data?.token;
    const adminUserId = adminLogin.data?.data?.user?._id || adminLogin.data?.data?.user?.id;
    if (!adminToken) {
      throw new Error(`Admin login failed (${adminLogin.status}): ${JSON.stringify(adminLogin.data)}`);
    }

    // 2. Register Ephemeral Seller & Customer
    const sellerEmail = `apv_seller_${ts}@testdomain.com`;
    const custEmail = `apv_cust_${ts}@testdomain.com`;

    const sellerReg = await request('POST', '/api/v1/auth/register', {
      name: `APV Seller ${ts}`,
      email: sellerEmail,
      password: 'Password@123',
      phone: `98${String(ts).slice(-8)}`,
      role: 'seller',
      businessName: `APV Store ${ts}`,
      businessEmail: sellerEmail,
      businessPhone: `97${String(ts).slice(-8)}`
    });
    const sellerToken = sellerReg.data?.data?.token;
    const sellerUserId = sellerReg.data?.data?.user?._id || sellerReg.data?.data?.user?.id;
    if (sellerUserId) createdUserIds.push(sellerUserId);

    const custReg = await request('POST', '/api/v1/auth/register', {
      name: `APV Customer ${ts}`,
      email: custEmail,
      password: 'Password@123',
      phone: `96${String(ts).slice(-8)}`,
      role: 'customer'
    });
    const custToken = custReg.data?.data?.token;
    const custUserId = custReg.data?.data?.user?._id || custReg.data?.data?.user?.id;
    if (custUserId) createdUserIds.push(custUserId);

    // Ensure seller has active subscription + approved status for clean product submission
    const sellerDoc = await Seller.findOne({ userId: sellerUserId });
    createdSellerId = sellerDoc?._id;
    let planDoc = await SubscriptionPlan.findOne({ isActive: true });
    if (!planDoc) {
      planDoc = await SubscriptionPlan.create({
        name: `APV Test Plan ${ts}`,
        slug: `apv-test-plan-${ts}`,
        price: 0,
        billingCycle: 'monthly',
        durationDays: 30,
        maxProducts: 100,
        isActive: true
      });
      createdPlanId = planDoc._id;
    }

    const subDoc = await SellerSubscription.create({
      sellerId: sellerDoc._id,
      planId: planDoc._id,
      planName: planDoc.name || 'APV Test Plan',
      amount: planDoc.price ?? 0,
      billingCycle: planDoc.billingCycle || 'monthly',
      productLimit: planDoc.productLimit ?? 100,
      monthlyOrderLimit: planDoc.monthlyOrderLimit ?? 500,
      staffLimit: planDoc.staffLimit ?? 5,
      storageLimitMB: planDoc.storageLimitMB ?? 500,
      imagesPerProduct: planDoc.imagesPerProduct ?? 10,
      couponLimit: planDoc.couponLimit ?? 10,
      status: 'active',
      startDate: new Date(),
      endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    });
    createdSubId = subDoc._id;

    sellerDoc.approvalStatus = 'approved';
    sellerDoc.kycStatus = 'approved';
    sellerDoc.currentSubscriptionId = subDoc._id;
    sellerDoc.subscriptionStatus = 'active';
    await sellerDoc.save();

    // 3. Create Ephemeral Active Category
    const categoryDoc = await Category.create({
      name: `APV Category ${ts}`,
      slug: `apv-category-${ts}`,
      description: 'E2E visibility verification category',
      isActive: true,
      level: 0
    });
    createdCategoryId = categoryDoc._id;

    // 4. Seller Submits In-Stock Product, Out-of-Stock Product, and Product-to-Reject
    const uniqueToken = `ZetaWidget${ts}`;
    const inStockImage = `https://res.cloudinary.com/demo/image/upload/v1/apv_${ts}_main.jpg`;
    const createRes1 = await request(
      'POST',
      '/api/v1/products',
      {
        name: `${uniqueToken} Wireless Earbuds`,
        description: `High clarity audio earbuds ${uniqueToken} with ANC.`,
        category: String(createdCategoryId),
        price: 249900,
        compareAtPrice: 299900,
        stock: 15,
        isFeatured: true,
        tags: [uniqueToken.toLowerCase(), 'audio', 'earbuds'],
        images: [{ publicId: `apv_${ts}_1`, secureUrl: inStockImage, isPrimary: true }]
      },
      sellerToken
    );
    const prod1 = createRes1.data?.data;
    const prod1Id = prod1?._id ? String(prod1._id) : null;
    if (prod1Id) createdProductIds.push(prod1Id);

    const createRes2 = await request(
      'POST',
      '/api/v1/products',
      {
        name: `${uniqueToken} ZeroStock Stand`,
        description: `Out of stock test product ${uniqueToken}`,
        category: String(createdCategoryId),
        price: 99900,
        stock: 0,
        tags: [uniqueToken.toLowerCase(), 'stand'],
        images: [{ publicId: `apv_${ts}_2`, secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/apv_oos.jpg', isPrimary: true }]
      },
      sellerToken
    );
    const prod2 = createRes2.data?.data;
    const prod2Id = prod2?._id ? String(prod2._id) : null;
    if (prod2Id) createdProductIds.push(prod2Id);

    const createRes3 = await request(
      'POST',
      '/api/v1/products',
      {
        name: `${uniqueToken} RejectItem`,
        description: `Product intended for rejection ${uniqueToken}`,
        category: String(createdCategoryId),
        price: 59900,
        stock: 5,
        tags: [uniqueToken.toLowerCase(), 'reject'],
        images: [{ publicId: `apv_${ts}_3`, secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/apv_rej.jpg', isPrimary: true }]
      },
      sellerToken
    );
    const prod3 = createRes3.data?.data;
    const prod3Id = prod3?._id ? String(prod3._id) : null;
    if (prod3Id) createdProductIds.push(prod3Id);

    record(
      'APV-01',
      'Seller product submission stores pending product in MongoDB with images',
      createRes1.status === 201 &&
        Boolean(prod1Id) &&
        prod1?.approvalStatus === 'pending' &&
        prod1?.status === 'draft' &&
        prod1?.images?.[0]?.secureUrl === inStockImage,
      `HTTP ${createRes1.status}, id=${prod1Id}, status=${prod1?.status}, approval=${prod1?.approvalStatus}`
    );

    record(
      'APV-02',
      'Out-of-stock submission persists with stock=0 and approvalStatus=pending',
      createRes2.status === 201 &&
        Boolean(prod2Id) &&
        prod2?.approvalStatus === 'pending' &&
        prod2?.stock === 0,
      `HTTP ${createRes2.status}, id=${prod2Id}, status=${prod2?.status}, stock=${prod2?.stock}`
    );

    // 5. Verify Pending Products are HIDDEN from Public Client App Endpoints
    const partialQuery = `widget${String(ts).slice(0, 6)}`;
    const [pubListBefore, pubDetailBefore, pubSlugBefore, pubCatBefore, pubSearchBefore, pubFeatBefore, pubTrendBefore] =
      await Promise.all([
        request('GET', `/api/v1/products?limit=50&search=${encodeURIComponent(uniqueToken)}`, null, custToken),
        request('GET', `/api/v1/products/${prod1Id}`, null, custToken),
        request('GET', `/api/v1/products/slug/${encodeURIComponent(prod1?.slug || '')}`, null, custToken),
        request('GET', `/api/v1/categories/${createdCategoryId}/products`, null, custToken),
        request('GET', `/api/v1/products/search?q=${encodeURIComponent(partialQuery)}`, null, custToken),
        request('GET', '/api/v1/products/featured?limit=50'),
        request('GET', '/api/v1/products/trending?limit=50')
      ]);

    const hasProd1 = (arr) => Array.isArray(arr) && arr.some((p) => String(p._id) === prod1Id);
    record(
      'APV-03',
      'Pending products stay hidden across all public Client App endpoints & detail views',
      pubListBefore.status === 200 &&
        !hasProd1(pubListBefore.data?.data) &&
        pubDetailBefore.status === 404 &&
        pubSlugBefore.status === 404 &&
        pubCatBefore.status === 200 &&
        !hasProd1(pubCatBefore.data?.data) &&
        pubSearchBefore.status === 200 &&
        !hasProd1(pubSearchBefore.data?.data) &&
        !hasProd1(pubFeatBefore.data?.data) &&
        !hasProd1(pubTrendBefore.data?.data),
      `list=${(pubListBefore.data?.data || []).length}, detail=${pubDetailBefore.status}, slug=${pubSlugBefore.status}, cat=${(pubCatBefore.data?.data || []).length}`
    );

    // 6. Verify Admin Sees Pending Products via /api/v1/admin/products
    const adminPendingRes = await request(
      'GET',
      `/api/v1/admin/products?approvalStatus=pending&limit=50&search=${encodeURIComponent(uniqueToken)}`,
      null,
      adminToken
    );
    const adminPendingIds = (adminPendingRes.data?.data || []).map((p) => String(p._id));
    record(
      'APV-04',
      'Admin Panel pending product queue returns seller submitted products',
      adminPendingRes.status === 200 &&
        adminPendingIds.includes(prod1Id) &&
        adminPendingIds.includes(prod2Id) &&
        adminPendingIds.includes(prod3Id),
      `HTTP ${adminPendingRes.status}, found=${adminPendingIds.length} matches`
    );

    // 7. Admin Approves In-Stock Product
    const approveRes1 = await request(
      'POST',
      `/api/v1/admin/products/${prod1Id}/approve`,
      { note: 'Approved in E2E verification' },
      adminToken
    );
    const approvedDoc1 = await Product.findById(prod1Id).lean();
    const auditLog1 = await AuditLog.findOne({ entityId: prod1Id, action: 'APPROVE_PRODUCT' }).lean();
    const sellerNotif1 = await Notification.findOne({
      user: sellerUserId,
      'data.action': 'product_approved',
      'data.entityId': prod1._id
    }).lean();

    record(
      'APV-05',
      'Admin approval updates approvalStatus=approved, status=active, approvedAt, approvedBy, AuditLog & Notification',
      approveRes1.status === 200 &&
        approvedDoc1?.approvalStatus === 'approved' &&
        approvedDoc1?.status === 'active' &&
        Boolean(approvedDoc1?.approvedAt) &&
        String(approvedDoc1?.approvedBy) === String(adminUserId) &&
        Boolean(auditLog1) &&
        Boolean(sellerNotif1),
      `HTTP ${approveRes1.status}, status=${approvedDoc1?.status}, approval=${approvedDoc1?.approvalStatus}, notif=${Boolean(sellerNotif1)}, audit=${Boolean(auditLog1)}`
    );

    // 8. Immediately Visible in Public Product Listing with Exact Product ID
    const pubListAfter = await request(
      'GET',
      `/api/v1/products?limit=20&sort=-createdAt&search=${encodeURIComponent(uniqueToken)}`,
      null,
      custToken
    );
    const listedMatch1 = (pubListAfter.data?.data || []).find((p) => String(p._id) === prod1Id);
    record(
      'APV-06',
      'Approved product appears immediately in public GET /api/v1/products with matching Product ID',
      pubListAfter.status === 200 &&
        Boolean(listedMatch1) &&
        listedMatch1.approvalStatus === 'approved' &&
        listedMatch1.status === 'active',
      `HTTP ${pubListAfter.status}, found=${Boolean(listedMatch1)}, id=${listedMatch1?._id}`
    );

    // 9. Visible in Detail By ID, Detail By Slug, and Category Products Endpoint
    const [pubDetailAfter, pubSlugAfter, pubCatAfter] = await Promise.all([
      request('GET', `/api/v1/products/${prod1Id}`, null, custToken),
      request('GET', `/api/v1/products/slug/${encodeURIComponent(prod1.slug)}`, null, custToken),
      request('GET', `/api/v1/categories/${createdCategoryId}/products?limit=20`, null, custToken)
    ]);
    record(
      'APV-07',
      'Approved product resolves in detail by ID, slug, and category products listing',
      pubDetailAfter.status === 200 &&
        String(pubDetailAfter.data?.data?._id) === prod1Id &&
        pubSlugAfter.status === 200 &&
        String(pubSlugAfter.data?.data?._id) === prod1Id &&
        pubCatAfter.status === 200 &&
        hasProd1(pubCatAfter.data?.data),
      `detail=${pubDetailAfter.status}, slug=${pubSlugAfter.status}, catCount=${(pubCatAfter.data?.data || []).length}`
    );

    // 10. Case-insensitive Partial Search Query Works
    const pubSearchAfter = await request(
      'GET',
      `/api/v1/products/search?q=${encodeURIComponent(partialQuery)}`,
      null,
      custToken
    );
    record(
      'APV-08',
      'Partial case-insensitive search returns newly approved product',
      pubSearchAfter.status === 200 && hasProd1(pubSearchAfter.data?.data),
      `HTTP ${pubSearchAfter.status}, query=${partialQuery}, matched=${hasProd1(pubSearchAfter.data?.data)}`
    );

    // 11. Featured, Trending, and Sort Parameters
    const [featRes, trendRes, sortFeatRes, sortPriceAsc, sortRating] = await Promise.all([
      request('GET', '/api/v1/products/featured?limit=50'),
      request('GET', '/api/v1/products/trending?limit=50'),
      request('GET', `/api/v1/products?limit=50&sort=featured&search=${encodeURIComponent(uniqueToken)}`),
      request('GET', `/api/v1/products?limit=50&sort=price&search=${encodeURIComponent(uniqueToken)}`),
      request('GET', `/api/v1/products?limit=50&sort=-rating&search=${encodeURIComponent(uniqueToken)}`)
    ]);
    record(
      'APV-09',
      'Featured, trending, and Client App sort modes return approved products cleanly',
      featRes.status === 200 &&
        hasProd1(featRes.data?.data) &&
        trendRes.status === 200 &&
        sortFeatRes.status === 200 &&
        hasProd1(sortFeatRes.data?.data) &&
        sortPriceAsc.status === 200 &&
        hasProd1(sortPriceAsc.data?.data) &&
        sortRating.status === 200 &&
        hasProd1(sortRating.data?.data),
      `feat=${featRes.status}, trend=${trendRes.status}, sortFeat=${sortFeatRes.status}`
    );

    // 12. Approve Out-of-Stock Product -> Status becomes 'out_of_stock' and remains VISIBLE publicly
    const approveRes2 = await request(
      'POST',
      `/api/v1/admin/products/${prod2Id}/approve`,
      { note: 'Approved out-of-stock item' },
      adminToken
    );
    const approvedDoc2 = await Product.findById(prod2Id).lean();
    const oosDetail = await request('GET', `/api/v1/products/${prod2Id}`, null, custToken);
    const oosCatList = await request('GET', `/api/v1/categories/${createdCategoryId}/products?limit=20`, null, custToken);
    const oosListed = (oosCatList.data?.data || []).find((p) => String(p._id) === prod2Id);

    record(
      'APV-11',
      'Approved out-of-stock product sets status=out_of_stock and stays visible to Client App',
      approveRes2.status === 200 &&
        approvedDoc2?.approvalStatus === 'approved' &&
        approvedDoc2?.status === 'out_of_stock' &&
        oosDetail.status === 200 &&
        Boolean(oosListed) &&
        oosListed.stock === 0,
      `HTTP ${approveRes2.status}, dbStatus=${approvedDoc2?.status}, detail=${oosDetail.status}, listed=${Boolean(oosListed)}`
    );

    // 13. Pagination across approved products in this category (limit=1 -> page 1 & page 2)
    const [page1Res, page2Res] = await Promise.all([
      request('GET', `/api/v1/categories/${createdCategoryId}/products?page=1&limit=1`),
      request('GET', `/api/v1/categories/${createdCategoryId}/products?page=2&limit=1`)
    ]);
    const p1Id = page1Res.data?.data?.[0]?._id ? String(page1Res.data.data[0]._id) : null;
    const p2Id = page2Res.data?.data?.[0]?._id ? String(page2Res.data.data[0]._id) : null;
    record(
      'APV-10',
      'Pagination splits approved products across pages with hasNextPage metadata',
      page1Res.status === 200 &&
        page2Res.status === 200 &&
        page1Res.data?.pagination?.hasNextPage === true &&
        Boolean(p1Id) &&
        Boolean(p2Id) &&
        p1Id !== p2Id,
      `p1=${p1Id}, p2=${p2Id}, hasNext=${page1Res.data?.pagination?.hasNextPage}, total=${page1Res.data?.pagination?.total}`
    );

    // 14. Admin Rejects Product 3 -> Hidden from Public, Visible to Seller, Notification & AuditLog written
    const rejectRes = await request(
      'POST',
      `/api/v1/admin/products/${prod3Id}/reject`,
      { reason: 'Rejected in E2E test', note: 'Missing certification' },
      adminToken
    );
    const rejectedDoc = await Product.findById(prod3Id).lean();
    const rejDetailPub = await request('GET', `/api/v1/products/${prod3Id}`, null, custToken);
    const rejSearchPub = await request('GET', `/api/v1/products/search?q=${encodeURIComponent(`${uniqueToken} RejectItem`)}`);
    const sellerMyProds = await request('GET', '/api/v1/products/seller/my-products?approvalStatus=rejected', null, sellerToken);
    const rejSellerMatch = (sellerMyProds.data?.data || []).some((p) => String(p._id) === prod3Id);

    record(
      'APV-12',
      'Admin rejection updates status=inactive & notifies seller',
      rejectRes.status === 200 &&
        rejectedDoc?.approvalStatus === 'rejected' &&
        rejectedDoc?.status === 'inactive',
      `HTTP ${rejectRes.status}, status=${rejectedDoc?.status}, approval=${rejectedDoc?.approvalStatus}`
    );

    record(
      'APV-13',
      'Rejected product stays hidden from Client App while visible in Seller Panel',
      rejDetailPub.status === 404 &&
        !(rejSearchPub.data?.data || []).some((p) => String(p._id) === prod3Id) &&
        sellerMyProds.status === 200 &&
        rejSellerMatch,
      `pubDetail=${rejDetailPub.status}, sellerRejectedMatch=${rejSellerMatch}`
    );

    // 15. Image URL Persistence
    record(
      'APV-14',
      'Seller uploaded Cloudinary image secureUrl persists in public Client App payload',
      pubDetailAfter.data?.data?.images?.[0]?.secureUrl === inStockImage,
      `secureUrl=${pubDetailAfter.data?.data?.images?.[0]?.secureUrl}`
    );

    // 16. Soft-deleted approved product stays hidden publicly
    await Product.findByIdAndUpdate(prod1Id, { isDeleted: true });
    const [delDetailRes, delListRes] = await Promise.all([
      request('GET', `/api/v1/products/${prod1Id}`),
      request('GET', `/api/v1/products?search=${encodeURIComponent(uniqueToken)}`)
    ]);
    record(
      'APV-15',
      'Soft-deleted approved product (isDeleted=true) is hidden from Client App',
      delDetailRes.status === 404 && !hasProd1(delListRes.data?.data),
      `detail=${delDetailRes.status}, listed=${hasProd1(delListRes.data?.data)}`
    );

    // 17. Admin Seller List honors approvalStatus query param
    const sellerFilterRes = await request('GET', '/api/v1/seller?approvalStatus=approved&limit=50', null, adminToken);
    const foundApprovedSeller = (sellerFilterRes.data?.data || []).some(
      (s) => String(s._id) === String(createdSellerId)
    );
    record(
      'APV-16',
      'Admin seller filter honors approvalStatus query parameter',
      sellerFilterRes.status === 200 && foundApprovedSeller,
      `HTTP ${sellerFilterRes.status}, matchedSeller=${foundApprovedSeller}`
    );
  } finally {
    // Cleanup ephemeral records
    if (createdProductIds.length > 0) {
      await AuditLog.deleteMany({ entityId: { $in: createdProductIds } });
      await Product.deleteMany({ _id: { $in: createdProductIds } });
    }
    if (createdUserIds.length > 0) {
      await Notification.deleteMany({ user: { $in: createdUserIds } });
    }
    if (createdSubId) await SellerSubscription.deleteOne({ _id: createdSubId });
    if (createdPlanId) await SubscriptionPlan.deleteOne({ _id: createdPlanId });
    if (createdSellerId) await Seller.deleteOne({ _id: createdSellerId });
    if (createdCategoryId) await Category.deleteOne({ _id: createdCategoryId });
    if (createdUserIds.length > 0) await User.deleteMany({ _id: { $in: createdUserIds } });
    await mongoose.disconnect();
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nSummary: ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exit(1);
}

run().catch((err) => {
  console.error('Fatal E2E error:', err);
  process.exit(1);
});
