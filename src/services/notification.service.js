/**
 * @file Notification Service
 * @description Reusable Firebase Cloud Messaging (FCM) delivery + in-app notification history.
 *
 * Public API (new):
 *   sendToDevice(), sendToMultipleDevices(), sendToUser(), sendToRole(),
 *   sendOrderNotification(), sendChatNotification(), sendDeliveryNotification()
 *
 * Legacy helpers kept for existing callers:
 *   createNotification(), sendPushNotification(), sendBulkNotification(),
 *   markAsRead(), markAllAsRead(), getUserNotifications(), getUnreadCount(),
 *   deleteNotification()
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const firebase = require('../config/firebase');
const { Notification, User, DeviceToken } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');
const logger = require('../utils/logger');

const MAX_MULTICAST_BATCH = 500;
const RETRY_DELAYS_MS = [300, 900, 2700];
const DEDUPE_TTL_MS = 10 * 60 * 1000;
const DEDUPE_MAX_ENTRIES = 5000;

const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument'
]);

const RETRYABLE_CODES = new Set([
  'messaging/internal-error',
  'messaging/unavailable',
  'messaging/server-unavailable',
  'messaging/unknown-error',
  'app/network-error'
]);

const CHANNEL_IDS = {
  orders: 'orders',
  payments: 'payments',
  messages: 'messages',
  delivery: 'delivery_updates',
  general: 'general'
};

const ADMIN_ALERT_ROLES = ['admin', 'super_admin', 'support', 'finance', 'operations'];

const recentDedupeKeys = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getMessaging = () => {
  try {
    return firebase.messaging || null;
  } catch (_) {
    return null;
  }
};

const isValidObjectId = (value) => Boolean(value && mongoose.Types.ObjectId.isValid(String(value)));

const sanitizeValue = (value) => {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return '';
  return String(value).replace(/[\r\n]+/g, ' ').slice(0, 512);
};

const normalizeType = (type) => {
  const value = String(type || '').trim().toLowerCase();
  if (!value) return 'general';
  const aliases = {
    order: 'order_update',
    payment: 'payment_update',
    system: 'general',
    promotion: 'general',
    subscription: 'subscription_update',
    return: 'return_update',
    review: 'review_update',
    support: 'support_update',
    product: 'product_update',
    delivery: 'delivery_update',
    chat: 'new_message',
    message: 'new_message'
  };
  return aliases[value] || value;
};

const channelIdForType = (type) => {
  const value = normalizeType(type);
  if (value.startsWith('payment') || value.startsWith('refund') || /settlement|wallet/.test(value)) {
    return CHANNEL_IDS.payments;
  }
  if (value.startsWith('delivery') || /pickup|reassign/.test(value)) {
    return CHANNEL_IDS.delivery;
  }
  if (value === 'new_message' || value.startsWith('chat')) {
    return CHANNEL_IDS.messages;
  }
  if (
    value.startsWith('order') ||
    value.startsWith('return') ||
    value.startsWith('product') ||
    value.startsWith('low_stock') ||
    value.startsWith('new_order') ||
    value.startsWith('seller') ||
    value.startsWith('subscription') ||
    value.startsWith('support')
  ) {
    return CHANNEL_IDS.orders;
  }
  return CHANNEL_IDS.general;
};

const defaultClickActionForType = (type) => {
  const value = normalizeType(type);
  if (value === 'new_message' || value.startsWith('chat')) return 'chat';
  if (value.startsWith('delivery_assigned') || /delivery_reassigned|assignment_cancelled/.test(value)) return 'delivery_order';
  if (value.startsWith('product_approved') || value.startsWith('product_rejected')) return 'seller_products';
  if (value.startsWith('product_pending')) return 'product_approval';
  if (value.startsWith('order') || value.startsWith('refund') || value.startsWith('return') || value.startsWith('payment')) {
    return 'order_detail';
  }
  return 'notifications';
};

const buildPayload = ({ notificationId, type, title, body, data = {}, recipientId = null }) => {
  const merged = data && typeof data === 'object' ? data : {};
  const normalizedType = normalizeType(merged.type || type);
  const payload = {
    notificationId: sanitizeValue(notificationId),
    type: sanitizeValue(normalizedType),
    title: sanitizeValue(title),
    body: sanitizeValue(body),
    conversationId: sanitizeValue(merged.conversationId),
    orderId: sanitizeValue(merged.orderId),
    senderId: sanitizeValue(merged.senderId),
    recipientId: sanitizeValue(merged.recipientId || recipientId),
    clickAction: sanitizeValue(merged.clickAction || defaultClickActionForType(normalizedType)),
    createdAt: sanitizeValue(merged.createdAt || new Date().toISOString())
  };
  // Only whitelisted non-sensitive extra fields are forwarded to FCM.
  ['event', 'subOrderId', 'productId', 'status', 'amount', 'senderName'].forEach((key) => {
    if (merged[key] !== undefined && merged[key] !== null && merged[key] !== '') {
      payload[key] = sanitizeValue(merged[key]);
    }
  });
  return payload;
};

const buildHistoryData = (payload, data = {}) => {
  const merged = data && typeof data === 'object' ? data : {};
  return {
    notificationId: payload.notificationId,
    type: payload.type,
    title: payload.title,
    body: payload.body,
    conversationId: payload.conversationId || null,
    orderId: payload.orderId || null,
    senderId: payload.senderId || null,
    recipientId: payload.recipientId || null,
    clickAction: payload.clickAction || null,
    createdAt: payload.createdAt,
    event: merged.event || merged.action || null,
    subOrderId: merged.subOrderId ? String(merged.subOrderId) : null,
    productId: merged.productId ? String(merged.productId) : null,
    entity: merged.entity || null,
    entityId: merged.entityId || null,
    action: merged.action || merged.event || null,
    extra: merged.extra && typeof merged.extra === 'object' ? merged.extra : null
  };
};

const pruneDedupeCache = () => {
  const now = Date.now();
  for (const [key, ts] of recentDedupeKeys.entries()) {
    if (now - ts > DEDUPE_TTL_MS) recentDedupeKeys.delete(key);
  }
  while (recentDedupeKeys.size > DEDUPE_MAX_ENTRIES) {
    const first = recentDedupeKeys.keys().next().value;
    if (first === undefined) break;
    recentDedupeKeys.delete(first);
  }
};

const isDuplicate = (key) => {
  if (!key) return false;
  const now = Date.now();
  const last = recentDedupeKeys.get(key);
  if (last && now - last < DEDUPE_TTL_MS) return true;
  recentDedupeKeys.set(key, now);
  if (recentDedupeKeys.size % 200 === 0) pruneDedupeCache();
  return false;
};

// ─────────────────────────────────────────────────────────────
// Device token management
// ─────────────────────────────────────────────────────────────

const normalizeAppType = (appType) => {
  const value = String(appType || '').trim().toLowerCase();
  const allowed = ['client', 'seller', 'admin', 'delivery'];
  if (allowed.includes(value)) return value;
  if (value === 'customer') return 'client';
  if (value === 'delivery_man' || value === 'deliveryman') return 'delivery';
  return 'unknown';
};

const normalizePlatform = (platform) => {
  const value = String(platform || '').trim().toLowerCase();
  const allowed = ['android', 'ios', 'web', 'windows', 'macos', 'linux'];
  if (allowed.includes(value)) return value;
  if (value === 'mac') return 'macos';
  return 'unknown';
};

/**
 * Register or move an FCM token to the authenticated user.
 * The role is always the role stored in the database for this user.
 */
const registerDeviceToken = async ({
  userId,
  role,
  token,
  appType = 'unknown',
  deviceId = '',
  platform = 'unknown'
}) => {
  const cleanToken = String(token || '').trim();
  if (!cleanToken || cleanToken.length < 10) {
    throw ApiError.badRequest('Invalid FCM token');
  }
  const now = new Date();
  const device = await DeviceToken.findOneAndUpdate(
    { token: cleanToken },
    {
      $set: {
        user: userId,
        role: role || 'customer',
        appType: normalizeAppType(appType),
        deviceId: String(deviceId || '').slice(0, 200),
        platform: normalizePlatform(platform),
        isActive: true,
        lastSeenAt: now
      }
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );

  // A shared device must not keep receiving notifications for a previous account.
  await User.updateMany(
    { _id: { $ne: userId }, fcmTokens: cleanToken },
    { $pull: { fcmTokens: cleanToken } }
  ).catch(() => {});
  await User.findByIdAndUpdate(userId, { $addToSet: { fcmTokens: cleanToken } }).catch(() => {});

  return device;
};

const removeDeviceToken = async ({ userId, token = null, allDevices = false }) => {
  if (allDevices) {
    await DeviceToken.updateMany({ user: userId, isActive: true }, { $set: { isActive: false } }).catch(() => {});
    await User.findByIdAndUpdate(userId, { $set: { fcmTokens: [] } }).catch(() => {});
    return true;
  }
  const cleanToken = String(token || '').trim();
  if (!cleanToken) return false;
  await DeviceToken.updateOne(
    { user: userId, token: cleanToken },
    { $set: { isActive: false } }
  ).catch(() => {});
  await User.findByIdAndUpdate(userId, { $pull: { fcmTokens: cleanToken } }).catch(() => {});
  return true;
};

const deactivateInvalidTokens = async (tokens = []) => {
  const unique = [...new Set(tokens.filter(Boolean))];
  if (!unique.length) return 0;
  try {
    await DeviceToken.updateMany(
      { token: { $in: unique } },
      { $set: { isActive: false } }
    );
    await User.updateMany(
      { fcmTokens: { $in: unique } },
      { $pullAll: { fcmTokens: unique } }
    );
  } catch (err) {
    logger.warn(`Failed to deactivate invalid FCM tokens: ${err.message}`);
  }
  return unique.length;
};

const getActiveTokensForUser = async (user) => {
  const userId = user && (user._id || user);
  const deviceTokens = await DeviceToken.find({ user: userId, isActive: true })
    .select('token')
    .lean()
    .catch(() => []);
  if (deviceTokens.length) {
    return [...new Set(deviceTokens.map((d) => d.token).filter(Boolean))];
  }
  const anyDeviceRows = await DeviceToken.exists({ user: userId }).catch(() => null);
  if (anyDeviceRows) return []; // tokens exist but all are inactive
  // Legacy fallback: tokens saved before DeviceToken existed.
  const docs = Array.isArray(user?.fcmTokens) ? user.fcmTokens : [];
  return [...new Set(docs.filter(Boolean))];
};

// ─────────────────────────────────────────────────────────────
// FCM transport
// ─────────────────────────────────────────────────────────────

const buildFcmMessage = ({ title, body, payload, imageUrl }) => {
  const message = {
    notification: {
      title: payload.title || title || '',
      body: payload.body || body || '',
      ...(imageUrl ? { imageUrl } : {})
    },
    data: Object.fromEntries(
      Object.entries(payload).map(([key, value]) => [key, String(value ?? '')])
    ),
    android: {
      priority: 'high',
      notification: {
        channelId: channelIdForType(payload.type),
        sound: 'default',
        defaultSound: true
      }
    },
    apns: {
      headers: { 'apns-priority': '10' },
      payload: {
        aps: {
          sound: 'default',
          badge: 1,
          'content-available': 1
        }
      }
    }
  };
  return message;
};

const sendWithRetry = async (message) => {
  const messaging = getMessaging();
  if (!messaging) {
    return { success: false, skipped: true, error: 'Firebase Admin SDK is not configured' };
  }
  let lastError = null;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await messaging.send(message);
      return { success: true };
    } catch (err) {
      lastError = err;
      const code = err?.errorInfo?.code || err?.code || '';
      if (INVALID_TOKEN_CODES.has(code)) {
        return { success: false, invalidToken: true, code, error: err.message };
      }
      if (!RETRYABLE_CODES.has(code) || attempt === RETRY_DELAYS_MS.length) break;
      await sleep(RETRY_DELAYS_MS[attempt]);
    }
  }
  return { success: false, error: lastError?.message || 'FCM send failed' };
};

/**
 * Send one message to a single FCM token.
 */
const sendToDevice = async (token, options = {}) => {
  const uniqueToken = String(token || '').trim();
  if (!uniqueToken) return { success: false, error: 'Missing FCM token' };
  const result = await sendToMultipleDevices([uniqueToken], options);
  return {
    success: result.successCount === 1,
    invalidToken: result.invalidTokens.includes(uniqueToken),
    error: result.errors[0]?.error || null
  };
};

/**
 * Send a notification to many FCM tokens in batches of 500.
 * Retries transient errors with controlled backoff and deactivates invalid tokens.
 */
const sendToMultipleDevices = async (tokens = [], options = {}) => {
  const result = { successCount: 0, failureCount: 0, invalidTokens: [], errors: [] };
  const uniqueTokens = [...new Set((tokens || []).map((t) => String(t || '').trim()).filter(Boolean))];
  if (!uniqueTokens.length) return result;

  const messaging = getMessaging();
  if (!messaging) {
    logger.warn('FCM skipped: Firebase Admin SDK is not configured');
    result.skipped = true;
    result.errors.push({ error: 'Firebase Admin SDK is not configured' });
    return result;
  }

  const {
    title = '',
    body = '',
    data = {},
    type = 'general',
    notificationId = crypto.randomUUID(),
    recipientId = null,
    clickAction,
    imageUrl
  } = options;
  const payload = buildPayload({
    notificationId,
    type,
    title,
    body,
    data: { ...data, ...(clickAction ? { clickAction } : {}) },
    recipientId
  });
  const baseMessage = buildFcmMessage({ title, body, payload, imageUrl });

  for (let start = 0; start < uniqueTokens.length; start += MAX_MULTICAST_BATCH) {
    let pending = uniqueTokens.slice(start, start + MAX_MULTICAST_BATCH);

    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length && pending.length; attempt += 1) {
      let response;
      try {
        response = await messaging.sendEachForMulticast({ ...baseMessage, tokens: pending });
      } catch (err) {
        // Whole-batch failure (network/auth). Retry only transient errors.
        const code = err?.errorInfo?.code || err?.code || '';
        if (RETRYABLE_CODES.has(code) && attempt < RETRY_DELAYS_MS.length) {
          await sleep(RETRY_DELAYS_MS[attempt]);
          continue;
        }
        result.failureCount += pending.length;
        result.errors.push({ error: err.message || 'FCM batch failed', code });
        break;
      }

      const retryTokens = [];
      response.responses.forEach((resp, idx) => {
        const token = pending[idx];
        if (resp.success) {
          result.successCount += 1;
          return;
        }
        const code = resp.error?.code || '';
        if (INVALID_TOKEN_CODES.has(code)) {
          result.failureCount += 1;
          result.invalidTokens.push(token);
          return;
        }
        if (RETRYABLE_CODES.has(code) && attempt < RETRY_DELAYS_MS.length) {
          retryTokens.push(token);
          return;
        }
        result.failureCount += 1;
        if (result.errors.length < 20) {
          result.errors.push({ error: resp.error?.message || code || 'FCM send failed', code });
        }
      });

      if (retryTokens.length && attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
      }
      pending = retryTokens;
    }
  }

  if (result.invalidTokens.length) {
    await deactivateInvalidTokens(result.invalidTokens);
  }
  return result;
};

// ─────────────────────────────────────────────────────────────
// Notification history
// ─────────────────────────────────────────────────────────────

const createNotification = async (data) => {
  const notificationId = data.notificationId || crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const payload = buildPayload({
    notificationId,
    type: data.type || 'general',
    title: data.title,
    body: data.body,
    data: { ...(data.data || {}), recipientId: data.user ? String(data.user) : undefined, createdAt },
    recipientId: data.user ? String(data.user) : null
  });
  return Notification.create({
    notificationId,
    user: data.user,
    recipientRole: data.recipientRole || null,
    title: data.title,
    body: data.body,
    type: normalizeType(data.type || 'general'),
    data: buildHistoryData(payload, data.data || {}),
    image: data.image || null,
    sentVia: data.sentVia || 'none'
  });
};

/**
 * Send a notification to one authenticated user (history + FCM).
 * Never throws; returns a result object.
 */
const sendToUser = async (userId, options = {}) => {
  try {
    if (!isValidObjectId(userId)) {
      return { skipped: true, reason: 'invalid_user_id' };
    }
    const {
      title = '',
      body = '',
      type = 'general',
      data = {},
      notificationId: providedId = null,
      dedupeKey = null,
      clickAction = null,
      imageUrl = null,
      saveHistory = true,
      skipFcm = false,
      recipientRole = null
    } = options;

    const normalizedType = normalizeType(type || data.type);
    const notificationId = providedId || crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const recipientId = String(userId);

    if (dedupeKey && isDuplicate(`${recipientId}:${dedupeKey}`)) {
      return { skipped: true, reason: 'duplicate', notificationId };
    }

    const user = await User.findById(userId)
      .select('role fcmTokens isActive isBlocked')
      .lean();
    if (!user) {
      return { skipped: true, reason: 'user_not_found' };
    }

    const payload = buildPayload({
      notificationId,
      type: normalizedType,
      title,
      body,
      data: { ...data, ...(clickAction ? { clickAction } : {}), createdAt, recipientId },
      recipientId
    });

    let history = null;
    if (saveHistory) {
      try {
        history = await Notification.create({
          notificationId,
          user: userId,
          recipientRole: recipientRole || user.role || null,
          title: payload.title || title || 'Notification',
          body: payload.body || body || '',
          type: normalizedType,
          data: buildHistoryData(payload, data),
          image: imageUrl || null,
          sentVia: 'none'
        });
      } catch (err) {
        if (err?.code === 11000) {
          return { skipped: true, reason: 'duplicate', notificationId };
        }
        logger.warn(`Notification history save failed for ${userId}: ${err.message}`);
      }
    }

    if (skipFcm || !user.isActive || user.isBlocked) {
      return { notificationId, notification: history, successCount: 0, failureCount: 0 };
    }

    const tokens = await getActiveTokensForUser(user);
    if (!tokens.length) {
      return { notificationId, notification: history, successCount: 0, failureCount: 0 };
    }

    const result = await sendToMultipleDevices(tokens, {
      title: payload.title || title,
      body: payload.body || body,
      data,
      type: normalizedType,
      notificationId,
      recipientId,
      clickAction: payload.clickAction,
      imageUrl
    });

    if (history) {
      const fcmSent = result.successCount > 0;
      await Notification.updateOne(
        { _id: history._id },
        { $set: { fcmSent, sentVia: fcmSent ? 'fcm' : 'none' } }
      ).catch(() => {});
    }

    return {
      notificationId,
      notification: history,
      successCount: result.successCount,
      failureCount: result.failureCount,
      invalidTokens: result.invalidTokens,
      errors: result.errors
    };
  } catch (err) {
    logger.error(`sendToUser failed for ${userId}: ${err.message}`);
    return { skipped: true, reason: 'error', error: err.message };
  }
};

/**
 * Send the same notification to every active user with one of the given roles.
 */
const sendToRole = async (roles, options = {}) => {
  try {
    const roleList = (Array.isArray(roles) ? roles : [roles])
      .map((r) => String(r || '').trim())
      .filter(Boolean);
    if (!roleList.length) return { sent: 0 };

    const users = await User.find({
      role: { $in: roleList },
      isActive: { $ne: false },
      isBlocked: { $ne: true }
    })
      .select('_id role')
      .lean();
    if (!users.length) return { sent: 0 };

    const results = [];
    for (const user of users) {
      const res = await sendToUser(user._id, { ...options, recipientRole: user.role });
      results.push(res);
    }
    return {
      sent: results.filter((r) => !r.skipped).length,
      results
    };
  } catch (err) {
    logger.error(`sendToRole failed: ${err.message}`);
    return { sent: 0, error: err.message };
  }
};

// ─────────────────────────────────────────────────────────────
// Workflow helpers
// ─────────────────────────────────────────────────────────────

const ORDER_EVENT_META = {
  placed: { type: 'order_update', title: 'Order placed', body: (id) => `Your order ${id} has been placed.` },
  confirmed: { type: 'order_update', title: 'Order confirmed', body: (id) => `Your order ${id} is confirmed.` },
  packed: { type: 'order_update', title: 'Order packed', body: (id) => `Your order ${id} is packed and ready.` },
  shipped: { type: 'order_update', title: 'Order shipped', body: (id) => `Your order ${id} has been shipped.` },
  out_for_delivery: { type: 'order_update', title: 'Order out for delivery', body: (id) => `Your order ${id} is out for delivery.` },
  delivered: { type: 'order_update', title: 'Order delivered', body: (id) => `Your order ${id} was delivered.` },
  cancelled: { type: 'order_update', title: 'Order cancelled', body: (id) => `Your order ${id} was cancelled.` },
  payment_success: { type: 'payment_update', title: 'Payment successful', body: (id) => `Payment for order ${id} was successful.` },
  payment_failed: { type: 'payment_update', title: 'Payment failed', body: (id) => `Payment for order ${id} failed.` },
  delivery_assigned: { type: 'delivery_update', title: 'Delivery assigned', body: (id) => `A delivery partner is assigned to order ${id}.` },
  delivery_approaching: { type: 'delivery_update', title: 'Delivery approaching', body: (id) => `Your order ${id} is arriving soon.` },
  return_approved: { type: 'return_update', title: 'Return approved', body: (id) => `Your return for order ${id} was approved.` },
  refund_processed: { type: 'refund_update', title: 'Refund processed', body: (id) => `Refund for order ${id} was processed.` }
};

const sendOrderNotification = async (userId, event, options = {}) => {
  const meta = ORDER_EVENT_META[event] || { type: 'order_update', title: 'Order update', body: (id) => `Update for order ${id}.` };
  const {
    orderId = '',
    subOrderId = null,
    displayOrderId = '',
    title = meta.title,
    body = null,
    extra = {},
    dedupeKey = null
  } = options;
  const orderRef = String(orderId || subOrderId || '');
  const label = displayOrderId || orderRef;
  const finalBody = body || meta.body(label);
  return sendToUser(userId, {
    title,
    body: finalBody,
    type: meta.type,
    clickAction: 'order_detail',
    data: {
      orderId: orderRef,
      subOrderId: subOrderId ? String(subOrderId) : '',
      event,
      entity: 'Order',
      entityId: orderRef,
      action: event,
      extra
    },
    dedupeKey: dedupeKey || `order:${event}:${orderRef}:${subOrderId || ''}`
  });
};

const DELIVERY_EVENT_TITLES = {
  delivery_assigned: 'New delivery assigned',
  delivery_cancelled: 'Assignment cancelled',
  delivery_reassigned: 'Order reassigned',
  pickup_reminder: 'Pickup reminder',
  delivery_instructions: 'Customer delivery instructions',
  delivery_accepted: 'Delivery accepted',
  delivery_picked_up: 'Order picked up',
  delivery_out_for_delivery: 'Out for delivery',
  delivery_arrived: 'Delivery partner arrived',
  delivery_completed: 'Delivery completed',
  delivery_failed: 'Delivery failed'
};

const sendDeliveryNotification = async (userId, event, options = {}) => {
  const {
    orderId = '',
    subOrderId = null,
    displayOrderId = '',
    title = DELIVERY_EVENT_TITLES[event] || 'Delivery update',
    body = null,
    extra = {},
    dedupeKey = null,
    type = null
  } = options;
  const orderRef = String(orderId || subOrderId || '');
  const label = displayOrderId || orderRef;
  const finalBody = body || `Order ${label}: ${String(event).replace(/_/g, ' ')}.`;
  const resolvedType = type || (
    event === 'delivery_assigned' ? 'delivery_assigned' :
      event === 'delivery_completed' ? 'order_update' : 'delivery_update'
  );
  return sendToUser(userId, {
    title,
    body: finalBody,
    type: resolvedType,
    clickAction: resolvedType === 'delivery_assigned' ? 'delivery_order' : 'order_detail',
    data: {
      orderId: orderRef,
      subOrderId: subOrderId ? String(subOrderId) : '',
      event,
      entity: 'SubOrder',
      entityId: subOrderId ? String(subOrderId) : orderRef,
      action: event,
      extra
    },
    dedupeKey: dedupeKey || `delivery:${event}:${subOrderId || orderRef}`
  });
};

const sendChatNotification = async (recipientUserId, options = {}) => {
  const {
    conversationId = '',
    senderId = '',
    senderName = 'Support',
    body = 'You have a new message.',
    messageId = null,
    title = null,
    recipientRole = null
  } = options;
  return sendToUser(recipientUserId, {
    title: title || `New message from ${senderName}`,
    body: String(body).slice(0, 180),
    type: 'new_message',
    clickAction: 'chat',
    recipientRole,
    data: {
      conversationId: String(conversationId),
      senderId: String(senderId),
      senderName,
      entity: 'ChatThread',
      entityId: String(conversationId),
      action: 'new_message'
    },
    dedupeKey: messageId ? `chat:${messageId}:${recipientUserId}` : null
  });
};

/**
 * Legacy helper kept for existing callers (stock alerts, delivery events).
 */
const sendPushNotification = async (userId, title, body, data = {}) => {
  const action = data.action || data.event || '';
  const type = data.type || (
    action === 'delivery_assigned' ? 'delivery_assigned' :
      String(action).startsWith('delivery_') ? 'delivery_update' :
        action === 'product_approved' || action === 'product_rejected' ? 'product_' + action.split('_')[1] :
          'general'
  );
  return sendToUser(userId, {
    title,
    body,
    type,
    data: {
      ...data,
      orderId: data.orderId || (data.entity === 'Order' ? String(data.entityId || '') : ''),
      clickAction: data.clickAction || defaultClickActionForType(type)
    }
  });
};

const sendBulkNotification = async ({ userIds = [], title, body, data = {}, roles = [] } = {}) => {
  const targets = new Set((userIds || []).map(String));
  if (Array.isArray(roles) && roles.length) {
    const roleUsers = await User.find({ role: { $in: roles } }).select('_id').lean();
    roleUsers.forEach((u) => targets.add(String(u._id)));
  }
  const results = [];
  for (const userId of targets) {
    results.push(await sendToUser(userId, {
      title,
      body,
      type: data?.type || 'general',
      data: data || {}
    }));
  }
  return results;
};

// ─────────────────────────────────────────────────────────────
// History operations
// ─────────────────────────────────────────────────────────────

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
  const filter = { user: userId };
  if (query.type) filter.type = normalizeType(query.type);
  if (query.isRead === 'true' || query.isRead === true) filter.isRead = true;
  if (query.isRead === 'false' || query.isRead === false) filter.isRead = false;
  if (query.since && !Number.isNaN(Date.parse(query.since))) {
    filter.createdAt = { $gte: new Date(query.since) };
  }
  const [notifications, total] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Notification.countDocuments(filter)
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

module.exports = {
  // New API
  sendToDevice,
  sendToMultipleDevices,
  sendToUser,
  sendToRole,
  sendOrderNotification,
  sendChatNotification,
  sendDeliveryNotification,
  registerDeviceToken,
  removeDeviceToken,
  deactivateInvalidTokens,
  // Legacy API
  createNotification,
  sendPushNotification,
  markAsRead,
  markAllAsRead,
  getUserNotifications,
  getUnreadCount,
  deleteNotification,
  sendBulkNotification,
  // Shared constants
  CHANNEL_IDS,
  ADMIN_ALERT_ROLES,
  channelIdForType
};
