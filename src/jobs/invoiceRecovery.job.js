/**
 * @file Invoice Recovery Job
 * @description Retries interrupted PDF uploads and failed order invoice emails safely
 */

const logger = require('../utils/logger');
const invoiceService = require('../services/invoice.service');

const recoverOrderInvoices = async () => {
  try {
    const count = await invoiceService.recoverPendingInvoices();
    if (count > 0) {
      logger.info(`[JOB] Processed ${count} pending/failed order invoices for recovery.`);
    }
    return count;
  } catch (error) {
    logger.error('[JOB] Order invoice recovery failed:', error);
    return 0;
  }
};

module.exports = { recoverOrderInvoices };
