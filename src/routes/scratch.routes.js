/**
 * @file Scratch & Cashback Routes
 */
const router = require('express').Router();
const scratchController = require('../controllers/scratch.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');

router.use(verifyJWT);

// Customer Scratch & Cashback routes
router.get('/cards', scratchController.getMyScratchCards);
router.patch('/cards/:id/progress', scratchController.updateScratchProgress);
router.post('/cards/:id/reveal', scratchController.revealScratchCard);
router.get('/cashback', scratchController.getMyCashback);

// Admin Scratch Campaign & Liability routes
const adminRead = requireRole('admin', 'super_admin', 'finance', 'operations');
const adminWrite = requireRole('admin', 'super_admin');

router.get('/admin/analytics', adminRead, scratchController.adminGetRewardAnalytics);
router.get('/admin/campaigns', adminRead, scratchController.adminListCampaigns);
router.post('/admin/campaigns', adminWrite, scratchController.adminCreateCampaign);
router.put('/admin/campaigns/:id', adminWrite, scratchController.adminUpdateCampaign);
router.get('/admin/campaigns/:id/stats', adminRead, scratchController.adminGetCampaignStats);
router.get('/admin/cards', adminRead, scratchController.adminListScratchCards);
router.get('/admin/liabilities', adminRead, scratchController.adminListCashbackLiabilities);
router.post('/admin/settle-cashback', adminWrite, scratchController.adminSettleEligibleCashback);

module.exports = router;
