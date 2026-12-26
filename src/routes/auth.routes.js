/**
 * @file Auth Routes
 */
const router = require('express').Router();
const authController = require('../controllers/auth.controller');
const adminRegistrationController = require('../controllers/adminRegistration.controller');
const { verifyJWT } = require('../middleware/auth.middleware');
const { authLimiter } = require('../middleware/rateLimiter.middleware');
const rateLimit = require('express-rate-limit');

const otpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many attempts. Please try again later.' }
});
const validate = require('../middleware/validate.middleware');
const authValidator = require('../validators/auth.validator');

router.post('/register', authLimiter, validate(authValidator.register), authController.register);
router.post('/login', authLimiter, validate(authValidator.login), authController.login);
router.post('/firebase-login', authLimiter, validate(authValidator.firebaseLogin), authController.firebaseLogin);
router.post('/forgot-password', authController.forgotPassword);
router.post('/forgot-password/send-otp', otpLimiter, authController.sendPasswordResetOtp);
router.post('/forgot-password/verify-otp', otpLimiter, authController.verifyPasswordResetOtp);
router.post('/forgot-password/reset', otpLimiter, authController.resetPasswordWithOtp);

// First-time admin registration with email OTP verification
router.post('/admin/register/send-otp', otpLimiter, adminRegistrationController.sendOtp);
router.post('/admin/register/verify-otp', otpLimiter, adminRegistrationController.verifyOtp);
router.post('/admin/register/complete', otpLimiter, adminRegistrationController.completeRegistration);
router.post('/reset-password', otpLimiter, authController.resetPassword);
router.post('/refresh', validate(authValidator.refreshToken), authController.refreshToken);
router.post('/refresh-token', validate(authValidator.refreshToken), authController.refreshToken);
router.post('/change-password', verifyJWT, validate(authValidator.changePassword), authController.changePassword);
router.post('/change-username', verifyJWT, authController.changeUsername);
router.post('/logout', verifyJWT, authController.logout);
router.get('/me', verifyJWT, authController.getMe);
router.get('/profile', verifyJWT, authController.getProfile);
router.put('/profile', verifyJWT, validate(authValidator.updateProfile), authController.updateProfile);
router.get('/language-preference', verifyJWT, authController.getLanguagePreference);
router.put('/language-preference', verifyJWT, authController.updateLanguagePreference);
router.post('/register-seller', verifyJWT, authController.registerSeller);
router.post('/fcm-token', verifyJWT, authController.updateFcmToken);

module.exports = router;
