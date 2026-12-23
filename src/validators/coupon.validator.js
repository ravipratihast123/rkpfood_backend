/**
 * @file Coupon Validator Schemas
 * @description Joi validation schemas for seller/admin coupon CRUD, bulk ops, and checkout application
 */
const Joi = require('joi');
const { mongoId } = require('./common.validator');

const couponBaseFields = {
  title: Joi.string().trim().max(140).allow('', null),
  description: Joi.string().trim().max(500).allow('', null),
  type: Joi.string().valid('percentage', 'fixed'),
  value: Joi.number().min(0),
  minOrderAmount: Joi.number().integer().min(0),
  maxOrderAmount: Joi.number().integer().min(0).allow(null),
  maxDiscount: Joi.number().integer().min(0).allow(null),
  startDate: Joi.date().iso().allow(null, ''),
  expiryDate: Joi.date().iso().allow(null, ''),
  usageLimit: Joi.number().integer().min(1).allow(null),
  perUserLimit: Joi.number().integer().min(1),
  firstOrderOnly: Joi.boolean(),
  customerSegment: Joi.string().valid('all', 'new', 'existing', 'selected'),
  eligiblePaymentMethods: Joi.array().items(Joi.string().valid('cod', 'razorpay', 'wallet')),
  applicableProducts: Joi.array().items(mongoId),
  applicableCategories: Joi.array().items(mongoId),
  applicableUsers: Joi.array().items(mongoId),
  seller: mongoId.allow(null, ''),
  stackable: Joi.boolean(),
  priority: Joi.number().integer(),
  isActive: Joi.boolean(),
  isArchived: Joi.boolean()
};

const createCoupon = Joi.object({
  ...couponBaseFields,
  code: Joi.string().trim().uppercase().min(3).max(30)
    .pattern(/^[A-Z0-9_-]+$/)
    .required()
    .messages({
      'string.pattern.base': 'Coupon code may only contain uppercase letters, digits, hyphens, and underscores',
      'string.min': 'Coupon code must be at least 3 characters',
      'string.max': 'Coupon code cannot exceed 30 characters',
      'any.required': 'Coupon code is required'
    }),
  type: Joi.string().valid('percentage', 'fixed').required(),
  value: Joi.number().min(0).required(),
  minOrderAmount: Joi.number().integer().min(0).default(0),
  perUserLimit: Joi.number().integer().min(1).default(1),
  applicableProducts: Joi.array().items(mongoId).default([]),
  applicableCategories: Joi.array().items(mongoId).default([]),
  applicableUsers: Joi.array().items(mongoId).default([]),
  eligiblePaymentMethods: Joi.array().items(Joi.string().valid('cod', 'razorpay', 'wallet')).default([]),
  isActive: Joi.boolean().default(true)
});

const bulkCreateCoupons = Joi.object({
  ...couponBaseFields,
  prefix: Joi.string().trim().uppercase().min(2).max(12).default('PROMO'),
  count: Joi.number().integer().min(1).max(100).required(),
  type: Joi.string().valid('percentage', 'fixed').required(),
  value: Joi.number().min(0).required(),
  minOrderAmount: Joi.number().integer().min(0).default(0),
  perUserLimit: Joi.number().integer().min(1).default(1)
});

const updateCoupon = Joi.object({
  ...couponBaseFields,
  code: Joi.string().trim().uppercase().min(3).max(30).pattern(/^[A-Z0-9_-]+$/)
}).min(1).messages({
  'object.min': 'At least one field is required to update'
});

const applyCoupon = Joi.object({
  code: Joi.string().trim().uppercase().required()
    .messages({ 'any.required': 'Coupon code is required' }),
  cartTotal: Joi.number().integer().min(0).optional(),
  paymentMethod: Joi.string().valid('cod', 'razorpay', 'wallet').allow(null, ''),
  reserve: Joi.boolean().optional(),
  items: Joi.array().items(Joi.object({
    product: mongoId.optional(),
    productId: mongoId.optional(),
    seller: mongoId.optional(),
    category: mongoId.optional(),
    quantity: Joi.number().integer().min(1).default(1),
    price: Joi.number().min(0).optional(),
    lineSubtotal: Joi.number().min(0).optional()
  })).optional()
});

module.exports = {
  createCoupon,
  bulkCreateCoupons,
  updateCoupon,
  applyCoupon
};
