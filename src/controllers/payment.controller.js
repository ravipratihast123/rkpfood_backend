/**
 * @file Payment Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const paymentService = require('../services/payment.service');

const createPaymentOrder = catchAsync(async (req, res) => {
  const { amount, currency, receipt, notes, orderId, description } = req.body;
  const origin = `${req.protocol}://${req.get('host')}`;
  const order = await paymentService.createRazorpayOrder(amount, currency || 'INR', receipt, notes, {
    userId: req.user._id,
    orderId: orderId || null,
    origin,
    description: description || 'Order Payment',
    prefill: {
      name: req.user?.name || '',
      email: req.user?.email || '',
      contact: req.user?.phone || ''
    }
  });
  ApiResponse.success(res, 'Payment order created', order, 201);
});

const verifyPayment = catchAsync(async (req, res) => {
  const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body;
  const result = await paymentService.verifyPaymentCapture({
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature
  });
  ApiResponse.success(res, 'Payment verified', result);
});

const getCheckoutSession = catchAsync(async (req, res) => {
  const info = paymentService.getCheckoutSessionPublicInfo(req.query.session);
  ApiResponse.success(res, 'Checkout session fetched', info);
});

const getCheckoutPage = catchAsync(async (req, res) => {
  const sessionToken = req.query.session;
  // Validate session first so invalid/expired tokens still return clean 400/401.
  paymentService.verifyCheckoutSession(sessionToken);
  const origin = `${req.protocol}://${req.get('host')}`;
  const websiteOrigin = paymentService.resolveHostedCheckoutWebsiteOrigin(origin);
  if (websiteOrigin) {
    return res.redirect(302, `${websiteOrigin}/razorpay-checkout?session=${encodeURIComponent(sessionToken)}`);
  }
  const html = paymentService.renderCheckoutHtmlPage(sessionToken);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.status(200).send(html);
});

const verifyHostedCheckout = catchAsync(async (req, res) => {
  const { session, razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body || {};
  const result = await paymentService.verifyHostedCheckoutPayment(session, {
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature
  });
  ApiResponse.success(res, 'Payment verified successfully', result);
});

const recordHostedCheckoutEvent = catchAsync(async (req, res) => {
  const { session, event, reason } = req.body || {};
  const result = await paymentService.recordHostedCheckoutEvent(session, event, reason);
  ApiResponse.success(res, 'Checkout event recorded', result);
});

const getCheckoutStatus = catchAsync(async (req, res) => {
  const reconcile = req.query.reconcile === 'true';
  const result = await paymentService.getCheckoutStatusForUser(
    req.params.razorpayOrderId,
    req.user._id,
    { reconcile }
  );
  ApiResponse.success(res, 'Payment status fetched', result);
});

const getPaymentById = catchAsync(async (req, res) => {
  const payment = await paymentService.getPaymentById(req.params.id);
  ApiResponse.success(res, 'Payment fetched', payment);
});

const getUserPayments = catchAsync(async (req, res) => {
  const payments = await paymentService.getPaymentsByUser(req.user._id, req.query);
  ApiResponse.success(res, 'Payments fetched', payments.payments || payments.data || [], 200, payments.pagination);
});

const processRefund = catchAsync(async (req, res) => {
  const { paymentId, amount, reason } = req.body;
  const refund = await paymentService.processRefund(paymentId, amount, reason);
  ApiResponse.success(res, 'Refund processed', refund);
});

module.exports = {
  createPaymentOrder,
  verifyPayment,
  getCheckoutSession,
  getCheckoutPage,
  verifyHostedCheckout,
  recordHostedCheckoutEvent,
  getCheckoutStatus,
  getPaymentById,
  getUserPayments,
  processRefund
};
