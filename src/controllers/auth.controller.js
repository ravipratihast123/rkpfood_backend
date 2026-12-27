/**
 * @file Auth Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const ApiError = require('../utils/apiError');
const authService = require('../services/auth.service');
const User = require('../models/user.model');

const register = catchAsync(async (req, res) => {
  const {
    firebaseToken, name, email, password, phone, role, fcmToken, deviceInfo,
    businessName, businessType, businessEmail, businessPhone, description, address, gstNumber, panNumber
  } = req.body || {};
  const resolvedDevice = deviceInfo || req.headers['user-agent'] || 'unknown';
  const sellerData = { businessName, businessType, businessEmail, businessPhone, description, address, gstNumber, panNumber };
  let result;
  if (firebaseToken && typeof firebaseToken === 'string' && firebaseToken.trim()) {
    result = await authService.registerWithFirebase(firebaseToken.trim(), name, phone, fcmToken, email, role, resolvedDevice, sellerData);
  } else if (email && password) {
    result = await authService.registerWithEmailPassword({ name, email, password, phone, role, fcmToken, deviceInfo: resolvedDevice, sellerData });
  } else if (email && !password) {
    throw ApiError.badRequest('Password is required for email registration.');
  } else if (!email && password) {
    throw ApiError.badRequest('Email is required for registration.');
  } else {
    throw ApiError.badRequest('Either a valid firebaseToken or email with password is required for registration.');
  }
  ApiResponse.success(res, 'Registration successful', result, 201);
});

const login = catchAsync(async (req, res) => {
  const { firebaseToken, email, password, fcmToken, deviceInfo } = req.body;
  const resolvedDevice = deviceInfo || req.headers['user-agent'] || 'unknown';
  let result;
  if (firebaseToken && typeof firebaseToken === 'string' && firebaseToken.trim()) {
    result = await authService.loginWithFirebase(firebaseToken, fcmToken, resolvedDevice);
  } else if (email && password) {
    result = await authService.loginWithEmailPassword(email, password, fcmToken, resolvedDevice);
  } else {
    throw ApiError.badRequest('Either a valid firebaseToken or email with password is required for login.');
  }
  ApiResponse.success(res, 'Login successful', result);
});

const firebaseLogin = catchAsync(async (req, res) => {
  let token = req.body.firebaseToken;
  if (!token && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  }
  if (!token || typeof token !== 'string' || token.trim() === '') {
    throw ApiError.badRequest('A valid Firebase ID token string is required.');
  }
  const resolvedDevice = req.body.deviceInfo || req.headers['user-agent'] || 'unknown';
  const result = await authService.loginWithFirebase(token, req.body.fcmToken, resolvedDevice);
  ApiResponse.success(res, 'Firebase login successful', result);
});

const changePassword = catchAsync(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const result = await authService.changePassword(req.user._id, currentPassword, newPassword);
  ApiResponse.success(res, 'Password changed successfully', result === true ? {} : result);
});

const changeUsername = catchAsync(async (req, res) => {
  const { newUsername, currentPassword } = req.body;
  const result = await authService.changeUsername(req.user._id, newUsername, currentPassword);
  ApiResponse.success(res, 'Username changed successfully', result);
});

const refreshToken = catchAsync(async (req, res) => {
  const { refreshToken, deviceInfo } = req.body;
  const resolvedDevice = deviceInfo || req.headers['user-agent'] || 'unknown';
  const result = await authService.refreshToken(refreshToken, resolvedDevice);
  ApiResponse.success(res, 'Token refreshed', result);
});

const logout = catchAsync(async (req, res) => {
  const { fcmToken, refreshToken, sessionId, allDevices } = req.body || {};
  await authService.logout(req.user._id, {
    fcmToken,
    refreshToken,
    sessionId: sessionId || req.authSessionId,
    allDevices: allDevices === true
  });
  ApiResponse.success(res, 'Logged out successfully');
});

const getMe = catchAsync(async (req, res) => {
  const result = await authService.getMe(req.user._id, req.authSessionId);
  ApiResponse.success(res, 'Session verified', result);
});

const getProfile = catchAsync(async (req, res) => {
  const user = await authService.getProfile(req.user._id);
  ApiResponse.success(res, 'Profile fetched', user);
});

const updateProfile = catchAsync(async (req, res) => {
  const user = await authService.updateProfile(req.user._id, req.body);
  ApiResponse.success(res, 'Profile updated', user);
});

const registerSeller = catchAsync(async (req, res) => {
  const seller = await authService.registerSeller(req.user._id, req.body);
  ApiResponse.success(res, 'Seller registration submitted for approval', seller, 201);
});

const updateFcmToken = catchAsync(async (req, res) => {
  await authService.updateFcmToken(req.user._id, req.body.fcmToken, req.body.action || 'add', {
    appType: req.body.appType,
    deviceId: req.body.deviceId,
    platform: req.body.platform
  });
  ApiResponse.success(res, 'FCM token updated');
});

const forgotPassword = catchAsync(async (req, res) => {
  const { email } = req.body;
  const result = await authService.forgotPassword(email);
  ApiResponse.success(res, result.message, result);
});

const resetPassword = catchAsync(async (req, res) => {
  const { token, newPassword, password } = req.body;
  const result = await authService.resetPassword(token, newPassword || password);
  ApiResponse.success(res, result.message, result);
});

const sendPasswordResetOtp = catchAsync(async (req, res) => {
  const { email } = req.body;
  const result = await authService.sendPasswordResetOtp(email);
  ApiResponse.success(res, result.message, result);
});

const verifyPasswordResetOtp = catchAsync(async (req, res) => {
  const { email, otp } = req.body;
  const result = await authService.verifyPasswordResetOtp(email, otp);
  ApiResponse.success(res, result.message, result);
});

const resetPasswordWithOtp = catchAsync(async (req, res) => {
  const { email, resetToken, newPassword, password } = req.body;
  const result = await authService.resetPasswordWithOtp(email, resetToken, newPassword || password);
  ApiResponse.success(res, result.message, result);
});

const getLanguagePreference = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select('preferredLanguage languagePreference');
  ApiResponse.success(res, 'Language preference fetched', {
    preferredLanguage: user?.preferredLanguage || user?.languagePreference || 'en'
  });
});

const updateLanguagePreference = catchAsync(async (req, res) => {
  const { language } = req.body || {};
  if (!language) throw ApiError.badRequest('Language is required');
  const user = await User.findByIdAndUpdate(
    req.user._id,
    { preferredLanguage: language, languagePreference: language },
    { new: true }
  ).select('preferredLanguage languagePreference');
  ApiResponse.success(res, 'Language preference updated', {
    preferredLanguage: user?.preferredLanguage || user?.languagePreference || language
  });
});

module.exports = {
  getLanguagePreference,
  updateLanguagePreference,
  register,
  login,
  firebaseLogin,
  changePassword,
  changeUsername,
  forgotPassword,
  resetPassword,
  sendPasswordResetOtp,
  verifyPasswordResetOtp,
  resetPasswordWithOtp,
  refreshToken,
  logout,
  getMe,
  getProfile,
  updateProfile,
  registerSeller,
  updateFcmToken
};
