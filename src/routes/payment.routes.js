/**
 * @file Payment Routes
 */
const router = require('express').Router();
const paymentController = require('../controllers/payment.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');

// Hosted browser checkout endpoints (secured via signed session JWT & Razorpay HMAC signature)
router.get('/checkout-session', paymentController.getCheckoutSession);
router.get('/checkout', paymentController.getCheckoutPage);
router.post('/checkout-verify', paymentController.verifyHostedCheckout);
router.post('/checkout-event', paymentController.recordHostedCheckoutEvent);

router.use(verifyJWT);

router.post('/create-order', paymentController.createPaymentOrder);
router.post('/verify', paymentController.verifyPayment);
router.get('/checkout-status/:razorpayOrderId', paymentController.getCheckoutStatus);
router.get('/my-payments', paymentController.getUserPayments);
router.get('/:id', paymentController.getPaymentById);

// Admin
router.post('/refund', requireRole('admin', 'super_admin', 'finance'), paymentController.processRefund);

module.exports = router;
