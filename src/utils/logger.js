/**
 * @file Application Logger Utility
 * @description Provides structured JSON logging in production and colored human-readable logs in development
 */

const config = require('../config');

const LogLevels = {
  ERROR: 'error',
  WARN: 'warn',
  INFO: 'info',
  HTTP: 'http',
  DEBUG: 'debug'
};

const Colors = {
  reset: '\x1b[0m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
  gray: '\x1b[90m'
};

/**
 * Format and print log message
 * @param {string} level - Log level
 * @param {string} message - Message to log
 * @param {any} [meta] - Additional context, metadata, or Error object
 */
const log = (level, message, meta) => {
  const timestamp = new Date().toISOString();

  if (config.isProduction) {
    const logPayload = {
      timestamp,
      level,
      message,
      ...(meta instanceof Error
        ? { error: { message: meta.message, stack: meta.stack, name: meta.name } }
        : meta !== undefined
        ? { meta }
        : {})
    };
    if (level === LogLevels.ERROR) {
      console.error(JSON.stringify(logPayload));
    } else if (level === LogLevels.WARN) {
      console.warn(JSON.stringify(logPayload));
    } else {
      console.log(JSON.stringify(logPayload));
    }
    return;
  }

  // Development formatting
  let color = Colors.reset;
  switch (level) {
    case LogLevels.ERROR:
      color = Colors.red;
      break;
    case LogLevels.WARN:
      color = Colors.yellow;
      break;
    case LogLevels.INFO:
      color = Colors.green;
      break;
    case LogLevels.HTTP:
      color = Colors.cyan;
      break;
    case LogLevels.DEBUG:
      color = Colors.magenta;
      break;
    default:
      color = Colors.reset;
  }

  const prefix = `${Colors.gray}[${timestamp}]${Colors.reset} ${color}[${level.toUpperCase()}]${Colors.reset}`;

  if (meta instanceof Error) {
    console.error(`${prefix} ${message}`, meta.stack || meta.message);
  } else if (meta !== undefined) {
    if (level === LogLevels.ERROR) {
      console.error(`${prefix} ${message}`, meta);
    } else if (level === LogLevels.WARN) {
      console.warn(`${prefix} ${message}`, meta);
    } else {
      console.log(`${prefix} ${message}`, meta);
    }
  } else {
    if (level === LogLevels.ERROR) {
      console.error(`${prefix} ${message}`);
    } else if (level === LogLevels.WARN) {
      console.warn(`${prefix} ${message}`);
    } else {
      console.log(`${prefix} ${message}`);
    }
  }
};

const logger = {
  info: (message, meta) => log(LogLevels.INFO, message, meta),
  warn: (message, meta) => log(LogLevels.WARN, message, meta),
  error: (message, meta) => log(LogLevels.ERROR, message, meta),
  debug: (message, meta) => log(LogLevels.DEBUG, message, meta),
  http: (message, meta) => log(LogLevels.HTTP, message, meta)
};

module.exports = logger;
