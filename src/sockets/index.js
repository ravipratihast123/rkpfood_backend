/**
 * @file Socket.IO Initialization
 * @description Configures Socket.IO for real-time notifications and order updates
 */

const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const config = require('../config');
const logger = require('../utils/logger');

let io;

// Tracks how many live sockets each authenticated user has, plus their role.
// Used to skip FCM pushes when the recipient already gets the event on Socket.IO.
const onlineUsers = new Map(); // userId -> { role, count }

const trackSocketOnline = (userId, role) => {
  if (!userId) return;
  const key = String(userId);
  const current = onlineUsers.get(key);
  if (current) {
    current.count += 1;
    current.role = role || current.role;
  } else {
    onlineUsers.set(key, { role: role || 'customer', count: 1 });
  }
};

const trackSocketOffline = (userId) => {
  if (!userId) return;
  const key = String(userId);
  const current = onlineUsers.get(key);
  if (!current) return;
  current.count -= 1;
  if (current.count <= 0) onlineUsers.delete(key);
};

const isUserOnline = (userId) => {
  if (!userId) return false;
  const entry = onlineUsers.get(String(userId));
  return Boolean(entry && entry.count > 0);
};

const isAnyRoleOnline = (roles = []) => {
  const list = (Array.isArray(roles) ? roles : [roles]).map(String);
  for (const entry of onlineUsers.values()) {
    if (entry.count > 0 && list.includes(String(entry.role))) return true;
  }
  return false;
};

const initializeSocket = (server) => {
  io = new Server(server, {
    cors: {
      origin: [
        config.urls.client,
        config.urls.seller,
        config.urls.admin,
        config.urls.website,
        'https://rkpfood-customer-website.onrender.com',
        'https://rkpfood-seller-pannel.onrender.com',
        'http://localhost:3000',
        'http://localhost:3001',
        'http://localhost:3002',
        'http://localhost:5173',
        'http://127.0.0.1:5173'
      ],
      methods: ['GET', 'POST'],
      credentials: true
    },
    pingTimeout: 60000,
    pingInterval: 25000
  });

  // Authentication middleware
  // Anonymous connections are allowed so the public catalogue stream
  // (product:approved etc.) reaches signed-out storefronts. Guests only ever
  // join the public catalogue room and never a user/role room.
  io.use((socket, next) => {
    const token = socket.handshake.auth.token || socket.handshake.query.token;
    if (!token) {
      socket.userId = null;
      socket.userRole = 'guest';
      return next();
    }
    try {
      const decoded = jwt.verify(token, config.jwt.secret);
      socket.userId = decoded.userId;
      socket.userRole = decoded.role;
      next();
    } catch (err) {
      // An expired/invalid token must not stop catalogue updates from flowing;
      // degrade to a guest connection instead of rejecting the socket.
      socket.userId = null;
      socket.userRole = 'guest';
      next();
    }
  });

  io.on('connection', (socket) => {
    logger.info(`Socket connected: ${socket.userId || 'guest'} (${socket.userRole})`);

    // Every connection receives public catalogue events
    socket.join('catalog');

    // Guests stop here: no user, role, seller or admin room membership
    if (!socket.userId) {
      socket.on('disconnect', (reason) => {
        logger.info(`Guest socket disconnected - ${reason}`);
      });
      return;
    }

    trackSocketOnline(socket.userId, socket.userRole);

    // Join user-specific room
    socket.join(`user:${socket.userId}`);

    // Join role-based room
    socket.join(`role:${socket.userRole}`);

    // Sellers join seller room
    if (socket.userRole === 'seller') {
      socket.join('sellers');
    }

    // Admins join admin room
    if (['admin', 'super_admin', 'support', 'finance', 'operations'].includes(socket.userRole)) {
      socket.join('admins');
    }

    // Join specific order room. Only the owning customer, the seller of a
    // shipment in that order, the assigned delivery partner or admin staff
    // may join. Others are silently refused.
    socket.on('join:order', async (orderId) => {
      try {
        if (!orderId) return;
        const tracking = require('../services/deliveryTracking.service');
        const { User } = require('../models');
        const user = await User.findById(socket.userId).select('_id role isActive isBlocked').lean();
        if (!user || !user.isActive || user.isBlocked) return;
        const allowed = await tracking.canAccessOrderRoom(user, orderId);
        if (!allowed) return;
        socket.join(`order:${orderId}`);
      } catch (err) {
        logger.warn(`join:order refused: ${err.message}`);
      }
    });

    socket.on('leave:order', (orderId) => {
      socket.leave(`order:${orderId}`);
    });

    // ─── Live delivery location tracking ────────────────────────────────
    const respond = (ack, payload) => {
      if (typeof ack === 'function') ack(payload);
    };

    socket.on('delivery:location:update', async (payload, ack) => {
      if (typeof payload === 'function') {
        ack = payload;
        payload = {};
      }
      if (socket.userRole !== 'delivery_man' || !socket.userId) {
        return respond(ack, { success: false, code: 'FORBIDDEN', message: 'Only delivery partners can send location updates' });
      }
      try {
        const tracking = require('../services/deliveryTracking.service');
        const result = await tracking.updatePartnerLocation(socket.userId, payload || {});
        return respond(ack, { success: true, ...result });
      } catch (err) {
        return respond(ack, {
          success: false,
          code: err.code || 'TRACKING_ERROR',
          message: err.message || 'Location update failed'
        });
      }
    });

    socket.on('delivery:location:subscribe', async (payload, ack) => {
      if (typeof payload === 'function') {
        ack = payload;
        payload = {};
      }
      try {
        const orderId = payload && (payload.orderId || payload.order || payload.subOrderId);
        const tracking = require('../services/deliveryTracking.service');
        const { User } = require('../models');
        const user = await User.findById(socket.userId).select('_id role isActive isBlocked').lean();
        if (!user || !user.isActive || user.isBlocked) {
          return respond(ack, { success: false, code: 'FORBIDDEN', message: 'Not authorized' });
        }
        // A sub-order reference resolves to its parent order.
        let resolvedOrderId = orderId;
        const { SubOrder } = require('../models');
        const mongoose = require('mongoose');
        if (orderId && mongoose.Types.ObjectId.isValid(String(orderId))) {
          const isOrder = await require('../models').Order.exists({ _id: orderId });
          if (!isOrder) {
            const sub = await SubOrder.findById(orderId).select('parentOrder').lean();
            if (sub) resolvedOrderId = sub.parentOrder;
          }
        }
        const snapshot = await tracking.getOrderTracking(resolvedOrderId, user);
        const room = tracking.trackingRoom(resolvedOrderId);
        socket.join(room);
        socket.emit('delivery:location:snapshot', snapshot);
        return respond(ack, { success: true, room, snapshot });
      } catch (err) {
        return respond(ack, {
          success: false,
          code: err.code || 'TRACKING_ERROR',
          message: err.message || 'Could not subscribe to tracking'
        });
      }
    });

    socket.on('delivery:location:unsubscribe', (payload, ack) => {
      if (typeof payload === 'function') {
        ack = payload;
        payload = {};
      }
      const orderId = payload && (payload.orderId || payload.parentOrderId);
      if (orderId) {
        socket.leave(`tracking:order:${orderId}`);
      }
      respond(ack, { success: true });
    });

    // ─── Video KYC call signaling (WebRTC offer/answer/ICE relay) ─────────
    const kycRooms = new Set();

    socket.on('video_kyc:join', (payload) => {
      const sessionId = payload && payload.sessionId ? payload.sessionId.toString() : '';
      if (!sessionId) return;
      const room = `kyc:${sessionId}`;
      socket.join(room);
      kycRooms.add(sessionId);
      socket.to(room).emit('video_kyc:peer_joined', {
        sessionId,
        peerId: socket.id,
        role: socket.userRole
      });
    });

    socket.on('video_kyc:leave', (payload) => {
      const sessionId = payload && payload.sessionId ? payload.sessionId.toString() : '';
      if (!sessionId) return;
      const room = `kyc:${sessionId}`;
      socket.to(room).emit('video_kyc:peer_left', {
        sessionId,
        peerId: socket.id,
        role: socket.userRole
      });
      socket.leave(room);
      kycRooms.delete(sessionId);
    });

    socket.on('video_kyc:signal', (payload) => {
      const sessionId = payload && payload.sessionId ? payload.sessionId.toString() : '';
      if (!sessionId) return;
      const room = `kyc:${sessionId}`;
      socket.to(room).emit('video_kyc:signal', {
        ...payload,
        sessionId,
        from: socket.id,
        role: socket.userRole
      });
    });

    socket.on('disconnect', (reason) => {
      trackSocketOffline(socket.userId);
      kycRooms.forEach((sessionId) => {
        socket.to(`kyc:${sessionId}`).emit('video_kyc:peer_left', {
          sessionId,
          peerId: socket.id,
          role: socket.userRole
        });
      });
      kycRooms.clear();
      logger.info(`Socket disconnected: ${socket.userId} - ${reason}`);
    });
  });

  logger.info('Socket.IO initialized');
  return io;
};

const getIO = () => {
  if (!io) {
    throw new Error('Socket.IO not initialized');
  }
  return io;
};

// Emit helpers
const emitToUser = (userId, event, data) => {
  if (io) io.to(`user:${userId}`).emit(event, data);
};

const emitToAdmins = (event, data) => {
  if (io) io.to('admins').emit(event, data);
};

const emitToSellers = (event, data) => {
  if (io) io.to('sellers').emit(event, data);
};

/**
 * Broadcast a public catalogue event to every connected storefront
 * (signed-in and guest clients alike).
 */
const emitToCatalog = (event, data) => {
  if (io) io.to('catalog').emit(event, data);
};

const emitToOrder = (orderId, event, data) => {
  if (io) io.to(`order:${orderId}`).emit(event, data);
};

/**
 * Broadcast live tracking events only to sockets that passed the
 * order-specific authorization check in `delivery:location:subscribe`.
 */
const emitToTracking = (orderId, event, data) => {
  if (io) io.to(`tracking:order:${orderId}`).emit(event, data);
};

module.exports = {
  initializeSocket,
  getIO,
  isUserOnline,
  isAnyRoleOnline,
  emitToUser,
  emitToAdmins,
  emitToSellers,
  emitToCatalog,
  emitToOrder,
  emitToTracking
};
