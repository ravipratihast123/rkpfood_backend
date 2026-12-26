/**
 * @file dynamic_category_attributes_e2e.js
 * @description End-to-End verification for Admin-Controlled Dynamic Category Attributes:
 * Admin creates category + subcategory + 15 attributes of all 13 types -> public/seller fetch ->
 * required validation -> invalid/unauthorized rejects -> seller product create with snapshot in MongoDB ->
 * edit preserves/updates snapshots -> admin approval -> public specifications -> dynamic category filters ->
 * deactivate/rename/delete attribute keeps old snapshots -> reorder.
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
  Subcategory,
  CategoryAttribute,
  Product,
  Notification,
  AuditLog,
  PriceHistory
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
  const createdSellerIds = [];
  const createdProductIds = [];
  let createdCategoryId = null;
  let createdSubcategoryId = null;
  let createdPlanId = null;
  let createdSubscriptionId = null;

  try {
    // ------------------------------------------------------------------
    // Setup: admin, sellers
    // ------------------------------------------------------------------
    const adminLogin = await request('POST', '/api/v1/auth/login', {
      email: process.env.ADMIN_EMAIL || 'admin@ecommerce.com',
      password: process.env.ADMIN_PASSWORD || 'Admin@123456'
    });
    const adminToken = adminLogin.data?.data?.token;
    if (!adminToken) {
      throw new Error(`Admin login failed (${adminLogin.status}): ${JSON.stringify(adminLogin.data)}`);
    }

    const prepareSeller = async (label) => {
      const email = `dca_${label}_${ts}@testdomain.com`;
      const reg = await request('POST', '/api/v1/auth/register', {
        name: `DCA Seller ${label} ${ts}`,
        email,
        password: 'Password@123',
        phone: `${label === 'seller1' ? '95' : '94'}${String(ts).slice(-8)}`,
        role: 'seller',
        businessName: `DCA Store ${label} ${ts}`,
        businessEmail: email,
        businessPhone: `${label === 'seller1' ? '93' : '92'}${String(ts).slice(-8)}`
      });
      const token = reg.data?.data?.token;
      const userId = reg.data?.data?.user?._id || reg.data?.data?.user?.id;
      if (!token || !userId) {
        throw new Error(`Seller ${label} register failed (${reg.status}): ${JSON.stringify(reg.data)}`);
      }
      createdUserIds.push(String(userId));
      const sellerDoc = await Seller.findOne({ userId });
      if (!sellerDoc) throw new Error(`Seller profile missing for ${label}`);
      createdSellerIds.push(sellerDoc._id);

      let planDoc = await SubscriptionPlan.findOne({ isActive: true });
      if (!planDoc) {
        planDoc = await SubscriptionPlan.create({
          name: `DCA Test Plan ${ts}`,
          slug: `dca-test-plan-${ts}`,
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
        planName: planDoc.name || 'DCA Test Plan',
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
      createdSubscriptionId = subDoc._id;

      sellerDoc.approvalStatus = 'approved';
      sellerDoc.kycStatus = 'approved';
      sellerDoc.isActive = true;
      sellerDoc.currentSubscriptionId = subDoc._id;
      sellerDoc.subscriptionStatus = 'active';
      await sellerDoc.save();

      return { token, userId: String(userId), sellerId: String(sellerDoc._id), email };
    };

    const seller1 = await prepareSeller('seller1');
    const seller2 = await prepareSeller('seller2');

    // ------------------------------------------------------------------
    // DCA-01: Admin creates category and subcategory via API
    // ------------------------------------------------------------------
    const catRes = await request('POST', '/api/v1/categories', {
      name: `DCA Category ${ts}`,
      description: 'Dynamic attribute E2E category',
      isActive: true
    }, adminToken);
    createdCategoryId = catRes.data?.data?._id ? String(catRes.data.data._id) : null;

    const subRes = await request('POST', '/api/v1/subcategories', {
      name: `DCA Sub ${ts}`,
      category: createdCategoryId,
      isActive: true
    }, adminToken);
    createdSubcategoryId = subRes.data?.data?._id ? String(subRes.data.data._id) : null;

    record(
      'DCA-01',
      'Admin creates category and subcategory',
      catRes.status === 201 && subRes.status === 201 && Boolean(createdCategoryId) && Boolean(createdSubcategoryId),
      `category=${catRes.status}/${createdCategoryId}, subcategory=${subRes.status}/${createdSubcategoryId}`
    );

    // ------------------------------------------------------------------
    // DCA-02: Admin configures 15 attributes (all 13 types + subcategory + inactive)
    // ------------------------------------------------------------------
    const attrDefs = [
      { key: 'fabric', label: 'Fabric', type: 'dropdown', required: true, isFilterable: true, isSearchable: true, displayOrder: 1, options: [{ label: 'Cotton', value: 'cotton' }, { label: 'Silk', value: 'silk' }] },
      { key: 'sizes', label: 'Sizes', type: 'multi-select', isFilterable: true, displayOrder: 2, options: [{ label: 'Small', value: 's' }, { label: 'Medium', value: 'm' }, { label: 'Large', value: 'l' }] },
      { key: 'warranty_months', label: 'Warranty Months', type: 'number', required: true, isFilterable: true, min: 0, max: 120, placeholder: 'e.g. 12', displayOrder: 3 },
      { key: 'handmade', label: 'Handmade', type: 'toggle', defaultValue: 'false', isFilterable: true, displayOrder: 4 },
      { key: 'care_note', label: 'Care Note', type: 'textarea', placeholder: 'How to care for this product', displayOrder: 5 },
      { key: 'tagline', label: 'Tagline', type: 'text', minLength: 2, maxLength: 60, regex: '^[A-Za-z0-9 ]+$', helpText: 'Use letters and numbers only', displayOrder: 6 },
      { key: 'launched_on', label: 'Launched On', type: 'date', displayOrder: 7 },
      { key: 'primary_color', label: 'Primary Color', type: 'color', displayOrder: 8 },
      { key: 'swatch_image', label: 'Swatch Image', type: 'image', displayOrder: 9 },
      { key: 'spec_file', label: 'Spec File', type: 'file', displayOrder: 10 },
      { key: 'pack_type', label: 'Pack Type', type: 'radio', options: [{ label: 'Single', value: 'single' }, { label: 'Box', value: 'box' }], displayOrder: 11 },
      { key: 'features', label: 'Features', type: 'checkbox', options: [{ label: 'Eco', value: 'eco' }, { label: 'Premium', value: 'premium' }], displayOrder: 12 },
      { key: 'dimensions', label: 'Dimensions', type: 'dimensions', displayOrder: 13 },
      { key: 'fabric_grade', label: 'Fabric Grade', type: 'text', subcategory: createdSubcategoryId, displayOrder: 14 },
      { key: 'internal_notes', label: 'Internal Notes', type: 'textarea', isActive: false, displayOrder: 15 }
    ];

    const attrByKey = {};
    const attrCreateStatuses = [];
    for (const def of attrDefs) {
      const res = await request('POST', `/api/v1/categories/${createdCategoryId}/attributes`, def, adminToken);
      attrCreateStatuses.push(res.status);
      if (res.data?.data?._id) attrByKey[def.key] = String(res.data.data._id);
    }
    const dbAttrCount = await CategoryAttribute.countDocuments({ category: createdCategoryId });

    record(
      'DCA-02',
      'Admin creates 15 attributes across all 13 types (DB count = 15)',
      attrCreateStatuses.every((s) => s === 201) && Object.keys(attrByKey).length === 15 && dbAttrCount === 15,
      `statuses=${attrCreateStatuses.join(',')}, dbCount=${dbAttrCount}, ids=${Object.keys(attrByKey).length}`
    );

    // ------------------------------------------------------------------
    // DCA-03: Public/seller/admin fetch rules (active, subcategory scope, inactive hidden)
    // ------------------------------------------------------------------
    const [pubSubAttrs, adminAllAttrs, pubCatAttrs] = await Promise.all([
      request('GET', `/api/v1/categories/${createdCategoryId}/attributes?subcategory=${createdSubcategoryId}`, null, seller1.token),
      request('GET', `/api/v1/categories/${createdCategoryId}/attributes?includeInactive=true&subcategory=${createdSubcategoryId}`, null, adminToken),
      request('GET', `/api/v1/categories/${createdCategoryId}/attributes`)
    ]);
    const pubSubKeys = (pubSubAttrs.data?.data || []).map((a) => a.key);
    const adminAllKeys = (adminAllAttrs.data?.data || []).map((a) => a.key);
    const pubCatKeys = (pubCatAttrs.data?.data || []).map((a) => a.key);

    record(
      'DCA-03',
      'Seller fetch returns 14 active attrs (no inactive), admin sees 15, category-level public sees 13',
      pubSubAttrs.status === 200 && pubSubKeys.length === 14 &&
        !pubSubKeys.includes('internal_notes') && pubSubKeys.includes('fabric_grade') &&
        adminAllKeys.length === 15 && adminAllKeys.includes('internal_notes') &&
        pubCatKeys.length === 13 && !pubCatKeys.includes('fabric_grade') &&
        !pubCatKeys.includes('internal_notes'),
      `seller=${pubSubKeys.length}, admin=${adminAllKeys.length}, publicCat=${pubCatKeys.length}`
    );

    // ------------------------------------------------------------------
    // DCA-04: Seller cannot create attributes
    // ------------------------------------------------------------------
    const sellerAttrRes = await request('POST', `/api/v1/categories/${createdCategoryId}/attributes`, {
      key: 'hack', label: 'Hack', type: 'text'
    }, seller1.token);
    record(
      'DCA-04',
      'Seller attribute creation is rejected (403)',
      sellerAttrRes.status === 403,
      `HTTP ${sellerAttrRes.status}`
    );

    // ------------------------------------------------------------------
    // Attribute payload helpers
    // ------------------------------------------------------------------
    const fullAttrs = (over = {}) => {
      const base = {
        fabric: 'cotton',
        sizes: ['s', 'm'],
        warranty_months: 24,
        handmade: true,
        care_note: 'Hand wash only',
        tagline: 'Soft Cotton',
        launched_on: '2026-12-01',
        primary_color: '#00AA88',
        swatch_image: 'https://res.cloudinary.com/demo/image/upload/v1/swatch.png',
        spec_file: { secureUrl: 'https://res.cloudinary.com/demo/raw/upload/v1/spec.pdf', name: 'spec.pdf' },
        pack_type: 'single',
        features: ['eco', 'premium'],
        dimensions: { length: 10, width: 20, height: 30, unit: 'cm' },
        fabric_grade: 'Grade A'
      };
      Object.assign(base, over);
      return Object.entries(base)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => ({ key, value }));
    };

    const baseProduct = () => ({
      name: `DCA Product ${ts}`,
      description: `Dynamic attribute product ${ts}`,
      category: createdCategoryId,
      subcategory: createdSubcategoryId,
      price: 199900,
      stock: 10,
      images: [{ publicId: `dca_${ts}_1`, secureUrl: `https://res.cloudinary.com/demo/image/upload/v1/dca_${ts}.jpg`, isPrimary: true }]
    });

    const productCountBefore = await Product.countDocuments({ category: createdCategoryId });

    // ------------------------------------------------------------------
    // DCA-05: Missing required attributes -> 422 with clear message
    // ------------------------------------------------------------------
    const missingRes = await request('POST', '/api/v1/products', {
      ...baseProduct(),
      attributes: fullAttrs({ fabric: undefined, warranty_months: undefined })
    }, seller1.token);
    const missingErrors = (missingRes.data?.errors || []).map((e) => e.key).sort();
    const missingMsg = String(missingRes.data?.message || '');
    const productCountAfterMissing = await Product.countDocuments({ category: createdCategoryId });

    record(
      'DCA-05',
      'Missing required attributes returns 422 with Fabric and Warranty Months errors; nothing saved',
      missingRes.status === 422 &&
        missingErrors.includes('fabric') && missingErrors.includes('warranty_months') &&
        missingMsg.includes('Please fill required attributes') &&
        missingMsg.includes('Fabric') && missingMsg.includes('Warranty Months') &&
        productCountAfterMissing === productCountBefore,
      `HTTP ${missingRes.status}, msg="${missingMsg}", count=${productCountAfterMissing}`
    );

    // ------------------------------------------------------------------
    // DCA-06: Invalid values and unauthorized attributes are rejected (400)
    // ------------------------------------------------------------------
    const invalidCases = [
      { name: 'invalid dropdown option', attrs: fullAttrs({ fabric: 'Nylon' }), expect: 'Invalid value for "Fabric"' },
      { name: 'number above max', attrs: fullAttrs({ warranty_months: 500 }), expect: 'Invalid value for "Warranty Months"' },
      { name: 'regex failure', attrs: fullAttrs({ tagline: 'Bad $ymbols!' }), expect: 'Invalid value for "Tagline"' },
      { name: 'unknown attribute', attrs: [...fullAttrs(), { key: 'unknown_key', value: 'x' }], expect: 'not allowed' },
      { name: 'inactive attribute', attrs: [...fullAttrs(), { key: 'internal_notes', value: 'secret' }], expect: 'inactive' },
      { name: 'duplicate attribute', attrs: [...fullAttrs(), { key: 'fabric', value: 'silk' }], expect: 'more than once' }
    ];
    const invalidResults = [];
    for (const tc of invalidCases) {
      const res = await request('POST', '/api/v1/products', { ...baseProduct(), attributes: tc.attrs }, seller1.token);
      invalidResults.push({ name: tc.name, status: res.status, msg: String(res.data?.message || ''), ok: res.status === 400 && String(res.data?.message || '').includes(tc.expect) });
    }

    // Subcategory-specific attribute without subcategory
    const noSubRes = await request('POST', '/api/v1/products', {
      ...baseProduct(),
      subcategory: null,
      attributes: fullAttrs()
    }, seller1.token);
    invalidResults.push({ name: 'subcategory attr without subcategory', status: noSubRes.status, msg: String(noSubRes.data?.message || ''), ok: noSubRes.status === 400 && String(noSubRes.data?.message || '').includes('not allowed') });

    const productCountAfterInvalid = await Product.countDocuments({ category: createdCategoryId });
    record(
      'DCA-06',
      'Invalid/unknown/inactive/duplicate attributes return 400 and no product is saved',
      invalidResults.every((r) => r.ok) && productCountAfterInvalid === productCountBefore,
      `${invalidResults.filter((r) => r.ok).length}/${invalidResults.length} rejected, count=${productCountAfterInvalid}; ${invalidResults.filter((r) => !r.ok).map((r) => `${r.name}:${r.status}:${r.msg}`).join(' | ')}`
    );

    // ------------------------------------------------------------------
    // DCA-07: Valid product create stores snapshot in MongoDB and strips forged snapshot fields
    // ------------------------------------------------------------------
    const createRes = await request('POST', '/api/v1/products', {
      ...baseProduct(),
      attributes: fullAttrs({ handmade: undefined }),
      attributeValues: [{ key: 'fabric', value: 'forged' }],
      specifications: [{ key: 'fabric', label: 'Forged', value: 'forged' }]
    }, seller1.token);
    const productId = createRes.data?.data?._id ? String(createRes.data.data._id) : null;
    if (productId) createdProductIds.push(productId);

    const createdDoc = productId ? await Product.findById(productId).lean() : null;
    const snaps = createdDoc?.attributeValues || [];
    const snapByKey = Object.fromEntries(snaps.map((s) => [s.key, s]));

    record(
      'DCA-07',
      'Valid product create persists 14 attribute snapshots (default toggle=false) and pending/draft status; forged snapshots ignored',
      createRes.status === 201 && Boolean(productId) &&
        createdDoc?.approvalStatus === 'pending' && createdDoc?.status === 'draft' &&
        snaps.length === 14 && !Object.values(snapByKey).some((s) => s.value === 'forged') &&
        snapByKey.fabric?.value === 'cotton' && snapByKey.fabric?.displayValue === 'Cotton' &&
        Array.isArray(snapByKey.sizes?.values) && snapByKey.sizes.values.join(',') === 's,m' && snapByKey.sizes?.displayValue === 'Small, Medium' &&
        snapByKey.warranty_months?.value === 24 &&
        snapByKey.handmade?.value === false && snapByKey.handmade?.displayValue === 'No' &&
        snapByKey.dimensions?.displayValue === '10 × 20 × 30 cm' &&
        snapByKey.spec_file?.displayValue === 'spec.pdf' &&
        snapByKey.primary_color?.value === '#00aa88' &&
        snapByKey.launched_on?.value === '2026-12-01' &&
        snapByKey.features?.values?.join(',') === 'eco,premium' &&
        snapByKey.fabric_grade?.value === 'Grade A',
      `HTTP ${createRes.status}, id=${productId}, snaps=${snaps.length}, fabric=${snapByKey.fabric?.displayValue}, handmade=${snapByKey.handmade?.value}, dim=${snapByKey.dimensions?.displayValue}`
    );

    const legacy = createdDoc?.attributes || [];
    record(
      'DCA-08',
      'Legacy product.attributes stays in sync with snapshots',
      legacy.length === 14 && legacy.some((a) => a.name === 'Fabric' && a.value === 'Cotton') &&
        legacy.some((a) => a.name === 'Warranty Months' && a.value === '24'),
      `legacyCount=${legacy.length}, fabric=${legacy.find((a) => a.name === 'Fabric')?.value}`
    );

    // ------------------------------------------------------------------
    // DCA-09: Owner detail sees specs; public detail hidden before approval
    // ------------------------------------------------------------------
    const ownerDetailBefore = await request('GET', `/api/v1/products/${productId}`, null, seller1.token);
    const publicDetailBefore = await request('GET', `/api/v1/products/${productId}`, null, seller2.token);
    record(
      'DCA-09',
      'Owner sees 14 specifications before approval; public detail is 404',
      ownerDetailBefore.status === 200 && (ownerDetailBefore.data?.data?.specifications || []).length === 14 &&
        publicDetailBefore.status === 404,
      `owner=${ownerDetailBefore.status}/specs=${(ownerDetailBefore.data?.data?.specifications || []).length}, public=${publicDetailBefore.status}`
    );

    // ------------------------------------------------------------------
    // DCA-10: Rename-only update preserves snapshots
    // ------------------------------------------------------------------
    const renamedName = `DCA Product Renamed ${ts}`;
    const renameRes = await request('PUT', `/api/v1/products/${productId}`, { name: renamedName }, seller1.token);
    const docAfterRename = await Product.findById(productId).lean();
    const renameSnap = Object.fromEntries((docAfterRename?.attributeValues || []).map((s) => [s.key, s]));

    record(
      'DCA-10',
      'Rename-only update keeps existing attribute snapshots untouched',
      renameRes.status === 200 && docAfterRename?.name === renamedName &&
        (docAfterRename?.attributeValues || []).length === 14 &&
        renameSnap.fabric?.value === 'cotton' && renameSnap.warranty_months?.value === 24,
      `HTTP ${renameRes.status}, snaps=${(docAfterRename?.attributeValues || []).length}, fabric=${renameSnap.fabric?.value}`
    );

    // ------------------------------------------------------------------
    // DCA-11: Invalid edit rejected and DB unchanged
    // ------------------------------------------------------------------
    const badEditRes = await request('PUT', `/api/v1/products/${productId}`, {
      attributes: fullAttrs({ fabric: undefined })
    }, seller1.token);
    const docAfterBadEdit = await Product.findById(productId).lean();
    const badEditSnap = Object.fromEntries((docAfterBadEdit?.attributeValues || []).map((s) => [s.key, s]));
    record(
      'DCA-11',
      'Edit missing a required attribute returns 422 and leaves DB unchanged',
      badEditRes.status === 422 && badEditSnap.fabric?.value === 'cotton' &&
        (docAfterBadEdit?.attributeValues || []).length === 14,
      `HTTP ${badEditRes.status}, fabric=${badEditSnap.fabric?.value}, snaps=${(docAfterBadEdit?.attributeValues || []).length}`
    );

    // ------------------------------------------------------------------
    // DCA-12: Other seller cannot edit the product (ownership)
    // ------------------------------------------------------------------
    const otherSellerRes = await request('PUT', `/api/v1/products/${productId}`, {
      attributes: fullAttrs({ fabric: 'silk' })
    }, seller2.token);
    record(
      'DCA-12',
      'Other seller cannot edit the product (404 ownership guard)',
      otherSellerRes.status === 404,
      `HTTP ${otherSellerRes.status}`
    );

    // ------------------------------------------------------------------
    // DCA-13: Valid edit updates snapshot values
    // ------------------------------------------------------------------
    const editRes = await request('PUT', `/api/v1/products/${productId}`, {
      attributes: fullAttrs({ fabric: 'silk', warranty_months: 36, sizes: ['l'], handmade: false })
    }, seller1.token);
    const docAfterEdit = await Product.findById(productId).lean();
    const editSnaps = docAfterEdit?.attributeValues || [];
    const editSnap = Object.fromEntries(editSnaps.map((s) => [s.key, s]));

    record(
      'DCA-13',
      'Valid edit updates snapshots (fabric=silk, warranty=36, sizes=[l]) and legacy attributes',
      editRes.status === 200 && editSnaps.length === 14 &&
        editSnap.fabric?.value === 'silk' && editSnap.fabric?.displayValue === 'Silk' &&
        editSnap.warranty_months?.value === 36 &&
        editSnap.sizes?.values?.join(',') === 'l' &&
        editSnap.handmade?.value === false &&
        (docAfterEdit?.attributes || []).some((a) => a.name === 'Fabric' && a.value === 'Silk'),
      `HTTP ${editRes.status}, fabric=${editSnap.fabric?.displayValue}, warranty=${editSnap.warranty_months?.value}, sizes=${editSnap.sizes?.values?.join(',')}`
    );

    // ------------------------------------------------------------------
    // DCA-14: Admin approves product
    // ------------------------------------------------------------------
    const approveRes = await request('POST', `/api/v1/admin/products/${productId}/approve`, { note: 'E2E ok' }, adminToken);
    const docAfterApprove = await Product.findById(productId).lean();
    record(
      'DCA-14',
      'Admin approval sets approvalStatus=approved and status=active',
      approveRes.status === 200 && docAfterApprove?.approvalStatus === 'approved' && docAfterApprove?.status === 'active',
      `HTTP ${approveRes.status}, approval=${docAfterApprove?.approvalStatus}, status=${docAfterApprove?.status}`
    );

    // ------------------------------------------------------------------
    // DCA-15: Public detail shows specifications dynamically
    // ------------------------------------------------------------------
    const pubDetail = await request('GET', `/api/v1/products/${productId}`);
    const pubSpecs = pubDetail.data?.data?.specifications || [];
    const pubSpecByKey = Object.fromEntries(pubSpecs.map((s) => [s.key, s]));
    record(
      'DCA-15',
      'Public product detail returns 14 dynamic specifications with correct display values',
      pubDetail.status === 200 && pubSpecs.length === 14 &&
        !pubSpecByKey.internal_notes &&
        pubSpecByKey.fabric?.label === 'Fabric' && pubSpecByKey.fabric?.displayValue === 'Silk' && pubSpecByKey.fabric?.isFilterable === true &&
        pubSpecByKey.sizes?.displayValue === 'Large' &&
        pubSpecByKey.warranty_months?.displayValue === '36' &&
        pubSpecByKey.handmade?.displayValue === 'No' &&
        pubSpecByKey.dimensions?.displayValue === '10 × 20 × 30 cm' &&
        pubSpecByKey.tagline?.displayValue === 'Soft Cotton',
      `HTTP ${pubDetail.status}, specs=${pubSpecs.length}, fabric=${pubSpecByKey.fabric?.label}:${pubSpecByKey.fabric?.displayValue}, sizes=${pubSpecByKey.sizes?.displayValue}`
    );

    // ------------------------------------------------------------------
    // DCA-16: Category listing search finds approved product
    // ------------------------------------------------------------------
    const catSearchRes = await request('GET', `/api/v1/categories/${createdCategoryId}/products?search=${encodeURIComponent(`Renamed ${ts}`)}&limit=50`);
    const catSearchFound = (catSearchRes.data?.data || []).some((p) => String(p._id) === productId);
    record(
      'DCA-16',
      'Category products search returns the approved product',
      catSearchRes.status === 200 && catSearchFound,
      `HTTP ${catSearchRes.status}, found=${catSearchFound}`
    );

    // ------------------------------------------------------------------
    // DCA-17: Filter config exposes only filterable attributes with facet counts
    // ------------------------------------------------------------------
    const filterCfgRes = await request('GET', `/api/v1/categories/${createdCategoryId}/filters?subcategory=${createdSubcategoryId}`);
    const filterAttrs = filterCfgRes.data?.data?.attributes || [];
    const filterByKey = Object.fromEntries(filterAttrs.map((a) => [a.key, a]));
    const silkOpt = (filterByKey.fabric?.options || []).find((o) => o.value === 'silk');
    const cottonOpt = (filterByKey.fabric?.options || []).find((o) => o.value === 'cotton');

    record(
      'DCA-17',
      'Filter config returns 4 filterable attrs with option counts and numeric range',
      filterCfgRes.status === 200 && filterAttrs.length === 4 &&
        Boolean(filterByKey.fabric) && Boolean(filterByKey.sizes) &&
        Boolean(filterByKey.warranty_months) && Boolean(filterByKey.handmade) &&
        !filterByKey.pack_type && !filterByKey.fabric_grade &&
        silkOpt?.count === 1 && cottonOpt?.count === 0 &&
        filterByKey.warranty_months?.facetMin === 36 && filterByKey.warranty_months?.facetMax === 36,
      `HTTP ${filterCfgRes.status}, attrs=${filterAttrs.map((a) => a.key).join(',')}, silkCount=${silkOpt?.count}, range=${filterByKey.warranty_months?.facetMin}-${filterByKey.warranty_months?.facetMax}`
    );

    // ------------------------------------------------------------------
    // DCA-18: Dynamic attribute filters return correct products
    // ------------------------------------------------------------------
    const filterChecks = [
      { q: 'attr_fabric=silk', expect: true },
      { q: 'attr_fabric=cotton', expect: false },
      { q: 'attr_sizes=l', expect: true },
      { q: 'attr_sizes=s', expect: false },
      { q: 'attr_warranty_months_min=30&attr_warranty_months_max=40', expect: true },
      { q: 'attr_warranty_months_min=40', expect: false },
      { q: 'attr_handmade=false', expect: true },
      { q: 'attr_handmade=true', expect: false },
      { q: `search=${encodeURIComponent(`Renamed ${ts}`)}&attr_fabric=silk`, expect: true }
    ];
    const filterResults = [];
    for (const fc of filterChecks) {
      const res = await request('GET', `/api/v1/categories/${createdCategoryId}/products?${fc.q}&limit=50`);
      const found = (res.data?.data || []).some((p) => String(p._id) === productId);
      filterResults.push({ q: fc.q, status: res.status, found, ok: res.status === 200 && found === fc.expect });
    }
    record(
      'DCA-18',
      'Category attribute filters (option, range, toggle, combined search) return correct matches',
      filterResults.every((r) => r.ok),
      `${filterResults.filter((r) => r.ok).length}/${filterResults.length}; ${filterResults.filter((r) => !r.ok).map((r) => `${r.q}->${r.status}/${r.found}`).join(' | ')}`
    );

    // ------------------------------------------------------------------
    // DCA-19: Invalid filters are rejected (400)
    // ------------------------------------------------------------------
    const badFilters = [
      { path: `/api/v1/categories/${createdCategoryId}/products?attr_pack_type=box`, name: 'non-filterable attribute' },
      { path: `/api/v1/categories/${createdCategoryId}/products?attr_unknown_key=x`, name: 'unknown attribute' },
      { path: `/api/v1/categories/${createdCategoryId}/products?attr_fabric_min=1`, name: 'range on text attribute' },
      { path: `/api/v1/products?attr_fabric=silk`, name: 'filter without category' }
    ];
    const badFilterResults = [];
    for (const bf of badFilters) {
      const res = await request('GET', bf.path);
      badFilterResults.push({ name: bf.name, status: res.status, msg: res.data?.message, ok: res.status === 400 });
    }
    record(
      'DCA-19',
      'Non-filterable, unknown, wrong-type and categoryless attribute filters return 400',
      badFilterResults.every((r) => r.ok),
      badFilterResults.map((r) => `${r.name}=${r.status}`).join(', ')
    );

    // ------------------------------------------------------------------
    // DCA-20: Deactivating attribute hides it publicly but keeps snapshots
    // ------------------------------------------------------------------
    const deactivateRes = await request('PUT', `/api/v1/categories/${createdCategoryId}/attributes/${attrByKey.tagline}`, { isActive: false }, adminToken);
    const pubDetailAfterDeactivate = await request('GET', `/api/v1/products/${productId}`);
    const ownerDetailAfterDeactivate = await request('GET', `/api/v1/products/${productId}`, null, seller1.token);
    const dbAfterDeactivate = await Product.findById(productId).lean();
    const pubSpecsAfterDeactivate = pubDetailAfterDeactivate.data?.data?.specifications || [];

    record(
      'DCA-20',
      'Inactive attribute is hidden from public specs (13), visible to owner (14), snapshot kept in DB (14)',
      deactivateRes.status === 200 &&
        pubSpecsAfterDeactivate.length === 13 && !pubSpecsAfterDeactivate.some((s) => s.key === 'tagline') &&
        (ownerDetailAfterDeactivate.data?.data?.specifications || []).length === 14 &&
        (dbAfterDeactivate?.attributeValues || []).length === 14,
      `HTTP ${deactivateRes.status}, public=${pubSpecsAfterDeactivate.length}, owner=${(ownerDetailAfterDeactivate.data?.data?.specifications || []).length}, db=${(dbAfterDeactivate?.attributeValues || []).length}`
    );

    // ------------------------------------------------------------------
    // DCA-21: Admin label/options update reflects new label, old snapshot value kept
    // ------------------------------------------------------------------
    const updateFabricRes = await request('PUT', `/api/v1/categories/${createdCategoryId}/attributes/${attrByKey.fabric}`, {
      label: 'Material',
      options: [{ label: 'Wool', value: 'wool' }]
    }, adminToken);
    const pubDetailAfterRename = await request('GET', `/api/v1/products/${productId}`);
    const renamedSpecs = pubDetailAfterRename.data?.data?.specifications || [];
    const renamedFabric = renamedSpecs.find((s) => s.key === 'fabric');

    record(
      'DCA-21',
      'Attribute rename shows new label publicly while old snapshot value stays',
      updateFabricRes.status === 200 && renamedFabric?.label === 'Material' &&
        renamedFabric?.displayValue === 'Silk' && renamedSpecs.length === 13,
      `HTTP ${updateFabricRes.status}, label=${renamedFabric?.label}, value=${renamedFabric?.displayValue}`
    );

    // ------------------------------------------------------------------
    // DCA-22: Delete unused attribute; snapshots preserved
    // ------------------------------------------------------------------
    const deleteInternalRes = await request('DELETE', `/api/v1/categories/${createdCategoryId}/attributes/${attrByKey.internal_notes}`, null, adminToken);
    const dbAttrCountAfterDelete = await CategoryAttribute.countDocuments({ category: createdCategoryId });
    const dbProductAfterDelete = await Product.findById(productId).lean();
    record(
      'DCA-22',
      'Deleting an attribute removes only the definition; product snapshots stay (14)',
      deleteInternalRes.status === 200 && dbAttrCountAfterDelete === 14 &&
        (dbProductAfterDelete?.attributeValues || []).length === 14,
      `HTTP ${deleteInternalRes.status}, definitions=${dbAttrCountAfterDelete}, snapshots=${(dbProductAfterDelete?.attributeValues || []).length}`
    );

    // ------------------------------------------------------------------
    // DCA-23: Reorder attributes
    // ------------------------------------------------------------------
    const remaining = await CategoryAttribute.find({ category: createdCategoryId }).select('_id key displayOrder').sort({ displayOrder: 1 }).lean();
    const reversedIds = remaining.map((a) => String(a._id)).reverse();
    const reorderRes = await request('PUT', `/api/v1/categories/${createdCategoryId}/attributes/reorder`, { order: reversedIds }, adminToken);
    const afterReorder = await CategoryAttribute.find({ category: createdCategoryId }).sort({ displayOrder: 1 }).select('_id displayOrder').lean();
    const afterReorderIds = afterReorder.map((a) => String(a._id));
    const orderValues = afterReorder.map((a) => a.displayOrder);

    record(
      'DCA-23',
      'Reorder updates displayOrder 0..13 in the requested order',
      reorderRes.status === 200 && (reorderRes.data?.data || []).length === 14 &&
        afterReorderIds.join(',') === reversedIds.join(',') &&
        orderValues.every((v, i) => v === i),
      `HTTP ${reorderRes.status}, count=${afterReorderIds.length}, order=${orderValues.join(',')}`
    );

    // ------------------------------------------------------------------
    // DCA-24: Invalid variant price/stock is rejected
    // ------------------------------------------------------------------
    const badVariantRes = await request('PUT', `/api/v1/products/${productId}`, {
      variants: [
        {
          name: 'Colour',
          options: [
            { name: 'Red', sku: 'DCA-RED', price: -100, stock: 4 }
          ]
        }
      ]
    }, seller1.token);
    const docAfterBadVariant = await Product.findById(productId).lean();
    record(
      'DCA-24',
      'Invalid variant price is rejected and DB variants are unchanged',
      [400, 422].includes(badVariantRes.status) && (docAfterBadVariant?.variants || []).length === 0,
      `HTTP ${badVariantRes.status}, variants=${(docAfterBadVariant?.variants || []).length}`
    );

    // ------------------------------------------------------------------
    // DCA-25: Colour and Size variants persist with own SKU, price, stock, image
    // ------------------------------------------------------------------
    const colourImg = 'https://res.cloudinary.com/demo/image/upload/v1/dca_red.jpg';
    const variantRes = await request('PUT', `/api/v1/products/${productId}`, {
      variants: [
        {
          name: 'Colour',
          options: [
            { name: 'Red', sku: 'DCA-RED', price: 199900, stock: 4, images: [{ secureUrl: colourImg }] },
            { name: 'Blue', sku: 'DCA-BLUE', price: 210000, stock: 6 }
          ]
        },
        {
          name: 'Size',
          options: [
            { name: 'M', sku: 'DCA-M', price: 199900, stock: 5 }
          ]
        }
      ]
    }, seller1.token);
    const docAfterVariants = await Product.findById(productId).lean();
    const colourGroup = (docAfterVariants?.variants || []).find((v) => v.name === 'Colour');
    const sizeGroup = (docAfterVariants?.variants || []).find((v) => v.name === 'Size');
    const redOpt = (colourGroup?.options || []).find((o) => o.name === 'Red');
    const blueOpt = (colourGroup?.options || []).find((o) => o.name === 'Blue');
    const sizeOpt = (sizeGroup?.options || []).find((o) => o.name === 'M');

    record(
      'DCA-25',
      'Colour and Size variants save with separate SKU, price, stock and variant image in MongoDB',
      variantRes.status === 200 &&
        Boolean(colourGroup) && (colourGroup.options || []).length === 2 &&
        redOpt?.sku === 'DCA-RED' && redOpt?.price === 199900 && redOpt?.stock === 4 &&
        redOpt?.images?.[0]?.secureUrl === colourImg &&
        blueOpt?.sku === 'DCA-BLUE' && blueOpt?.price === 210000 && blueOpt?.stock === 6 &&
        Boolean(sizeGroup) && sizeOpt?.sku === 'DCA-M' && sizeOpt?.price === 199900 && sizeOpt?.stock === 5 &&
        (docAfterVariants?.attributeValues || []).length === 14,
      `HTTP ${variantRes.status}, groups=${(docAfterVariants?.variants || []).map((v) => `${v.name}:${(v.options || []).length}`).join(',')}, redPrice=${redOpt?.price}`
    );
  } finally {
    if (createdProductIds.length > 0) {
      await AuditLog.deleteMany({ entityId: { $in: createdProductIds } }).catch(() => {});
      await PriceHistory.deleteMany({ product: { $in: createdProductIds } }).catch(() => {});
      await Product.deleteMany({ _id: { $in: createdProductIds } }).catch(() => {});
    }
    if (createdCategoryId) {
      await CategoryAttribute.deleteMany({ category: createdCategoryId }).catch(() => {});
      await Product.deleteMany({ category: createdCategoryId }).catch(() => {});
    }
    if (createdSubcategoryId) await Subcategory.deleteOne({ _id: createdSubcategoryId }).catch(() => {});
    if (createdCategoryId) await Category.deleteOne({ _id: createdCategoryId }).catch(() => {});
    if (createdUserIds.length > 0) {
      await Notification.deleteMany({ user: { $in: createdUserIds } }).catch(() => {});
    }
    if (createdSubscriptionId) await SellerSubscription.deleteOne({ _id: createdSubscriptionId }).catch(() => {});
    if (createdSellerIds.length > 0) await Seller.deleteMany({ _id: { $in: createdSellerIds } }).catch(() => {});
    if (createdPlanId) await SubscriptionPlan.deleteOne({ _id: createdPlanId }).catch(() => {});
    if (createdUserIds.length > 0) await User.deleteMany({ _id: { $in: createdUserIds } }).catch(() => {});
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
