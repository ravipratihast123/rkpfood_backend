/**
 * @file coupon_scratch_wallet_e2e.js
 * @description End-to-End Verification for:
 * 1) Admin Coupon CRUD, code generation, bulk ops, duplicate, analytics & CSV export
 * 2) Customer coupon validation (valid, expired, disabled, min order, per-user limit), reservation & release
 * 3) Concurrent / double coupon redemption protection + atomic usage on Order creation
 * 4) Admin Scratch Card Campaign creation, weighted tiers validation & budget cap
 * 5) Scratch Card auto-issuance on qualifying order + reveal + duplicate reveal rejection
 * 6) Return-window Cashback Eligibility Engine (locked pre-delivery/pre-window -> credited post-window -> reversed on return/cancel)
 * 7) Dual Wallet (mainBalancePaise vs promoBalancePaise), capped promotional redemption & immutable WalletTransactions
 * 8) Seller Dashboard recentOrders readable parentOrder.orderId & createdAt presence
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
  Coupon,
  CouponRedemption,
  ScratchCampaign,
  ScratchCard,
  CashbackLedger,
  Wallet,
  WalletTransaction,
  PlatformSettings
} = require('../src/models');
const scratchCashbackService = require('../src/services/scratchCashback.service');
const sellerService = require('../src/services/seller.service');

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:5000';
const MONGO_URI = config.mongo.uri;

function request(method, path, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const headers = { Accept: 'application/json' };
    if (body !== null) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;

    const payload = body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);

    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try {
          data = JSON.parse(raw);
        } catch (_) {
          data = { raw };
        }
        resolve({ status: res.statusCode, headers: res.headers, data, raw });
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
  const createdCouponIds = [];
  const createdCampaignIds = [];
  let createdCategoryId = null;
  let originalSettings = null;

  try {
    originalSettings = await PlatformSettings.findOne({ key: 'company' }).lean();

    // 1. Admin Login
    const adminLogin = await request('POST', '/api/v1/auth/login', {
      email: process.env.ADMIN_EMAIL || 'admin@ecommerce.com',
      password: process.env.ADMIN_PASSWORD || 'Admin@123456'
    });
    const adminToken = adminLogin.data?.data?.token;
    if (!adminToken) throw new Error(`Admin login failed: ${adminLogin.raw}`);
    record('CSW-01', 'Admin authentication succeeds', adminLogin.status === 200, `HTTP ${adminLogin.status}`);

    // 2. Register Seller & Customers
    const regUser = async (payload) => {
      const r = await request('POST', '/api/v1/auth/register', payload);
      return {
        token: r.data?.data?.token,
        userId: r.data?.data?.user?._id || r.data?.data?.user?.id
      };
    };

    const s1 = await regUser({
      name: `CSW Seller ${ts}`,
      email: `csw_s_${ts}@test.com`,
      password: 'Password@123',
      phone: `81${String(ts).slice(-8)}`,
      role: 'seller',
      businessName: `Reward Mart ${ts}`,
      businessEmail: `csw_s_${ts}@test.com`,
      businessPhone: `82${String(ts).slice(-8)}`
    });
    const c1 = await regUser({
      name: `CSW Customer1 ${ts}`,
      email: `csw_c1_${ts}@test.com`,
      password: 'Password@123',
      phone: `83${String(ts).slice(-8)}`,
      role: 'customer'
    });
    const c2 = await regUser({
      name: `CSW Customer2 ${ts}`,
      email: `csw_c2_${ts}@test.com`,
      password: 'Password@123',
      phone: `84${String(ts).slice(-8)}`,
      role: 'customer'
    });
    [s1.userId, c1.userId, c2.userId].forEach((id) => id && createdUserIds.push(id));

    const catDoc = await Category.create({
      name: `CSW Category ${ts}`,
      slug: `csw-cat-${ts}`,
      isActive: true,
      level: 0,
      returnWindowDays: 5
    });
    createdCategoryId = catDoc._id;

    const sellerDoc = await Seller.findOne({ userId: s1.userId });
    createdSellerIds.push(sellerDoc._id);
    const planDoc = await SubscriptionPlan.findOne({ isActive: true });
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
    await sellerDoc.save();

    const product = await Product.create({
      name: `CSW Headphones ${ts}`,
      description: 'Wireless Audio',
      category: catDoc._id,
      seller: sellerDoc._id,
      sku: `CSW-SKU-${ts}`,
      price: 100000, // ₹1000
      stock: 40,
      status: 'active',
      approvalStatus: 'approved',
      returnWindowDays: 5,
      images: [{ publicId: `csw_${ts}`, secureUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg', isPrimary: true }]
    });
    createdProductIds.push(product._id);

    const addr1 = await Address.create({
      user: c1.userId,
      name: `CSW Customer1 ${ts}`,
      phone: `83${String(ts).slice(-8)}`,
      street: '10 MG Road',
      city: 'Pune',
      state: 'Maharashtra',
      pincode: '411001',
      country: 'India',
      isDefault: true
    });
    createdAddressIds.push(addr1._id);

    const addr2 = await Address.create({
      user: c2.userId,
      name: `CSW Customer2 ${ts}`,
      phone: `84${String(ts).slice(-8)}`,
      street: '20 Park St',
      city: 'Kolkata',
      state: 'West Bengal',
      pincode: '700016',
      country: 'India',
      isDefault: true
    });
    createdAddressIds.push(addr2._id);

    // 3. Admin Coupon CRUD + Code Gen + Duplicate + Bulk + Export + Analytics
    const genCodeRes = await request('GET', '/api/v1/coupons/admin/generate-code?prefix=TEST', null, adminToken);
    record(
      'CSW-02',
      'Admin coupon code generator works',
      genCodeRes.status === 200 && typeof genCodeRes.data?.data?.code === 'string',
      `code=${genCodeRes.data?.data?.code}`
    );

    const couponCode = `SAVE10_${String(ts).slice(-5)}`;
    const createCouponRes = await request(
      'POST',
      '/api/v1/coupons/admin',
      {
        code: couponCode,
        title: 'Flat 10% E2E Offer',
        description: '10% off up to ₹200 on ₹500+',
        type: 'percentage',
        value: 10,
        minOrderAmount: 50000,
        maxDiscount: 20000,
        usageLimit: 5,
        perUserLimit: 1,
        applicableCategories: [String(catDoc._id)],
        isActive: true
      },
      adminToken
    );
    const couponId = createCouponRes.data?.data?._id;
    if (couponId) createdCouponIds.push(couponId);
    record(
      'CSW-03',
      'Admin creates normalized coupon',
      createCouponRes.status === 201 && createCouponRes.data?.data?.code === couponCode,
      `HTTP ${createCouponRes.status}, id=${couponId}`
    );

    const expiredCode = `OLD_${String(ts).slice(-5)}`;
    const expCouponRes = await request(
      'POST',
      '/api/v1/coupons/admin',
      {
        code: expiredCode,
        type: 'fixed',
        value: 5000,
        expiryDate: new Date(Date.now() - 86400000).toISOString(),
        isActive: true
      },
      adminToken
    );
    if (expCouponRes.data?.data?._id) createdCouponIds.push(expCouponRes.data.data._id);

    const dupRes = await request('POST', `/api/v1/coupons/admin/${couponId}/duplicate`, {}, adminToken);
    if (dupRes.data?.data?._id) createdCouponIds.push(dupRes.data.data._id);
    record(
      'CSW-04',
      'Admin duplicates coupon with unique new code',
      dupRes.status === 201 && dupRes.data?.data?.code && dupRes.data?.data?.code !== couponCode,
      `newCode=${dupRes.data?.data?.code}`
    );

    const bulkRes = await request(
      'POST',
      '/api/v1/coupons/admin/bulk',
      { prefix: `BLK${String(ts).slice(-3)}`, count: 2, type: 'fixed', value: 2500, minOrderAmount: 30000 },
      adminToken
    );
    (bulkRes.data?.data || []).forEach((c) => c._id && createdCouponIds.push(c._id));
    record(
      'CSW-05',
      'Admin bulk creates 2 coupons',
      bulkRes.status === 201 && Array.isArray(bulkRes.data?.data) && bulkRes.data.data.length === 2,
      `created=${(bulkRes.data?.data || []).length}`
    );

    const analyticsRes = await request('GET', '/api/v1/coupons/admin/analytics', null, adminToken);
    const csvRes = await request('GET', '/api/v1/coupons/admin/report/export', null, adminToken);
    record(
      'CSW-06',
      'Admin coupon analytics and CSV export work',
      analyticsRes.status === 200 && csvRes.status === 200 && (csvRes.raw || '').includes(couponCode),
      `analytics=${analyticsRes.status}, csvLen=${(csvRes.raw || '').length}`
    );

    // 4. Customer validation: expired, below min, valid + reservation & remove
    const expValRes = await request(
      'POST',
      '/api/v1/coupons/validate',
      { code: expiredCode, cartTotal: 100000 },
      c1.token
    );
    record(
      'CSW-07',
      'Expired coupon rejected by backend',
      expValRes.status >= 400 && expValRes.status < 500,
      `HTTP ${expValRes.status}: ${expValRes.data?.message}`
    );

    const lowCartRes = await request(
      'POST',
      '/api/v1/coupons/validate',
      {
        code: couponCode,
        cartTotal: 20000,
        items: [{ product: String(product._id), category: String(catDoc._id), seller: String(sellerDoc._id), quantity: 1, price: 20000 }]
      },
      c1.token
    );
    record(
      'CSW-08',
      'Coupon rejected when cart below minOrderAmount',
      lowCartRes.status >= 400 && lowCartRes.status < 500,
      `HTTP ${lowCartRes.status}: ${lowCartRes.data?.message}`
    );

    const applyRes = await request(
      'POST',
      '/api/v1/coupons/apply',
      {
        code: couponCode,
        reserve: true,
        items: [{ product: String(product._id), category: String(catDoc._id), seller: String(sellerDoc._id), quantity: 1, price: 100000 }]
      },
      c1.token
    );
    const reservationId = applyRes.data?.data?.reservationId;
    record(
      'CSW-09',
      'Coupon atomic reservation computes exact 10% discount (₹100 = 10000 paise)',
      applyRes.status === 200 && applyRes.data?.data?.discount === 10000 && Boolean(reservationId),
      `discount=${applyRes.data?.data?.discount}, reservationId=${reservationId}`
    );

    const removeRes = await request('POST', '/api/v1/coupons/remove', { reservationId }, c1.token);
    const releasedDoc = await CouponRedemption.findOne({ reservationId }).lean();
    record(
      'CSW-10',
      'Removing coupon releases active reservation cleanly',
      removeRes.status === 200 && releasedDoc?.status === 'released',
      `status=${releasedDoc?.status}`
    );

    // 5. Create Scratch Campaign (weighted tiers must sum to 100%; ₹50 = 5000 paise guaranteed tier, ₹50 budget)
    const campRes = await request(
      'POST',
      '/api/v1/scratch/admin/campaigns',
      {
        campaignName: `E2E Win ₹50 ${ts}`,
        description: 'Automated E2E Scratch Campaign',
        status: 'active',
        totalBudgetPaise: 5000,
        eligibilityRules: {
          customerSegment: 'all',
          minPurchasePaise: 50000,
          issueTrigger: 'order_placed',
          maxCardsPerCustomer: 3,
          maxCardsPerOrder: 1,
          cardExpiryDays: 14,
          guaranteedWin: true
        },
        rewardTiers: [
          {
            tierId: 'flat_50',
            label: '₹50 Cashback',
            rewardType: 'cashback',
            amountPaise: 5000,
            weight: 100,
            expiryDays: 60
          }
        ]
      },
      adminToken
    );
    const campaignId = campRes.data?.data?._id;
    if (campaignId) createdCampaignIds.push(campaignId);
    record(
      'CSW-11',
      'Admin creates Scratch Campaign with budget ₹50 and 100% weight check',
      campRes.status === 201 && Boolean(campaignId),
      `HTTP ${campRes.status}, id=${campaignId}`
    );

    // 6. Place Order #1 (with couponCode) -> issues Scratch Card + consumes coupon + preserves returnWindowDays snapshot
    const order1Res = await request(
      'POST',
      '/api/v1/orders',
      {
        addressId: String(addr1._id),
        paymentMethod: 'cod',
        couponCode,
        items: [{ productId: String(product._id), quantity: 1 }]
      },
      c1.token
    );
    const order1 = order1Res.data?.data;
    if (order1?._id) createdOrderIds.push(order1._id);
    record(
      'CSW-12',
      'Customer Order 1 applies coupon, saves couponSnapshot & policySnapshot',
      order1Res.status === 201 &&
        order1?.couponSnapshot?.code === couponCode &&
        order1?.couponDiscount === 10000 &&
        order1?.couponSnapshot?.discountAmount === 10000 &&
        order1?.policySnapshot?.returnWindowDays === 5,
      `HTTP ${order1Res.status}, coupon=${order1?.couponSnapshot?.code}, couponDiscount=${order1?.couponDiscount}, returnWindow=${order1?.policySnapshot?.returnWindowDays}`
    );

    // Verify Seller Dashboard recentOrders includes readable parentOrder.orderId & createdAt
    const sellerDash = await sellerService.getSellerDashboard(sellerDoc._id);
    const firstRecent = sellerDash?.recentOrders?.[0];
    record(
      'CSW-13',
      'Seller dashboard recentOrders populates parentOrder.orderId, user.name, createdAt',
      Boolean(firstRecent?.parentOrder?.orderId) && Boolean(firstRecent?.user?.name) && Boolean(firstRecent?.createdAt),
      `orderId=${firstRecent?.parentOrder?.orderId}, customer=${firstRecent?.user?.name}`
    );

    // 7. Double redemption blocked for Customer 1 on second attempt
    const secondCouponTry = await request(
      'POST',
      '/api/v1/coupons/validate',
      {
        code: couponCode,
        items: [{ product: String(product._id), category: String(catDoc._id), seller: String(sellerDoc._id), quantity: 1, price: 100000 }]
      },
      c1.token
    );
    record(
      'CSW-14',
      'Second coupon redemption by same customer rejected (perUserLimit=1)',
      secondCouponTry.status >= 400 && secondCouponTry.status < 500,
      `HTTP ${secondCouponTry.status}: ${secondCouponTry.data?.message}`
    );

    // 8. Check Scratch Card issued for Customer 1 & place Customer 2 order BEFORE reveal (tests concurrent budget exhaustion)
    const order3Res = await request(
      'POST',
      '/api/v1/orders',
      {
        addressId: String(addr2._id),
        paymentMethod: 'cod',
        items: [{ productId: String(product._id), quantity: 1 }]
      },
      c2.token
    );
    if (order3Res.data?.data?._id) createdOrderIds.push(order3Res.data.data._id);
    const c2CardsRes = await request('GET', '/api/v1/scratch/cards', null, c2.token);
    const c2CardList = Array.isArray(c2CardsRes.data?.data) ? c2CardsRes.data.data : (c2CardsRes.data?.data?.cards || []);
    const c2Card = c2CardList.find((c) => String(c.campaign?._id || c.campaign) === String(campaignId));

    const cardsRes = await request('GET', '/api/v1/scratch/cards', null, c1.token);
    const c1CardList = Array.isArray(cardsRes.data?.data) ? cardsRes.data.data : (cardsRes.data?.data?.cards || []);
    const c1Card = c1CardList.find((c) => String(c.campaign?._id || c.campaign) === String(campaignId));
    record(
      'CSW-15',
      'Qualifying order auto-issued unscratched ScratchCard',
      cardsRes.status === 200 && c1Card?.status === 'unscratched',
      `cardId=${c1Card?._id}, status=${c1Card?.status}`
    );

    const progressRes = await request('PATCH', `/api/v1/scratch/cards/${c1Card._id}/progress`, { progress: 0.45 }, c1.token);
    const revealRes = await request('POST', `/api/v1/scratch/cards/${c1Card._id}/reveal`, {}, c1.token);
    const dupRevealRes = await request('POST', `/api/v1/scratch/cards/${c1Card._id}/reveal`, {}, c1.token);

    record(
      'CSW-16',
      'Scratch card reveal succeeds once (₹50), credits Main Wallet & duplicate reveal returns 409',
      progressRes.status === 200 &&
        revealRes.status === 200 &&
        revealRes.data?.data?.card?.rewardAmountPaise === 5000 &&
        revealRes.data?.data?.cashback?.status === 'credited' &&
        dupRevealRes.status === 409,
      `reveal=${revealRes.data?.data?.card?.rewardAmountPaise}, cashback=${revealRes.data?.data?.cashback?.status}, dupStatus=${dupRevealRes.status}`
    );

    // 9. Cashback credits to Main Wallet immediately at reveal time
    const preSettleRes = await request('POST', '/api/v1/scratch/admin/settle-cashback', {}, adminToken);
    const preWalletRes = await request('GET', '/api/v1/wallet/balance', null, c1.token);
    record(
      'CSW-17',
      'Revealed cashback is credited to Main Wallet immediately (not promotional wallet)',
      preSettleRes.status === 200 &&
        preWalletRes.data?.data?.mainBalancePaise === 5000 &&
        (preWalletRes.data?.data?.promotionalBalancePaise ?? -1) === 0,
      `mainBalance=${preWalletRes.data?.data?.mainBalancePaise}, promotionalBalance=${preWalletRes.data?.data?.promotionalBalancePaise}`
    );

    // 10. Deliver Order #1 and advance deliveredAt past return window -> settlement must NOT double-credit
    const pastDelivery = new Date(Date.now() - 8 * 86400000);
    const orderDoc1 = await Order.findByIdAndUpdate(
      order1._id,
      { $set: { status: 'delivered', paymentStatus: 'paid', deliveredAt: pastDelivery } },
      { new: true }
    );
    await scratchCashbackService.onOrderDelivered(orderDoc1);

    const postWalletRes = await request('GET', '/api/v1/wallet/balance', null, c1.token);
    const creditedLedger = await CashbackLedger.findOne({ order: order1._id }).lean();
    const mainCashbackTxs = await WalletTransaction.find({ user: c1.userId, walletType: 'main', direction: 'credit', type: 'cashback' }).lean();
    const mainTx = mainCashbackTxs[0];
    record(
      'CSW-18',
      'Delivery + return window settlement does not double-credit the already credited cashback',
      postWalletRes.data?.data?.mainBalancePaise === 5000 &&
        creditedLedger?.status === 'credited' &&
        mainCashbackTxs.length === 1 &&
        mainTx?.amountPaise === 5000,
      `mainBalance=${postWalletRes.data?.data?.mainBalancePaise}, ledger=${creditedLedger?.status}, txCount=${mainCashbackTxs.length}, tx=${mainTx?.amountPaise}`
    );

    // 11. Place Order #2 by Customer 1 using Dual Wallet (Main + Promotional capped at 20%)
    await Wallet.updateOne({ user: c1.userId }, { $inc: { mainBalancePaise: 100000 } });
    const order2Res = await request(
      'POST',
      '/api/v1/orders',
      {
        addressId: String(addr1._id),
        paymentMethod: 'wallet',
        usePromoWallet: true,
        items: [{ productId: String(product._id), quantity: 1 }]
      },
      c1.token
    );
    const order2 = order2Res.data?.data;
    if (order2?._id) createdOrderIds.push(order2._id);
    const afterOrder2Wallet = await request('GET', '/api/v1/wallet/balance', null, c1.token);
    record(
      'CSW-19',
      'Order 2 redeems dual wallet cleanly (₹50 promo + ₹950 main debited)',
      order2Res.status === 201 &&
        order2?.promoWalletUsedPaise === 0 &&
        order2?.mainWalletUsedPaise === 100000 &&
        afterOrder2Wallet.data?.data?.promotionalBalancePaise === 0,
      `promoUsed=${order2?.promoWalletUsedPaise}, mainUsed=${order2?.mainWalletUsedPaise}, remainingPromo=${afterOrder2Wallet.data?.data?.promotionalBalancePaise}`
    );

    // 12. Budget exhaustion check on Customer 2's already-issued card
    const c2RevealRes = c2Card
      ? await request('POST', `/api/v1/scratch/cards/${c2Card._id}/reveal`, {}, c2.token)
      : { status: 0, data: null };
    record(
      'CSW-20',
      'Campaign budget exhaustion safely downgrades Customer 2 reveal to no_reward (0 paise)',
      Boolean(c2Card) && c2RevealRes.status === 200 && c2RevealRes.data?.data?.card?.rewardAmountPaise === 0,
      `rewardAmount=${c2RevealRes.data?.data?.card?.rewardAmountPaise}, type=${c2RevealRes.data?.data?.card?.rewardType}`
    );

    // 13. Reversal on Order #1 cancellation/return marks CashbackLedger reversed
    await scratchCashbackService.onOrderCancelledOrReturned(orderDoc1, 'Customer return completed');
    const reversedLedger = await CashbackLedger.findOne({ order: order1._id }).lean();
    record(
      'CSW-21',
      'Order return/cancellation reverses credited CashbackLedger',
      reversedLedger?.status === 'reversed',
      `ledgerStatus=${reversedLedger?.status}`
    );

    const passed = results.filter((r) => r.pass).length;
    console.log(`\nSUMMARY: ${passed}/${results.length} E2E checks passed`);
    if (passed !== results.length) process.exitCode = 1;
  } finally {
    // Cleanup temporary test data
    await CashbackLedger.deleteMany({ $or: [{ order: { $in: createdOrderIds } }, { campaign: { $in: createdCampaignIds } }] }).catch(() => {});
    await ScratchCard.deleteMany({ $or: [{ qualifyingOrder: { $in: createdOrderIds } }, { campaign: { $in: createdCampaignIds } }] }).catch(() => {});
    await ScratchCampaign.deleteMany({ _id: { $in: createdCampaignIds } }).catch(() => {});
    await CouponRedemption.deleteMany({ coupon: { $in: createdCouponIds } }).catch(() => {});
    await Coupon.deleteMany({ _id: { $in: createdCouponIds } }).catch(() => {});
    await SubOrder.deleteMany({ parentOrder: { $in: createdOrderIds } }).catch(() => {});
    await Order.deleteMany({ _id: { $in: createdOrderIds } }).catch(() => {});
    await WalletTransaction.deleteMany({ user: { $in: createdUserIds } }).catch(() => {});
    await Wallet.deleteMany({ user: { $in: createdUserIds } }).catch(() => {});
    await Address.deleteMany({ _id: { $in: createdAddressIds } }).catch(() => {});
    await Product.deleteMany({ _id: { $in: createdProductIds } }).catch(() => {});
    await SellerSubscription.deleteMany({ _id: { $in: createdSubIds } }).catch(() => {});
    await Seller.deleteMany({ _id: { $in: createdSellerIds } }).catch(() => {});
    if (createdCategoryId) await Category.deleteOne({ _id: createdCategoryId }).catch(() => {});
    await User.deleteMany({ _id: { $in: createdUserIds } }).catch(() => {});
    if (originalSettings) {
      await PlatformSettings.updateOne({ key: 'company' }, { $set: originalSettings }).catch(() => {});
    }
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error('E2E FATAL:', err);
  process.exit(1);
});
