/**
 * @file Subscription Routes
 */
const router = require('express').Router();
const subscriptionController = require('../controllers/subscription.controller');
const { verifyJWT, requireRole, attachSeller } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const subscriptionValidator = require('../validators/subscription.validator');

// Public — list active plans
router.get('/plans', subscriptionController.getPlans);
router.get('/plans/:id', subscriptionController.getPlanById);

// Seller subscription routes
router.get('/seller/current', verifyJWT, requireRole('seller'), attachSeller, subscriptionController.getCurrentSubscription);
router.get('/seller/usage', verifyJWT, requireRole('seller'), attachSeller, subscriptionController.getSubscriptionUsage);
router.get('/seller/history', verifyJWT, requireRole('seller'), attachSeller, subscriptionController.getSubscriptionHistory);
router.get('/seller/invoices', verifyJWT, requireRole('seller'), attachSeller, subscriptionController.getSubscriptionInvoices);

router.post('/seller/checkout',
  verifyJWT, requireRole('seller'), attachSeller,
  validate(subscriptionValidator.checkout),
  subscriptionController.checkoutSubscription
);

router.post('/seller/verify',
  verifyJWT, requireRole('seller'), attachSeller,
  validate(subscriptionValidator.verify),
  subscriptionController.verifySubscription
);

router.post('/seller/renew', verifyJWT, requireRole('seller'), attachSeller, subscriptionController.renewSubscription);

router.post('/seller/upgrade',
  verifyJWT, requireRole('seller'), attachSeller,
  validate(subscriptionValidator.upgrade),
  subscriptionController.upgradeSubscription
);

// Admin plan management
router.get('/admin/plans', verifyJWT, requireRole('admin', 'super_admin'), subscriptionController.adminGetPlans);

router.post('/admin/plans',
  verifyJWT, requireRole('admin', 'super_admin'),
  validate(subscriptionValidator.createPlan),
  subscriptionController.adminCreatePlan
);

router.put('/admin/plans/:id',
  verifyJWT, requireRole('admin', 'super_admin'),
  validate(subscriptionValidator.updatePlan),
  subscriptionController.adminUpdatePlan
);

router.delete('/admin/plans/:id',
  verifyJWT, requireRole('admin', 'super_admin'),
  subscriptionController.adminDeletePlan
);

// Admin subscription management
router.get('/admin/subscriptions', verifyJWT, requireRole('admin', 'super_admin'), subscriptionController.adminGetSubscriptions);
router.get('/admin/revenue', verifyJWT, requireRole('admin', 'super_admin'), subscriptionController.adminGetSubscriptionRevenue);
router.get('/admin/reports', verifyJWT, requireRole('admin', 'super_admin'), subscriptionController.adminGetSubscriptionReports);

module.exports = router;
