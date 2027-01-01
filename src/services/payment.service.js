/**
 * @file Payment Service
 * @description Razorpay order creation, payment verification (HMAC SHA256), refund processing
 */

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { razorpay, getCredentialStatus } = require('../config/razorpay');
const config = require('../config');
const { Payment, Order, Refund, SubscriptionPayment, SellerSubscription, Seller, SubOrder, Commission, Transaction } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');
const logger = require('../utils/logger');

const SUPPORTED_CURRENCIES = ['INR'];

const sanitizeGatewayText = (value) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 200);

const wrapRazorpayError = (err, fallbackMessage = 'Payment gateway error') => {
  const desc = sanitizeGatewayText(err?.error?.description || err?.message || fallbackMessage);
  const code = err?.error?.code || null;
  const status = Number(err?.statusCode) || 502;
  const cred = getCredentialStatus();
  // Diagnostics only. Never log the key secret or Authorization header.
  logger.error('Razorpay API failure:', {
    status,
    code,
    desc,
    keyMode: cred.keyMode,
    keyIdPresent: cred.keyIdPresent,
    keySecretPresent: cred.keySecretPresent,
    hasWhitespace: cred.hasWhitespace
  });

  if (code === 'RAZORPAY_NOT_CONFIGURED') {
    return new ApiError(
      503,
      'Payment gateway is not configured on the server. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET, then redeploy.',
      [],
      'PAYMENT_GATEWAY_NOT_CONFIGURED'
    );
  }
  if (/access denied/i.test(desc)) {
    return ApiError.badRequest(
      'Razorpay denied API access for the configured key. Check your Razorpay Dashboard (account status/KYC/API keys) and update RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.',
      [],
      'PAYMENT_GATEWAY_ACCESS_DENIED'
    );
  }
  if (status === 401 || /authentication failed/i.test(desc)) {
    return ApiError.badRequest(
      `Payment gateway authentication failed (Razorpay ${status || 401}: ${desc}). The RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET on the server do not match. Generate a fresh key pair in Razorpay Dashboard and update both values in the server environment.`,
      [],
      'PAYMENT_GATEWAY_AUTH_FAILED'
    );
  }
  if (status >= 400 && status < 500) {
    return ApiError.badRequest(
      `Payment gateway error: ${desc}${code ? ` (${code})` : ''}`,
      [],
      'PAYMENT_GATEWAY_ERROR'
    );
  }
  return new ApiError(502, `Payment gateway unavailable: ${desc}`, [], 'PAYMENT_GATEWAY_UNAVAILABLE');
};

const signCheckoutSession = ({
  flow = 'order',
  razorpayOrderId,
  amount,
  currency = 'INR',
  userId,
  sellerId = null,
  orderId = null,
  subscriptionId = null,
  name = 'E-Commerce Platform',
  description = 'Order Payment',
  prefill = {}
}) => {
  return jwt.sign(
    {
      purpose: 'razorpay_checkout',
      flow,
      razorpayOrderId,
      amount: Math.round(Number(amount)),
      currency,
      userId: userId ? String(userId) : null,
      sellerId: sellerId ? String(sellerId) : null,
      orderId: orderId ? String(orderId) : null,
      subscriptionId: subscriptionId ? String(subscriptionId) : null,
      name,
      description,
      prefill: {
        name: prefill?.name || '',
        email: prefill?.email || '',
        contact: prefill?.contact || ''
      }
    },
    config.jwt.secret,
    { expiresIn: '30m' }
  );
};

const verifyCheckoutSession = (sessionToken) => {
  if (!sessionToken || typeof sessionToken !== 'string') {
    throw ApiError.badRequest('Missing checkout session token', [], 'INVALID_CHECKOUT_SESSION');
  }
  try {
    const decoded = jwt.verify(sessionToken, config.jwt.secret);
    if (decoded.purpose !== 'razorpay_checkout' || !decoded.razorpayOrderId) {
      throw new Error('Invalid session purpose');
    }
    return decoded;
  } catch (err) {
    throw ApiError.unauthorized('Checkout session expired or invalid. Please retry payment.', 'INVALID_CHECKOUT_SESSION');
  }
};

const resolveHostedCheckoutWebsiteOrigin = () => {
  const explicit = String(config.urls.checkoutBase || '').trim().replace(/\/+$/, '');
  if (explicit && /^https?:\/\//i.test(explicit)) return explicit;

  // The Flutter customer website has no /razorpay-checkout page (it shows 404).
  // Serve the hosted checkout page from this backend unless CHECKOUT_PAGE_URL is set.
  return null;
};

const buildCheckoutUrl = (sessionToken, origin = null) => {
  const websiteOrigin = resolveHostedCheckoutWebsiteOrigin();
  if (websiteOrigin) {
    return `${websiteOrigin}/razorpay-checkout?session=${encodeURIComponent(sessionToken)}`;
  }
  const fallbackOrigin = config.urls.backend || 'http://localhost:5000';
  const baseOrigin = (origin && /^https?:\/\//i.test(origin) ? origin : fallbackOrigin).replace(/\/+$/, '');
  return `${baseOrigin}/api/v1/payments/checkout?session=${encodeURIComponent(sessionToken)}`;
};

const getCheckoutSessionPublicInfo = (sessionToken) => {
  const session = verifyCheckoutSession(sessionToken);
  return {
    key: config.razorpay.keyId,
    amount: session.amount,
    currency: session.currency || 'INR',
    name: session.name || config.platform.name || 'R.K.P Food',
    description: session.description || 'Payment',
    order_id: session.razorpayOrderId,
    flow: session.flow || 'order',
    prefill: {
      name: session.prefill?.name || '',
      email: session.prefill?.email || '',
      contact: session.prefill?.contact || ''
    },
    sessionToken
  };
};

const createRazorpayOrder = async (amount, currency = 'INR', receipt, notes = {}, checkoutMeta = null) => {
  const numericAmount = Math.round(Number(amount));
  if (!Number.isFinite(numericAmount) || numericAmount < 100) {
    throw ApiError.badRequest('Invalid payment amount (minimum 1 INR / 100 paise)', [], 'INVALID_AMOUNT');
  }

  const normalizedCurrency = String(currency || 'INR').trim().toUpperCase();
  if (!SUPPORTED_CURRENCIES.includes(normalizedCurrency)) {
    throw ApiError.badRequest(`Unsupported currency: ${normalizedCurrency}`, [], 'INVALID_CURRENCY');
  }

  const options = {
    amount: numericAmount, // amount in paise
    currency: normalizedCurrency,
    receipt: receipt || `rcpt_${Date.now()}`,
    notes
  };

  let order;
  try {
    order = await razorpay.orders.create(options);
  } catch (err) {
    throw wrapRazorpayError(err, 'Unable to create Razorpay payment order');
  }

  const meta = checkoutMeta && typeof checkoutMeta === 'object' ? checkoutMeta : {};
  const userId = meta.userId || null;
  const orderId = meta.orderId || null;
  // Razorpay checkout JS crashes on null prefill values (blank card tab).
  // Always send plain strings so native and web checkout receive safe values.
  const normalizedPrefill = {
    name: String(meta.prefill?.name || '').trim(),
    email: String(meta.prefill?.email || '').trim(),
    contact: String(meta.prefill?.contact || '').trim()
  };

  if (userId) {
    await Payment.findOneAndUpdate(
      { razorpayOrderId: order.id },
      {
        $setOnInsert: {
          orderId,
          user: userId,
          amount: numericAmount,
          currency: normalizedCurrency,
          method: 'razorpay',
          status: 'created',
          razorpayOrderId: order.id
        }
      },
      { upsert: true, new: true }
    );
  }

  const sessionToken = signCheckoutSession({
    flow: 'order',
    razorpayOrderId: order.id,
    amount: numericAmount,
    currency: normalizedCurrency,
    userId,
    orderId,
    name: meta.name || config.platform.name || 'R.K.P Food',
    description: meta.description || `Order Payment (${order.receipt || order.id})`,
    prefill: normalizedPrefill
  });
  const checkoutUrl = buildCheckoutUrl(sessionToken, meta.origin || null);

  return {
    ...order,
    razorpayOrderId: order.id,
    keyId: config.razorpay.keyId,
    prefill: normalizedPrefill,
    sessionToken,
    checkoutUrl
  };
};

/**
 * Build a checkout session for an existing linked Razorpay order.
 */
const buildOrderPaymentSession = (order, payment, user, meta = {}) => {
  const normalizedPrefill = {
    name: String(user?.name || '').trim(),
    email: String(user?.email || '').trim(),
    contact: String(user?.phone || '').trim()
  };
  const sessionToken = signCheckoutSession({
    flow: 'order',
    razorpayOrderId: payment.razorpayOrderId,
    amount: Number(payment.amount || order.total),
    currency: payment.currency || 'INR',
    userId: user?._id || order.user,
    orderId: order._id,
    name: meta.name || config.platform?.name || 'R.K.P Food',
    description: meta.description || `Order ${order.orderId}`,
    prefill: normalizedPrefill
  });
  return {
    id: payment.razorpayOrderId,
    razorpayOrderId: payment.razorpayOrderId,
    orderId: String(order._id),
    receipt: order.orderId,
    amount: Number(payment.amount || order.total),
    currency: payment.currency || 'INR',
    keyId: config.razorpay.keyId,
    prefill: normalizedPrefill,
    sessionToken,
    checkoutUrl: buildCheckoutUrl(sessionToken, meta.origin || null)
  };
};

/**
 * Idempotent checkout session lookup for an order. Used when a duplicate checkout
 * request returns an already-created order: the same Razorpay order is reused
 * instead of creating a second payment order.
 */
const getOrCreateOrderPaymentSession = async (order, user, meta = {}) => {
  if (!order) throw ApiError.badRequest('Order reference is required', [], 'ORDER_REQUIRED');
  if (order.paymentMethod !== 'razorpay') {
    throw ApiError.badRequest('Order is not a Razorpay order', [], 'INVALID_PAYMENT_METHOD');
  }
  if (order.paymentStatus === 'paid') {
    const paidPayment = order.paymentId ? await Payment.findById(order.paymentId) : null;
    return { order, payment: paidPayment, alreadyPaid: true };
  }

  let payment = await Payment.findOne({ orderId: order._id, method: 'razorpay' });
  if (!payment) payment = await Payment.findOne({ orderId: order._id });

  if (payment && payment.razorpayOrderId) {
    if (payment.status === 'success') {
      return { order, payment, alreadyPaid: order.paymentStatus === 'paid' };
    }
    return buildOrderPaymentSession(order, payment, user, meta);
  }

  // No payment row yet (legacy order): create the Razorpay order once.
  return createRazorpayOrder(order.total, 'INR', order.orderId, { orderId: String(order._id) }, {
    userId: user?._id || order.user,
    orderId: order._id,
    origin: meta.origin || null,
    name: meta.name || config.platform?.name || 'R.K.P Food',
    description: meta.description || `Order ${order.orderId}`,
    prefill: {
      name: user?.name || '',
      email: user?.email || '',
      contact: user?.phone || ''
    }
  });
};

const verifyRazorpayPayment = (razorpayOrderId, razorpayPaymentId, razorpaySignature) => {
  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    throw ApiError.badRequest('Missing Razorpay payment verification fields.', [], 'PAYMENT_VERIFICATION_FAILED');
  }
  const body = `${razorpayOrderId}|${razorpayPaymentId}`;
  const expectedSignature = crypto
    .createHmac('sha256', config.razorpay.keySecret)
    .update(body)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedSignature, 'utf8');
  const sigBuf = Buffer.from(String(razorpaySignature).trim(), 'utf8');

  if (expectedBuf.length !== sigBuf.length || !crypto.timingSafeEqual(expectedBuf, sigBuf)) {
    throw ApiError.badRequest('Payment verification failed. Invalid signature.', [], 'PAYMENT_VERIFICATION_FAILED');
  }

  return true;
};

const fetchAndValidateRazorpayPayment = async (razorpayOrderId, razorpayPaymentId, expectedAmount, expectedCurrency = 'INR') => {
  let rzpPayment;
  try {
    rzpPayment = await razorpay.payments.fetch(razorpayPaymentId);
  } catch (err) {
    throw wrapRazorpayError(err, 'Unable to verify payment with Razorpay');
  }

  if (!rzpPayment) {
    throw ApiError.badRequest('Payment not found at Razorpay', [], 'PAYMENT_NOT_FOUND');
  }
  if (!rzpPayment.order_id || String(rzpPayment.order_id) !== String(razorpayOrderId)) {
    throw ApiError.badRequest('Payment order ID mismatch', [], 'ORDER_MISMATCH');
  }
  if (Number(rzpPayment.amount) !== Number(expectedAmount)) {
    throw ApiError.badRequest('Payment amount mismatch', [], 'AMOUNT_MISMATCH');
  }
  if (expectedCurrency && String(rzpPayment.currency || '').toUpperCase() !== String(expectedCurrency).toUpperCase()) {
    throw ApiError.badRequest('Payment currency mismatch', [], 'CURRENCY_MISMATCH');
  }

  // Razorpay may return 'authorized' before settlement. Capture it first, then
  // accept only 'captured' as final payment confirmation.
  if (rzpPayment.status === 'authorized') {
    try {
      rzpPayment = await razorpay.payments.capture(razorpayPaymentId, Number(expectedAmount), expectedCurrency);
    } catch (captureErr) {
      logger.warn(`Razorpay capture failed for ${razorpayPaymentId}: ${captureErr?.error?.description || captureErr.message}`);
    }
  }
  if (rzpPayment.status !== 'captured') {
    throw ApiError.badRequest(`Payment is not captured (status: ${rzpPayment.status})`, [], 'PAYMENT_NOT_CAPTURED');
  }
  return rzpPayment;
};

const updateSubOrdersPaymentStatus = async (orderId, paymentStatus, options = {}) => {
  const { confirmPending = false, note = 'Payment status updated' } = options;
  if (confirmPending) {
    await SubOrder.updateMany(
      { parentOrder: orderId, status: 'pending' },
      {
        $set: { paymentStatus, status: 'confirmed' },
        $push: { statusHistory: { status: 'confirmed', timestamp: new Date(), note } }
      }
    );
    await SubOrder.updateMany(
      { parentOrder: orderId, status: { $ne: 'pending' } },
      { $set: { paymentStatus } }
    );
  } else {
    await SubOrder.updateMany({ parentOrder: orderId }, { $set: { paymentStatus } });
  }
};

const recordVerifiedOrderLedger = async (orderDoc, payment, source = 'razorpay', onlySubOrderIds = null) => {
  if (!orderDoc) return;
  try {
    const filter = { parentOrder: orderDoc._id };
    if (Array.isArray(onlySubOrderIds) && onlySubOrderIds.length) {
      filter._id = { $in: onlySubOrderIds };
    }
    const subOrders = await SubOrder.find(filter).lean();
    for (const sub of subOrders) {
      const commission = sub.commission || {};
      const percentage = commission.type === 'percentage' ? Number(commission.rate || 0) : 0;
      const amount = Math.max(0, Math.round(Number(commission.amount || 0)));
      if (amount > 0 || percentage > 0) {
        await Commission.findOneAndUpdate(
          { subOrder: sub._id },
          {
            $setOnInsert: {
              order: orderDoc._id,
              subOrder: sub._id,
              seller: sub.seller,
              orderAmount: Number(sub.total || 0),
              percentage: Math.min(100, Math.max(0, percentage)),
              amount,
              status: 'pending',
              note: `Created after verified ${source} payment`
            }
          },
          { upsert: true }
        ).catch((err) => {
          if (!err || err.code !== 11000) logger.warn(`Commission ledger write skipped for ${sub._id}: ${err.message}`);
        });
      }

      const idempotencyKey = `order_payment:${orderDoc._id}:${sub._id}`;
      // Check first for legacy rows, then insert with a deterministic unique
      // transactionId. Concurrent callbacks cannot create a second ledger row.
      const existingTx = await Transaction.findOne({
        type: 'order_payment',
        entity: 'SubOrder',
        entityId: sub._id,
        status: 'success'
      }).select('_id').lean();
      if (!existingTx) {
        await Transaction.create({
          transactionId: idempotencyKey,
          type: 'order_payment',
          entity: 'SubOrder',
          entityId: sub._id,
          amount: Number(sub.total || 0),
          currency: orderDoc.currency || 'INR',
          status: 'success',
          direction: 'credit',
          razorpayPaymentId: payment?.razorpayPaymentId || null,
          user: orderDoc.user,
          seller: sub.seller,
          description: `Verified ${source} payment for order ${orderDoc.orderId || orderDoc._id}`,
          metadata: {
            idempotencyKey,
            orderId: String(orderDoc._id),
            paymentId: payment?._id ? String(payment._id) : null,
            source
          }
        }).catch((err) => {
          if (!err || err.code !== 11000) logger.warn(`Transaction ledger write skipped for ${sub._id}: ${err.message}`);
        });
      }
    }
  } catch (err) {
    logger.warn(`Verified order ledger write skipped: ${err.message}`);
  }
};

const confirmPaidOrder = async (order, payment, note = 'Payment verified and confirmed') => {
  // Atomic claim: only one concurrent callback/webhook can move the order to paid.
  const now = new Date();
  const claimed = await Order.findOneAndUpdate(
    { _id: order._id, paymentStatus: { $ne: 'paid' } },
    { $set: { paymentStatus: 'paid', paymentId: payment._id } },
    { new: true }
  );

  let currentOrder;
  let wasPaid = false;
  if (claimed) {
    if (claimed.status === 'pending') {
      currentOrder = (await Order.findOneAndUpdate(
        { _id: claimed._id, status: 'pending' },
        {
          $set: { status: 'confirmed' },
          $push: { statusHistory: { status: 'confirmed', timestamp: now, note } }
        },
        { new: true }
      )) || claimed;
    } else {
      currentOrder = claimed;
    }

    await updateSubOrdersPaymentStatus(currentOrder._id, 'paid', { confirmPending: true, note });

    const scratchCashbackService = require('./scratchCashback.service');
    await scratchCashbackService.unlockScratchCardsForOrder(currentOrder._id, 'order_paid').catch(() => {});

    try {
      require('./notification.service').sendOrderNotification(String(currentOrder.user), 'payment_success', {
        orderId: String(currentOrder._id),
        displayOrderId: currentOrder.orderId,
        title: 'Payment successful',
        body: `Payment for order ${currentOrder.orderId} was successful.`
      }).catch(() => {});
    } catch (_) {}
  } else {
    wasPaid = true;
    currentOrder = (await Order.findById(order._id)) || order;
  }

  await recordVerifiedOrderLedger(currentOrder, payment, payment?.method === 'cod' ? 'cod' : 'razorpay');
  return { order: currentOrder, payment, alreadyPaid: wasPaid };
};

const processOrderPayment = async (orderId, paymentDetails, options = {}) => {
  const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = paymentDetails;

  if (!options.skipClientSignature) {
    verifyRazorpayPayment(razorpayOrderId, razorpayPaymentId, razorpaySignature);
  }

  if (!orderId) throw ApiError.badRequest('Order reference is required', [], 'ORDER_REQUIRED');
  const order = await Order.findById(orderId);
  if (!order) throw ApiError.notFound('Order not found');
  if (order.paymentMethod !== 'razorpay') {
    throw ApiError.badRequest('Order is not a Razorpay order', [], 'INVALID_PAYMENT_METHOD');
  }

  if (order.paymentStatus === 'paid') {
    const existingPayment = order.paymentId
      ? await Payment.findById(order.paymentId)
      : await Payment.findOne({ razorpayOrderId });
    if (existingPayment) {
      await recordVerifiedOrderLedger(order, existingPayment, 'razorpay');
    }
    return { order, payment: existingPayment };
  }

  // Prevent reusing the same razorpayPaymentId across different orders
  const duplicatePayment = await Payment.findOne({
    razorpayPaymentId,
    razorpayOrderId: { $ne: razorpayOrderId },
    status: 'success'
  });
  if (duplicatePayment) {
    throw ApiError.conflict('Duplicate Razorpay payment ID detected', 'DUPLICATE_PAYMENT');
  }

  let payment = await Payment.findOne({ razorpayOrderId });
  if (payment) {
    if (payment.orderId && String(payment.orderId) !== String(order._id)) {
      throw ApiError.conflict('Payment record belongs to a different order', 'ORDER_MISMATCH');
    }
    if (Number(payment.amount) !== Number(order.total)) {
      throw ApiError.conflict('Payment record amount does not match order total', 'AMOUNT_MISMATCH');
    }
    if (String(payment.user) !== String(order.user)) {
      throw ApiError.conflict('Payment record belongs to a different user', 'USER_MISMATCH');
    }
    if (payment.razorpayPaymentId && payment.razorpayPaymentId !== razorpayPaymentId && payment.status === 'success') {
      throw ApiError.conflict('A different payment is already recorded for this order', 'DUPLICATE_PAYMENT');
    }
  }

  const rzpPayment = await fetchAndValidateRazorpayPayment(
    razorpayOrderId,
    razorpayPaymentId,
    order.total,
    'INR'
  );

  if (payment) {
    // Atomic claim on the payment row: a duplicate callback cannot overwrite a
    // different successful payment ID or create a second ledger entry.
    const updatedPayment = await Payment.findOneAndUpdate(
      {
        _id: payment._id,
        status: { $nin: ['success', 'refunded', 'partial_refund'] },
        $or: [
          { razorpayPaymentId: null },
          { razorpayPaymentId: { $exists: false } },
          { razorpayPaymentId: razorpayPaymentId }
        ]
      },
      {
        $set: {
          orderId: order._id,
          user: order.user,
          amount: order.total,
          currency: 'INR',
          method: 'razorpay',
          razorpayPaymentId,
          ...(razorpaySignature ? { razorpaySignature } : {}),
          status: 'success',
          metadata: {
            ...(payment.metadata && typeof payment.metadata === 'object' ? payment.metadata : {}),
            paidAt: payment.metadata?.paidAt || new Date(),
            capturedAt: new Date(),
            internalOrderId: String(order._id),
            orderNumber: order.orderId,
            failureReason: null,
            gatewayResponse: rzpPayment
          }
        }
      },
      { new: true }
    );
    if (updatedPayment) {
      payment = updatedPayment;
    } else {
      payment = await Payment.findById(payment._id);
      if (!payment || payment.status !== 'success' || payment.razorpayPaymentId !== razorpayPaymentId) {
        throw ApiError.conflict('A different payment is already recorded for this order', 'DUPLICATE_PAYMENT');
      }
    }
  } else {
    try {
      payment = await Payment.create({
        orderId: order._id,
        user: order.user,
        amount: order.total,
        currency: 'INR',
        method: 'razorpay',
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature: razorpaySignature || null,
        status: 'success',
        metadata: {
          paidAt: new Date(),
          capturedAt: new Date(),
          internalOrderId: String(order._id),
          orderNumber: order.orderId,
          gatewayResponse: rzpPayment
        }
      });
    } catch (createErr) {
      if (createErr && createErr.code === 11000) {
        const existing = await Payment.findOne({ razorpayOrderId });
        if (existing && existing.status === 'success' && existing.razorpayPaymentId === razorpayPaymentId && String(existing.orderId) === String(order._id)) {
          payment = existing;
        } else {
          throw ApiError.conflict('Duplicate Razorpay payment detected', 'DUPLICATE_PAYMENT');
        }
      } else {
        throw createErr;
      }
    }
  }

  const result = await confirmPaidOrder(order, payment, 'Payment verified and confirmed');
  return { order: result.order, payment: result.payment };
};

const processOrderPaymentFromWebhook = async (razorpayOrderId, razorpayPaymentId, paymentEntity = null) => {
  const payment = await Payment.findOne({ razorpayOrderId });
  if (!payment) return null;

  if (payment.status === 'success') {
    if (payment.orderId) {
      const order = await Order.findById(payment.orderId);
      if (order && order.paymentStatus !== 'paid') {
        const result = await confirmPaidOrder(order, payment, 'Order payment reconciled via webhook');
        return result;
      }
      if (order) await recordVerifiedOrderLedger(order, payment, 'razorpay');
      return { order, payment };
    }
    return { order: null, payment };
  }

  if (payment.orderId) {
    return processOrderPayment(
      payment.orderId,
      { razorpayOrderId, razorpayPaymentId, razorpaySignature: null },
      { skipClientSignature: true }
    );
  }

  const rzpPayment = await fetchAndValidateRazorpayPayment(
    razorpayOrderId,
    razorpayPaymentId,
    payment.amount,
    payment.currency || 'INR'
  );

  payment.razorpayPaymentId = razorpayPaymentId;
  payment.status = 'success';
  payment.metadata = {
    ...(payment.metadata && typeof payment.metadata === 'object' ? payment.metadata : {}),
    paidAt: new Date(),
    capturedAt: new Date(),
    gatewayResponse: rzpPayment
  };
  payment.markModified('metadata');
  await payment.save();
  return { order: null, payment };
};

const verifyPaymentCapture = async ({ razorpayOrderId, razorpayPaymentId, razorpaySignature }) => {
  verifyRazorpayPayment(razorpayOrderId, razorpayPaymentId, razorpaySignature);

  const payment = await Payment.findOne({ razorpayOrderId });
  if (!payment) throw ApiError.notFound('Payment record not found');
  if (payment.razorpayPaymentId && payment.razorpayPaymentId !== razorpayPaymentId && payment.status === 'success') {
    throw ApiError.conflict('A different payment is already recorded for this order', 'DUPLICATE_PAYMENT');
  }

  if (payment.orderId) {
    const result = await processOrderPayment(payment.orderId, {
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature
    });
    return { verified: true, status: 'success', ...result };
  }

  const rzpPayment = await fetchAndValidateRazorpayPayment(
    razorpayOrderId,
    razorpayPaymentId,
    payment.amount,
    payment.currency || 'INR'
  );

  payment.razorpayPaymentId = razorpayPaymentId;
  payment.razorpaySignature = razorpaySignature;
  payment.status = 'success';
  payment.metadata = {
    ...(payment.metadata && typeof payment.metadata === 'object' ? payment.metadata : {}),
    paidAt: payment.metadata?.paidAt || new Date(),
    capturedAt: new Date(),
    gatewayResponse: rzpPayment
  };
  payment.markModified('metadata');
  await payment.save();
  return { verified: true, status: 'success', payment };
};

const mapRefundStatus = (status) => {
  const value = String(status || '').toLowerCase();
  if (value === 'processed') return 'completed';
  if (value === 'failed') return 'failed';
  if (value === 'pending' || value === 'processing' || value === 'created') return 'processing';
  return 'pending';
};

const updateOrderRefundState = async (payment, refundAmount) => {
  const cumulative = Math.min(Number(payment.amount || 0), Number(payment.refundAmount || 0));
  const isFull = cumulative >= Number(payment.amount || 0);
  const nextPaymentStatus = isFull ? 'refunded' : 'partial_refund';

  payment.status = nextPaymentStatus;
  await payment.save();

  const updatedOrder = await Order.findByIdAndUpdate(
    payment.order || payment.orderId,
    {
      paymentStatus: nextPaymentStatus,
      ...(isFull ? { status: 'refunded' } : {})
    },
    { new: true }
  );
  if (payment.order || payment.orderId) {
    await SubOrder.updateMany(
      { parentOrder: payment.order || payment.orderId },
      { $set: { paymentStatus: nextPaymentStatus } }
    );
  }
  if (updatedOrder && isFull) {
    const scratchCashbackService = require('./scratchCashback.service');
    await scratchCashbackService
      .onOrderCancelledOrReturned(updatedOrder, 'Order refunded')
      .catch(() => {});
  }
  return updatedOrder;
};

const processRefund = async (paymentId, amount, reason) => {
  const payment = await Payment.findById(paymentId);
  if (!payment) throw ApiError.notFound('Payment not found');

  if (!['success', 'partial_refund'].includes(payment.status)) {
    throw ApiError.badRequest('Can only refund successful payments');
  }
  if (!payment.razorpayPaymentId) {
    throw ApiError.badRequest('Payment has no Razorpay payment ID');
  }
  if (!payment.order && !payment.orderId) {
    throw ApiError.badRequest('Refund is only supported for order payments');
  }

  const refundAmount = Number(amount || payment.amount);
  if (!Number.isFinite(refundAmount) || refundAmount <= 0 || !Number.isInteger(refundAmount)) {
    throw ApiError.badRequest('Invalid refund amount');
  }
  const alreadyRefunded = Number(payment.refundAmount || 0);
  if (refundAmount > Number(payment.amount) - alreadyRefunded) {
    throw ApiError.badRequest('Refund amount exceeds the remaining refundable amount');
  }

  let rzpRefund;
  try {
    rzpRefund = await razorpay.payments.refund(payment.razorpayPaymentId, {
      amount: refundAmount,
      notes: { reason: reason || 'Customer requested refund' }
    });
  } catch (error) {
    logger.error('Razorpay refund failed:', error);
    throw ApiError.internal('Refund processing failed');
  }

  const mappedStatus = mapRefundStatus(rzpRefund.status);
  const refund = await Refund.create({
    order: payment.order || payment.orderId,
    payment: payment._id,
    user: payment.user,
    amount: refundAmount,
    reason: reason || 'Customer requested refund',
    razorpayRefundId: rzpRefund.id,
    razorpayPaymentId: payment.razorpayPaymentId,
    status: mappedStatus,
    processedAt: mappedStatus === 'completed' ? new Date() : null,
    failureReason: mappedStatus === 'failed' ? (rzpRefund.error_description || 'Refund failed at Razorpay') : null,
    metadata: { gatewayResponse: rzpRefund }
  });

  if (mappedStatus === 'completed') {
    payment.refundAmount = alreadyRefunded + refundAmount;
    payment.refundId = rzpRefund.id;
    const updatedOrder = await updateOrderRefundState(payment, refundAmount);
    try {
      const notificationService = require('./notification.service');
      const refundOrderId = updatedOrder?._id || payment.order || payment.orderId;
      const refundUserId = updatedOrder?.user || payment.user;
      if (refundUserId) {
        notificationService.sendOrderNotification(String(refundUserId), 'refund_processed', {
          orderId: String(refundOrderId || ''),
          displayOrderId: updatedOrder?.orderId || '',
          title: 'Refund processed',
          body: `Refund of ₹${(Number(refundAmount || 0) / 100).toFixed(2)} for order ${updatedOrder?.orderId || refundOrderId || ''} was processed.`
        }).catch(() => {});
      }
    } catch (_) {}
  } else if (mappedStatus === 'failed') {
    throw ApiError.badRequest('Refund failed at Razorpay');
  }

  return refund;
};

const applyRefundWebhook = async (refundEntity, event) => {
  if (!refundEntity || !refundEntity.id) return null;
  const status = mapRefundStatus(event === 'refund.failed' ? 'failed' : refundEntity.status);

  let refund = await Refund.findOne({ razorpayRefundId: refundEntity.id });
  if (!refund) {
    const payment = await Payment.findOne({ razorpayPaymentId: refundEntity.payment_id });
    if (!payment || !(payment.order || payment.orderId)) {
      logger.warn(`Refund webhook ignored: no matching payment/order for ${refundEntity.id}`);
      return null;
    }
    refund = await Refund.create({
      order: payment.order || payment.orderId,
      payment: payment._id,
      user: payment.user,
      amount: Number(refundEntity.amount || 0),
      reason: 'Razorpay refund',
      razorpayRefundId: refundEntity.id,
      razorpayPaymentId: refundEntity.payment_id,
      status,
      processedAt: status === 'completed' ? (refundEntity.created_at ? new Date(refundEntity.created_at * 1000) : new Date()) : null,
      failureReason: status === 'failed' ? (refundEntity.error_description || 'Refund failed at Razorpay') : null,
      metadata: { gatewayResponse: refundEntity }
    });
  } else if (refund.status !== status) {
    refund.status = status;
    if (status === 'completed') refund.processedAt = new Date();
    if (status === 'failed') refund.failureReason = refundEntity.error_description || 'Refund failed at Razorpay';
    refund.metadata = { ...(refund.metadata || {}), gatewayResponse: refundEntity };
    await refund.save();
  }

  if (status === 'completed') {
    const payment = await Payment.findById(refund.payment);
    if (!payment) return refund;
    const completedRefunds = await Refund.find({ payment: payment._id, status: 'completed' }).lean();
    const totalRefunded = completedRefunds.reduce((sum, r) => sum + Number(r.amount || 0), 0);
    const capped = Math.min(Number(payment.amount || 0), totalRefunded);
    if (capped !== Number(payment.refundAmount || 0) || payment.status !== (capped >= Number(payment.amount || 0) ? 'refunded' : 'partial_refund')) {
      payment.refundAmount = capped;
      payment.refundId = refund.razorpayRefundId || payment.refundId;
      const updatedOrder = await updateOrderRefundState(payment, capped);
      try {
        const notificationService = require('./notification.service');
        const refundUserId = updatedOrder?.user || payment.user;
        if (refundUserId) {
          notificationService.sendOrderNotification(String(refundUserId), 'refund_processed', {
            orderId: String(updatedOrder?._id || payment.order || payment.orderId || ''),
            displayOrderId: updatedOrder?.orderId || '',
            title: 'Refund processed',
            body: `Refund of ₹${(Number(refund.amount || 0) / 100).toFixed(2)} for order ${updatedOrder?.orderId || ''} was processed.`
          }).catch(() => {});
        }
      } catch (_) {}
    }
  }
  return refund;
};

const getPaymentById = async (paymentId) => {
  const payment = await Payment.findById(paymentId)
    .populate('order', 'orderId total')
    .populate('user', 'name email');
  if (!payment) throw ApiError.notFound('Payment not found');
  return payment;
};

const getPaymentsByUser = async (userId, query = {}) => {
  const { page, limit, skip } = getPagination(query);

  const [payments, total] = await Promise.all([
    Payment.find({ user: userId })
      .populate('order', 'orderId total status')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Payment.countDocuments({ user: userId })
  ]);

  return { payments, pagination: calculatePagination(page, limit, total) };
};

const verifyWebhookSignature = (body, signature) => {
  const secret = config.razorpay.webhookSecret;
  if (!secret || !signature || typeof signature !== 'string') return false;
  const payload = Buffer.isBuffer(body)
    ? body
    : (typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(JSON.stringify(body || {}), 'utf8'));
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  const expectedBuf = Buffer.from(expectedSignature, 'utf8');
  const sigBuf = Buffer.from(signature.trim(), 'utf8');
  return expectedBuf.length === sigBuf.length && crypto.timingSafeEqual(expectedBuf, sigBuf);
};

const escapeHtml = (str) => String(str || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const renderCheckoutHtmlPage = (sessionToken) => {
  const session = verifyCheckoutSession(sessionToken);
  const publicConfig = {
    key: config.razorpay.keyId,
    amount: session.amount,
    currency: session.currency || 'INR',
    name: session.name || 'E-Commerce Checkout',
    description: session.description || 'Payment',
    order_id: session.razorpayOrderId,
    prefill: session.prefill || {},
    sessionToken
  };
  const safeJson = JSON.stringify(publicConfig).replace(/</g, '\\u003c');
  const amountDisplay = (Number(session.amount || 0) / 100).toFixed(2);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Razorpay Secure Checkout - ${escapeHtml(publicConfig.name)}</title>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f7fb; margin: 0; display: flex; align-items: center; justify-content: center; min-height: 100vh; color: #1e293b; }
    .card { background: #fff; border-radius: 16px; box-shadow: 0 10px 30px rgba(15, 23, 42, 0.08); padding: 32px; max-width: 440px; width: 92%; text-align: center; }
    h1 { font-size: 20px; margin: 0 0 8px; }
    p { font-size: 14px; color: #64748b; margin: 0 0 20px; line-height: 1.5; }
    .amount { font-size: 28px; font-weight: 700; color: #0f172a; margin: 12px 0 20px; }
    .btn { background: #4f46e5; color: #fff; border: none; border-radius: 10px; padding: 14px 24px; font-size: 15px; font-weight: 600; cursor: pointer; width: 100%; }
    .btn:disabled { opacity: 0.6; cursor: not-allowed; }
    .status { margin-top: 16px; padding: 12px; border-radius: 10px; font-size: 13px; display: none; }
    .status.ok { display: block; background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; }
    .status.err { display: block; background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }
    .status.info { display: block; background: #eff6ff; color: #1e40af; border: 1px solid #bfdbfe; }
    .meta { font-size: 12px; color: #94a3b8; margin-top: 16px; word-break: break-all; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(publicConfig.name)}</h1>
    <p>${escapeHtml(publicConfig.description)}</p>
    <div class="amount">&#8377;${escapeHtml(amountDisplay)}</div>
    <button id="payBtn" class="btn" onclick="openCheckout()">Pay Now with Razorpay</button>
    <div id="statusBox" class="status info">Initializing Razorpay Checkout...</div>
    <div class="meta">Order Ref: ${escapeHtml(publicConfig.order_id)}</div>
  </div>
  <script>
    const cfg = ${safeJson};
    const statusBox = document.getElementById('statusBox');
    const payBtn = document.getElementById('payBtn');

    function setStatus(type, msg) {
      statusBox.className = 'status ' + type;
      statusBox.textContent = msg;
    }

    async function notifyEvent(event, reason) {
      try {
        await fetch('/api/v1/payments/checkout-event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session: cfg.sessionToken, event: event, reason: reason || '' })
        });
      } catch (_) {}
    }

    function openCheckout() {
      if (typeof Razorpay === 'undefined') {
        setStatus('err', 'Unable to load Razorpay Checkout script. Please check internet connection and reload.');
        return;
      }
      payBtn.disabled = true;
      setStatus('info', 'Razorpay Checkout is open. Complete your payment in the popup window.');

      const options = {
        key: cfg.key,
        amount: cfg.amount,
        currency: cfg.currency,
        name: cfg.name,
        description: cfg.description,
        order_id: cfg.order_id,
        prefill: cfg.prefill,
        theme: { color: '#4f46e5' },
        handler: async function (response) {
          setStatus('info', 'Verifying payment signature with server...');
          try {
            const res = await fetch('/api/v1/payments/checkout-verify', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                session: cfg.sessionToken,
                razorpayOrderId: response.razorpay_order_id,
                razorpayPaymentId: response.razorpay_payment_id,
                razorpaySignature: response.razorpay_signature
              })
            });
            const data = await res.json();
            if (res.ok && data.success) {
              setStatus('ok', 'Payment verified and confirmed! You can now return to the application.');
              payBtn.style.display = 'none';
            } else {
              payBtn.disabled = false;
              setStatus('err', data.message || 'Payment verification failed.');
            }
          } catch (e) {
            payBtn.disabled = false;
            setStatus('err', 'Network error while verifying payment: ' + e.message);
          }
        },
        modal: {
          ondismiss: function () {
            payBtn.disabled = false;
            setStatus('err', 'Payment cancelled or window closed. Click Pay Now to try again.');
            notifyEvent('cancelled', 'Checkout modal dismissed by user');
          }
        }
      };

      const rzp = new Razorpay(options);
      rzp.on('payment.failed', function (response) {
        payBtn.disabled = false;
        const msg = (response && response.error && response.error.description) || 'Payment failed';
        setStatus('err', msg + ' Click Pay Now to retry.');
        notifyEvent('failed', msg);
      });
      rzp.open();
    }

    window.addEventListener('load', function () {
      setTimeout(openCheckout, 250);
    });
  </script>
</body>
</html>`;
};

const verifyHostedCheckoutPayment = async (sessionToken, { razorpayOrderId, razorpayPaymentId, razorpaySignature }) => {
  const session = verifyCheckoutSession(sessionToken);
  if (session.razorpayOrderId !== razorpayOrderId) {
    throw ApiError.badRequest('Razorpay order ID mismatch for checkout session', [], 'ORDER_MISMATCH');
  }

  verifyRazorpayPayment(razorpayOrderId, razorpayPaymentId, razorpaySignature);

  if (session.flow === 'subscription') {
    const subscriptionService = require('./subscription.service');
    const subscription = await subscriptionService.activateSubscription(session.subscriptionId || null, {
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature
    });
    return { flow: 'subscription', verified: true, status: 'success', subscription };
  }

  if (session.orderId) {
    const result = await processOrderPayment(session.orderId, {
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature
    });
    return { flow: 'order', verified: true, status: 'success', ...result };
  }

  const rzpPayment = await fetchAndValidateRazorpayPayment(
    razorpayOrderId,
    razorpayPaymentId,
    session.amount,
    session.currency || 'INR'
  );

  const duplicatePayment = await Payment.findOne({
    razorpayPaymentId,
    razorpayOrderId: { $ne: razorpayOrderId },
    status: 'success'
  });
  if (duplicatePayment) {
    throw ApiError.conflict('Duplicate Razorpay payment ID detected', 'DUPLICATE_PAYMENT');
  }

  const payment = await Payment.findOneAndUpdate(
    { razorpayOrderId },
    {
      $set: {
        user: session.userId,
        amount: session.amount,
        currency: session.currency || 'INR',
        method: 'razorpay',
        razorpayPaymentId,
        razorpaySignature,
        status: 'success',
        metadata: {
          paidAt: new Date(),
          lastEvent: 'verified',
          failureReason: null,
          gatewayResponse: rzpPayment
        }
      }
    },
    { upsert: true, new: true }
  );

  return { flow: 'order', verified: true, status: 'success', payment };
};

const recordHostedCheckoutEvent = async (sessionToken, event, reason = '') => {
  const session = verifyCheckoutSession(sessionToken);
  const nextStatus = event === 'failed' ? 'failed' : 'pending';
  const cleanReason = reason ? String(reason).slice(0, 300) : (event === 'cancelled' ? 'Cancelled by user' : 'Payment failed');

  if (session.flow === 'subscription') {
    const subPayment = await SubscriptionPayment.findOne({ razorpayOrderId: session.razorpayOrderId });
    if (subPayment && subPayment.status !== 'success') {
      subPayment.status = nextStatus;
      subPayment.metadata = {
        ...(subPayment.metadata || {}),
        lastEvent: event,
        failureReason: cleanReason
      };
      await subPayment.save();
    }
    return { flow: 'subscription', status: subPayment?.status || nextStatus };
  }

  const payment = await Payment.findOne({ razorpayOrderId: session.razorpayOrderId });
  if (payment && payment.status !== 'success') {
    payment.status = nextStatus;
    payment.metadata = {
      ...(payment.metadata && typeof payment.metadata === 'object' ? payment.metadata : {}),
      lastEvent: event,
      failureReason: cleanReason
    };
    payment.markModified('metadata');
    await payment.save();
  }
  return { flow: 'order', status: payment?.status || nextStatus };
};

const getCheckoutStatusForUser = async (razorpayOrderId, userId, options = {}) => {
  // 1. Check SubscriptionPayment ownership & status
  const subPayment = await SubscriptionPayment.findOne({ razorpayOrderId });
  if (subPayment) {
    const seller = await Seller.findById(subPayment.sellerId);
    if (!seller || String(seller.userId) !== String(userId)) {
      throw ApiError.forbidden('You do not have permission to view this payment');
    }

    if (options.reconcile !== false && subPayment.status !== 'success') {
      try {
        const orderPayments = await razorpay.orders.fetchPayments(razorpayOrderId);
        const items = orderPayments?.items || [];
        const captured = items.find((p) => p.status === 'captured');
        if (captured) {
          const subscriptionService = require('./subscription.service');
          await subscriptionService.activateSubscriptionFromWebhook(razorpayOrderId, captured.id, captured);
        } else {
          const failed = items.find((p) => p.status === 'failed');
          if (failed && subPayment.status !== 'failed') {
            subPayment.status = 'failed';
            subPayment.metadata = {
              ...(subPayment.metadata || {}),
              failureReason: failed.error_description || 'Payment failed'
            };
            await subPayment.save();
            try {
              require('./notification.service').sendToRole(['admin', 'super_admin', 'finance'], {
                title: 'Payment failure',
                body: `Subscription payment failed for ${subPayment.planName || 'a seller plan'}.`,
                type: 'payment_update',
                clickAction: 'subscriptions',
                data: { event: 'payment_failed', entity: 'SubscriptionPayment', entityId: subPayment._id, action: 'payment_failed' },
                dedupeKey: `admin_sub_payment_failed:${razorpayOrderId}`
              }).catch(() => {});
            } catch (_) {}
          }
        }
      } catch (err) {
        logger.warn(`Subscription reconcile check skipped for ${razorpayOrderId}: ${err.message}`);
      }
    }

    const refreshedPayment = await SubscriptionPayment.findOne({ razorpayOrderId }).lean();
    const subscription = refreshedPayment?.subscriptionId
      ? await SellerSubscription.findById(refreshedPayment.subscriptionId).lean()
      : await SellerSubscription.findOne({ razorpayOrderId }).lean();

    const meta = refreshedPayment?.metadata || {};
    const status = refreshedPayment?.status === 'success' || subscription?.status === 'active'
      ? 'success'
      : (meta.lastEvent === 'cancelled' && refreshedPayment?.status === 'pending'
          ? 'cancelled'
          : (refreshedPayment?.status || 'created'));

    return {
      flow: 'subscription',
      razorpayOrderId,
      razorpayPaymentId: refreshedPayment?.razorpayPaymentId || null,
      status,
      verified: status === 'success',
      failureReason: meta.failureReason || null,
      subscription
    };
  }

  // 2. Check Product Order Payment ownership & status
  const payment = await Payment.findOne({ razorpayOrderId });
  if (!payment) {
    throw ApiError.notFound('Payment session not found');
  }
  if (String(payment.user) !== String(userId)) {
    throw ApiError.forbidden('You do not have permission to view this payment');
  }

  if (options.reconcile !== false && payment.status !== 'success') {
    try {
      const orderPayments = await razorpay.orders.fetchPayments(razorpayOrderId);
      const items = orderPayments?.items || [];
      const captured = items.find((p) => p.status === 'captured');
      if (captured) {
        await processOrderPaymentFromWebhook(razorpayOrderId, captured.id, captured);
      } else {
        const failed = items.find((p) => p.status === 'failed');
        if (failed && payment.status !== 'failed') {
          payment.status = 'failed';
          payment.metadata = {
            ...(payment.metadata && typeof payment.metadata === 'object' ? payment.metadata : {}),
            failureReason: failed.error_description || 'Payment failed'
          };
          payment.markModified('metadata');
          await payment.save();
          if (payment.orderId) {
            await Order.updateOne(
              { _id: payment.orderId, paymentStatus: { $nin: ['paid', 'refunded', 'partial_refund'] } },
              { $set: { paymentStatus: 'failed' } }
            );
            await SubOrder.updateMany(
              { parentOrder: payment.orderId, paymentStatus: { $nin: ['paid', 'refunded', 'partial_refund'] } },
              { $set: { paymentStatus: 'failed' } }
            );
          }
          try {
            const notificationService = require('./notification.service');
            const failedOrderRef = payment.orderId ? String(payment.orderId) : razorpayOrderId;
            if (payment.user) {
              notificationService.sendOrderNotification(String(payment.user), 'payment_failed', {
                orderId: failedOrderRef,
                title: 'Payment failed',
                body: 'Your payment failed. Please open the order and try again.',
                dedupeKey: `payment_failed:${razorpayOrderId}`
              }).catch(() => {});
            }
            notificationService.sendToRole(['admin', 'super_admin', 'finance'], {
              title: 'Payment failure',
              body: `Payment failed for order ${failedOrderRef}.`,
              type: 'payment_update',
              clickAction: 'order_detail',
              data: { orderId: failedOrderRef, event: 'payment_failed', entity: 'Payment', entityId: payment._id, action: 'payment_failed' },
              dedupeKey: `admin_payment_failed:${razorpayOrderId}`
            }).catch(() => {});
          } catch (_) {}
        }
      }
    } catch (err) {
      logger.warn(`Order payment reconcile check skipped for ${razorpayOrderId}: ${err.message}`);
    }
  }

  const latestPayment = await Payment.findOne({ razorpayOrderId }).select('+razorpaySignature').lean();
  const meta = latestPayment?.metadata || {};
  const isCancelled = latestPayment?.status === 'pending' &&
    meta.lastEvent === 'cancelled';

  return {
    flow: 'order',
    razorpayOrderId,
    razorpayPaymentId: latestPayment?.razorpayPaymentId || null,
    razorpaySignature: latestPayment?.razorpaySignature || null,
    orderId: latestPayment?.orderId ? String(latestPayment.orderId) : null,
    status: latestPayment?.status === 'success'
      ? 'success'
      : (isCancelled ? 'cancelled' : (latestPayment?.status || 'created')),
    verified: latestPayment?.status === 'success',
    failureReason: meta.failureReason || null
  };
};

module.exports = {
  createRazorpayOrder,
  getOrCreateOrderPaymentSession,
  verifyRazorpayPayment,
  processOrderPayment,
  processOrderPaymentFromWebhook,
  verifyPaymentCapture,
  recordVerifiedOrderLedger,
  applyRefundWebhook,
  signCheckoutSession,
  verifyCheckoutSession,
  resolveHostedCheckoutWebsiteOrigin,
  getCheckoutSessionPublicInfo,
  buildCheckoutUrl,
  renderCheckoutHtmlPage,
  verifyHostedCheckoutPayment,
  recordHostedCheckoutEvent,
  getCheckoutStatusForUser,
  processRefund,
  getPaymentById,
  getPaymentsByUser,
  verifyWebhookSignature
};
