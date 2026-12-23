/**
 * @file Socket.IO Initialization
 * @description Configures Socket.IO for real-time notifications and order updates
 */

const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const config = require('../config');
const logger = require('../utils/logger');

let io;

const initializeSocket = (server) => {
  io = new Server(server, {
    cors: {
      origin: [
        config.urls.client,
        config.urls.seller,
        config.urls.admin,
        config.urls.website,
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

    // Join specific order room
    socket.on('join:order', (orderId) => {
      socket.join(`order:${orderId}`);
    });

    socket.on('leave:order', (orderId) => {
      socket.leave(`order:${orderId}`);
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

module.exports = {
  initializeSocket,
  getIO,
  emitToUser,
  emitToAdmins,
  emitToSellers,
  emitToCatalog,
  emitToOrder
};
