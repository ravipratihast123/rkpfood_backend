/**
 * @file Authentication Service
 * @description Handles Firebase auth verification, JWT generation, user registration/login
 */

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { admin, initializeFirebase, isInitialized } = require('../config/firebase');
const config = require('../config');
const { User, Seller, SellerSubscription, SubscriptionPlan, RefreshSession, Staff } = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const emailService = require('./email.service');

const getFirebaseAuth = () => {
  if (!isInitialized() || !admin.apps.length) {
    initializeFirebase();
  }
  if (!admin.apps.length) {
    throw ApiError.internal('Firebase authentication service is not initialized. Please verify Firebase credentials.');
  }
  return admin.auth();
};

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

const parseDurationMs = (value, fallbackMs = 30 * 24 * 60 * 60 * 1000) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value * 1000;
  const match = String(value || '').trim().match(/^(\d+)\s*([smhd])$/i);
  if (!match) return fallbackMs;
  const amount = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  const mult = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[unit];
  return amount * (mult || 86400000);
};

const generateAccessToken = (user, sessionId = null) => {
  return jwt.sign(
    {
      userId: user._id,
      role: user.role,
      email: user.email,
      ...(sessionId ? { sid: sessionId } : {})
    },
    config.jwt.secret,
    { expiresIn: config.jwt.expire }
  );
};

const generateRefreshToken = (user, sessionId = null, familyId = null) => {
  return jwt.sign(
    {
      userId: user._id,
      type: 'refresh',
      ...(sessionId ? { sid: sessionId } : {}),
      ...(familyId ? { fid: familyId } : {})
    },
    config.jwt.refreshSecret,
    { expiresIn: config.jwt.refreshExpire }
  );
};

const createAuthSession = async (user, { deviceInfo = 'unknown', familyId = null } = {}) => {
  const sessionId = crypto.randomUUID();
  const resolvedFamilyId = familyId || crypto.randomUUID();
  const token = generateAccessToken(user, sessionId);
  const refreshToken = generateRefreshToken(user, sessionId, resolvedFamilyId);
  const expiresAt = new Date(Date.now() + parseDurationMs(config.jwt.refreshExpire));

  await RefreshSession.create({
    user: user._id,
    sessionId,
    familyId: resolvedFamilyId,
    tokenHash: hashToken(refreshToken),
    role: user.role,
    deviceInfo: String(deviceInfo || 'unknown').slice(0, 300),
    expiresAt,
    lastUsedAt: new Date()
  });

  return { token, refreshToken, sessionId };
};

const resolveUserPermissions = async (user) => {
  if (!user) return [];
  if (user.role === 'super_admin') return ['*'];
  if (user.role === 'admin') {
    const staff = await Staff.findOne({ user: user._id, isActive: true }).lean();
    return staff?.permissions?.length ? staff.permissions : ['admin:*'];
  }
  if (['support', 'finance', 'operations'].includes(user.role)) {
    const staff = await Staff.findOne({ user: user._id, isActive: true }).lean();
    return staff?.permissions || [];
  }
  if (user.role === 'seller') {
    return ['seller:products', 'seller:orders', 'seller:analytics', 'seller:profile'];
  }
  return ['customer:shop', 'customer:orders', 'customer:profile'];
};

const revokeAllUserSessions = async (userId, reason = 'logout_all') => {
  await RefreshSession.updateMany(
    { user: userId, revokedAt: null },
    { $set: { revokedAt: new Date(), revokeReason: reason } }
  );
};

const registerWithFirebase = async (firebaseToken, name, phone, fcmToken, email, role, deviceInfo = 'unknown', sellerData = null) => {
  if (!firebaseToken || typeof firebaseToken !== 'string' || firebaseToken.trim() === '') {
    throw ApiError.badRequest('A valid Firebase ID token string is required');
  }

  let decodedToken;
  try {
    const auth = getFirebaseAuth();
    decodedToken = await auth.verifyIdToken(firebaseToken.trim());
  } catch (fbError) {
    if (fbError instanceof ApiError) throw fbError;
    if (fbError.code === 'auth/id-token-expired') {
      throw ApiError.unauthorized('Firebase ID token has expired. Please re-authenticate.');
    }
    if (fbError.code === 'auth/argument-error' || fbError.message.includes('must be a Firebase ID token string')) {
      throw ApiError.badRequest('Invalid Firebase ID token format. A valid token string is required.');
    }
    throw ApiError.unauthorized(`Invalid Firebase ID token: ${fbError.message}`);
  }

  const { uid, email: tokenEmail, email_verified } = decodedToken;
  const userEmail = (email || tokenEmail || '').toLowerCase().trim();

  if (!uid) {
    throw ApiError.badRequest('Invalid Firebase ID token: missing UID');
  }

  // Prevent duplicate UID
  const existingByUid = await User.findOne({ firebaseUid: uid });
  if (existingByUid) {
    throw ApiError.conflict('User with this Firebase account is already registered. Please login.');
  }

  // Prevent duplicate email
  if (userEmail) {
    const existingByEmail = await User.findOne({ email: userEmail });
    if (existingByEmail) {
      throw ApiError.conflict('An account with this email address already exists. Please login.');
    }
  }

  // Never allow public registration to assign admin or super_admin
  const allowedPublicRoles = ['customer', 'seller'];
  const safeRole = (role && allowedPublicRoles.includes(role)) ? role : 'customer';

  const user = await User.create({
    firebaseUid: uid,
    name: name || decodedToken.name || 'User',
    email: userEmail,
    phone: phone || decodedToken.phone_number || null,
    isEmailVerified: email_verified || false,
    role: safeRole,
    fcmTokens: fcmToken ? [fcmToken] : []
  });

  let seller = null;
  if (safeRole === 'seller') {
    seller = await ensureSellerProfileForUser(user, sellerData || {});
  }

  const { token, refreshToken, sessionId } = await createAuthSession(user, { deviceInfo });
  const permissions = await resolveUserPermissions(user);

  return { user, ...(seller ? { seller } : {}), token, refreshToken, sessionId, permissions };
};

const loginWithFirebase = async (firebaseToken, fcmToken, deviceInfo = 'unknown') => {
  if (!firebaseToken || typeof firebaseToken !== 'string' || firebaseToken.trim() === '') {
    throw ApiError.badRequest('A valid Firebase ID token string is required');
  }

  let decodedToken;
  try {
    const auth = getFirebaseAuth();
    decodedToken = await auth.verifyIdToken(firebaseToken.trim());
  } catch (fbError) {
    if (fbError instanceof ApiError) throw fbError;
    if (fbError.code === 'auth/id-token-expired') {
      throw ApiError.unauthorized('Firebase ID token has expired. Please re-authenticate.');
    }
    if (fbError.code === 'auth/argument-error' || fbError.message.includes('must be a Firebase ID token string')) {
      throw ApiError.badRequest('Invalid Firebase ID token format. A valid token string is required.');
    }
    throw ApiError.unauthorized(`Invalid Firebase ID token: ${fbError.message}`);
  }

  const { uid, email } = decodedToken;

  const user = await User.findOne({
    $or: [
      { firebaseUid: uid },
      ...(email ? [{ email: email.toLowerCase().trim() }] : [])
    ]
  });

  if (!user) {
    throw ApiError.notFound('User not found. Please register first.');
  }

  if (user.firebaseUid !== uid && (!user.firebaseUid || user.firebaseUid.startsWith('usr_'))) {
    user.firebaseUid = uid;
  }

  if (user.isBlocked) {
    throw ApiError.forbidden('Your account has been blocked. Contact support.');
  }
  if (!user.isActive) {
    throw ApiError.forbidden('Your account is inactive.');
  }

  if (fcmToken && !user.fcmTokens.includes(fcmToken)) {
    user.fcmTokens.push(fcmToken);
  }
  await user.save();

  const { token, refreshToken, sessionId } = await createAuthSession(user, { deviceInfo });
  const permissions = await resolveUserPermissions(user);

  return { user, token, refreshToken, sessionId, permissions };
};

const registerWithEmailPassword = async ({ name, email, password, phone, role, fcmToken, deviceInfo = 'unknown', sellerData = null }) => {
  const normalizedEmail = (email || '').toLowerCase().trim();
  if (!normalizedEmail) {
    throw ApiError.badRequest('Email is required');
  }
  if (!password || password.length < 6) {
    throw ApiError.badRequest('Password must be at least 6 characters long');
  }

  // Prevent duplicate email
  const existingUser = await User.findOne({ email: normalizedEmail });
  if (existingUser) {
    throw ApiError.conflict('An account with this email address already exists. Please login.');
  }

  // Never allow public registration to assign admin or super_admin
  const allowedPublicRoles = ['customer', 'seller'];
  const safeRole = (role && allowedPublicRoles.includes(role)) ? role : 'customer';

  const user = await User.create({
    name: name ? name.trim() : 'User',
    email: normalizedEmail,
    password,
    phone: phone ? String(phone).trim() : null,
    role: safeRole,
    isEmailVerified: false,
    fcmTokens: fcmToken ? [fcmToken] : []
  });

  let seller = null;
  if (safeRole === 'seller') {
    seller = await ensureSellerProfileForUser(user, sellerData || {});
  }

  const { token, refreshToken, sessionId } = await createAuthSession(user, { deviceInfo });
  const permissions = await resolveUserPermissions(user);

  user.password = undefined;
  return { user, ...(seller ? { seller } : {}), token, refreshToken, sessionId, permissions };
};

const loginWithEmailPassword = async (email, password, fcmToken, deviceInfo = 'unknown') => {
  const identifier = (email || '').trim();
  const normalizedEmail = identifier.toLowerCase();
  if (!identifier || !password) {
    throw ApiError.badRequest('Email/username and password are required');
  }

  const user = await User.findOne({
    $or: [{ email: normalizedEmail }, { username: normalizedEmail }]
  }).select('+password');
  if (!user) {
    throw ApiError.unauthorized('Invalid email or password');
  }

  if (!user.password) {
    throw ApiError.badRequest('This account was registered using social or Firebase login. Please sign in using Firebase.');
  }

  const isMatch = await user.comparePassword(password);
  if (!isMatch) {
    throw ApiError.unauthorized('Invalid email or password');
  }

  if (user.isBlocked) {
    throw ApiError.forbidden('Your account has been blocked. Contact support.');
  }
  if (!user.isActive) {
    throw ApiError.forbidden('Your account is inactive.');
  }

  if (fcmToken && !user.fcmTokens.includes(fcmToken)) {
    user.fcmTokens.push(fcmToken);
    await user.save();
  }

  const { token, refreshToken, sessionId } = await createAuthSession(user, { deviceInfo });
  const permissions = await resolveUserPermissions(user);

  user.password = undefined;
  return { user, token, refreshToken, sessionId, permissions };
};

const changePassword = async (userId, currentPassword, newPassword) => {
  if (!newPassword || newPassword.length < 6) {
    throw ApiError.badRequest('New password must be at least 6 characters long');
  }
  const user = await User.findById(userId).select('+password');
  if (!user) throw ApiError.notFound('User not found');

  if (user.password) {
    if (!currentPassword) {
      throw ApiError.badRequest('Current password is required');
    }
    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) {
      throw ApiError.badRequest('Incorrect current password');
    }
    if (currentPassword === newPassword) {
      throw ApiError.badRequest('New password must be different from your current password');
    }
  }

  if (user.mustChangePassword) {
    const strongOk =
      newPassword.length >= 8 &&
      /[A-Z]/.test(newPassword) &&
      /[a-z]/.test(newPassword) &&
      /[0-9]/.test(newPassword);
    if (!strongOk) {
      throw ApiError.badRequest(
        'New password must be at least 8 characters and include uppercase, lowercase, and a number'
      );
    }
  }

  user.password = newPassword;
  user.mustChangePassword = false;
  await user.save();
  await revokeAllUserSessions(user._id, 'password_changed');

  const safeUser = user.toObject();
  delete safeUser.password;

  // Issue a fresh session so the client stays authenticated with old temp tokens revoked.
  try {
    const session = await createAuthSession(user, { deviceInfo: 'password_change' });
    return {
      user: safeUser,
      token: session.token,
      refreshToken: session.refreshToken,
      sessionId: session.sessionId
    };
  } catch (e) {
    return { user: safeUser };
  }
};

const changeUsername = async (userId, newUsername, currentPassword) => {
  const username = (newUsername || '').trim();
  if (!username || username.length < 3) {
    throw ApiError.badRequest('Username must be at least 3 characters long');
  }
  if (!/^[A-Za-z0-9@._-]+$/.test(username)) {
    throw ApiError.badRequest('Username may only contain letters, numbers and @ . _ -');
  }
  const user = await User.findById(userId).select('+password');
  if (!user) throw ApiError.notFound('User not found');

  if (user.password && currentPassword) {
    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) throw ApiError.badRequest('Incorrect current password');
  }

  const existing = await User.findOne({ username, _id: { $ne: user._id } }).lean();
  if (existing) throw ApiError.conflict('Username is already taken');

  user.username = username;
  await user.save();
  return { username };
};

const forgotPassword = async (email) => {
  const normalizedEmail = (email || '').toLowerCase().trim();
  if (!normalizedEmail) {
    throw ApiError.badRequest('Please provide an email address');
  }

  const user = await User.findOne({ email: normalizedEmail });
  if (!user) {
    return { message: 'If an account exists with that email, a password reset link has been sent.' };
  }

  const resetToken = user.getResetPasswordToken();
  await user.save({ validateBeforeSave: false });

  const resetUrl = `${config.urls.client}/reset-password?token=${resetToken}&email=${encodeURIComponent(normalizedEmail)}`;

  try {
    const emailResult = await emailService.sendPasswordResetEmail(user, resetUrl, resetToken);
    if (!emailResult || emailResult.success !== true) {
      logger.error('Password reset email sending failed.', {
        event: 'password_reset_email_failed',
        userId: String(user._id),
        error: emailResult?.error || 'Unknown email error',
        errorCode: emailResult?.errorCode || 'EMAIL_SEND_FAILED'
      });
      throw new ApiError(502, 'Failed to send password reset email. Please try again later.', [], 'EMAIL_SEND_FAILED');
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    logger.error('Password reset email sending failed.', {
      event: 'password_reset_email_failed',
      userId: String(user._id),
      error: error.message
    });
    throw new ApiError(502, 'Failed to send password reset email. Please try again later.', [], 'EMAIL_SEND_FAILED');
  }
  return { message: 'Password reset link sent to your email.' };
};

const resetPassword = async (token, newPassword) => {
  if (!token || !newPassword) {
    throw ApiError.badRequest('Reset token and new password are required');
  }
  if (newPassword.length < 6) {
    throw ApiError.badRequest('Password must be at least 6 characters long');
  }

  const crypto = require('crypto');
  const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

  const user = await User.findOne({
    $or: [
      { resetPasswordToken: hashedToken, resetPasswordExpire: { $gt: Date.now() } },
      { resetPasswordToken: token, resetPasswordExpire: { $gt: Date.now() } }
    ]
  }).select('+password');

  if (!user) {
    throw ApiError.badRequest('Invalid or expired password reset token');
  }

  user.password = newPassword;
  user.resetPasswordToken = undefined;
  user.resetPasswordExpire = undefined;
  await user.save();
  await revokeAllUserSessions(user._id, 'password_changed');

  return { message: 'Password reset successful. You can now log in with your new password.' };
};

const bcrypt = require('bcryptjs');
const jwtMod = require('jsonwebtoken');
const { AdminOtp } = require('../models');

const sendPasswordResetOtp = async (email) => {
  const normalizedEmail = (email || '').toLowerCase().trim();
  if (!normalizedEmail) throw ApiError.badRequest('Please provide an email address');

  const user = await User.findOne({ email: normalizedEmail });
  if (!user) {
    // Do not reveal whether the email is registered.
    return { message: 'If an account exists for this email, an OTP has been sent.', email: normalizedEmail };
  }

  await AdminOtp.deleteMany({ email: normalizedEmail, used: false, purpose: 'password_reset' });

  const otp = String(crypto.randomInt(100000, 1000000));
  const otpHash = await bcrypt.hash(otp, 10);
  await AdminOtp.create({
    email: normalizedEmail,
    otpHash,
    expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    attempts: 0,
    used: false,
    purpose: 'password_reset'
  });

  const result = await emailService.sendPasswordResetOtpEmail(normalizedEmail, otp);
  if (!result || result.success === false) {
    logger.error('Failed to send password reset OTP email', result && result.error);
    throw ApiError.internal('Failed to send OTP email. Please try again.');
  }
  return { message: 'OTP sent to your email', email: normalizedEmail };
};

const verifyPasswordResetOtp = async (email, otp) => {
  const normalizedEmail = (email || '').toLowerCase().trim();
  if (!normalizedEmail || !otp) throw ApiError.badRequest('Email and OTP are required');

  const cleanOtp = String(otp || '').trim();
  if (!/^\d{6}$/.test(cleanOtp)) throw ApiError.badRequest('OTP must be 6 digits');
  const record = await AdminOtp.findOne({ email: normalizedEmail, used: false, purpose: 'password_reset' }).select('+otpHash').sort({ createdAt: -1 });
  if (!record) throw ApiError.badRequest('No OTP request found. Please request a new OTP.');
  if (record.expiresAt < new Date()) {
    await AdminOtp.deleteOne({ _id: record._id });
    throw ApiError.badRequest('OTP has expired. Please request a new one.');
  }
  if (record.attempts >= 5) {
    record.used = true;
    await record.save();
    throw ApiError.tooManyRequests('Too many failed attempts. Please request a new OTP.');
  }

  record.attempts += 1;
  const match = await bcrypt.compare(cleanOtp, record.otpHash);
  if (!match) {
    await record.save();
    throw ApiError.badRequest(`Invalid OTP. ${5 - record.attempts} attempts remaining.`);
  }

  record.used = true;
  await record.save();

  const config = require('../config');
  const resetToken = jwtMod.sign(
    { email: normalizedEmail, purpose: 'password_reset', verified: true },
    config.jwt.secret,
    { expiresIn: '15m' }
  );
  return { resetToken, message: 'OTP verified successfully' };
};

const resetPasswordWithOtp = async (email, resetToken, newPassword) => {
  const normalizedEmail = (email || '').toLowerCase().trim();
  if (!normalizedEmail || !resetToken || !newPassword) {
    throw ApiError.badRequest('Email, reset token and new password are required');
  }
  if (newPassword.length < 6) {
    throw ApiError.badRequest('Password must be at least 6 characters long');
  }

  const config = require('../config');
  let decoded;
  try {
    decoded = jwtMod.verify(resetToken, config.jwt.secret);
  } catch (e) {
    throw ApiError.unauthorized('Invalid or expired reset token');
  }
  if (decoded.email !== normalizedEmail || decoded.purpose !== 'password_reset' || !decoded.verified) {
    throw ApiError.unauthorized('Reset token does not match email');
  }

  const user = await User.findOne({ email: normalizedEmail }).select('+password');
  if (!user) throw ApiError.notFound('User not found');

  user.password = newPassword;
  user.resetPasswordToken = undefined;
  user.resetPasswordExpire = undefined;
  await user.save();
  await revokeAllUserSessions(user._id, 'password_changed');

  return { message: 'Password reset successful. You can now log in with your new password.' };
};

const refreshTokenService = async (refreshTokenStr, deviceInfo = 'unknown') => {
  try {
    if (!refreshTokenStr || typeof refreshTokenStr !== 'string') {
      throw ApiError.unauthorized('Refresh token is required');
    }
    const decoded = jwt.verify(refreshTokenStr.trim(), config.jwt.refreshSecret);
    if (decoded.type !== 'refresh' || !decoded.userId) {
      throw ApiError.unauthorized('Invalid refresh token');
    }

    const incomingHash = hashToken(refreshTokenStr.trim());
    const sessionQuery = decoded.sid
      ? { $or: [{ sessionId: decoded.sid }, { tokenHash: incomingHash }] }
      : { tokenHash: incomingHash };

    const session = await RefreshSession.findOne(sessionQuery).select('+tokenHash');
    if (!session || String(session.user) !== String(decoded.userId)) {
      throw ApiError.unauthorized('Invalid or revoked refresh token');
    }

    if (session.revokedAt) {
      if (session.familyId && session.revokeReason === 'rotated') {
        await RefreshSession.updateMany(
          { familyId: session.familyId, revokedAt: null },
          { $set: { revokedAt: new Date(), revokeReason: 'reuse_detected' } }
        );
      }
      throw ApiError.unauthorized('Refresh token has been revoked. Please login again.');
    }

    const storedBuf = Buffer.from(session.tokenHash, 'hex');
    const incomingBuf = Buffer.from(incomingHash, 'hex');
    if (storedBuf.length !== incomingBuf.length || !crypto.timingSafeEqual(storedBuf, incomingBuf)) {
      await RefreshSession.updateMany(
        { familyId: session.familyId, revokedAt: null },
        { $set: { revokedAt: new Date(), revokeReason: 'reuse_detected' } }
      );
      throw ApiError.unauthorized('Invalid refresh token');
    }

    if (session.expiresAt <= new Date()) {
      session.revokedAt = new Date();
      session.revokeReason = 'logout';
      await session.save();
      throw ApiError.unauthorized('Refresh token expired. Please login again.');
    }

    const user = await User.findById(decoded.userId);
    if (!user || user.isBlocked || !user.isActive) {
      session.revokedAt = new Date();
      session.revokeReason = 'account_disabled';
      await session.save();
      throw ApiError.unauthorized('Account is inactive or blocked');
    }

    session.revokedAt = new Date();
    session.revokeReason = 'rotated';
    session.lastUsedAt = new Date();
    await session.save();

    const { token, refreshToken: newRefreshToken, sessionId } = await createAuthSession(user, {
      deviceInfo,
      familyId: session.familyId
    });
    const permissions = await resolveUserPermissions(user);

    return {
      user,
      token,
      refreshToken: newRefreshToken,
      sessionId,
      permissions
    };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw ApiError.unauthorized('Invalid or expired refresh token');
  }
};

const logout = async (userId, options = {}) => {
  const normalized = typeof options === 'string'
    ? { fcmToken: options }
    : (options || {});

  const notificationService = require('./notification.service');
  if (normalized.fcmToken) {
    await notificationService.removeDeviceToken({ userId, token: normalized.fcmToken }).catch(() => {});
  }
  if (normalized.allDevices) {
    await notificationService.removeDeviceToken({ userId, allDevices: true }).catch(() => {});
  }

  const now = new Date();
  if (normalized.allDevices) {
    await revokeAllUserSessions(userId, 'logout_all');
    return true;
  }

  const filters = [];
  if (normalized.sessionId) {
    filters.push({ sessionId: normalized.sessionId });
  }
  if (normalized.refreshToken) {
    filters.push({ tokenHash: hashToken(normalized.refreshToken) });
  }

  if (filters.length > 0) {
    await RefreshSession.updateMany(
      { user: userId, revokedAt: null, $or: filters },
      { $set: { revokedAt: now, revokeReason: 'logout' } }
    );
  } else {
    await revokeAllUserSessions(userId, 'logout');
  }
  return true;
};

const getMe = async (userId, sessionId = null) => {
  const user = await User.findById(userId)
    .select('-__v')
    .populate('defaultAddress');
  if (!user) {
    throw ApiError.notFound('User not found');
  }
  if (user.isBlocked) {
    throw ApiError.forbidden('Your account has been blocked. Contact support.');
  }
  if (!user.isActive) {
    throw ApiError.forbidden('Your account is inactive.');
  }
  const permissions = await resolveUserPermissions(user);
  const session = sessionId
    ? await RefreshSession.findOne({ sessionId, user: userId })
      .select('sessionId deviceInfo expiresAt lastUsedAt revokedAt')
      .lean()
    : null;

  return {
    user,
    role: user.role,
    permissions,
    session
  };
};

const getProfile = async (userId) => {
  const user = await User.findById(userId)
    .select('-__v')
    .populate('defaultAddress');
  if (!user) {
    throw ApiError.notFound('User not found');
  }
  return user;
};

const updateProfile = async (userId, updateData) => {
  const allowed = {};
  if (updateData.name) allowed.name = updateData.name;
  if (updateData.phone) allowed.phone = updateData.phone;
  if (updateData.preferredLanguage || updateData.language) {
    allowed.preferredLanguage = updateData.preferredLanguage || updateData.language;
    allowed.languagePreference = updateData.preferredLanguage || updateData.language;
  }
  if (updateData.profileImage) {
    allowed.profileImage = updateData.profileImage;
  } else if (updateData.avatar) {
    if (typeof updateData.avatar === 'string') {
      allowed.profileImage = { secureUrl: updateData.avatar, publicId: null };
    } else {
      allowed.profileImage = {
        secureUrl: updateData.avatar.secureUrl || updateData.avatar.url,
        publicId: updateData.avatar.publicId || null
      };
    }
  }

  const user = await User.findByIdAndUpdate(userId, allowed, {
    new: true,
    runValidators: true
  }).select('-__v');

  if (!user) throw ApiError.notFound('User not found');
  return user;
};

const ensureSellerProfileForUser = async (user, sellerData = {}) => {
  const existing = await Seller.findOne({ userId: user._id });
  if (existing) return existing;

  const rawBusinessName = String(sellerData.businessName || '').trim();
  const fallbackName = String(user.name || '').trim();
  const businessName = rawBusinessName.length >= 2
    ? rawBusinessName
    : (fallbackName.length >= 2 ? `${fallbackName} Store` : 'Seller Store');

  const allowedTypes = ['individual', 'company', 'partnership'];
  const businessType = allowedTypes.includes(sellerData.businessType)
    ? sellerData.businessType
    : 'individual';

  const businessEmail = String(sellerData.businessEmail || user.email || '')
    .toLowerCase()
    .trim();
  const businessPhone = String(sellerData.businessPhone || user.phone || '0000000000').trim() || '0000000000';

  const seller = await Seller.create({
    userId: user._id,
    businessName,
    businessType,
    businessEmail,
    businessPhone,
    description: sellerData.description || '',
    address: sellerData.address || {},
    gstNumber: sellerData.gstNumber || null,
    panNumber: sellerData.panNumber || null,
    bankDetails: sellerData.bankDetails || {},
    approvalStatus: 'pending'
  });

  if (config.platform.autoAssignFreePlan) {
    const freePlan = await SubscriptionPlan.findOne({ price: 0, isActive: true });
    if (freePlan) {
      const subscription = await SellerSubscription.create({
        sellerId: seller._id,
        planId: freePlan._id,
        planName: freePlan.name,
        amount: 0,
        currency: 'INR',
        billingCycle: freePlan.billingCycle,
        startDate: new Date(),
        endDate: null,
        status: 'active',
        autoRenew: false,
        productLimit: freePlan.productLimit,
        monthlyOrderLimit: freePlan.monthlyOrderLimit,
        staffLimit: freePlan.staffLimit,
        storageLimitMB: freePlan.storageLimitMB,
        imagesPerProduct: freePlan.imagesPerProduct,
        couponLimit: freePlan.couponLimit,
        features: freePlan.features,
        commission: {
          type: freePlan.commissionType,
          value: freePlan.commissionValue
        }
      });

      seller.currentSubscriptionId = subscription._id;
      seller.currentPlanId = freePlan._id;
      seller.subscriptionStatus = 'active';
      await seller.save();
    }
  }

  try {
    const notificationService = require('./notification.service');
    notificationService.sendToRole(['admin', 'super_admin'], {
      title: 'New seller registration',
      body: `${businessName} registered and is waiting for approval.`,
      type: 'seller_update',
      clickAction: 'seller_approval',
      data: { event: 'new_seller_registration', entity: 'Seller', entityId: seller._id, action: 'new_seller_registration' },
      dedupeKey: `new_seller:${seller._id}`
    }).catch(() => {});
  } catch (_) {}

  return seller;
};

const registerSeller = async (userId, sellerData) => {
  const user = await User.findById(userId);
  if (!user) throw ApiError.notFound('User not found');

  const existingSeller = await Seller.findOne({ userId });
  if (existingSeller) {
    throw ApiError.conflict('Seller profile already exists');
  }

  const seller = await ensureSellerProfileForUser(user, sellerData);
  if (user.role !== 'seller') {
    user.role = 'seller';
    await user.save();
  }

  return seller;
};

const updateFcmToken = async (userId, fcmToken, action = 'add', meta = {}) => {
  if (!fcmToken) return;
  const notificationService = require('./notification.service');
  if (action === 'remove') {
    await notificationService.removeDeviceToken({ userId, token: fcmToken });
    return;
  }
  const user = await User.findById(userId).select('_id role isActive isBlocked').lean();
  if (!user || !user.isActive || user.isBlocked) return;
  // Role always comes from the authenticated user document, never from the client.
  await notificationService.registerDeviceToken({
    userId: user._id,
    role: user.role,
    token: fcmToken,
    appType: meta.appType,
    deviceId: meta.deviceId,
    platform: meta.platform
  });
};

module.exports = {
  registerWithFirebase,
  loginWithFirebase,
  registerWithEmailPassword,
  loginWithEmailPassword,
  changePassword,
  changeUsername,
  forgotPassword,
  resetPassword,
  sendPasswordResetOtp,
  verifyPasswordResetOtp,
  resetPasswordWithOtp,
  refreshToken: refreshTokenService,
  logout,
  getMe,
  getProfile,
  updateProfile,
  registerSeller,
  ensureSellerProfileForUser,
  updateFcmToken,
  generateAccessToken,
  generateRefreshToken,
  createAuthSession
};
