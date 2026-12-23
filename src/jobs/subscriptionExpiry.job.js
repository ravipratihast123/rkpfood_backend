/**
 * @file Subscription Expiry Job
 * @description Finds active subscriptions past endDate and marks them as expired
 */

const { SellerSubscription, Seller, Notification } = require('../models');
const logger = require('../utils/logger');

const checkSubscriptionExpiry = async () => {
  const now = new Date();

  const expiredSubscriptions = await SellerSubscription.find({
    status: 'active',
    endDate: { $ne: null, $lt: now }
  });

  if (expiredSubscriptions.length === 0) {
    logger.info('[JOB] No expired subscriptions found');
    return;
  }

  logger.info(`[JOB] Found ${expiredSubscriptions.length} expired subscriptions`);

  for (const subscription of expiredSubscriptions) {
    try {
      subscription.status = 'expired';
      await subscription.save();

      await Seller.findByIdAndUpdate(subscription.sellerId, {
        subscriptionStatus: 'expired'
      });

      // Create notification
      const seller = await Seller.findById(subscription.sellerId);
      if (seller) {
        await Notification.create({
          user: seller.userId,
          title: 'Subscription Expired',
          body: `Your ${subscription.planName} subscription has expired. Please renew to continue using all features.`,
          type: 'subscription',
          data: {
            subscriptionId: subscription._id.toString(),
            action: 'subscription_expired'
          }
        });
      }

      logger.info(`[JOB] Expired subscription ${subscription._id} for seller ${subscription.sellerId}`);
    } catch (error) {
      logger.error(`[JOB] Failed to expire subscription ${subscription._id}:`, error);
    }
  }
};

module.exports = { checkSubscriptionExpiry };
