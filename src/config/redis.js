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
          // Stop retrying to avoid spamming logs if Redis is absent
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
      logger.warn(`Redis connection error (caching disabled): ${err.message}`);
    });

    redisClient.on('close', () => {
      isConnected = false;
    });

    // Try initial connection in background without blocking server startup
    redisClient.connect().catch((err) => {
      isConnected = false;
      logger.warn(`Redis not available (${err.message}). Application will operate without Redis cache.`);
    });
  } catch (err) {
    isConnected = false;
    logger.warn(`Failed to initialize Redis client: ${err.message}`);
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

// Initialize on module load
initRedis();

module.exports = {
  redisClient,
  initRedis,
  isRedisAvailable,
  cacheGet,
  cacheSet,
  cacheDel
};
