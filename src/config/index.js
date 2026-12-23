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
      maxPoolSize: 50,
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

  // Razorpay configuration
  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || ''
  },

  // SMTP Email configuration
  email: {
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.SMTP_PORT, 10) || 587,
    secure: parseInt(process.env.SMTP_PORT, 10) === 465,
    user: process.env.SMTP_USER || '',
    password: process.env.SMTP_PASSWORD || '',
    from: process.env.SMTP_FROM || 'E-Commerce Platform <noreply@yourdomain.com>'
  },

  // Client and Service URLs
  urls: {
    client: process.env.CLIENT_URL || 'http://localhost:3000',
    seller: process.env.SELLER_URL || 'http://localhost:3001',
    admin: process.env.ADMIN_URL || 'http://localhost:3002',
    website: process.env.WEBSITE_URL || 'http://localhost:5173',
    backend: process.env.BACKEND_URL || 'http://localhost:5000'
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

  // Business & Platform configuration
  platform: {
    name: process.env.PLATFORM_NAME || 'E-Commerce Platform',
    currency: process.env.PLATFORM_CURRENCY || 'INR',
    defaultCommissionPercentage: parseFloat(process.env.DEFAULT_COMMISSION_PERCENTAGE) || 10,
    autoAssignFreePlan: process.env.AUTO_ASSIGN_FREE_PLAN === 'true'
  }
};

module.exports = config;
