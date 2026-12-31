/**
 * @file Admin Routes
 */
const router = require('express').Router();
const adminController = require('../controllers/admin.controller');
const { verifyJWT, requireRole, requirePermission } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const adminValidator = require('../validators/admin.validator');

router.use(verifyJWT);
router.use(requireRole('admin', 'super_admin', 'support', 'finance', 'operations'));

// Dashboard
router.get('/dashboard', adminController.getDashboardStats);

// Razorpay credential check (diagnostics only, never returns the key secret)
router.get('/razorpay/status', requireRole('admin', 'super_admin'), adminController.getRazorpayStatus);

// User management
router.get('/users', adminController.getUserManagement);
router.post('/users/:id/block', validate(adminValidator.blockUser), adminController.blockUser);
router.post('/users/:id/unblock', adminController.unblockUser);

// Product approval
router.get('/products', adminController.getProducts);
router.post('/products/:id/approve', adminController.approveProduct);
router.post('/products/:id/reject', validate(adminValidator.rejectProduct), adminController.rejectProduct);

// Reports
router.get('/reports/revenue', adminController.getRevenueReport);
router.get('/reports/orders', adminController.getOrderReport);

// Banners
const bannerController = require('../controllers/banner.controller');
const bannerValidator = require('../validators/banner.validator');
const { uploadBannerImages, handleMulterError } = require('../middleware/upload.middleware');
router.get('/banners', bannerController.adminListBanners);
router.get('/banners/stats', bannerController.adminGetBannerStats);
router.post('/banners/upload', requireRole('admin', 'super_admin'), uploadBannerImages, handleMulterError, bannerController.adminUploadBannerImages);
router.post('/banners', requireRole('admin', 'super_admin'), validate(bannerValidator.createBanner), bannerController.adminCreateBanner);
router.get('/banners/:id', bannerController.adminGetBanner);
router.put('/banners/:id', requireRole('admin', 'super_admin'), validate(bannerValidator.updateBanner), bannerController.adminUpdateBanner);
router.post('/banners/:id/publish', requireRole('admin', 'super_admin'), bannerController.adminPublishBanner);
router.post('/banners/:id/unpublish', requireRole('admin', 'super_admin'), bannerController.adminUnpublishBanner);
router.patch('/banners/:id/priority', requireRole('admin', 'super_admin'), validate(bannerValidator.updatePriority), bannerController.adminUpdateBannerPriority);
router.delete('/banners/:id', requireRole('admin', 'super_admin'), bannerController.adminDeleteBanner);

// Staff
router.post('/staff', requireRole('admin', 'super_admin'), validate(adminValidator.manageStaff), adminController.manageStaff);

// Delivery Partners
router.get('/delivery-partners', adminController.listDeliveryPartners);
router.post('/delivery-partners', requireRole('admin', 'super_admin'), adminController.createDeliveryPartner);
router.post('/delivery-partners/:id/resend-invitation', requireRole('admin', 'super_admin'), adminController.resendDeliveryPartnerInvitation);
router.post('/delivery-partners/:id/reset-password', requireRole('admin', 'super_admin'), adminController.resetDeliveryPartnerPassword);
router.put('/delivery-partners/:id/status', requireRole('admin', 'super_admin'), adminController.setDeliveryPartnerStatus);

// Delivery management, assignment and monitoring
router.get('/delivery/overview', adminController.getDeliveryOverview);
router.get('/delivery/assignments', adminController.listDeliveryAssignments);
router.get('/delivery/performance', adminController.getDeliveryPartnerPerformance);
router.post('/delivery/assign/:id', requireRole('admin', 'super_admin', 'operations'), adminController.adminAssignDelivery);

// Audit logs
router.get('/audit-logs', requireRole('admin', 'super_admin'), adminController.getAuditLogs);

// Invoices
router.get('/invoices', adminController.getInvoices);

// Company / Invoice Settings
router.get('/settings', adminController.getCompanySettings);
router.put('/settings', requireRole('admin', 'super_admin'), adminController.updateCompanySettings);

module.exports = router;
