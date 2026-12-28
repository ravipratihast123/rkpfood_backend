/**
 * @file Email Transporter Configuration
 * @description Nodemailer SMTP configuration and connection verifier
 */

const nodemailer = require('nodemailer');
const config = require('./index');
const logger = require('../utils/logger');

/**
 * Configure Nodemailer SMTP transporter
 */
const transporter = nodemailer.createTransport({
  host: config.email.host,
  port: config.email.port,
  secure: config.email.secure,
  auth: {
    user: config.email.user,
    pass: config.email.password
  },
  pool: true,
  maxConnections: 5,
  maxMessages: 100,
  // Fail fast when SMTP is slow or blocked (e.g., Render free tier) so API requests do not hang past client timeout.
  connectionTimeout: 8000,
  greetingTimeout: 8000,
  socketTimeout: 12000,
  tls: {
    rejectUnauthorized: config.isProduction
  }
});

const smtpErrorMeta = (error) => ({
  name: error?.name || 'Error',
  code: error?.code || null,
  command: error?.command || null,
  responseCode: error?.responseCode || null,
  // Nodemailer auth errors never include the password. Keep only the message, not the full error/config.
  message: String(error?.message || 'SMTP error').slice(0, 500)
});

/**
 * Verify SMTP connection configuration
 * @returns {Promise<boolean>}
 */
const verifyEmailConnection = async () => {
  if (!config.email.user || !config.email.password) {
    logger.warn('SMTP credentials are not fully configured. Email sending will fail.', {
      event: 'email_smtp_verify',
      provider: 'smtp',
      host: config.email.host,
      port: config.email.port,
      reason: 'missing_credentials'
    });
    return false;
  }

  try {
    await transporter.verify();
    logger.info('SMTP connection verified successfully.', {
      event: 'email_smtp_verify',
      provider: 'smtp',
      host: config.email.host,
      port: config.email.port,
      ok: true
    });
    return true;
  } catch (error) {
    logger.error('SMTP connection verification failed.', {
      event: 'email_smtp_verify',
      provider: 'smtp',
      host: config.email.host,
      port: config.email.port,
      ok: false,
      error: smtpErrorMeta(error)
    });
    return false;
  }
};

module.exports = {
  transporter,
  verifyEmailConnection
};
