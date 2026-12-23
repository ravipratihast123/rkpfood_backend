/**
 * @file Notification Service
 */
const admin = require('firebase-admin');
const { Notification, User } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');
const logger = require('../utils/logger');

const createNotification = async (data) => {
  return Notification.create({
    user: data.user,
    title: data.title,
    body: data.body,
    type: data.type || 'general',
    data: data.data || {},
    image: data.image || null
  });
};

const sendPushNotification = async (userId, title, body, data = {}) => {
  try {
    const user = await User.findById(userId);
    if (!user) return;

    // Always create the in-app notification, even without an FCM token.
    const notificationType = data.type || 'order';
    await createNotification({ user: userId, title, body, type: notificationType, data });

    if (!user.fcmTokens || user.fcmTokens.length === 0) return;

    const message = {
      notification: { title, body },
      data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])),
      tokens: user.fcmTokens
    };

    const response = await admin.messaging().sendEachForMulticast(message);

    // Remove invalid tokens
    if (response.failureCount > 0) {
      const invalidTokens = [];
      response.responses.forEach((resp, idx) => {
        if (!resp.success && (resp.error?.code === 'messaging/registration-token-not-registered' || resp.error?.code === 'messaging/invalid-registration-token')) {
          invalidTokens.push(user.fcmTokens[idx]);
        }
      });
      if (invalidTokens.length > 0) {
        await User.findByIdAndUpdate(userId, { $pullAll: { fcmTokens: invalidTokens } });
      }
    }

    return response;
  } catch (error) {
    logger.error('Push notification failed:', error);
  }
};

const markAsRead = async (notificationId, userId) => {
  const notification = await Notification.findOneAndUpdate(
    { _id: notificationId, user: userId },
    { isRead: true, readAt: new Date() },
    { new: true }
  );
  if (!notification) throw ApiError.notFound('Notification not found');
  return notification;
};

const markAllAsRead = async (userId) => {
  await Notification.updateMany({ user: userId, isRead: false }, { isRead: true, readAt: new Date() });
  return true;
};

const getUserNotifications = async (userId, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const [notifications, total] = await Promise.all([
    Notification.find({ user: userId }).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Notification.countDocuments({ user: userId })
  ]);
  return { notifications, pagination: calculatePagination(page, limit, total) };
};

const getUnreadCount = async (userId) => {
  return Notification.countDocuments({ user: userId, isRead: false });
};

const deleteNotification = async (notificationId, userId) => {
  const notification = await Notification.findOneAndDelete({ _id: notificationId, user: userId });
  if (!notification) throw ApiError.notFound('Notification not found');
  return true;
};

const sendBulkNotification = async ({ userIds = [], title, body, data = {}, roles = [] } = {}) => {
  const targets = new Set((userIds || []).map(String));
  if (Array.isArray(roles) && roles.length) {
    const roleUsers = await User.find({ role: { $in: roles } }).select('_id').lean();
    roleUsers.forEach((u) => targets.add(String(u._id)));
  }
  for (const userId of targets) {
    await sendPushNotification(userId, title, body, data);
  }
};

module.exports = {
  createNotification, sendPushNotification, markAsRead, markAllAsRead,
  getUserNotifications, getUnreadCount, deleteNotification, sendBulkNotification
};
