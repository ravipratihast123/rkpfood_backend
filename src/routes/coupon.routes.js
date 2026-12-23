/**
 * @file Coupon Routes
 */
const router = require('express').Router();
const couponController = require('../controllers/coupon.controller');
const { verifyJWT, requireRole, attachSeller } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const couponValidator = require('../validators/coupon.validator');
const { getSellerSubscription, requireActiveSubscription, checkCouponLimit } = require('../middleware/subscription.middleware');

// Customer
router.get('/available', verifyJWT, couponController.getAvailableCoupons);
router.post('/validate', verifyJWT, validate(couponValidator.applyCoupon), couponController.validateCoupon);
router.post('/apply', verifyJWT, validate(couponValidator.applyCoupon), couponController.applyCoupon);
router.post('/remove', verifyJWT, couponController.removeCoupon);

// Admin (must be declared before parametrized /:id seller routes)
const adminOnly = [verifyJWT, requireRole('admin', 'super_admin', 'operations', 'finance')];
router.get('/admin/all', ...adminOnly, couponController.getAdminCoupons);
router.get('/admin/analytics', ...adminOnly, couponController.adminGetCouponAnalytics);
router.get('/admin/redemptions', ...adminOnly, couponController.adminGetRedemptions);
router.get('/admin/report/export', ...adminOnly, couponController.adminExportCoupons);
router.get('/admin/generate-code', ...adminOnly, couponController.adminGenerateCode);
router.post('/admin', verifyJWT, requireRole('admin', 'super_admin'), validate(couponValidator.createCoupon), couponController.adminCreateCoupon);
router.post('/admin/bulk', verifyJWT, requireRole('admin', 'super_admin'), validate(couponValidator.bulkCreateCoupons), couponController.adminBulkCreateCoupons);
router.put('/admin/:id', verifyJWT, requireRole('admin', 'super_admin'), validate(couponValidator.updateCoupon), couponController.adminUpdateCoupon);
router.patch('/admin/:id/status', verifyJWT, requireRole('admin', 'super_admin'), couponController.adminToggleCouponStatus);
router.post('/admin/:id/duplicate', verifyJWT, requireRole('admin', 'super_admin'), couponController.adminDuplicateCoupon);
router.delete('/admin/:id', verifyJWT, requireRole('admin', 'super_admin'), couponController.adminDeleteCoupon);

// Seller
router.post('/',
  verifyJWT, requireRole('seller'),
  getSellerSubscription, requireActiveSubscription, checkCouponLimit,
  validate(couponValidator.createCoupon),
  couponController.createCoupon
);

router.put('/:id',
  verifyJWT, requireRole('seller'), attachSeller,
  validate(couponValidator.updateCoupon),
  couponController.updateCoupon
);

router.delete('/:id',
  verifyJWT, requireRole('seller'), attachSeller,
  couponController.deleteCoupon
);

router.get('/seller/my-coupons',
  verifyJWT, requireRole('seller'), attachSeller,
  couponController.getSellerCoupons
);

module.exports = router;
