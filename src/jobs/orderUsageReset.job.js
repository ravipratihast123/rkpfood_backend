/**
 * @file Monthly Order Usage Reset Job
 * @description Resets usedOrders counter for all active subscriptions at the start of each month
 */

const { SellerSubscription } = require('../models');
const logger = require('../utils/logger');

const resetMonthlyOrderUsage = async () => {
  try {
    const result = await SellerSubscription.updateMany(
      { status: 'active' },
      { $set: { usedOrders: 0 } }
    );

    logger.info(`[JOB] Reset monthly order usage for ${result.modifiedCount} active subscriptions`);
  } catch (error) {
    logger.error('[JOB] Failed to reset monthly order usage:', error);
    throw error;
  }
};

module.exports = { resetMonthlyOrderUsage };
