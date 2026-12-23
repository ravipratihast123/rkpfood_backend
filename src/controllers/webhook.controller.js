/**
 * @file Webhook Controller
 */
const crypto = require('crypto');
const config = require('../config');
const catchAsync = require('../utils/catchAsync');
const paymentService = require('../services/payment.service');
const subscriptionService = require('../services/subscription.service');
const walletService = require('../services/wallet.service');
const logger = require('../utils/logger');
const { SubscriptionPayment, SellerSubscription, Payment, Order, WalletRecharge } = require('../models');

const verifyRazorpayWebhookSignature = (req, signature) => {
  const secret = config.razorpay.webhookSecret;
  if (!secret || !signature || typeof signature !== 'string') {
    return false;
  }
  const payload = req.rawBody
    ? req.rawBody
    : Buffer.from(JSON.stringify(req.body || {}), 'utf8');
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedSignature, 'utf8');
  const sigBuf = Buffer.from(signature.trim(), 'utf8');
  if (expectedBuf.length !== sigBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, sigBuf);
};

const razorpayWebhook = catchAsync(async (req, res) => {
  const signature = req.headers['x-razorpay-signature'];
  if (!signature) {
    logger.warn('Webhook received without signature');
    return res.status(400).json({ success: false, message: 'Missing signature', code: 'MISSING_SIGNATURE' });
  }

  const isValid = verifyRazorpayWebhookSignature(req, signature);
  if (!isValid) {
    logger.warn('Invalid webhook signature');
    return res.status(400).json({ success: false, message: 'Invalid signature', code: 'INVALID_WEBHOOK' });
  }

  const event = req.body.event;
  const payload = req.body.payload || {};
  logger.info(`Razorpay webhook received: ${event}`);

  switch (event) {
    case 'payment.captured':
    case 'payment.authorized':
    case 'order.paid': {
      const paymentEntity = payload.payment?.entity;
      const orderEntity = payload.order?.entity;
      const razorpayOrderId = paymentEntity?.order_id || orderEntity?.id;
      const razorpayPaymentId = paymentEntity?.id;

      // COD QR / Payment Link reconciliation (idempotent)
      const qrId = paymentEntity?.qr_code_id || payload.qr_code?.entity?.id ||
        paymentEntity?.payment_link_id || payload.payment_link?.entity?.id;
      if (qrId) {
        try {
          const deliveryService = require('../services/delivery.service');
          await deliveryService.markCodPaymentSuccess(qrId, razorpayPaymentId, { amount: paymentEntity?.amount });
          logger.info(`COD QR payment processed via webhook for QR: ${qrId}`);
        } catch (err) {
          logger.error(`Webhook COD QR payment error: ${err.message}`);
        }
      }

      if (!razorpayOrderId) break;

      // Subscription payment reconciliation (idempotent)
      const subPayment = await SubscriptionPayment.findOne({ razorpayOrderId });
      if (subPayment && subPayment.status !== 'success' && razorpayPaymentId) {
        try {
          await subscriptionService.activateSubscriptionFromWebhook(
            razorpayOrderId,
            razorpayPaymentId,
            paymentEntity
          );
          logger.info(`Subscription activated via webhook for order: ${razorpayOrderId}`);
        } catch (err) {
          logger.error(`Webhook subscription activation error: ${err.message}`);
        }
      }

      // Wallet recharge reconciliation (idempotent)
      const walletRecharge = await WalletRecharge.findOne({ razorpayOrderId });
      if (walletRecharge && walletRecharge.status !== 'verified' && razorpayPaymentId) {
        try {
          await walletService.processWalletRechargeFromWebhook(razorpayOrderId, razorpayPaymentId, paymentEntity);
          logger.info(`Wallet recharge processed via webhook for order: ${razorpayOrderId}`);
        } catch (err) {
          logger.error(`Webhook wallet recharge error: ${err.message}`);
        }
      }

      // Product order payment reconciliation (idempotent)
      const orderPayment = await Payment.findOne({ razorpayOrderId });
      if (orderPayment && orderPayment.status !== 'success' && razorpayPaymentId) {
        try {
          await paymentService.processOrderPaymentFromWebhook(
            razorpayOrderId,
            razorpayPaymentId,
            paymentEntity
          );
          logger.info(`Order payment processed via webhook for order: ${razorpayOrderId}`);
        } catch (err) {
          logger.error(`Webhook order payment error: ${err.message}`);
        }
      }
      break;
    }

    case 'payment.failed': {
      const paymentEntity = payload.payment?.entity;
      const razorpayOrderId = paymentEntity?.order_id;
      if (!razorpayOrderId) break;

      const failReason = paymentEntity?.error_description || paymentEntity?.error_reason || 'Payment failed';

      const subPayment = await SubscriptionPayment.findOne({ razorpayOrderId });
      if (subPayment && subPayment.status !== 'success') {
        subPayment.status = 'failed';
        subPayment.metadata = { ...(subPayment.metadata || {}), failureReason: failReason };
        await subPayment.save();
        if (subPayment.subscriptionId) {
          await SellerSubscription.updateOne(
            { _id: subPayment.subscriptionId, status: { $ne: 'active' } },
            { $set: { status: 'failed' } }
          );
        }
        logger.info(`Subscription payment marked failed via webhook: ${razorpayOrderId}`);
      }

      const orderPayment = await Payment.findOne({ razorpayOrderId });
      if (orderPayment && orderPayment.status !== 'success') {
        orderPayment.status = 'failed';
        orderPayment.metadata = {
          ...(orderPayment.metadata && typeof orderPayment.metadata === 'object' ? orderPayment.metadata : {}),
          failureReason: failReason
        };
        orderPayment.markModified('metadata');
        await orderPayment.save();
        if (orderPayment.orderId) {
          await Order.updateOne(
            { _id: orderPayment.orderId, paymentStatus: { $ne: 'paid' } },
            { $set: { paymentStatus: 'failed' } }
          );
        }
        logger.info(`Order payment marked failed via webhook: ${razorpayOrderId}`);
      }
      break;
    }

    case 'qr_code.credited': {
      const qrEntity = payload.qr_code?.entity;
      const paymentEntity = payload.payment?.entity;
      const qrId = qrEntity?.id || paymentEntity?.qr_code_id;
      if (qrId) {
        try {
          const deliveryService = require('../services/delivery.service');
          await deliveryService.markCodPaymentSuccess(
            qrId,
            paymentEntity?.id,
            { amount: paymentEntity?.amount || qrEntity?.amount }
          );
          logger.info(`COD QR credited via webhook: ${qrId}`);
        } catch (err) {
          logger.error(`Webhook COD QR credited error: ${err.message}`);
        }
      }
      break;
    }

    case 'payment_link.paid': {
      const linkEntity = payload.payment_link?.entity;
      const paymentEntity = payload.payment?.entity;
      const linkId = linkEntity?.id || paymentEntity?.payment_link_id;
      if (linkId) {
        try {
          const deliveryService = require('../services/delivery.service');
          await deliveryService.markCodPaymentSuccess(
            linkId,
            paymentEntity?.id,
            { amount: paymentEntity?.amount || linkEntity?.amount_paid || linkEntity?.amount }
          );
          logger.info(`COD payment link paid via webhook: ${linkId}`);
        } catch (err) {
          logger.error(`Webhook COD payment link error: ${err.message}`);
        }
      }
      break;
    }

    case 'qr_code.closed':
    case 'qr_code.expired': {
      const qrEntity = payload.qr_code?.entity;
      if (qrEntity?.id) {
        try {
          const deliveryService = require('../services/delivery.service');
          await deliveryService.markCodQrExpired(qrEntity.id);
          logger.info(`COD QR expired/closed via webhook: ${qrEntity.id}`);
        } catch (err) {
          logger.error(`Webhook COD QR expiry error: ${err.message}`);
        }
      }
      break;
    }

    case 'refund.created':
    case 'refund.processed': {
      const refundEntity = payload.refund?.entity;
      if (refundEntity) {
        logger.info(`Refund ${event}: ${refundEntity.id}, amount: ${refundEntity.amount}`);
      }
      break;
    }

    default:
      logger.info(`Unhandled webhook event: ${event}`);
  }

  res.status(200).json({ success: true, message: 'Webhook processed' });
});

module.exports = { razorpayWebhook };
