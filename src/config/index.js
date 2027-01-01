/**
 * @file Application Configuration Loader
 * @description Loads and validates environment variables with sensible defaults
 */

const path = require('path');
const dotenv = require('dotenv');

// Load environment variables from .env file
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const config = {
  env: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  isDevelopment: process.env.NODE_ENV === 'development',
  isTest: process.env.NODE_ENV === 'test',
  port: parseInt(process.env.PORT, 10) || 5000,

  // MongoDB configuration
  mongo: {
    uri: process.env.MONGO_URI || 'mongodb://localhost:27017/ecommerce_platform',
    options: {
      maxPoolSize: 100,
      minPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
      family: 4
    }
  },

  // JWT configuration
  jwt: {
    secret: process.env.JWT_SECRET || 'ecommerce_secret_jwt_key_fallback_development_only',
    expire: process.env.JWT_EXPIRE || '7d',
    refreshSecret: process.env.JWT_REFRESH_SECRET || 'ecommerce_refresh_secret_key_fallback_development_only',
    refreshExpire: process.env.JWT_REFRESH_EXPIRE || '30d'
  },

  // Firebase Admin SDK configuration
  firebase: {
    projectId: process.env.FIREBASE_PROJECT_ID || '',
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL || '',
    privateKey: process.env.FIREBASE_PRIVATE_KEY
      ? process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
      : ''
  },

  // Cloudinary v2 configuration
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
    apiKey: process.env.CLOUDINARY_API_KEY || '',
    apiSecret: process.env.CLOUDINARY_API_SECRET || '',
    defaultFolder: 'ecommerce'
  },

  // Razorpay configuration (trimmed so stray spaces/newlines do not break Basic Auth)
  razorpay: {
    keyId: (process.env.RAZORPAY_KEY_ID || '').trim(),
    keySecret: (process.env.RAZORPAY_KEY_SECRET || '').trim(),
    webhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim()
  },

  // Email configuration (Gmail SMTP, Gmail API over HTTPS, or Brevo/Resend/SendGrid HTTPS API)
  email: {
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.SMTP_PORT, 10) || 587,
    secure: parseInt(process.env.SMTP_PORT, 10) === 465,
    user: process.env.SMTP_USER || '',
    password: process.env.SMTP_PASSWORD || '',
    from: (process.env.SMTP_FROM || process.env.EMAIL_FROM || 'E-Commerce Platform <noreply@yourdomain.com>').trim(),
    fromName: (process.env.EMAIL_FROM_NAME || '').trim(),
    replyTo: (process.env.EMAIL_REPLY_TO || process.env.SUPPORT_EMAIL || '').trim(),
    timeoutMs: Math.max(1000, parseInt(process.env.EMAIL_TIMEOUT, 10) || 15000),
    // Optional: force one transport: 'gmail_api', 'resend', 'sendgrid', 'brevo' or 'smtp'.
    // When empty, the first configured HTTPS transport is used (Gmail API first), then SMTP.
    provider: (process.env.EMAIL_PROVIDER || '').trim().toLowerCase(),
    // Gmail API over HTTPS (port 443) with OAuth2. Works on Render Free, where SMTP ports are blocked.
    // Required Google OAuth scopes: https://www.googleapis.com/auth/gmail.send
    gmailApi: {
      clientId: process.env.GMAIL_CLIENT_ID || '',
      clientSecret: process.env.GMAIL_CLIENT_SECRET || '',
      refreshToken: process.env.GMAIL_REFRESH_TOKEN || '',
      senderEmail: process.env.GMAIL_SENDER_EMAIL || '',
      tokenUrl: process.env.GMAIL_TOKEN_URL || 'https://oauth2.googleapis.com/token',
      apiUrl: process.env.GMAIL_API_URL || 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'
    },
    // HTTPS APIs over port 443. Needed on Render free web services, which block SMTP ports.
    apiKey: process.env.BREVO_API_KEY || '',
    apiUrl: process.env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email',
    brevoVerifyUrl: process.env.BREVO_VERIFY_URL || 'https://api.brevo.com/v3/account',
    // Sender for the Brevo API. Must be a verified sender in Brevo.
    brevoSenderEmail: process.env.BREVO_SENDER_EMAIL || '',
    brevoSenderName: process.env.BREVO_SENDER_NAME || '',
    // Resend (https://resend.com). Sender domain: email.ravi.com.
    resendApiKey: (process.env.RESEND_API_KEY || '').trim(),
    // Accept EMAIL_FROM as an alias because it is commonly used in Render setup.
    resendFrom: (process.env.RESEND_FROM || process.env.EMAIL_FROM || 'R.K.P Food <noreply@email.ravi.com>').trim(),
    // Public support address shown in emails and apps.
    supportEmail: (process.env.SUPPORT_EMAIL || process.env.EMAIL_REPLY_TO || 'support@email.ravi.com').trim(),
    resendApiUrl: process.env.RESEND_API_URL || 'https://api.resend.com/emails',
    resendVerifyUrl: process.env.RESEND_VERIFY_URL || 'https://api.resend.com/domains',
    // Svix signing secret from the Resend webhook (starts with whsec_).
    resendWebhookSecret: (process.env.RESEND_WEBHOOK_SECRET || '').trim(),
    // SendGrid (https://sendgrid.com). Sender must be verified in SendGrid.
    sendgridApiKey: process.env.SENDGRID_API_KEY || '',
    sendgridFrom: process.env.SENDGRID_FROM || '',
    sendgridApiUrl: process.env.SENDGRID_API_URL || 'https://api.sendgrid.com/v3/mail/send',
    sendgridVerifyUrl: process.env.SENDGRID_VERIFY_URL || 'https://api.sendgrid.com/v3/scopes'
  },

  // Client and Service URLs
  urls: {
    client: process.env.CLIENT_URL || 'http://localhost:3000',
    seller: process.env.SELLER_URL || 'http://localhost:3001',
    admin: process.env.ADMIN_URL || 'http://localhost:3002',
    delivery: process.env.DELIVERY_APP_URL || process.env.DELIVERY_URL || process.env.CLIENT_URL || 'http://localhost:3003',
    website: (process.env.WEBSITE_URL || 'https://rkpfood-customer-website.onrender.com').trim(),
    checkoutBase: (process.env.CHECKOUT_PAGE_URL || '').trim(),
    backend: process.env.BACKEND_URL || 'https://rkpfood-backend-5.onrender.com'
  },

  // Rate limiting configuration
  rateLimit: {
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000, // 15 minutes
    max: parseInt(process.env.RATE_LIMIT_MAX, 10) || 100
  },

  // Redis configuration
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT, 10) || 6379,
    password: process.env.REDIS_PASSWORD || undefined
  },

  // Google Maps Platform (server-side Directions API only; never sent to apps)
  maps: {
    apiKey: process.env.GOOGLE_MAPS_API_KEY || ''
  },

  // Live delivery location tracking
  tracking: {
    // Minimum gap between accepted fixes from one partner
    minUpdateIntervalMs: parseInt(process.env.TRACKING_MIN_UPDATE_INTERVAL_MS, 10) || 2000,
    // Fixes older than this (device time) are rejected
    maxFixAgeMs: parseInt(process.env.TRACKING_MAX_FIX_AGE_MS, 10) || 5 * 60 * 1000,
    // Allowed clock skew into the future
    maxFutureSkewMs: parseInt(process.env.TRACKING_MAX_FUTURE_SKEW_MS, 10) || 60 * 1000,
    // Fixes worse than this accuracy (metres) are rejected
    maxAccuracyM: parseInt(process.env.TRACKING_MAX_ACCURACY_M, 10) || 500,
    // A fix is shown as stale after this many seconds
    staleAfterSec: parseInt(process.env.TRACKING_STALE_AFTER_SEC, 10) || 90,
    // Location documents and history expire after these hours
    retentionHours: parseInt(process.env.TRACKING_RETENTION_HOURS, 10) || 24,
    // Maximum GPS points kept in the per-shipment history
    historySize: parseInt(process.env.TRACKING_HISTORY_SIZE, 10) || 200,
    // Route cache lifetime (seconds) to limit Directions API calls
    routeCacheSec: parseInt(process.env.TRACKING_ROUTE_CACHE_SEC, 10) || 15
  },

  // Business & Platform configuration
  platform: {
    name: process.env.PLATFORM_NAME || 'E-Commerce Platform',
    currency: process.env.PLATFORM_CURRENCY || 'INR',
    defaultCommissionPercentage: parseFloat(process.env.DEFAULT_COMMISSION_PERCENTAGE) || 10,
    autoAssignFreePlan: process.env.AUTO_ASSIGN_FREE_PLAN === 'true'
  }
};

module.exports = config;
