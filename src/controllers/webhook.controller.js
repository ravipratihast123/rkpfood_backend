/**
 * @file Webhook Controller
 * Razorpay webhook receiver with raw-body HMAC verification and event-level idempotency.
 */
const crypto = require('crypto');
const config = require('../config');
const catchAsync = require('../utils/catchAsync');
const paymentService = require('../services/payment.service');
const subscriptionService = require('../services/subscription.service');
const walletService = require('../services/wallet.service');
const logger = require('../utils/logger');
const { SubscriptionPayment, SellerSubscription, Payment, Order, SubOrder, WalletRecharge, WebhookEvent } = require('../models');

const getRawPayload = (req) => {
  if (req.rawBody) return req.rawBody;
  return Buffer.from(JSON.stringify(req.body || {}), 'utf8');
};

const verifyRazorpayWebhookSignature = (req, signature) => {
  const secret = config.razorpay.webhookSecret;
  if (!secret || !signature || typeof signature !== 'string') {
    return false;
  }
  const payload = getRawPayload(req);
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

const buildEventId = (req, event) => {
  const headerId = req.headers['x-razorpay-event-id'];
  if (headerId) return String(headerId).trim();
  // Razorpay retries send the same payload. Hash the raw body + event name
  // so a retried delivery is still detected when the header is unavailable.
  return crypto
    .createHash('sha256')
    .update(getRawPayload(req))
    .update(String(event || ''))
    .digest('hex');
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
  const eventId = buildEventId(req, event);

  let claim;
  try {
    claim = await WebhookEvent.create({
      eventId,
      provider: 'razorpay',
      event: String(event || 'unknown'),
      status: 'processing'
    });
  } catch (err) {
    if (err && err.code === 11000) {
      logger.info(`Duplicate Razorpay webhook ignored: ${event} (${eventId})`);
      return res.status(200).json({ success: true, message: 'Webhook already processed', duplicate: true });
    }
    throw err;
  }

  logger.info(`Razorpay webhook received: ${event} (${eventId})`);
  let criticalError = null;

  try {
    switch (event) {
      case 'payment.captured':
      case 'order.paid': {
        const paymentEntity = payload.payment?.entity;
        const orderEntity = payload.order?.entity;
        const razorpayOrderId = paymentEntity?.order_id || orderEntity?.id;
        const razorpayPaymentId = paymentEntity?.id;

        if (!razorpayPaymentId) {
          logger.warn(`Webhook ${event} skipped: missing Razorpay payment ID`);
          break;
        }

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

        // Subscription payment reconciliation (service fetches and confirms captured status)
        const subPayment = await SubscriptionPayment.findOne({ razorpayOrderId });
        if (subPayment && subPayment.status !== 'success') {
          try {
            await subscriptionService.activateSubscriptionFromWebhook(
              razorpayOrderId,
              razorpayPaymentId
            );
            logger.info(`Subscription activated via webhook for order: ${razorpayOrderId}`);
          } catch (err) {
            criticalError = err;
            logger.error(`Webhook subscription activation error: ${err.message}`);
          }
        }

        // Wallet recharge reconciliation (idempotent)
        const walletRecharge = await WalletRecharge.findOne({ razorpayOrderId });
        if (walletRecharge && walletRecharge.status !== 'verified') {
          try {
            const result = await walletService.processWalletRechargeFromWebhook(razorpayOrderId, razorpayPaymentId, paymentEntity);
            if (result?.processed) {
              logger.info(`Wallet recharge processed via webhook for order: ${razorpayOrderId}`);
            } else if (result?.reason && result.reason !== 'already_verified') {
              logger.warn(`Wallet recharge webhook skipped (${result.reason}) for order: ${razorpayOrderId}`);
            }
          } catch (err) {
            criticalError = err;
            logger.error(`Webhook wallet recharge error: ${err.message}`);
          }
        }

        // Product order payment reconciliation (service fetches and confirms captured status)
        const orderPayment = await Payment.findOne({ razorpayOrderId });
        if (orderPayment && orderPayment.status !== 'success') {
          try {
            await paymentService.processOrderPaymentFromWebhook(
              razorpayOrderId,
              razorpayPaymentId,
              paymentEntity
            );
            logger.info(`Order payment processed via webhook for order: ${razorpayOrderId}`);
          } catch (err) {
            criticalError = err;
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
        if (orderPayment && orderPayment.status !== 'success' && !['refunded', 'partial_refund'].includes(orderPayment.status)) {
          orderPayment.status = 'failed';
          orderPayment.metadata = {
            ...(orderPayment.metadata && typeof orderPayment.metadata === 'object' ? orderPayment.metadata : {}),
            failureReason: failReason,
            lastEvent: 'failed'
          };
          orderPayment.markModified('metadata');
          await orderPayment.save();
          if (orderPayment.orderId) {
            await Order.updateOne(
              { _id: orderPayment.orderId, paymentStatus: { $nin: ['paid', 'refunded', 'partial_refund'] } },
              { $set: { paymentStatus: 'failed' } }
            );
            await SubOrder.updateMany(
              { parentOrder: orderPayment.orderId, paymentStatus: { $nin: ['paid', 'refunded', 'partial_refund'] } },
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
        if (paymentEntity?.status && paymentEntity.status !== 'captured') {
          logger.warn(`COD QR webhook skipped: payment ${paymentEntity.id} status is ${paymentEntity.status}`);
          break;
        }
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
        if (paymentEntity?.status && paymentEntity.status !== 'captured') {
          logger.warn(`COD payment link webhook skipped: payment ${paymentEntity.id} status is ${paymentEntity.status}`);
          break;
        }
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
      case 'refund.processed':
      case 'refund.failed': {
        const refundEntity = payload.refund?.entity;
        if (refundEntity) {
          try {
            await paymentService.applyRefundWebhook(refundEntity, event);
            logger.info(`Refund ${event} applied: ${refundEntity.id}, amount: ${refundEntity.amount}`);
          } catch (err) {
            criticalError = err;
            logger.error(`Webhook refund error: ${err.message}`);
          }
        }
        break;
      }

      default:
        logger.info(`Unhandled webhook event: ${event}`);
    }

    if (criticalError) {
      await WebhookEvent.deleteOne({ _id: claim._id }).catch(() => {});
      return res.status(500).json({
        success: false,
        message: 'Webhook processing failed. Retry required.',
        code: 'WEBHOOK_PROCESSING_FAILED'
      });
    }

    claim.status = 'processed';
    claim.processedAt = new Date();
    await claim.save();
  } catch (err) {
    // Release the claim so Razorpay retry can process the event again.
    await WebhookEvent.deleteOne({ _id: claim._id }).catch(() => {});
    throw err;
  }

  res.status(200).json({ success: true, message: 'Webhook processed' });
});

// Verifies Resend webhook requests signed with Svix headers.
const verifyResendWebhookSignature = (req, secret = config.email.resendWebhookSecret, toleranceSeconds = 300) => {
  if (!secret) return false;
  const id = req.headers['svix-id'];
  const timestamp = req.headers['svix-timestamp'];
  const signatureHeader = req.headers['svix-signature'];
  if (!id || !timestamp || !signatureHeader) return false;
  const timestampNumber = Number(timestamp);
  if (!Number.isFinite(timestampNumber)) return false;
  if (toleranceSeconds > 0 && Math.abs(Math.floor(Date.now() / 1000) - timestampNumber) > toleranceSeconds) {
    return false;
  }
  let secretBytes;
  try {
    const rawSecret = String(secret).startsWith('whsec_') ? String(secret).slice(6) : String(secret);
    secretBytes = Buffer.from(rawSecret, 'base64');
  } catch (_) {
    return false;
  }
  const signedContent = `${id}.${timestamp}.${getRawPayload(req).toString('utf8')}`;
  const expected = crypto.createHmac('sha256', secretBytes).update(signedContent).digest('base64');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const signatures = String(signatureHeader)
    .split(' ')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => (part.startsWith('v1,') ? part.slice(3) : part));
  return signatures.some((signature) => {
    const sigBuf = Buffer.from(signature, 'utf8');
    return sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf);
  });
};

// Resend webhook: tracks actual delivery status (delivered, bounced, failed...) in EmailDelivery.
const resendWebhook = catchAsync(async (req, res) => {
  if (!config.email.resendWebhookSecret) {
    logger.warn('Resend webhook received but RESEND_WEBHOOK_SECRET is not configured.');
    return res.status(503).json({ success: false, message: 'Resend webhook secret is not configured', code: 'WEBHOOK_NOT_CONFIGURED' });
  }

  const eventId = String(req.headers['svix-id'] || '').trim();
  if (!eventId) {
    return res.status(400).json({ success: false, message: 'Missing webhook event id', code: 'MISSING_EVENT_ID' });
  }
  if (!verifyResendWebhookSignature(req)) {
    logger.warn('Invalid Resend webhook signature.');
    return res.status(400).json({ success: false, message: 'Invalid signature', code: 'INVALID_WEBHOOK' });
  }

  const eventType = String(req.body?.type || 'unknown');
  const data = req.body?.data || {};
  let claim;
  try {
    claim = await WebhookEvent.create({
      eventId,
      provider: 'resend',
      event: eventType,
      status: 'processing'
    });
  } catch (err) {
    if (err && err.code === 11000) {
      logger.info('Duplicate Resend webhook ignored.', { event: 'resend_webhook', eventType, eventId });
      return res.status(200).json({ success: true, message: 'Webhook already processed', duplicate: true });
    }
    throw err;
  }

  try {
    const emailId = data?.email_id || data?.id || null;
    if (!emailId) {
      logger.warn('Resend webhook ignored: missing email_id.', { event: 'resend_webhook', eventType, eventId });
      claim.status = 'processed';
      claim.processedAt = new Date();
      await claim.save();
      return res.status(200).json({ success: true, message: 'Webhook ignored' });
    }
    const emailService = require('../services/email.service');
    const delivery = await emailService.applyResendWebhookEvent({ eventId, eventType, data });
    claim.status = 'processed';
    claim.processedAt = new Date();
    await claim.save();
    logger.info('Resend webhook processed.', {
      event: 'resend_webhook',
      eventType,
      eventId,
      emailId,
      status: delivery?.status || 'unknown'
    });
    return res.status(200).json({ success: true, message: 'Webhook processed' });
  } catch (err) {
    await WebhookEvent.deleteOne({ _id: claim._id }).catch(() => {});
    logger.error('Resend webhook processing failed.', {
      event: 'resend_webhook_failed',
      eventType,
      eventId,
      error: { message: err.message }
    });
    return res.status(500).json({ success: false, message: 'Webhook processing failed. Retry required.', code: 'WEBHOOK_PROCESSING_FAILED' });
  }
});

module.exports = { razorpayWebhook, resendWebhook, verifyResendWebhookSignature };
