/**
 * @file Seller Validator
 */
const Joi = require('joi');

const updateProfile = Joi.object({
  businessName: Joi.string().trim().min(2).max(100),
  businessType: Joi.string().valid('individual', 'company', 'partnership', 'llp', 'proprietorship'),
  businessEmail: Joi.string().trim().lowercase().email().allow('', null),
  businessPhone: Joi.string().trim().max(25).allow('', null),
  description: Joi.string().trim().max(2000).allow('', null),
  gstNumber: Joi.string().trim().uppercase().pattern(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/).allow('', null),
  panNumber: Joi.string().trim().uppercase().pattern(/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/).allow('', null),
  phone: Joi.string().pattern(/^[6-9]\d{9}$/),
  address: Joi.object({
    street: Joi.string().trim().max(200),
    city: Joi.string().trim().max(100),
    state: Joi.string().trim().max(100),
    pincode: Joi.string().pattern(/^\d{6}$/),
    country: Joi.string().trim().max(100).default('India'),
  }),
  returnPolicy: Joi.string().trim().max(2000),
  shippingPolicy: Joi.string().trim().max(2000),
});

const updateBankDetails = Joi.object({
  accountName: Joi.string().trim().min(2).max(100).required()
    .messages({ 'any.required': 'Account holder name is required', 'string.empty': 'Account holder name is required', 'string.min': 'Account holder name must be at least 2 characters' }),
  accountNumber: Joi.string().trim().replace(/\s+/g, '').min(6).max(24).required()
    .messages({ 'any.required': 'Account number is required', 'string.empty': 'Account number is required', 'string.min': 'Account number must be at least 6 digits' }),
  bankName: Joi.string().trim().min(2).max(100).required()
    .messages({ 'any.required': 'Bank name is required', 'string.empty': 'Bank name is required', 'string.min': 'Bank name must be at least 2 characters' }),
  ifscCode: Joi.string().trim().uppercase().pattern(/^[A-Z]{4}0[A-Z0-9]{6}$/).required()
    .messages({ 'any.required': 'IFSC code is required', 'string.empty': 'IFSC code is required', 'string.pattern.base': 'IFSC code must be 11 characters (e.g. SBIN0001234)' }),
  branch: Joi.string().trim().max(100).allow('', null),
  branchName: Joi.string().trim().max(100).allow('', null),
  accountType: Joi.string().valid('savings', 'current').default('current'),
  upiId: Joi.string().trim().max(100).allow('', null),
});

const uploadDocument = Joi.object({
  documentType: Joi.string().valid('gst_certificate', 'pan_card', 'aadhaar', 'business_registration', 'bank_statement', 'cancelled_cheque', 'other').required(),
});

const approveSeller = Joi.object({});

const rejectSeller = Joi.object({
  reason: Joi.string().trim().min(5).max(500).required(),
});

const blockSeller = Joi.object({
  reason: Joi.string().trim().min(5).max(500).required(),
});

module.exports = { updateProfile, updateBankDetails, uploadDocument, approveSeller, rejectSeller, blockSeller };
