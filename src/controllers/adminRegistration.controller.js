const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const adminRegistrationService = require('../services/adminRegistration.service');

const sendOtp = catchAsync(async (req, res) => {
  const result = await adminRegistrationService.sendOtp(req.body.email);
  ApiResponse.success(res, result.message || 'OTP sent', result);
});

const verifyOtp = catchAsync(async (req, res) => {
  const { email, otp } = req.body;
  const result = await adminRegistrationService.verifyOtp(email, otp);
  ApiResponse.success(res, result.message || 'Verified', result);
});

const completeRegistration = catchAsync(async (req, res) => {
  const { email, registrationToken, password } = req.body;
  const adminUrl = req.body.adminUrl || (req.headers.origin ? `${req.headers.origin}` : undefined);
  const result = await adminRegistrationService.completeRegistration(email, registrationToken, adminUrl, password);
  ApiResponse.success(res, result.message || 'Registered', result);
});

module.exports = { sendOtp, verifyOtp, completeRegistration };
