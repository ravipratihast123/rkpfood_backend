const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { User, AdminOtp } = require('../models');
const config = require('../config');
const ApiError = require('../utils/apiError');
const emailService = require('./email.service');
const logger = require('../utils/logger');

const OTP_TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const REG_TOKEN_TTL = '15m';

const normalizeEmail = (email) => (email || '').toLowerCase().trim();

const generateOtp = () => String(Math.floor(100000 + Math.random() * 900000));

const generateUsername = async () => {
  for (let i = 0; i < 10; i++) {
    const candidate = `admin_${crypto.randomBytes(4).toString('hex')}`;
    const exists = await User.findOne({ username: candidate }).lean();
    if (!exists) return candidate;
  }
  throw ApiError.internal('Unable to generate a unique username');
};

const generatePassword = () => {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*';
  const all = upper + lower + digits + symbols;
  const pick = (set) => set[crypto.randomInt(set.length)];
  let pwd = pick(upper) + pick(lower) + pick(digits) + pick(symbols);
  for (let i = pwd.length; i < 16; i++) pwd += pick(all);
  return pwd.split('').sort(() => crypto.randomInt(3) - 1).join('');
};

const sendOtp = async (email) => {
  const normalized = normalizeEmail(email);
  if (!normalized) throw ApiError.badRequest('Email is required');

  // Remove any previous unused OTPs for this email.
  await AdminOtp.deleteMany({ email: normalized, used: false });

  const otp = generateOtp();
  const otpHash = await bcrypt.hash(otp, 10);
  await AdminOtp.create({
    email: normalized,
    otpHash,
    expiresAt: new Date(Date.now() + OTP_TTL_MS),
    attempts: 0,
    used: false
  });

  const result = await emailService.sendAdminOtpEmail(normalized, otp);
  if (!result || result.success === false) {
    logger.error('Failed to send admin OTP email', result && result.error);
    if (!emailService.isTransportConfigured()) {
      throw ApiError.internal('Email service is not configured on the server. Render Free blocks SMTP; configure Gmail API (GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, GMAIL_SENDER_EMAIL) or another HTTPS email provider, then try again.');
    }
    throw ApiError.internal(`Failed to send OTP email: ${result?.error || 'unknown error'}`);
  }
  return { message: 'OTP sent to your email' };
};

const verifyOtp = async (email, otp) => {
  const normalized = normalizeEmail(email);
  if (!normalized || !otp) throw ApiError.badRequest('Email and OTP are required');

  const cleanOtp = String(otp || '').trim();
  const record = await AdminOtp.findOne({ email: normalized, used: false }).select('+otpHash').sort({ createdAt: -1 });
  if (!record) throw ApiError.badRequest('No OTP request found. Please request a new OTP.');
  if (record.expiresAt < new Date()) {
    await AdminOtp.deleteOne({ _id: record._id });
    throw ApiError.badRequest('OTP has expired. Please request a new one.');
  }
  if (record.attempts >= MAX_ATTEMPTS) {
    record.used = true;
    await record.save();
    throw ApiError.tooManyRequests('Too many failed attempts. Please request a new OTP.');
  }

  record.attempts += 1;
  const match = await bcrypt.compare(cleanOtp, record.otpHash);
  if (!match) {
    await record.save();
    throw ApiError.badRequest(`Invalid OTP. ${MAX_ATTEMPTS - record.attempts} attempts remaining.`);
  }

  record.used = true;
  await record.save();

  const registrationToken = jwt.sign(
    { email: normalized, purpose: 'admin_registration', verified: true },
    config.jwt.secret,
    { expiresIn: REG_TOKEN_TTL }
  );
  return { registrationToken, message: 'Email verified successfully' };
};

const completeRegistration = async (email, registrationToken, adminUrl, chosenPassword) => {
  const normalized = normalizeEmail(email);
  if (!normalized || !registrationToken) throw ApiError.badRequest('Email and registration token are required');

  const providedPassword = typeof chosenPassword === 'string' ? chosenPassword : '';
  if (providedPassword && providedPassword.length < 6) {
    throw ApiError.badRequest('Password must be at least 6 characters long');
  }

  let decoded;
  try {
    decoded = jwt.verify(registrationToken, config.jwt.secret);
  } catch (e) {
    throw ApiError.unauthorized('Invalid or expired registration token');
  }
  if (decoded.email !== normalized || decoded.purpose !== 'admin_registration' || !decoded.verified) {
    throw ApiError.unauthorized('Registration token does not match email');
  }

  const existingAny = await User.findOne({ email: normalized });

  const username = await generateUsername();
  const mustChangePassword = !providedPassword;
  const password = providedPassword || generatePassword();
  const passwordHash = await bcrypt.hash(password, 12);

  let user;
  if (existingAny) {
    // Promote existing account (e.g. customer) to admin using verified email ownership.
    existingAny.name = existingAny.name || 'Admin';
    existingAny.username = username;
    existingAny.password = passwordHash;
    existingAny.role = 'admin';
    existingAny.isEmailVerified = true;
    existingAny.isActive = true;
    existingAny.mustChangePassword = mustChangePassword;
    user = await existingAny.save();
  } else {
    try {
      user = await User.create({
        name: 'Admin',
        email: normalized,
        username,
        password: passwordHash,
        role: 'admin',
        isEmailVerified: true,
        isActive: true,
        mustChangePassword
      });
    } catch (err) {
      if (err && err.code === 11000) {
        throw ApiError.conflict('An account already exists with this email. Please use a different email address.');
      }
      throw err;
    }
  }

  const url = adminUrl || config.urls.admin || config.urls.client;
  // Send welcome credentials email asynchronously in background so registration response is never blocked by slow SMTP.
  emailService.sendAdminCredentialsEmail(normalized, username, password, url)
    .then((res) => {
      if (res && res.success === false) {
        logger.warn(`Admin credentials email failed for ${normalized}: ${res.error}`);
      }
    })
    .catch((err) => logger.warn(`Admin credentials email error for ${normalized}: ${err.message}`));

  // Issue a fresh session so the client can log in without stale-token issues.
  let session = null;
  try {
    const authService = require('./auth.service');
    session = await authService.createAuthSession(user, { deviceInfo: 'admin_registration' });
  } catch (e) {
    logger.error('Failed to create session during registration', e);
  }

  const result = { message: 'Admin account created successfully', username, email: normalized, mustChangePassword };
  if (session) {
    result.token = session.token;
    result.refreshToken = session.refreshToken;
    result.sessionId = session.sessionId;
  }
  return result;
};

module.exports = { sendOtp, verifyOtp, completeRegistration };
