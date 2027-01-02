/**
 * @file Order Routes
 */
const router = require('express').Router();
const orderController = require('../controllers/order.controller');
const { verifyJWT, requireRole, attachSeller } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const orderValidator = require('../validators/order.validator');

router.use(verifyJWT);

// Specific routes (must be before /:id)
router.get('/', requireRole('customer'), orderController.getUserOrders);
router.get('/my-orders', requireRole('customer'), orderController.getUserOrders);
router.get('/seller/orders', requireRole('seller'), attachSeller, orderController.getSellerOrders);
router.get('/seller/my-orders', requireRole('seller'), attachSeller, orderController.getSellerOrders);
router.get('/admin/all', requireRole('admin', 'super_admin', 'operations'), orderController.getAllOrders);
router.get('/order-id/:orderId', requireRole('customer'), orderController.getOrderByOrderId);

// Live delivery tracking (authorization is enforced per role inside the service)
router.get('/:id/delivery-tracking', orderController.getDeliveryTracking);
router.get('/:id/delivery-route', orderController.getDeliveryRoute);

// Customer actions
router.post('/', requireRole('customer'), validate(orderValidator.createOrder), orderController.createOrder);
router.post('/verify-payment', requireRole('customer'), validate(orderValidator.verifyPayment), orderController.verifyPayment);
router.post('/:id/cancel', requireRole('customer'), orderController.cancelOrder);

// Seller & Admin status update actions
router.post('/:orderId/pack', requireRole('seller', 'admin', 'super_admin', 'operations'), orderController.packOrder);
router.put('/seller/:id/status', requireRole('seller', 'admin', 'super_admin'), validate(orderValidator.updateOrderStatus), orderController.updateOrderStatus);
router.put('/:id/status', requireRole('seller', 'admin', 'super_admin'), validate(orderValidator.updateOrderStatus), orderController.updateOrderStatus);
router.put('/:id/payment-status', requireRole('seller', 'admin', 'super_admin', 'operations'), orderController.updatePaymentStatus);

// Parametrized get by ID (must be after specific sub-routes)
router.get('/:id', requireRole('customer'), orderController.getOrderById);

module.exports = router;
