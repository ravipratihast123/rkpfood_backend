/**
 * @file Seller Routes
 */
const router = require('express').Router();
const sellerController = require('../controllers/seller.controller');
const videoKycController = require('../controllers/videoKyc.controller');
const { verifyJWT, requireRole, attachSeller } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const sellerValidator = require('../validators/seller.validator');
const { uploadSingleImage, uploadSingleDocument } = require('../middleware/upload.middleware');
const { getSellerSubscription, requireActiveSubscription, checkStorageLimitDynamic, checkStaffLimit } = require('../middleware/subscription.middleware');

// Seller authenticated routes
router.get('/profile', verifyJWT, requireRole('seller'), attachSeller, sellerController.getSellerProfile);
router.put('/profile', verifyJWT, requireRole('seller'), attachSeller, validate(sellerValidator.updateProfile), sellerController.updateSellerProfile);
router.put('/bank-details', verifyJWT, requireRole('seller'), attachSeller, validate(sellerValidator.updateBankDetails), sellerController.updateBankDetails);

router.post('/logo',
  verifyJWT, requireRole('seller'), attachSeller,
  getSellerSubscription, requireActiveSubscription, checkStorageLimitDynamic,
  uploadSingleImage,
  sellerController.uploadSellerLogo
);

router.post('/banner',
  verifyJWT, requireRole('seller'), attachSeller,
  getSellerSubscription, requireActiveSubscription, checkStorageLimitDynamic,
  uploadSingleImage,
  sellerController.uploadSellerBanner
);

router.post('/document',
  verifyJWT, requireRole('seller'), attachSeller,
  uploadSingleDocument,
  validate(sellerValidator.uploadDocument),
  sellerController.uploadSellerDocument
);

router.post('/kyc/submit', verifyJWT, requireRole('seller'), attachSeller, sellerController.submitKyc);
router.put('/kyc/draft', verifyJWT, requireRole('seller'), attachSeller, sellerController.saveKycDraft);
router.delete('/kyc/documents/:documentId', verifyJWT, requireRole('seller'), attachSeller, sellerController.deleteSellerDocument);
router.get('/kyc/documents/:documentId/access', verifyJWT, requireRole('seller'), attachSeller, (req, res, next) => { req.params.id = req.seller._id.toString(); next(); }, sellerController.getDocumentAccess);
// Admin document access
router.get('/:id/kyc/documents/:documentId/access', verifyJWT, requireRole('admin', 'super_admin'), sellerController.getDocumentAccess);

// Video KYC (seller)
router.get('/video-kyc/sessions', verifyJWT, requireRole('seller'), attachSeller, videoKycController.listSessions);
router.post('/video-kyc/schedule', verifyJWT, requireRole('seller'), attachSeller, videoKycController.scheduleSession);
router.post('/video-kyc/sessions/:id/start', verifyJWT, requireRole('seller'), attachSeller, videoKycController.startSession);
router.post('/video-kyc/sessions/:id/reschedule', verifyJWT, requireRole('seller'), attachSeller, videoKycController.rescheduleSession);
router.post('/video-kyc/sessions/:id/cancel', verifyJWT, requireRole('seller'), attachSeller, videoKycController.cancelSession);

router.get('/dashboard', verifyJWT, requireRole('seller'), attachSeller, sellerController.getSellerDashboard);

// Seller customer management
router.get('/customers/stats', verifyJWT, requireRole('seller'), attachSeller, sellerController.getSellerCustomerStats);
router.get('/customers', verifyJWT, requireRole('seller'), attachSeller, sellerController.getSellerCustomers);
router.get('/customers/:customerId', verifyJWT, requireRole('seller'), attachSeller, sellerController.getSellerCustomerDetails);
router.get('/analytics', verifyJWT, requireRole('seller'), attachSeller, sellerController.getSellerAnalytics);
router.get('/payouts', verifyJWT, requireRole('seller'), attachSeller, sellerController.getSellerPayouts);
router.get('/commission', verifyJWT, requireRole('seller'), attachSeller, sellerController.getSellerCommission);

// Admin seller management
router.get('/stats', verifyJWT, requireRole('admin', 'super_admin'), sellerController.getSellerAdminStats);
router.get('/kyc/stats', verifyJWT, requireRole('admin', 'super_admin'), sellerController.getKycStats);
router.get('/', verifyJWT, requireRole('admin', 'super_admin'), sellerController.getSellers);
router.get('/:id', verifyJWT, requireRole('admin', 'super_admin'), sellerController.getSellerById);
router.post('/:id/approve', verifyJWT, requireRole('admin', 'super_admin'), sellerController.approveSeller);
router.post('/:id/kyc/verify', verifyJWT, requireRole('admin', 'super_admin'), sellerController.verifyKyc);
router.post('/:id/kyc/reject', verifyJWT, requireRole('admin', 'super_admin'), sellerController.rejectKyc);
router.post('/:id/kyc/request-resubmission', verifyJWT, requireRole('admin', 'super_admin'), sellerController.requestResubmission);
router.post('/:id/kyc/email/retry', verifyJWT, requireRole('admin', 'super_admin'), sellerController.retryKycEmail);
router.post('/:id/kyc/documents/:documentId/review', verifyJWT, requireRole('admin', 'super_admin'), sellerController.reviewDocument);
// Video KYC outcome (admin)
router.post('/video-kyc/:id/start', verifyJWT, requireRole('admin', 'super_admin'), videoKycController.startSession);
router.post('/video-kyc/:id/outcome', verifyJWT, requireRole('admin', 'super_admin'), videoKycController.updateOutcome);
router.post('/:id/reject', verifyJWT, requireRole('admin', 'super_admin'), validate(sellerValidator.rejectSeller), sellerController.rejectSeller);
router.post('/:id/block', verifyJWT, requireRole('admin', 'super_admin'), validate(sellerValidator.blockSeller), sellerController.blockSeller);
router.post('/:id/unblock', verifyJWT, requireRole('admin', 'super_admin'), sellerController.unblockSeller);

module.exports = router;
