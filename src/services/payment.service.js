/**
 * @file Payment Service
 * @description Razorpay order creation, payment verification (HMAC SHA256), refund processing
 */

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { razorpay } = require('../config/razorpay');
const config = require('../config');
const { Payment, Order, Refund, SubscriptionPayment, SellerSubscription, Seller } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');
const logger = require('../utils/logger');

const SUPPORTED_CURRENCIES = ['INR'];

const wrapRazorpayError = (err, fallbackMessage = 'Payment gateway error') => {
  const desc = err?.error?.description || err?.message || fallbackMessage;
  const status = Number(err?.statusCode) || 502;
  logger.error('Razorpay API failure:', { status, desc });
  if (status >= 400 && status < 500) {
    return ApiError.badRequest(`Payment gateway error: ${desc}`, [], 'PAYMENT_GATEWAY_ERROR');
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

const buildCheckoutUrl = (sessionToken, origin = null) => {
  const baseOrigin = (origin && /^https?:\/\//i.test(origin) ? origin : config.urls.backend || 'http://localhost:5000').replace(/\/+$/, '');
  return `${baseOrigin}/api/v1/payments/checkout?session=${encodeURIComponent(sessionToken)}`;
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
    name: meta.name || 'ShopEase Checkout',
    description: meta.description || `Order Payment (${order.receipt || order.id})`,
    prefill: meta.prefill || {}
  });
  const checkoutUrl = buildCheckoutUrl(sessionToken, meta.origin || null);

  return {
    ...order,
    razorpayOrderId: order.id,
    keyId: config.razorpay.keyId,
    sessionToken,
    checkoutUrl
  };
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

  if (rzpPayment.order_id && rzpPayment.order_id !== razorpayOrderId) {
    throw ApiError.badRequest('Payment order ID mismatch', [], 'ORDER_MISMATCH');
  }
  if (Number(rzpPayment.amount) !== Number(expectedAmount)) {
    throw ApiError.badRequest('Payment amount mismatch', [], 'AMOUNT_MISMATCH');
  }
  if (expectedCurrency && String(rzpPayment.currency).toUpperCase() !== String(expectedCurrency).toUpperCase()) {
    throw ApiError.badRequest('Payment currency mismatch', [], 'CURRENCY_MISMATCH');
  }
  if (!['captured', 'authorized'].includes(rzpPayment.status)) {
    throw ApiError.badRequest(`Payment is not completed (status: ${rzpPayment.status})`, [], 'PAYMENT_NOT_CAPTURED');
  }
  return rzpPayment;
};

const processOrderPayment = async (orderId, paymentDetails, options = {}) => {
  const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = paymentDetails;

  if (!options.skipClientSignature) {
    verifyRazorpayPayment(razorpayOrderId, razorpayPaymentId, razorpaySignature);
  }

  const order = await Order.findById(orderId);
  if (!order) throw ApiError.notFound('Order not found');

  if (order.paymentStatus === 'paid') {
    const existingPayment = order.paymentId
      ? await Payment.findById(order.paymentId)
      : await Payment.findOne({ razorpayOrderId });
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

  const rzpPayment = await fetchAndValidateRazorpayPayment(
    razorpayOrderId,
    razorpayPaymentId,
    order.total,
    'INR'
  );

  let payment = await Payment.findOne({ razorpayOrderId });
  if (payment) {
    payment.orderId = order._id;
    payment.razorpayPaymentId = razorpayPaymentId;
    if (razorpaySignature) payment.razorpaySignature = razorpaySignature;
    payment.status = 'success';
    payment.method = 'razorpay';
    payment.metadata = {
      ...(payment.metadata && typeof payment.metadata === 'object' ? payment.metadata : {}),
      paidAt: payment.metadata?.paidAt || new Date(),
      gatewayResponse: rzpPayment
    };
    payment.markModified('metadata');
    await payment.save();
  } else {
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
        gatewayResponse: rzpPayment
      }
    });
  }

  order.paymentStatus = 'paid';
  order.paymentId = payment._id;
  order.status = 'confirmed';
  order.statusHistory.push({
    status: 'confirmed',
    timestamp: new Date(),
    note: 'Payment verified and confirmed'
  });
  await order.save();

  const scratchCashbackService = require('./scratchCashback.service');
  await scratchCashbackService.unlockScratchCardsForOrder(order._id, 'order_paid').catch(() => {});

  try {
    require('./notification.service').sendOrderNotification(String(order.user), 'payment_success', {
      orderId: String(order._id),
      displayOrderId: order.orderId,
      title: 'Payment successful',
      body: `Payment for order ${order.orderId} was successful.`
    }).catch(() => {});
  } catch (_) {}

  return { order, payment };
};

const processOrderPaymentFromWebhook = async (razorpayOrderId, razorpayPaymentId, paymentEntity = null) => {
  const payment = await Payment.findOne({ razorpayOrderId });
  if (!payment) return null;

  if (payment.status === 'success') {
    if (payment.orderId) {
      const order = await Order.findById(payment.orderId);
      if (order && order.paymentStatus !== 'paid') {
        order.paymentStatus = 'paid';
        order.paymentId = payment._id;
        order.status = 'confirmed';
        order.statusHistory.push({
          status: 'confirmed',
          timestamp: new Date(),
          note: 'Order payment reconciled via webhook'
        });
        await order.save();
        const scratchCashbackService = require('./scratchCashback.service');
        await scratchCashbackService.unlockScratchCardsForOrder(order._id, 'order_paid').catch(() => {});
        try {
          require('./notification.service').sendOrderNotification(String(order.user), 'payment_success', {
            orderId: String(order._id),
            displayOrderId: order.orderId,
            title: 'Payment successful',
            body: `Payment for order ${order.orderId} was successful.`
          }).catch(() => {});
        } catch (_) {}
      }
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
    gatewayResponse: paymentEntity || rzpPayment
  };
  payment.markModified('metadata');
  await payment.save();
  return { order: null, payment };
};

const processRefund = async (paymentId, amount, reason) => {
  const payment = await Payment.findById(paymentId);
  if (!payment) throw ApiError.notFound('Payment not found');

  if (payment.status !== 'success') {
    throw ApiError.badRequest('Can only refund successful payments');
  }

  const refundAmount = amount || payment.amount;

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

  const refund = await Refund.create({
    order: payment.order,
    payment: payment._id,
    user: payment.user,
    amount: refundAmount,
    reason: reason || 'Customer requested refund',
    razorpayRefundId: rzpRefund.id,
    status: 'processed'
  });

  payment.status = refundAmount === payment.amount ? 'refunded' : 'partial_refund';
  await payment.save();

  // Update order
  const updatedOrder = await Order.findByIdAndUpdate(
    payment.order || payment.orderId,
    {
      paymentStatus: refundAmount === payment.amount ? 'refunded' : 'partial_refund',
      ...(refundAmount === payment.amount ? { status: 'refunded' } : {})
    },
    { new: true }
  );
  if (updatedOrder) {
    const scratchCashbackService = require('./scratchCashback.service');
    await scratchCashbackService
      .onOrderCancelledOrReturned(updatedOrder, reason || 'Order refunded')
      .catch(() => {});
  }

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
  const expectedSignature = crypto
    .createHmac('sha256', config.razorpay.webhookSecret)
    .update(JSON.stringify(body))
    .digest('hex');

  return expectedSignature === signature;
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
        const captured = items.find((p) => p.status === 'captured' || p.status === 'authorized');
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
      const captured = items.find((p) => p.status === 'captured' || p.status === 'authorized');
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
  verifyRazorpayPayment,
  processOrderPayment,
  processOrderPaymentFromWebhook,
  signCheckoutSession,
  verifyCheckoutSession,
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
