/**
 * @file Razorpay Payment Gateway Configuration
 * @description Razorpay client instance and signature verification helpers using HMAC-SHA256
 */

const Razorpay = require('razorpay');
const crypto = require('crypto');
const config = require('./index');

/**
 * Razorpay client instance
 */
const razorpay = new Razorpay({
  key_id: config.razorpay.keyId || 'rzp_test_placeholder',
  key_secret: config.razorpay.keySecret || 'placeholder_secret'
});

/**
 * Verify Razorpay payment signature
 * Generated signature = HMAC-SHA256(order_id + "|" + razorpay_payment_id, secret)
 * @param {Object} params
 * @param {string} params.orderId - Razorpay Order ID (e.g., order_DBJOWzybf0sJbb)
 * @param {string} params.paymentId - Razorpay Payment ID (e.g., pay_29QQoUBi66xm2f)
 * @param {string} params.signature - Razorpay Signature to verify
 * @returns {boolean} True if signature is authentic, false otherwise
 */
const verifyPaymentSignature = ({ orderId, paymentId, signature }) => {
  if (!orderId || !paymentId || !signature) {
    return false;
  }

  try {
    const text = `${orderId}|${paymentId}`;
    const expectedSignature = crypto
      .createHmac('sha256', config.razorpay.keySecret)
      .update(text)
      .digest('hex');

    return crypto.timingSafeEqual(
      Buffer.from(expectedSignature, 'utf-8'),
      Buffer.from(signature, 'utf-8')
    );
  } catch (error) {
    return false;
  }
};

/**
 * Verify Razorpay webhook signature
 * @param {string|Buffer} rawPayload - Raw request body as string or buffer
 * @param {string} webhookSignature - Signature from 'x-razorpay-signature' header
 * @param {string} [customSecret] - Optional custom webhook secret
 * @returns {boolean} True if valid webhook signature
 */
const verifyWebhookSignature = (rawPayload, webhookSignature, customSecret) => {
  const secret = customSecret || config.razorpay.webhookSecret;
  if (!rawPayload || !webhookSignature || !secret) {
    return false;
  }

  try {
    const payloadString = Buffer.isBuffer(rawPayload)
      ? rawPayload.toString('utf-8')
      : typeof rawPayload === 'object'
      ? JSON.stringify(rawPayload)
      : rawPayload;

    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(payloadString)
      .digest('hex');

    return crypto.timingSafeEqual(
      Buffer.from(expectedSignature, 'utf-8'),
      Buffer.from(webhookSignature, 'utf-8')
    );
  } catch (error) {
    return false;
  }
};

/**
 * Convert INR Rupees to paise (1 INR = 100 paise)
 * @param {number} rupees
 * @returns {number} Amount in paise
 */
const toPaise = (rupees) => Math.round(Number(rupees) * 100);

/**
 * Convert paise to INR Rupees
 * @param {number} paise
 * @returns {number} Amount in INR
 */
const toRupees = (paise) => Number((Number(paise) / 100).toFixed(2));

module.exports = {
  razorpay,
  verifyPaymentSignature,
  verifyWebhookSignature,
  toPaise,
  toRupees
};
