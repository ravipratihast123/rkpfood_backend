/**
 * @file Redis Cache Configuration
 * @description Provides resilient Redis connectivity and caching helpers with graceful fallback when Redis is offline.
 */

const Redis = require('ioredis');
const config = require('./index');
const logger = require('../utils/logger');

let redisClient = null;
let isConnected = false;

const initRedis = () => {
  if (redisClient) return redisClient;

  // Skip Redis initialization when no remote Redis is configured,
  // indicating Redis is not used in this environment.
  const redisHost = String(config.redis.host || '').trim();
  if (!redisHost || ['localhost', '127.0.0.1', '::1'].includes(redisHost)) {
    // Redis not configured; caching disabled silently.
    return null;
  }

  try {
    const redisOptions = {
      host: config.redis.host,
      port: config.redis.port,
      password: config.redis.password || undefined,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      enableOfflineQueue: false,
      retryStrategy: (times) => {
        if (times > 3) {
          return null;
        }
        return Math.min(times * 500, 2000);
      }
    };

    redisClient = new Redis(redisOptions);

    redisClient.on('connect', () => {
      isConnected = true;
      logger.info('Connected to Redis successfully');
    });

    redisClient.on('ready', () => {
      isConnected = true;
    });

    redisClient.on('error', (err) => {
      isConnected = false;
      const detail = err?.message || err?.code || err?.errors?.[0]?.message || 'no details';
      logger.debug(`Redis connection error (caching disabled): ${detail}`);
    });

    redisClient.on('close', () => {
      isConnected = false;
    });

    redisClient.connect().catch((err) => {
      isConnected = false;
      const detail = err?.message || err?.code || err?.errors?.[0]?.message || 'no details';
      logger.debug(`Redis not available (${detail}). Application will operate without Redis cache.`);
    });
  } catch (err) {
    isConnected = false;
    logger.debug(`Failed to initialize Redis client: ${err.message}`);
  }

  return redisClient;
};

const isRedisAvailable = () => isConnected && redisClient && redisClient.status === 'ready';

const cacheGet = async (key) => {
  if (!isRedisAvailable()) return null;
  try {
    const data = await redisClient.get(key);
    return data ? JSON.parse(data) : null;
  } catch (err) {
    logger.debug(`Redis cacheGet failed for key ${key}: ${err.message}`);
    return null;
  }
};

const cacheSet = async (key, value, ttlSeconds = 300) => {
  if (!isRedisAvailable()) return false;
  try {
    const str = JSON.stringify(value);
    if (ttlSeconds) {
      await redisClient.set(key, str, 'EX', ttlSeconds);
    } else {
      await redisClient.set(key, str);
    }
    return true;
  } catch (err) {
    logger.debug(`Redis cacheSet failed for key ${key}: ${err.message}`);
    return false;
  }
};

const cacheDel = async (key) => {
  if (!isRedisAvailable()) return false;
  try {
    await redisClient.del(key);
    return true;
  } catch (err) {
    logger.debug(`Redis cacheDel failed for key ${key}: ${err.message}`);
    return false;
  }
};

// Initialize on module load (silently skips if Redis not available)
initRedis();

module.exports = {
  redisClient,
  initRedis,
  isRedisAvailable,
  cacheGet,
  cacheSet,
  cacheDel
};
