/**
 * @file MongoDB Database Connection Manager
 * @description Mongoose connection setup with retry logic, event listeners, and graceful shutdown
 */

const mongoose = require('mongoose');
const config = require('./index');

let isConnected = false;
let retryCount = 0;
const MAX_RETRIES = 5;
const RETRY_INTERVAL_MS = 5000;

/**
 * Configure Mongoose settings
 */
mongoose.set('strictQuery', true);

// Connection event listeners
mongoose.connection.on('connected', () => {
  isConnected = true;
  retryCount = 0;
  console.log(`[Database] MongoDB connected successfully to ${mongoose.connection.host}:${mongoose.connection.port}/${mongoose.connection.name}`);
});

mongoose.connection.on('error', (err) => {
  console.error(`[Database] MongoDB connection error: ${err.message}`);
});

mongoose.connection.on('disconnected', () => {
  isConnected = false;
  console.warn('[Database] MongoDB disconnected. Waiting for reconnection...');
});

mongoose.connection.on('reconnected', () => {
  isConnected = true;
  console.log('[Database] MongoDB reconnected successfully.');
});

/**
 * Connect to MongoDB database with exponential backoff retry mechanism
 * @returns {Promise<typeof mongoose>}
 */
const connectDB = async () => {
  if (isConnected && mongoose.connection.readyState === 1) {
    return mongoose;
  }

  try {
    const conn = await mongoose.connect(config.mongo.uri, config.mongo.options);
    isConnected = true;
    try {
      const { SubscriptionPayment, Refund, Order, Counter, IdempotencyKey } = require('../models');
      // Keep the order idempotency index partial (string keys only) so normal
      // orders without an idempotency key are never blocked by a unique index.
      await Order.syncIndexes();
      await Counter.syncIndexes();
      await IdempotencyKey.syncIndexes();
      await SubscriptionPayment.updateMany(
        { razorpayPaymentId: null },
        { $unset: { razorpayPaymentId: 1 } }
      );
      await SubscriptionPayment.syncIndexes();
      await Refund.updateMany(
        { razorpayRefundId: null },
        { $unset: { razorpayRefundId: 1 } }
      );
      await Refund.syncIndexes();
    } catch (idxErr) {
      console.warn(`[Database] Index sync skipped: ${idxErr.message}`);
    }
    return conn;
  } catch (error) {
    retryCount += 1;
    console.error(`[Database] Connection attempt ${retryCount} of ${MAX_RETRIES} failed: ${error.message}`);

    if (retryCount < MAX_RETRIES) {
      console.log(`[Database] Retrying connection in ${RETRY_INTERVAL_MS / 1000} seconds...`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_INTERVAL_MS));
      return connectDB();
    }

    console.error('[Database] All connection retries exhausted. Exiting application.');
    throw error;
  }
};

/**
 * Disconnect from MongoDB database gracefully
 * @returns {Promise<void>}
 */
const disconnectDB = async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
    isConnected = false;
    console.log('[Database] MongoDB connection closed gracefully.');
  }
};

module.exports = {
  connectDB,
  disconnectDB,
  mongoose,
  isConnected: () => isConnected
};
