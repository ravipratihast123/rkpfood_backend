/**
 * @file Seller <-> Admin Chat Service
 * @description Stores messages in MongoDB, delivers them through Socket.IO and
 * sends FCM push notifications when the recipient is offline.
 */
const mongoose = require('mongoose');
const { ChatThread, ChatMessage, Seller, User } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');
const logger = require('../utils/logger');

const ADMIN_ROLES = ['admin', 'super_admin', 'support', 'operations'];
const ADMIN_PUSH_ROLES = ['admin', 'super_admin', 'support'];

let sockets = null;
try { sockets = require('../sockets'); } catch (_) { sockets = null; }

const isAdminRole = (role) => ADMIN_ROLES.includes(role);

const getSockets = () => {
  if (sockets) return sockets;
  try {
    sockets = require('../sockets');
  } catch (_) {
    sockets = null;
  }
  return sockets;
};

const ensureValidId = (id) => {
  if (!mongoose.Types.ObjectId.isValid(String(id || ''))) {
    throw ApiError.notFound('Conversation not found');
  }
};

const getSellerProfileForUser = async (userId) => {
  const seller = await Seller.findOne({ userId }).select('_id businessName userId').lean();
  if (!seller) throw ApiError.forbidden('Seller profile not found');
  return seller;
};

const getOrCreateSellerThread = async (userId) => {
  const seller = await getSellerProfileForUser(userId);
  const thread = await ChatThread.findOneAndUpdate(
    { sellerUser: userId },
    { $setOnInsert: { seller: seller._id, sellerUser: userId } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  ).lean();
  return { ...thread, sellerName: seller.businessName || 'Seller' };
};

const populateThread = async (threadId) => {
  return ChatThread.findById(threadId)
    .populate('sellerUser', 'name email')
    .populate('seller', 'businessName')
    .lean();
};

const assertThreadAccess = async (threadId, user) => {
  ensureValidId(threadId);
  const thread = await ChatThread.findById(threadId);
  if (!thread) throw ApiError.notFound('Conversation not found');
  const isSellerOwner = String(thread.sellerUser) === String(user._id);
  if (!isSellerOwner && !isAdminRole(user.role)) {
    throw ApiError.forbidden('You do not have access to this conversation');
  }
  return thread;
};

const listThreadsForAdmin = async (query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const [threads, total] = await Promise.all([
    ChatThread.find({})
      .populate('sellerUser', 'name email')
      .populate('seller', 'businessName')
      .sort({ lastMessageAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ChatThread.countDocuments({})
  ]);
  return { threads, pagination: calculatePagination(page, limit, total) };
};

const getMessages = async (threadId, user, query = {}) => {
  const thread = await assertThreadAccess(threadId, user);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 100);
  const before = query.before && !Number.isNaN(Date.parse(query.before))
    ? new Date(query.before)
    : null;
  const filter = { thread: thread._id };
  if (before) filter.createdAt = { $lt: before };
  const messages = await ChatMessage.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
  messages.reverse();
  return {
    thread: await populateThread(thread._id),
    messages,
    hasMore: messages.length === limit
  };
};

/**
 * Does NOT mark messages as read. Call markRead only after the user has
 * actually opened and viewed the conversation.
 */
const markRead = async (threadId, user) => {
  const thread = await assertThreadAccess(threadId, user);
  const callerSide = String(thread.sellerUser) === String(user._id) ? 'seller' : 'admin';
  const now = new Date();
  if (callerSide === 'seller') {
    thread.sellerUnread = 0;
  } else {
    thread.adminUnread = 0;
  }
  await thread.save();
  // Mark only messages that were addressed to the caller's side as read.
  await ChatMessage.updateMany(
    { thread: thread._id, recipientRole: callerSide, readAt: null },
    { $set: { readAt: now } }
  );

  const socketApi = getSockets();
  if (socketApi) {
    const payload = { threadId: String(thread._id), readBy: callerSide, readAt: now.toISOString() };
    try {
      if (callerSide === 'seller') {
        socketApi.emitToUser(String(thread.sellerUser), 'chat:read', payload);
        for (const role of ADMIN_ROLES) socketApi.getIO().to(`role:${role}`).emit('chat:read', payload);
      } else {
        socketApi.emitToUser(String(thread.sellerUser), 'chat:read', payload);
      }
    } catch (_) {}
  }
  return populateThread(thread._id);
};

const sendMessage = async (threadId, user, rawText) => {
  const thread = await assertThreadAccess(threadId, user);
  const text = String(rawText || '').trim();
  if (!text) throw ApiError.badRequest('Message cannot be empty');
  if (text.length > 2000) throw ApiError.badRequest('Message cannot exceed 2000 characters');

  const sellerSide = String(thread.sellerUser) === String(user._id);
  const senderRole = sellerSide ? 'seller' : 'admin';
  const recipientRole = sellerSide ? 'admin' : 'seller';

  const message = await ChatMessage.create({
    thread: thread._id,
    sender: user._id,
    senderRole,
    recipientRole,
    text
  });

  thread.lastMessage = text.slice(0, 500);
  thread.lastMessageAt = message.createdAt || new Date();
  thread.lastSenderRole = senderRole;
  if (senderRole === 'seller') {
    thread.adminUnread = (thread.adminUnread || 0) + 1;
  } else {
    thread.sellerUnread = (thread.sellerUnread || 0) + 1;
  }
  await thread.save();

  const populatedThread = await populateThread(thread._id);
  const socketPayload = {
    threadId: String(thread._id),
    conversationId: String(thread._id),
    message: message.toObject()
  };

  const senderName = senderRole === 'seller'
    ? (populatedThread?.seller?.businessName || user.name || 'Seller')
    : (user.name || 'Admin Support');

  const socketApi = getSockets();
  let recipientOnline = false;

  if (socketApi) {
    try {
      if (senderRole === 'seller') {
        // All connected admins get the message; the seller's own other devices refresh the thread.
        recipientOnline = socketApi.isAnyRoleOnline(ADMIN_ROLES);
        for (const role of ADMIN_ROLES) socketApi.getIO().to(`role:${role}`).emit('chat:message', socketPayload);
        socketApi.emitToUser(String(thread.sellerUser), 'chat:message', socketPayload);
      } else {
        recipientOnline = socketApi.isUserOnline(String(thread.sellerUser));
        socketApi.emitToUser(String(thread.sellerUser), 'chat:message', socketPayload);
        for (const role of ADMIN_ROLES) socketApi.getIO().to(`role:${role}`).emit('chat:message', socketPayload);
      }
    } catch (err) {
      logger.warn(`Chat socket emit failed: ${err.message}`);
    }
  }

  // Push only when recipient has no live socket connection (no duplicate with Socket.IO).
  if (!recipientOnline) {
    try {
      const notificationService = require('./notification.service');
      if (senderRole === 'seller') {
        const admins = await User.find({
          role: { $in: ADMIN_PUSH_ROLES },
          isActive: { $ne: false },
          isBlocked: { $ne: true }
        }).select('_id role').lean();
        for (const admin of admins) {
          await notificationService.sendChatNotification(admin._id, {
            conversationId: String(thread._id),
            senderId: String(user._id),
            senderName,
            body: text,
            messageId: String(message._id),
            recipientRole: admin.role
          });
        }
      } else {
        await notificationService.sendChatNotification(thread.sellerUser, {
          conversationId: String(thread._id),
          senderId: String(user._id),
          senderName,
          body: text,
          messageId: String(message._id),
          recipientRole: 'seller'
        });
      }
    } catch (err) {
      logger.warn(`Chat push notification failed: ${err.message}`);
    }
  }

  return { thread: populatedThread, message: message.toObject() };
};

module.exports = {
  getOrCreateSellerThread,
  listThreadsForAdmin,
  getMessages,
  markRead,
  sendMessage,
  ADMIN_ROLES
};
