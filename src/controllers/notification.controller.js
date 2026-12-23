/**
 * @file Notification Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const notificationService = require('../services/notification.service');

const getUserNotifications = catchAsync(async (req, res) => {
  const result = await notificationService.getUserNotifications(req.user._id, req.query);
  ApiResponse.success(res, 'Notifications fetched', result.data || result.notifications, 200, result.pagination);
});

const getUnreadCount = catchAsync(async (req, res) => {
  const count = await notificationService.getUnreadCount(req.user._id);
  ApiResponse.success(res, 'Unread count fetched', { count });
});

const markAsRead = catchAsync(async (req, res) => {
  await notificationService.markAsRead(req.params.id, req.user._id);
  ApiResponse.success(res, 'Notification marked as read');
});

const markAllAsRead = catchAsync(async (req, res) => {
  await notificationService.markAllAsRead(req.user._id);
  ApiResponse.success(res, 'All notifications marked as read');
});

const deleteNotification = catchAsync(async (req, res) => {
  await notificationService.deleteNotification(req.params.id, req.user._id);
  ApiResponse.success(res, 'Notification deleted');
});

const sendBulkNotification = catchAsync(async (req, res) => {
  const { title, body, data, userIds, roles } = req.body;
  await notificationService.sendBulkNotification({ title, body, data, userIds, roles });
  ApiResponse.success(res, 'Bulk notification sent');
});

module.exports = { getUserNotifications, getUnreadCount, markAsRead, markAllAsRead, deleteNotification, sendBulkNotification };
