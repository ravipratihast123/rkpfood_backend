const router = require('express').Router();
const { verifyJWT, requireRole, attachSeller } = require('../middleware/auth.middleware');
const { locationLimiter } = require('../middleware/rateLimiter.middleware');
const deliveryController = require('../controllers/delivery.controller');

router.use(verifyJWT);

// Delivery partner endpoints
router.get('/profile', requireRole('delivery_man'), deliveryController.getProfile);
router.put('/profile', requireRole('delivery_man'), deliveryController.updateProfile);
router.put('/availability', requireRole('delivery_man'), deliveryController.updateAvailability);
router.get('/assigned', requireRole('delivery_man'), deliveryController.listAssigned);
router.get('/history', requireRole('delivery_man'), deliveryController.listHistory);

// Active partners list for assignment (seller/admin/ops). Minimal partner data only.
router.get('/partners', requireRole('seller', 'admin', 'super_admin', 'operations'), deliveryController.listPartners);
router.post('/:id/location', requireRole('delivery_man'), locationLimiter, deliveryController.updateLocation);
router.post('/:id/accept', requireRole('delivery_man'), deliveryController.accept);
router.post('/:id/pickup', requireRole('delivery_man'), deliveryController.pickup);
router.post('/:id/status', requireRole('delivery_man'), deliveryController.updateStatus);
router.post('/:id/verify-otp', requireRole('delivery_man'), deliveryController.verifyOtp);
router.post('/:id/fail', requireRole('delivery_man'), deliveryController.fail);
router.post('/:id/cod-qr', requireRole('delivery_man', 'seller', 'admin', 'super_admin', 'operations', 'customer'), deliveryController.ensureCodQr);

// Assignment endpoint (admin/seller/ops)
router.post('/assign/:id', requireRole('admin', 'super_admin', 'operations', 'seller'), deliveryController.assign);

module.exports = router;