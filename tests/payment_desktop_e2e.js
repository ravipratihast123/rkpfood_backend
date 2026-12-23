/**
 * @file payment_desktop_e2e.js
 * @description Verifies Desktop/Hosted Razorpay Order Creation, Checkout HTML Session,
 * Cancellation/Failure Event Recording, Ownership-Scoped Status, Tampered Signature Rejection,
 * Webhook Signature Verification, Invoice Validation, and MongoDB Persistence.
 */

const http = require('http');
const crypto = require('crypto');
const mongoose = require('mongoose');
const config = require('../src/config');
const { Invoice } = require('../src/models');

const BASE_URL = 'http://127.0.0.1:5000';
const MONGO_URI = config.mongo.uri;

function request(method, path, body = null, token = null, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...extraHeaders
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
  const db = mongoose.connection.db;
  const ts = Date.now();
  const createdUserIds = [];

  try {
    // 1. Register Seller & Customer
    const sellerEmail = `pay_seller_${ts}@testdomain.com`;
    const custEmail = `pay_cust_${ts}@testdomain.com`;

    const sellerReg = await request('POST', '/api/v1/auth/register', {
      name: 'Payment Test Seller',
      email: sellerEmail,
      password: 'Password@123',
      phone: '9876543210',
      role: 'seller',
      businessName: 'Payment Test Store',
      businessEmail: sellerEmail,
      businessPhone: '9876543210'
    });
    const custReg = await request('POST', '/api/v1/auth/register', {
      name: 'Payment Test Customer',
      email: custEmail,
      password: 'Password@123',
      phone: '9876543211',
      role: 'customer'
    });

    const sellerToken = sellerReg.data?.data?.token;
    const sellerUserId = sellerReg.data?.data?.user?._id || sellerReg.data?.data?.user?.id;
    const custToken = custReg.data?.data?.token;
    const custUserId = custReg.data?.data?.user?._id || custReg.data?.data?.user?.id;
    if (sellerUserId) createdUserIds.push(sellerUserId);
    if (custUserId) createdUserIds.push(custUserId);

    // 2. Customer Order Checkout Session (Razorpay Test Mode)
    const payOrderRes = await request(
      'POST',
      '/api/v1/payments/create-order',
      { amount: 49900, currency: 'INR', description: 'Desktop Test Order' },
      custToken
    );
    const custRzpOrderId = payOrderRes.data?.data?.razorpayOrderId;
    const custSessionToken = payOrderRes.data?.data?.sessionToken;
    const custCheckoutUrl = payOrderRes.data?.data?.checkoutUrl;
    const custPaymentDoc = custRzpOrderId
      ? await db.collection('payments').findOne({ razorpayOrderId: custRzpOrderId })
      : null;

    record(
      'RP-01',
      'Customer Razorpay order creation persists Payment doc & returns Checkout URL without key_secret',
      payOrderRes.status === 201 &&
        Boolean(custRzpOrderId) &&
        Boolean(custCheckoutUrl) &&
        custPaymentDoc?.status === 'created' &&
        !JSON.stringify(payOrderRes.data).includes(config.razorpay.keySecret || '___NONE___'),
      `HTTP ${payOrderRes.status}, orderId=${custRzpOrderId}, dbStatus=${custPaymentDoc?.status}`
    );

    // 3. Seller Subscription Checkout Session (Razorpay Test Mode)
    const paidPlan = await db.collection('subscriptionplans').findOne({ price: { $gt: 0 }, isActive: true });
    const subCheckoutRes = paidPlan?._id
      ? await request(
          'POST',
          '/api/v1/subscription/seller/checkout',
          { planId: String(paidPlan._id) },
          sellerToken
        )
      : null;
    const subRzpOrderId = subCheckoutRes?.data?.data?.razorpayOrderId;
    const subSessionToken = subCheckoutRes?.data?.data?.checkoutSessionToken;
    const subCheckoutUrl = subCheckoutRes?.data?.data?.checkoutUrl;
    const subPaymentDoc = subRzpOrderId
      ? await db.collection('subscriptionpayments').findOne({ razorpayOrderId: subRzpOrderId })
      : null;

    record(
      'RP-02',
      'Seller Subscription paid checkout creates Razorpay order, SubscriptionPayment & hosted Checkout URL',
      !paidPlan ||
        (subCheckoutRes?.status === 201 &&
          Boolean(subRzpOrderId) &&
          Boolean(subCheckoutUrl) &&
          subPaymentDoc?.status === 'created'),
      `HTTP ${subCheckoutRes?.status}, orderId=${subRzpOrderId}, dbStatus=${subPaymentDoc?.status}`
    );

    // 4. Hosted Checkout HTML Page renders official checkout.js without leaking secrets
    const checkoutPath = new URL(custCheckoutUrl).pathname + new URL(custCheckoutUrl).search;
    const htmlRes = await request('GET', checkoutPath);
    const hasCheckoutScript = htmlRes.raw.includes('https://checkout.razorpay.com/v1/checkout.js');
    const leaksSecret = Boolean(config.razorpay.keySecret) && htmlRes.raw.includes(config.razorpay.keySecret);

    record(
      'RP-03',
      'GET /api/v1/payments/checkout serves Razorpay Standard Checkout JS & never leaks key_secret',
      htmlRes.status === 200 &&
        hasCheckoutScript &&
        htmlRes.raw.includes(custRzpOrderId) &&
        !leaksSecret,
      `HTTP ${htmlRes.status}, hasScript=${hasCheckoutScript}, leaksSecret=${leaksSecret}`
    );

    // 5. Fast status poll (reconcile=false), ownership enforcement, cancel & failure events
    const startPoll = Date.now();
    const initialStatus = await request('GET', `/api/v1/payments/checkout-status/${custRzpOrderId}?reconcile=false`, null, custToken);
    const pollMs = Date.now() - startPoll;
    const forbiddenStatus = await request('GET', `/api/v1/payments/checkout-status/${custRzpOrderId}?reconcile=false`, null, sellerToken);

    await request('POST', '/api/v1/payments/checkout-event', {
      session: custSessionToken,
      event: 'cancelled',
      reason: 'User closed desktop browser tab'
    });
    const cancelledStatus = await request('GET', `/api/v1/payments/checkout-status/${custRzpOrderId}?reconcile=false`, null, custToken);

    await request('POST', '/api/v1/payments/checkout-event', {
      session: custSessionToken,
      event: 'failed',
      reason: 'Card declined in test mode'
    });
    const failedStatus = await request('GET', `/api/v1/payments/checkout-status/${custRzpOrderId}?reconcile=false`, null, custToken);

    record(
      'RP-04',
      'Status polling is fast (<2s), ownership-enforced (403), and tracks cancel/failure states cleanly',
      initialStatus.status === 200 &&
        pollMs < 2000 &&
        forbiddenStatus.status === 403 &&
        cancelledStatus.data?.data?.status === 'cancelled' &&
        failedStatus.data?.data?.status === 'failed',
      `pollMs=${pollMs}, forbidden=${forbiddenStatus.status}, cancelled=${cancelledStatus.data?.data?.status}, failed=${failedStatus.data?.data?.status}`
    );

    // 6. Tampered signatures & webhooks are strictly rejected without 500 RangeError
    const badVerify = await request('POST', '/api/v1/payments/checkout-verify', {
      session: custSessionToken,
      razorpayOrderId: custRzpOrderId,
      razorpayPaymentId: 'pay_tampered_123',
      razorpaySignature: 'invalid_sig'
    });
    const missingWebhook = await request('POST', '/api/v1/webhooks/razorpay', { event: 'payment.captured' });
    const badLenWebhook = await request(
      'POST',
      '/api/v1/webhooks/razorpay',
      { event: 'payment.captured' },
      null,
      { 'x-razorpay-signature': 'short' }
    );
    const fakeWebhookSig = crypto.createHmac('sha256', 'wrong_secret').update('{"event":"payment.captured"}').digest('hex');
    const wrongSigWebhook = await request(
      'POST',
      '/api/v1/webhooks/razorpay',
      { event: 'payment.captured' },
      null,
      { 'x-razorpay-signature': fakeWebhookSig }
    );

    record(
      'RP-05',
      'Tampered checkout-verify & webhook signatures rejected cleanly (400, no 500 RangeError)',
      badVerify.status === 400 &&
        missingWebhook.status === 400 &&
        badLenWebhook.status === 400 &&
        wrongSigWebhook.status === 400,
      `badVerify=${badVerify.status}, missingWh=${missingWebhook.status}, badLenWh=${badLenWebhook.status}, wrongSigWh=${wrongSigWebhook.status}`
    );

    // 7. Invoice Mongoose validation passes with required type='subscription'
    const sampleInvoice = new Invoice({
      invoiceNumber: `INV-TEST-${ts}`,
      type: 'subscription',
      seller: new mongoose.Types.ObjectId(),
      subscription: new mongoose.Types.ObjectId(),
      planName: 'Pro Plan',
      billingCycle: 'monthly',
      amount: 99900,
      tax: 17982,
      total: 117882,
      currency: 'INR',
      razorpayOrderId: subRzpOrderId || `order_test_${ts}`,
      razorpayPaymentId: `pay_test_${ts}`,
      periodStart: new Date(),
      periodEnd: new Date(Date.now() + 30 * 86400000),
      status: 'paid'
    });
    const invoiceValidationErr = sampleInvoice.validateSync();

    record(
      'RP-06',
      'Subscription Invoice model validation succeeds with type=subscription (fixes checkout-verify 422)',
      !invoiceValidationErr,
      invoiceValidationErr ? invoiceValidationErr.message : 'validated cleanly'
    );

    // 8. Wallet Recharge Order Creation, HTML Checkout & Standalone MongoDB Atomic Credit
    const walletOrderRes = await request(
      'POST',
      '/api/v1/wallet/recharge/order',
      { amountPaise: 10000 },
      custToken
    );
    const walletRzpOrderId = walletOrderRes.data?.data?.razorpayOrder?.id;
    const walletHtmlRes = walletRzpOrderId
      ? await request(
          'GET',
          `/api/v1/wallet/checkout?orderId=${encodeURIComponent(walletRzpOrderId)}&keyId=${encodeURIComponent(config.razorpay.keyId || '')}&amount=10000&token=${encodeURIComponent(custToken)}`
        )
      : null;

    record(
      'RP-07',
      'Wallet recharge creates Razorpay order & serves Checkout HTML without key_secret',
      walletOrderRes.status === 200 &&
        Boolean(walletRzpOrderId) &&
        walletHtmlRes?.status === 200 &&
        String(walletHtmlRes?.raw || '').includes('checkout.razorpay.com/v1/checkout.js') &&
        !String(walletHtmlRes?.raw || '').includes(config.razorpay.keySecret || '___NONE___'),
      `HTTP ${walletOrderRes.status}, orderId=${walletRzpOrderId}, htmlHTTP=${walletHtmlRes?.status}`
    );

    const walletService = require('../src/services/wallet.service');
    const mockPayId = `pay_wallet_test_${ts}`;
    const webhookRes1 = await walletService.processWalletRechargeFromWebhook(walletRzpOrderId, mockPayId, {
      id: mockPayId,
      status: 'captured',
      amount: 10000,
      currency: 'INR',
      order_id: walletRzpOrderId
    });
    const webhookRes2 = await walletService.processWalletRechargeFromWebhook(walletRzpOrderId, mockPayId, {
      id: mockPayId,
      status: 'captured',
      amount: 10000,
      currency: 'INR',
      order_id: walletRzpOrderId
    });
    const walletStatusRes = await request(
      'GET',
      `/api/v1/wallet/recharge/status/${encodeURIComponent(walletRzpOrderId)}?reconcile=true`,
      null,
      custToken
    );
    const walletBalanceDoc = await db.collection('wallets').findOne({
      user: new mongoose.Types.ObjectId(custUserId)
    });
    const walletTxCount = await db.collection('wallettransactions').countDocuments({
      user: new mongoose.Types.ObjectId(custUserId),
      type: 'recharge'
    });

    record(
      'RP-08',
      'Wallet recharge atomic credit works on standalone MongoDB without replica-set error & prevents double credit',
      webhookRes1.processed === true &&
        webhookRes2.processed === false &&
        walletBalanceDoc?.mainBalancePaise === 10000 &&
        walletTxCount === 1 &&
        walletStatusRes.status === 200 &&
        walletStatusRes.data?.data?.verified === true,
      `bal=${walletBalanceDoc?.mainBalancePaise}, txCount=${walletTxCount}, statusVerified=${walletStatusRes.data?.data?.verified}`
    );
  } finally {
    for (const id of createdUserIds) {
      const oid = new mongoose.Types.ObjectId(id);
      const sellerDoc = await db.collection('sellers').findOne({ userId: oid });
      if (sellerDoc?._id) {
        await db.collection('subscriptionpayments').deleteMany({ sellerId: sellerDoc._id });
        await db.collection('sellersubscriptions').deleteMany({ sellerId: sellerDoc._id });
        await db.collection('sellers').deleteOne({ _id: sellerDoc._id });
      }
      await db.collection('wallettransactions').deleteMany({ user: oid });
      await db.collection('walletrecharges').deleteMany({ user: oid });
      await db.collection('wallets').deleteMany({ user: oid });
      await db.collection('payments').deleteMany({ user: oid });
      await db.collection('refreshsessions').deleteMany({ user: oid });
      await db.collection('users').deleteOne({ _id: oid });
    }
    await mongoose.disconnect();
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nDESKTOP PAYMENT E2E SUMMARY: ${passed}/${results.length} PASSED`);
  process.exit(passed === results.length ? 0 : 1);
}

run().catch((err) => {
  console.error('Fatal payment_desktop_e2e error:', err);
  process.exit(1);
});
