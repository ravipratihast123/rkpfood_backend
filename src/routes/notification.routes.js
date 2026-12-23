/**
 * @file Notification Routes
 */
const router = require('express').Router();
const notificationController = require('../controllers/notification.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const adminValidator = require('../validators/admin.validator');

router.use(verifyJWT);

router.get('/unread-count', notificationController.getUnreadCount);
router.put('/read-all', notificationController.markAllAsRead);
router.get('/', notificationController.getUserNotifications);
router.put('/:id/read', notificationController.markAsRead);
router.delete('/:id', notificationController.deleteNotification);

// Admin bulk notification
router.post('/bulk',
  requireRole('admin', 'super_admin'),
  validate(adminValidator.sendBulkNotification),
  notificationController.sendBulkNotification
);

module.exports = router;
