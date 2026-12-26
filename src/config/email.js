/**
 * @file Email Transporter Configuration
 * @description Nodemailer SMTP configuration and connection verifier
 */

const nodemailer = require('nodemailer');
const config = require('./index');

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

/**
 * Verify SMTP connection configuration
 * @returns {Promise<boolean>}
 */
const verifyEmailConnection = async () => {
  if (!config.email.user || !config.email.password) {
    console.warn('[Email] SMTP credentials not fully configured. Email sending may fail.');
    return false;
  }

  try {
    await transporter.verify();
    console.log('[Email] SMTP connection verified successfully.');
    return true;
  } catch (error) {
    console.warn(`[Email] SMTP verification warning: ${error.message}`);
    return false;
  }
};

module.exports = {
  transporter,
  verifyEmailConnection
};
