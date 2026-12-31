/**
 * @file Razorpay Payment Gateway Configuration
 * @description Razorpay client instance, credential checks and signature verification helpers
 */

const Razorpay = require('razorpay');
const crypto = require('crypto');
const config = require('./index');

const getCredentialStatus = () => {
  const rawKeyId = process.env.RAZORPAY_KEY_ID || '';
  const rawKeySecret = process.env.RAZORPAY_KEY_SECRET || '';
  const keyId = config.razorpay.keyId || '';
  const keySecret = config.razorpay.keySecret || '';
  let keyMode = 'unknown';
  if (keyId.startsWith('rzp_live_')) keyMode = 'live';
  else if (keyId.startsWith('rzp_test_')) keyMode = 'test';

  return {
    keyIdPresent: keyId.length > 0,
    keySecretPresent: keySecret.length > 0,
    keyMode,
    hasWhitespace: rawKeyId !== keyId || rawKeySecret !== keySecret
  };
};

const notConfiguredError = () => {
  const err = new Error('Razorpay credentials are not configured on the server');
  err.statusCode = 503;
  err.error = { code: 'RAZORPAY_NOT_CONFIGURED', description: 'Razorpay credentials are not configured on the server' };
  return err;
};

let client = null;

/**
 * Create the Razorpay client only when credentials exist.
 * No placeholder or test fallback is used.
 */
const getRazorpayClient = () => {
  if (client) return client;
  const status = getCredentialStatus();
  if (!status.keyIdPresent || !status.keySecretPresent || status.keyMode === 'unknown') {
    throw notConfiguredError();
  }
  client = new Razorpay({
    key_id: config.razorpay.keyId,
    key_secret: config.razorpay.keySecret
  });
  return client;
};

/**
 * Lazy proxy so existing consumers can keep using razorpay.orders / razorpay.payments
 * without starting with dummy credentials.
 */
const razorpay = new Proxy(
  {},
  {
    get(_target, prop) {
      const instance = getRazorpayClient();
      const value = instance[prop];
      return typeof value === 'function' ? value.bind(instance) : value;
    }
  }
);

/**
 * Safe authentication check against the official Razorpay API.
 * Returns diagnostics only. Never returns or logs the key secret.
 */
const testRazorpayAuthentication = async () => {
  const status = getCredentialStatus();
  const result = {
    endpoint: 'GET https://api.razorpay.com/v1/payments?count=1',
    keyIdPresent: status.keyIdPresent,
    keySecretPresent: status.keySecretPresent,
    keyMode: status.keyMode,
    hasWhitespace: status.hasWhitespace,
    ok: false,
    httpStatus: null,
    code: null,
    description: null
  };

  if (!status.keyIdPresent || !status.keySecretPresent || status.keyMode === 'unknown') {
    result.code = 'RAZORPAY_NOT_CONFIGURED';
    result.description = 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be set (rzp_live_ or rzp_test_ key).';
    return result;
  }

  try {
    await getRazorpayClient().payments.all({ count: 1 });
    result.ok = true;
    result.httpStatus = 200;
  } catch (err) {
    result.httpStatus = Number(err?.statusCode) || null;
    result.code = err?.error?.code || err?.error?.code || 'UNKNOWN_ERROR';
    result.description = String(err?.error?.description || err?.message || 'Unknown error').slice(0, 200);
  }
  return result;
};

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
  getRazorpayClient,
  getCredentialStatus,
  testRazorpayAuthentication,
  verifyPaymentSignature,
  verifyWebhookSignature,
  toPaise,
  toRupees
};
