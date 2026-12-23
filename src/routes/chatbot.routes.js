const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const chatbotController = require('../controllers/chatbot.controller');
const { optionalAuth, verifyJWT, requireRole } = require('../middleware/auth.middleware');

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 20 : 10000,
  standardHeaders: true,
  legacyHeaders: false
});

router.get('/config', chatbotController.getConfig);
router.post('/message', chatLimiter, optionalAuth, chatbotController.message);
router.get('/history/:conversationId', verifyJWT, chatbotController.history);
router.get('/settings', verifyJWT, requireRole('admin', 'super_admin'), chatbotController.getSettings);
router.put('/settings', verifyJWT, requireRole('admin', 'super_admin'), chatbotController.updateSettings);

module.exports = router;
