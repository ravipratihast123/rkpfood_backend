/**
 * @file Express Application Setup
 * @description Configures Express with security middleware, routes, Swagger docs, and error handling
 */

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const compression = require('compression');
const mongoSanitize = require('express-mongo-sanitize');
const swaggerUi = require('swagger-ui-express');

const config = require('./config');
const swaggerSpec = require('./config/swagger');
const logger = require('./utils/logger');
const { errorHandler } = require('./middleware/error.middleware');
const { defaultLimiter, imageLimiter } = require('./middleware/rateLimiter.middleware');
const routes = require('./routes');
const imageRoutes = require('./routes/image.routes');

const app = express();

// Render (and most hosts) put the real client IP in X-Forwarded-For behind one proxy.
// Without this, express-rate-limit cannot read the client IP.
app.set('trust proxy', 1);

// ─── Security Headers ───────────────────────────────────────
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: false
}));

// ─── CORS ───────────────────────────────────────────────────
const stripTrailingSlash = (value) => String(value || '').replace(/\/+$/, '');

const buildCorsOptions = (req) => ({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (config.isDevelopment && /^http:\/\/localhost(:\d+)?$/.test(origin)) {
      return callback(null, true);
    }
    // Hosted checkout pages are served by this backend. Their same-origin
    // POST calls (checkout-verify, checkout-event) send an Origin header.
    const requestHost = String(req.get('host') || '').toLowerCase();
    let originHost = '';
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch (_) {}
    if (requestHost && originHost && originHost === requestHost) {
      return callback(null, true);
    }
    const extraOrigins = String(process.env.CORS_ORIGINS || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const allowed = [
      config.urls.client,
      config.urls.seller,
      config.urls.admin,
      config.urls.website,
      config.urls.backend,
      'https://rkpfood-customer-website.onrender.com',
      'https://rkpfood-seller-pannel.onrender.com',
      'http://localhost:3000',
      'http://localhost:3001',
      'http://localhost:3002',
      'http://localhost:5173',
      ...extraOrigins
    ]
      .filter(Boolean)
      .map(stripTrailingSlash);
    if (allowed.includes(stripTrailingSlash(origin))) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
});

app.use((req, res, next) => cors(buildCorsOptions(req))(req, res, next));

// ─── Body Parsing ───────────────────────────────────────────
app.use(express.json({
  limit: '10mb',
  verify: (req, _res, buf) => {
    if (buf && buf.length) {
      req.rawBody = buf;
    }
  }
}));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// ─── Compression ────────────────────────────────────────────
app.use(compression());

// ─── Mongo Sanitize ─────────────────────────────────────────
app.use(mongoSanitize({
  replaceWith: '_',
  onSanitize: ({ req, key }) => {
    logger.warn(`Sanitized ${key} in request from ${req.ip}`);
  }
}));

// ─── HTTP Logging ───────────────────────────────────────────
if (config.isDevelopment) {
  app.use(morgan('dev'));
} else {
  app.use(morgan('combined', {
    stream: { write: (message) => logger.info(message.trim()) }
  }));
}

// ─── Image Proxy (own limit, not counted in API quota) ──────
app.use('/api/v1/images', imageLimiter, imageRoutes);

// ─── Rate Limiting ──────────────────────────────────────────
app.use('/api/', defaultLimiter);

// ─── Swagger API Docs ───────────────────────────────────────
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
  explorer: true,
  customCss: '.swagger-ui .topbar { display: none }',
  customSiteTitle: 'E-Commerce Platform API Docs'
}));

// ─── Health Check ───────────────────────────────────────────
const checkHealth = (_req, res) => {
  const mongoose = require('mongoose');
  const isDbConnected = mongoose.connection.readyState === 1;
  const status = isDbConnected ? 'healthy' : 'unhealthy';
  const statusCode = isDbConnected ? 200 : 503;

  const emailStatus = require('./services/email.service').getEmailStatus();
  res.status(statusCode).json({
    success: isDbConnected,
    message: isDbConnected ? 'Server is healthy' : 'Database disconnected',
    data: {
      status,
      database: isDbConnected ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      environment: config.env,
      emailTransport: emailStatus.transport,
      emailConfigured: emailStatus.configured,
      smtpBlockedOnRenderFree: emailStatus.smtpBlockedOnRenderFree,
      version: '1.0.0'
    }
  });
};

app.get('/health', checkHealth);
app.get('/api/v1/health', checkHealth);

// ─── API Cache Control (prevent 304 Not Modified on web clients) ─────
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  // Remove ETag just before headers are flushed so Express's default ETag
  // generation cannot produce a 304 Not Modified for API responses.
  const originalWriteHead = res.writeHead.bind(res);
  res.writeHead = (...args) => {
    res.removeHeader('ETag');
    return originalWriteHead(...args);
  };
  next();
});

// ─── API Routes ─────────────────────────────────────────────
app.use('/api/v1', routes);

// ─── Root Route ─────────────────────────────────────────────
app.get('/', (_req, res) => {
  res.status(200).json({
    success: true,
    message: 'RKP Food Backend is running',
    data: { status: 'ok', timestamp: new Date().toISOString() }
  });
});

// ─── Favicon ────────────────────────────────────────────────
// Browsers request /favicon.ico automatically. Return 204 instead of 404.
app.get('/favicon.ico', (_req, res) => {
  res.status(204).end();
});

// ─── 404 Handler ────────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({
    success: false,
    message: 'Route not found',
    code: 'ROUTE_NOT_FOUND'
  });
});

// ─── Global Error Handler ───────────────────────────────────
app.use(errorHandler);

module.exports = app;
