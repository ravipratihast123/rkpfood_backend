/**
 * @file order_invoice_e2e.js
 * @description End-to-End Integration Verification for Automatic Order Invoice PDF Generation,
 * Cloudinary Raw Upload, Nodemailer Email, Idempotency, Concurrency, Multi-Vendor Orders,
 * Tax vs Commercial GST Breakdown, Immutability, Authorization & Recovery.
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
  Order,
  SubOrder,
  Address,
  Invoice,
  Notification,
  PlatformSettings
} = require('../src/models');
const invoiceService = require('../src/services/invoice.service');
const uploadService = require('../src/services/upload.service');

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:5000';
const MONGO_URI = config.mongo.uri;

function request(method, path, body = null, token = null, binary = false) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const headers = {
      Accept: binary ? 'application/pdf,application/json' : 'application/json'
    };
    if (!binary || body !== null) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) headers.Authorization = `Bearer ${token}`;

    const payload = body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);

    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (binary) {
          let maybeJson = null;
          if (!buf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
            try { maybeJson = JSON.parse(buf.toString('utf8')); } catch (_) {}
          }
          return resolve({ status: res.statusCode, headers: res.headers, buffer: buf, data: maybeJson });
        }
        const raw = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (_) { json = { raw }; }
        resolve({ status: res.statusCode, headers: res.headers, data: json, raw });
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
  const createdSubIds = [];
  const createdProductIds = [];
  const createdOrderIds = [];
  const createdAddressIds = [];
  const createdInvoiceIds = [];
  const uploadedPublicIds = [];
  let createdCategoryId = null;
  let originalSettings = null;

  try {
    originalSettings = await PlatformSettings.findOne({ key: 'company' }).lean();

    // 1. Admin login & Company Settings Update
    const adminLogin = await request('POST', '/api/v1/auth/login', {
      email: process.env.ADMIN_EMAIL || 'admin@ecommerce.com',
      password: process.env.ADMIN_PASSWORD || 'Admin@123456'
    });
    const adminToken = adminLogin.data?.data?.token;
    if (!adminToken) throw new Error('Admin login failed');

    const settingsRes = await request(
      'PUT',
      '/api/v1/admin/settings',
      {
        companyName: 'Big Bazaar Marketplace Pvt Ltd',
        legalName: 'Big Bazaar Marketplace Pvt Ltd',
        gstin: '27AAACB1234F1Z5',
        pan: 'AAACB1234F',
        email: 'billing@bigbazaar.test',
        phone: '+91-9800000000',
        website: 'https://bigbazaar.test',
        address: {
          street: '101 Commerce Tower',
          city: 'Mumbai',
          state: 'Maharashtra',
          stateCode: '27',
          pincode: '400001',
          country: 'India'
        },
        authorizedSignatory: 'Authorized Signatory'
      },
      adminToken
    );

    record(
      'INV-01',
      'Admin updates company GST/Invoice settings',
      settingsRes.status === 200 && settingsRes.data?.data?.gstin === '27AAACB1234F1Z5',
      `HTTP ${settingsRes.status}, company=${settingsRes.data?.data?.legalName}`
    );

    // 2. Setup 2 Sellers (Seller1 w/ GSTIN in Maharashtra, Seller2 without GSTIN) + 2 Customers
    const regUser = async (payload) => {
      const r = await request('POST', '/api/v1/auth/register', payload);
      return {
        token: r.data?.data?.token,
        userId: r.data?.data?.user?._id || r.data?.data?.user?.id
      };
    };

    const s1 = await regUser({
      name: `Inv Seller1 ${ts}`,
      email: `inv_s1_${ts}@test.com`,
      password: 'Password@123',
      phone: `91${String(ts).slice(-8)}`,
      role: 'seller',
      businessName: `Maharastra Tech ${ts}`,
      businessEmail: `inv_s1_${ts}@test.com`,
      businessPhone: `92${String(ts).slice(-8)}`
    });
    const s2 = await regUser({
      name: `Inv Seller2 ${ts}`,
      email: `inv_s2_${ts}@test.com`,
      password: 'Password@123',
      phone: `93${String(ts).slice(-8)}`,
      role: 'seller',
      businessName: `Delhi Goods ${ts}`,
      businessEmail: `inv_s2_${ts}@test.com`,
      businessPhone: `94${String(ts).slice(-8)}`
    });
    const cust = await regUser({
      name: `Inv Customer ${ts}`,
      email: `inv_c1_${ts}@test.com`,
      password: 'Password@123',
      phone: `95${String(ts).slice(-8)}`,
      role: 'customer'
    });
    const otherCust = await regUser({
      name: `Inv OtherCust ${ts}`,
      email: `inv_c2_${ts}@test.com`,
      password: 'Password@123',
      phone: `96${String(ts).slice(-8)}`,
      role: 'customer'
    });

    [s1.userId, s2.userId, cust.userId, otherCust.userId].forEach((id) => id && createdUserIds.push(id));

    const planDoc = await SubscriptionPlan.findOne({ isActive: true });
    const catDoc = await Category.create({
      name: `Inv Cat ${ts}`,
      slug: `inv-cat-${ts}`,
      isActive: true,
      level: 0
    });
    createdCategoryId = catDoc._id;

    const activateSeller = async (userId, address, gstNumber = null) => {
      const sellerDoc = await Seller.findOne({ userId });
      createdSellerIds.push(sellerDoc._id);
      if (planDoc) {
        const sub = await SellerSubscription.create({
          sellerId: sellerDoc._id,
          planId: planDoc._id,
          planName: planDoc.name,
          amount: 0,
          billingCycle: planDoc.billingCycle || 'monthly',
          productLimit: 100,
          monthlyOrderLimit: 500,
          staffLimit: 5,
          storageLimitMB: 500,
          imagesPerProduct: 10,
          couponLimit: 10,
          status: 'active',
          startDate: new Date(),
          endDate: new Date(Date.now() + 86400000 * 30)
        });
        createdSubIds.push(sub._id);
        sellerDoc.currentSubscriptionId = sub._id;
        sellerDoc.subscriptionStatus = 'active';
      }
      sellerDoc.approvalStatus = 'approved';
      sellerDoc.address = address;
      if (gstNumber) sellerDoc.gstNumber = gstNumber;
      await sellerDoc.save();
      return sellerDoc;
    };

    const seller1Doc = await activateSeller(
      s1.userId,
      { street: '12 Linking Rd', city: 'Mumbai', state: 'Maharashtra', pincode: '400050', country: 'India' },
      '27AAACM9999A1Z1'
    );
    const seller2Doc = await activateSeller(
      s2.userId,
      { street: '45 CP Market', city: 'New Delhi', state: 'Delhi', pincode: '110001', country: 'India' },
      null
    );

    // 3. Create Approved Active Products (1 GST-taxed item for Seller1, 1 zero-tax/no-GST item for Seller2)
    const prod1 = await Product.create({
      name: `Inv Headset ${ts}`,
      description: 'GST invoice headset',
      category: catDoc._id,
      seller: seller1Doc._id,
      sku: `SKU-HS-${ts}`,
      price: 100000, // Rs 1000
      tax: { type: 'percentage', value: 18, hsnCode: '85183000' },
      stock: 50,
      status: 'active',
      approvalStatus: 'approved',
      images: [{ publicId: `inv_p1_${ts}`, secureUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg', isPrimary: true }]
    });
    const prod2 = await Product.create({
      name: `Inv Cable ${ts}`,
      description: 'Vendor 2 cable without GST/HSN',
      category: catDoc._id,
      seller: seller2Doc._id,
      sku: `SKU-CB-${ts}`,
      price: 40000, // Rs 400
      tax: { type: 'percentage', value: 0, hsnCode: null },
      stock: 50,
      status: 'active',
      approvalStatus: 'approved',
      images: [{ publicId: `inv_p2_${ts}`, secureUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg', isPrimary: true }]
    });
    createdProductIds.push(prod1._id, prod2._id);

    const addrDoc = await Address.create({
      user: cust.userId,
      name: `Inv Customer ${ts}`,
      phone: `95${String(ts).slice(-8)}`,
      street: '90 MG Road',
      city: 'Pune',
      state: 'Maharashtra',
      pincode: '411001',
      country: 'India',
      isDefault: true
    });
    createdAddressIds.push(addrDoc._id);

    // 4. Customer creates Single-Vendor Order (Seller1, Maharashtra -> Maharashtra => CGST+SGST Tax Invoice)
    const order1Res = await request(
      'POST',
      '/api/v1/orders',
      {
        addressId: String(addrDoc._id),
        paymentMethod: 'cod',
        items: [{ productId: String(prod1._id), quantity: 2 }]
      },
      cust.token
    );
    const order1Id = order1Res.data?.data?._id;
    if (order1Id) createdOrderIds.push(order1Id);

    // 5. Concurrent & Duplicate PACK Requests -> Must produce ONLY 1 unique Invoice!
    const [packA, packB] = await Promise.all([
      request('POST', `/api/v1/orders/${order1Id}/pack`, { note: 'Packed A' }, s1.token),
      request('POST', `/api/v1/orders/${order1Id}/pack`, { note: 'Packed B' }, s1.token)
    ]);

    const inv1 = packA.data?.data?.invoices?.[0] || packB.data?.data?.invoices?.[0];
    const inv1Id = inv1?._id ? String(inv1._id) : null;
    if (inv1Id) createdInvoiceIds.push(inv1Id);
    if (inv1?.pdfPublicId) uploadedPublicIds.push(inv1.pdfPublicId);

    const orderInvoicesInDb = await Invoice.find({ type: 'order', orderId: order1Id }).lean();
    const order1After = await Order.findById(order1Id).lean();

    record(
      'INV-02',
      'Concurrent PACKED calls update order to packed and create exactly 1 unique Invoice (no duplicates)',
      packA.status === 200 &&
        packB.status === 200 &&
        order1After?.status === 'packed' &&
        orderInvoicesInDb.length === 1 &&
        /^INV-\d{4}-\d{6}$/.test(inv1?.invoiceNumber || ''),
      `packA=${packA.status}, packB=${packB.status}, count=${orderInvoicesInDb.length}, num=${inv1?.invoiceNumber}`
    );

    // 6. Verify Tax Invoice GST split (Maharashtra -> Maharashtra => CGST + SGST), Cloudinary URL, Email attempt, Notification
    const custNotif = await Notification.findOne({
      user: cust.userId,
      'data.action': 'invoice_generated',
      'data.entityId': order1After._id
    }).lean();

    record(
      'INV-03',
      'Intra-state GST Tax Invoice sets invoiceType=tax_invoice, CGST=SGST>0, IGST=0, Cloudinary raw URL & customer notification',
      inv1?.invoiceType === 'tax_invoice' &&
        inv1?.taxMode === 'intra_state' &&
        inv1?.cgstTotal > 0 &&
        inv1?.sgstTotal === inv1?.cgstTotal &&
        inv1?.igstTotal === 0 &&
        Boolean(inv1?.pdfUrl) &&
        String(inv1.pdfUrl).startsWith('https://res.cloudinary.com/') &&
        Boolean(inv1?.pdfPublicId) &&
        inv1?.invoiceStatus === 'generated' &&
        inv1?.isImmutable === true &&
        Boolean(custNotif),
      `type=${inv1?.invoiceType}, cgst=${inv1?.cgstTotal}, sgst=${inv1?.sgstTotal}, status=${inv1?.invoiceStatus}, email=${inv1?.emailStatus}`
    );

    // 7. Customer fetches order invoices & downloads actual %PDF- binary
    const custOrderInvRes = await request('GET', `/api/v1/invoices/order/${order1Id}`, null, cust.token);
    const dlCust = await request('GET', `/api/v1/invoices/${inv1Id}/download`, null, cust.token, true);
    const isValidPdf = uploadService.validatePdfBuffer(dlCust.buffer);

    record(
      'INV-04',
      'Customer retrieves order invoice and downloads verified %PDF- binary',
      custOrderInvRes.status === 200 &&
        (custOrderInvRes.data?.data || []).length === 1 &&
        dlCust.status === 200 &&
        isValidPdf &&
        String(dlCust.headers['content-type'] || '').includes('application/pdf'),
      `listHTTP=${custOrderInvRes.status}, dlHTTP=${dlCust.status}, pdfBytes=${dlCust.buffer?.length}, magic=${dlCust.buffer?.subarray(0, 5).toString()}`
    );

    // 8. Authorization guards: Other Customer & Other Seller CANNOT read or download Invoice
    const [unauthCustDl, unauthSellerDl] = await Promise.all([
      request('GET', `/api/v1/invoices/${inv1Id}/download`, null, otherCust.token),
      request('GET', `/api/v1/invoices/${inv1Id}/download`, null, s2.token)
    ]);

    record(
      'INV-05',
      'Unauthorized customer and unrelated seller receive 403 Forbidden on invoice download',
      unauthCustDl.status === 403 && unauthSellerDl.status === 403,
      `otherCust=${unauthCustDl.status}, otherSeller=${unauthSellerDl.status}`
    );

    // 9. Seller & Admin Download + Resend Email + Admin Invoice List/Search
    const [sellerDl, adminInvoicesRes] = await Promise.all([
      request('GET', `/api/v1/invoices/${inv1Id}/download`, null, s1.token, true),
      request('GET', `/api/v1/admin/invoices?search=${encodeURIComponent(inv1.invoiceNumber)}`, null, adminToken)
    ]);

    record(
      'INV-06',
      'Authorized Seller downloads PDF and Admin invoice dashboard finds & summarizes invoice',
      sellerDl.status === 200 &&
        uploadService.validatePdfBuffer(sellerDl.buffer) &&
        adminInvoicesRes.status === 200 &&
        (adminInvoicesRes.data?.data?.invoices || []).some((i) => String(i._id) === inv1Id) &&
        adminInvoicesRes.data?.data?.stats?.generatedInvoices >= 1,
      `sellerDl=${sellerDl.status}, adminCount=${adminInvoicesRes.data?.data?.invoices?.length}`
    );

    // 10. Multi-Vendor Order -> 2 SubOrders, 2 Seller-Wise Invoices (Commercial Invoice without GSTIN on Seller2 if company GSTIN cleared)
    const mvOrderRes = await request(
      'POST',
      '/api/v1/orders',
      {
        addressId: String(addrDoc._id),
        paymentMethod: 'cod',
        items: [
          { productId: String(prod1._id), quantity: 1 },
          { productId: String(prod2._id), quantity: 1 }
        ]
      },
      cust.token
    );
    const mvOrderId = mvOrderRes.data?.data?._id;
    if (mvOrderId) createdOrderIds.push(mvOrderId);

    const mvSubOrders = await SubOrder.find({ parentOrder: mvOrderId }).lean();
    const mvSub1 = mvSubOrders.find((so) => String(so.seller) === String(seller1Doc._id));
    const mvSub2 = mvSubOrders.find((so) => String(so.seller) === String(seller2Doc._id));

    // Temporarily clear company GSTIN to verify Commercial Invoice distinction for Seller2 (who has no GSTIN)
    await PlatformSettings.updateOne({ key: 'company' }, { $set: { gstin: null } });

    const mvPack1 = await request('POST', `/api/v1/orders/${mvSub1._id}/pack`, {}, s1.token);
    const mvPack2 = await request('POST', `/api/v1/orders/${mvSub2._id}/pack`, {}, s2.token);
    const mvInv1 = mvPack1.data?.data?.invoices?.[0];
    const mvInv2 = mvPack2.data?.data?.invoices?.[0];
    if (mvInv1?._id) createdInvoiceIds.push(mvInv1._id);
    if (mvInv2?._id) createdInvoiceIds.push(mvInv2._id);
    if (mvInv1?.pdfPublicId) uploadedPublicIds.push(mvInv1.pdfPublicId);
    if (mvInv2?.pdfPublicId) uploadedPublicIds.push(mvInv2.pdfPublicId);

    const custMvInvoices = await request('GET', `/api/v1/invoices/order/${mvOrderId}`, null, cust.token);
    const s2MvInvoices = await request('GET', `/api/v1/invoices/order/${mvOrderId}`, null, s2.token);

    record(
      'INV-07',
      'Multi-vendor packing creates distinct seller-wise Tax & Commercial invoices and scopes access properly',
      mvPack1.status === 200 &&
        mvPack2.status === 200 &&
        mvInv1?.invoiceType === 'tax_invoice' &&
        mvInv2?.invoiceType === 'commercial_invoice' &&
        mvInv1?.invoiceNumber !== mvInv2?.invoiceNumber &&
        (custMvInvoices.data?.data || []).length === 2 &&
        (s2MvInvoices.data?.data || []).length === 1,
      `mv1=${mvInv1?.invoiceNumber}(${mvInv1?.invoiceType}), mv2=${mvInv2?.invoiceNumber}(${mvInv2?.invoiceType})`
    );

    // 11. Cancelled Order Cannot Be Packed -> 400 Bad Request, Zero Invoices Created
    const cancelOrderRes = await request(
      'POST',
      '/api/v1/orders',
      {
        addressId: String(addrDoc._id),
        paymentMethod: 'cod',
        items: [{ productId: String(prod1._id), quantity: 1 }]
      },
      cust.token
    );
    const cancelOrderId = cancelOrderRes.data?.data?._id;
    if (cancelOrderId) createdOrderIds.push(cancelOrderId);
    await request('POST', `/api/v1/orders/${cancelOrderId}/cancel`, { reason: 'Changed mind' }, cust.token);
    const packCancelled = await request('POST', `/api/v1/orders/${cancelOrderId}/pack`, {}, s1.token);

    record(
      'INV-08',
      'Cancelled order refuses packing and generates no invoice',
      packCancelled.status === 400 && (await Invoice.countDocuments({ orderId: cancelOrderId })) === 0,
      `HTTP ${packCancelled.status}`
    );

    // 12. Immutability Guard: direct financial mutation on issued order invoice fails
    let immutableBlocked = false;
    try {
      const invDoc = await Invoice.findById(inv1Id);
      invDoc.grandTotal = 1;
      await invDoc.save();
    } catch (err) {
      immutableBlocked = err.message.includes('immutable');
    }
    record(
      'INV-09',
      'Issued order invoice enforces immutability against silent financial tampering',
      immutableBlocked,
      `blocked=${immutableBlocked}`
    );

    // 13. Recovery Sweep handles stuck/failed invoices without crashing
    const recoveredCount = await invoiceService.recoverPendingInvoices();
    record(
      'INV-10',
      'Background recovery sweep executes cleanly on pending/failed invoices',
      Number.isInteger(recoveredCount) && recoveredCount >= 0,
      `recoveredCount=${recoveredCount}`
    );

    // 14. Subscription Invoice PDF uses upgraded Navy/Crimson/Gold layout & passes %PDF- validation
    const subInvDoc = await Invoice.create({
      invoiceNumber: `SUB-INV-TEST-${ts}`,
      type: 'subscription',
      seller: seller1Doc._id,
      businessName: seller1Doc.businessName,
      gstNumber: seller1Doc.gstNumber,
      address: seller1Doc.address,
      planName: 'Premium Business Plan',
      billingCycle: 'monthly',
      amount: 99900,
      taxRate: 18,
      tax: 17982,
      total: 117882,
      razorpayPaymentId: `pay_test_${ts}`,
      razorpayOrderId: `order_test_${ts}`,
      status: 'paid'
    });
    createdInvoiceIds.push(subInvDoc._id);
    const subPdfBuf = await invoiceService.generateInvoicePDF(subInvDoc._id);
    record(
      'INV-11',
      'Subscription invoice generates upgraded multi-section %PDF- document cleanly',
      uploadService.validatePdfBuffer(subPdfBuf) && subPdfBuf.length > 1500,
      `subPdfBytes=${subPdfBuf.length}, magic=${subPdfBuf.subarray(0, 5).toString()}`
    );
  } finally {
    if (uploadedPublicIds.length > 0) {
      const { cloudinary } = require('../src/config/cloudinary');
      for (const pid of uploadedPublicIds) {
        await cloudinary.uploader.destroy(pid, { resource_type: 'raw' }).catch(() => {});
      }
    }
    if (originalSettings) {
      await PlatformSettings.replaceOne({ key: 'company' }, originalSettings, { upsert: true });
    }
    if (createdOrderIds.length > 0) {
      await Invoice.deleteMany({ orderId: { $in: createdOrderIds } });
      await SubOrder.deleteMany({ parentOrder: { $in: createdOrderIds } });
      await Order.deleteMany({ _id: { $in: createdOrderIds } });
    }
    if (createdInvoiceIds.length > 0) await Invoice.deleteMany({ _id: { $in: createdInvoiceIds } });
    if (createdProductIds.length > 0) await Product.deleteMany({ _id: { $in: createdProductIds } });
    if (createdSubIds.length > 0) await SellerSubscription.deleteMany({ _id: { $in: createdSubIds } });
    if (createdSellerIds.length > 0) await Seller.deleteMany({ _id: { $in: createdSellerIds } });
    if (createdCategoryId) await Category.deleteOne({ _id: createdCategoryId });
    if (createdAddressIds.length > 0) await Address.deleteMany({ _id: { $in: createdAddressIds } });
    if (createdUserIds.length > 0) {
      await Notification.deleteMany({ user: { $in: createdUserIds } });
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }
    await mongoose.disconnect();
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nSummary: ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exit(1);
}

run().catch((err) => {
  console.error('Fatal Order Invoice E2E error:', err);
  process.exit(1);
});
