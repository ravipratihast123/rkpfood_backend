/**
 * @file Seller <-> Admin Chat Routes
 */
const router = require('express').Router();
const chatController = require('../controllers/chat.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');

router.use(verifyJWT);

// Seller: one support thread with the admin team
router.get('/thread', requireRole('seller'), chatController.getSellerThread);

// Admin: all seller threads
router.get('/threads', requireRole('admin', 'super_admin', 'support', 'operations'), chatController.listThreads);

// Shared thread endpoints (service checks ownership / admin role)
router.get('/threads/:id/messages', chatController.getMessages);
router.post('/threads/:id/messages', chatController.sendMessage);
router.post('/threads/:id/read', chatController.markRead);

module.exports = router;
