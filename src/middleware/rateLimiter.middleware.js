const rateLimit = require('express-rate-limit');
const ApiResponse = require('../utils/apiResponse');

const isDevelopment = process.env.NODE_ENV !== 'production';
const createLimiter = (windowMs, max, message, code) => {
  return rateLimit({
    windowMs,
    max: isDevelopment ? Math.max(max * 100, 10000) : max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      ApiResponse.error(res, message, 429, code);
    }
  });
};

const defaultLimiter = createLimiter(
  15 * 60 * 1000, 100,
  'Too many requests. Please try again after 15 minutes.',
  'RATE_LIMIT_EXCEEDED'
);

const authLimiter = createLimiter(
  15 * 60 * 1000, 10,
  'Too many authentication attempts. Please try again after 15 minutes.',
  'AUTH_RATE_LIMIT_EXCEEDED'
);

const apiLimiter = createLimiter(
  15 * 60 * 1000, 200,
  'API rate limit exceeded. Please try again later.',
  'API_RATE_LIMIT_EXCEEDED'
);

const webhookLimiter = createLimiter(
  60 * 1000, 50,
  'Webhook rate limit exceeded.',
  'WEBHOOK_RATE_LIMIT_EXCEEDED'
);

const uploadLimiter = createLimiter(
  15 * 60 * 1000, 20,
  'Upload rate limit exceeded. Please try again later.',
  'UPLOAD_RATE_LIMIT_EXCEEDED'
);

const imageLimiter = createLimiter(
  15 * 60 * 1000, 3000,
  'Image rate limit exceeded. Please try again later.',
  'IMAGE_RATE_LIMIT_EXCEEDED'
);

// Delivery GPS updates arrive frequently from partner devices.
const locationLimiter = createLimiter(
  60 * 1000, 60,
  'Location update rate limit exceeded.',
  'LOCATION_RATE_LIMIT_EXCEEDED'
);

module.exports = { defaultLimiter, authLimiter, apiLimiter, webhookLimiter, uploadLimiter, imageLimiter, locationLimiter };
