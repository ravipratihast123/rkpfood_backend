/**
 * @file Expiry Reminder Job
 * @description Sends notifications for subscriptions expiring in 7, 3, or 1 days
 */

const { SellerSubscription, Seller, Notification } = require('../models');
const logger = require('../utils/logger');

const sendExpiryReminders = async () => {
  const now = new Date();
  const reminders = [
    { days: 7, label: '7 days' },
    { days: 3, label: '3 days' },
    { days: 1, label: '1 day' }
  ];

  for (const reminder of reminders) {
    try {
      const targetDate = new Date(now);
      targetDate.setUTCDate(targetDate.getUTCDate() + reminder.days);

      const startOfDay = new Date(targetDate);
      startOfDay.setUTCHours(0, 0, 0, 0);
      const endOfDay = new Date(targetDate);
      endOfDay.setUTCHours(23, 59, 59, 999);

      const subscriptions = await SellerSubscription.find({
        status: 'active',
        endDate: { $gte: startOfDay, $lte: endOfDay }
      });

      for (const subscription of subscriptions) {
        // Deduplicate: check if reminder already sent
        const existingNotification = await Notification.findOne({
          'data.subscriptionId': subscription._id.toString(),
          'data.action': `expiry_reminder_${reminder.days}d`,
          createdAt: { $gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) }
        });

        if (existingNotification) continue;

        const seller = await Seller.findById(subscription.sellerId);
        if (!seller) continue;

        const notificationService = require('../services/notification.service');
        await notificationService.sendToUser(String(seller.userId), {
          title: 'Subscription Expiring Soon',
          body: `Your ${subscription.planName} subscription expires in ${reminder.label}. Renew now to avoid service interruption.`,
          type: 'subscription_update',
          clickAction: 'subscription',
          data: {
            subscriptionId: subscription._id.toString(),
            event: `expiry_reminder_${reminder.days}d`,
            action: `expiry_reminder_${reminder.days}d`,
            extra: { subscriptionId: subscription._id.toString() }
          },
          dedupeKey: `expiry_reminder_${reminder.days}d:${subscription._id}`
        });

        logger.info(`[JOB] Sent ${reminder.label} expiry reminder for subscription ${subscription._id}`);
      }
    } catch (error) {
      logger.error(`[JOB] Failed to process ${reminder.label} reminders:`, error);
    }
  }
};

module.exports = { sendExpiryReminders };
