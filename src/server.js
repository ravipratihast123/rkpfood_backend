/**
 * @file Server Entry Point
 * @description Connects to MongoDB, initializes Firebase, starts HTTP server with Socket.IO, and registers cron jobs
 */

const http = require('http');
const app = require('./app');
const config = require('./config');
const { connectDB } = require('./config/database');
const { initializeFirebase } = require('./config/firebase');
const logger = require('./utils/logger');
const { initializeSocket } = require('./sockets');
const { startJobs } = require('./jobs');

const server = http.createServer(app);

// Initialize Socket.IO
const io = initializeSocket(server);
app.set('io', io);

/**
 * Graceful shutdown handler
 */
const gracefulShutdown = (signal) => {
  logger.info(`${signal} received. Starting graceful shutdown...`);

  server.close((err) => {
    if (err) {
      logger.error('Error during server close:', err);
      process.exit(1);
    }
    logger.info('HTTP server closed.');

    const mongoose = require('mongoose');
    mongoose.connection
      .close(false)
      .then(() => {
        logger.info('MongoDB connection closed.');
        process.exit(0);
      })
      .catch((mongoErr) => {
        logger.error('Error closing MongoDB connection:', mongoErr);
        process.exit(1);
      });
  });

  // Force shutdown after 30 seconds
  setTimeout(() => {
    logger.error('Forced shutdown due to timeout.');
    process.exit(1);
  }, 30000);
};

/**
 * Start the server
 */
const startServer = async () => {
  try {
    // 1. Connect to MongoDB
    await connectDB();

    // 2. Initialize Firebase Admin SDK
    initializeFirebase();

    // Show which email transport is active (no secrets are logged)
    const emailService = require('./services/email.service');
    const emailStatus = emailService.getEmailStatus();
    const sender = emailService.parseSender(emailStatus.transport).email || 'not set';
    logger.info('Email transport selected.', {
      event: 'email_startup',
      provider: emailStatus.transport,
      configured: emailStatus.configured,
      sender,
      renderFreeSmtpBlocked: emailStatus.smtpBlockedOnRenderFree
    });
    if (emailStatus.transport === 'smtp') {
      if (emailStatus.smtpBlockedOnRenderFree) {
        logger.warn('SMTP is blocked on Render Free (ports 25, 465, 587). Use a Render paid instance for Gmail SMTP, or set EMAIL_PROVIDER=gmail_api with GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, GMAIL_SENDER_EMAIL (HTTPS OAuth2).');
      } else {
        logger.info(`Using Gmail SMTP (${config.email.host}:${config.email.port}).`);
      }
    } else {
      logger.info(`Using ${emailStatus.transport} HTTPS API (port 443).`);
    }
    // Verify email connectivity in the background; do not block or crash server start.
    emailService.verifyEmailTransport().catch((error) => {
      logger.error('Email transport verification task failed.', { event: 'email_verify', error: { message: error.message } });
    });

    // 3. Start cron jobs
    startJobs();

    // 4. Start HTTP server
    server.listen(config.port, () => {
      logger.info(`╔══════════════════════════════════════════════════╗`);
      logger.info(`║  E-Commerce Platform Backend                    ║`);
      logger.info(`║  Environment: ${config.env.padEnd(34)}║`);
      logger.info(`║  Port: ${String(config.port).padEnd(41)}║`);
      logger.info(`║  Public URL: ${config.urls.backend}`);
      logger.info(`║  API: http://localhost:${config.port}/api/v1${' '.repeat(18)}║`);
      logger.info(`║  Docs: http://localhost:${config.port}/api-docs${' '.repeat(16)}║`);
      logger.info(`║  Health: http://localhost:${config.port}/api/v1/health${' '.repeat(8)}║`);
      logger.info(`╚══════════════════════════════════════════════════╝`);
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

// Handle signals
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Handle unhandled rejections
process.on('unhandledRejection', (reason) => {
  logger.error('UNHANDLED REJECTION:', reason);
});

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  logger.error('UNCAUGHT EXCEPTION:', error);
  process.exit(1);
});

startServer();

module.exports = server;
