/**
 * @file Auth Validator Schemas
 * @description Joi validation schemas for authentication and profile operations
 */

const Joi = require('joi');

/**
 * Schema for user registration (supports Firebase token OR direct email+password)
 */
const register = Joi.object({
  name: Joi.string().trim().min(2).max(100).required()
    .messages({
      'string.min': 'Name must be at least 2 characters long',
      'string.max': 'Name cannot exceed 100 characters',
      'any.required': 'Name is required'
    }),
  email: Joi.string().trim().lowercase().email().when('firebaseToken', {
    is: Joi.string().trim().min(1),
    then: Joi.optional(),
    otherwise: Joi.required().messages({
      'string.email': 'Please provide a valid email address',
      'any.required': 'Email is required'
    })
  }),
  password: Joi.string().min(6).max(100).when('firebaseToken', {
    is: Joi.string().trim().min(1),
    then: Joi.optional(),
    otherwise: Joi.required().messages({
      'string.min': 'Password must be at least 6 characters long',
      'any.required': 'Password is required'
    })
  }),
  phone: Joi.string().trim().pattern(/^[0-9+-\s()]{7,20}$/).allow('', null)
    .messages({
      'string.pattern.base': 'Please provide a valid phone number'
    }),
  role: Joi.string().valid('customer', 'seller').default('customer')
    .messages({
      'any.only': 'Public registration only permits customer or seller roles'
    }),
  businessName: Joi.string().trim().min(2).max(150).allow('', null),
  businessType: Joi.string().valid('individual', 'company', 'partnership').default('individual'),
  businessEmail: Joi.string().trim().lowercase().email().allow('', null),
  businessPhone: Joi.string().trim().max(25).allow('', null),
  description: Joi.string().trim().max(2000).allow('', null),
  address: Joi.object().unknown(true),
  gstNumber: Joi.string().trim().max(30).allow('', null),
  panNumber: Joi.string().trim().max(30).allow('', null),
  deviceInfo: Joi.string().trim().max(300).allow('', null),
  firebaseToken: Joi.string().trim().min(1),
  fcmToken: Joi.string().trim().allow('', null)
}).or('firebaseToken', 'password');

/**
 * Schema for user login (supports Firebase token OR direct email+password)
 */
const login = Joi.object({
  email: Joi.string().trim().when('firebaseToken', {
    is: Joi.string().trim().min(1),
    then: Joi.optional(),
    otherwise: Joi.required().messages({
      'any.required': 'Email or username is required'
    })
  }),
  password: Joi.string().min(6).when('firebaseToken', {
    is: Joi.string().trim().min(1),
    then: Joi.optional(),
    otherwise: Joi.required().messages({
      'string.min': 'Password must be at least 6 characters long',
      'any.required': 'Password is required'
    })
  }),
  deviceInfo: Joi.string().trim().max(300).allow('', null),
  firebaseToken: Joi.string().trim().min(1),
  fcmToken: Joi.string().trim().allow('', null)
}).or('firebaseToken', 'password');

/**
 * Schema for dedicated Firebase login
 */
const firebaseLogin = Joi.object({
  firebaseToken: Joi.string().trim().required()
    .messages({
      'any.required': 'Firebase token is required'
    }),
  deviceInfo: Joi.string().trim().max(300).allow('', null),
  fcmToken: Joi.string().trim().allow('', null)
});

/**
 * Schema for profile update
 */
const updateProfile = Joi.object({
  name: Joi.string().trim().min(2).max(100)
    .messages({
      'string.min': 'Name must be at least 2 characters long',
      'string.max': 'Name cannot exceed 100 characters'
    }),
  phone: Joi.string().trim().pattern(/^[0-9+-\s()]{7,20}$/).allow('', null)
    .messages({
      'string.pattern.base': 'Please provide a valid phone number'
    }),
  profileImage: Joi.object({
    publicId: Joi.string().trim().allow(null, ''),
    secureUrl: Joi.string().trim().uri().allow(null, ''),
    url: Joi.string().trim().uri().allow(null, '')
  }).allow(null),
  avatar: Joi.alternatives().try(
    Joi.object({
      publicId: Joi.string().trim().allow(null, ''),
      url: Joi.string().trim().uri().allow(null, ''),
      secureUrl: Joi.string().trim().uri().allow(null, '')
    }),
    Joi.string().uri()
  ).allow(null)
}).min(1).messages({
  'object.min': 'At least one field is required to update'
});

/**
 * Schema for refresh token
 */
const refreshToken = Joi.object({
  refreshToken: Joi.string().trim().required()
    .messages({
      'any.required': 'Refresh token is required'
    }),
  deviceInfo: Joi.string().trim().max(300).allow('', null)
});

const changePassword = Joi.object({
  currentPassword: Joi.string().required(),
  newPassword: Joi.string().min(6).max(100).required()
    .messages({
      'string.min': 'New password must be at least 6 characters long',
      'any.required': 'New password is required'
    })
});

module.exports = {
  register,
  login,
  firebaseLogin,
  changePassword,
  updateProfile,
  refreshToken
};
