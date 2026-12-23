/**
 * @file Cron Jobs Registry
 * @description Registers and starts all scheduled background jobs
 */

const cron = require('node-cron');
const logger = require('../utils/logger');
const { checkSubscriptionExpiry } = require('./subscriptionExpiry.job');
const { sendExpiryReminders } = require('./expiryReminder.job');
const { resetMonthlyOrderUsage } = require('./orderUsageReset.job');
const { recoverOrderInvoices } = require('./invoiceRecovery.job');
const scratchCashbackService = require('../services/scratchCashback.service');

const startJobs = () => {
  // Settle eligible cashback after return windows complete & expire old scratch cards (every 5 minutes)
  cron.schedule('*/5 * * * *', async () => {
    try {
      await scratchCashbackService.expireOldScratchCards();
      await scratchCashbackService.runCashbackSettlement();
    } catch (error) {
      logger.error('[JOB] Cashback settlement cron failed:', error);
    }
  });

  // Recover interrupted or failed order invoices every 2 minutes
  cron.schedule('*/2 * * * *', async () => {
    try {
      await recoverOrderInvoices();
    } catch (error) {
      logger.error('[JOB] Invoice recovery cron failed:', error);
    }
  });

  // Also run an initial recovery sweep shortly after server startup
  setTimeout(() => {
    recoverOrderInvoices().catch(() => {});
  }, 5000);
  // Check subscription expiry every hour
  cron.schedule('0 * * * *', async () => {
    logger.info('[JOB] Running subscription expiry check...');
    try {
      await checkSubscriptionExpiry();
    } catch (error) {
      logger.error('[JOB] Subscription expiry check failed:', error);
    }
  });

  // Send expiry reminders daily at 9 AM UTC
  cron.schedule('0 9 * * *', async () => {
    logger.info('[JOB] Running expiry reminder job...');
    try {
      await sendExpiryReminders();
    } catch (error) {
      logger.error('[JOB] Expiry reminder job failed:', error);
    }
  });

  // Reset monthly order usage on 1st of every month at midnight UTC
  cron.schedule('0 0 1 * *', async () => {
    logger.info('[JOB] Running monthly order usage reset...');
    try {
      await resetMonthlyOrderUsage();
    } catch (error) {
      logger.error('[JOB] Monthly order usage reset failed:', error);
    }
  });

  logger.info('[JOB] All scheduled jobs registered');
};

module.exports = { startJobs };
