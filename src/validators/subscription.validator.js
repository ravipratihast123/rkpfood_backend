/**
 * @file Subscription Validator
 */
const Joi = require('joi');

const checkout = Joi.object({
  planId: Joi.string().hex().length(24).required(),
});

const verify = Joi.object({
  razorpayOrderId: Joi.string().required(),
  razorpayPaymentId: Joi.string().required(),
  razorpaySignature: Joi.string().required(),
});

const upgrade = Joi.object({
  planId: Joi.string().hex().length(24),
  newPlanId: Joi.string().hex().length(24),
}).or('planId', 'newPlanId');

const createPlan = Joi.object({
  name: Joi.string().trim().min(2).max(100).required(),
  description: Joi.string().trim().max(1000).allow(''),
  price: Joi.number().integer().min(0).required(),
  currency: Joi.string().valid('INR').default('INR'),
  billingCycle: Joi.string().valid('monthly', 'yearly', 'lifetime', 'custom').required(),
  customDurationDays: Joi.when('billingCycle', { is: 'custom', then: Joi.number().integer().min(1).required() }),
  productLimit: Joi.number().integer().min(-1).required(),
  monthlyOrderLimit: Joi.number().integer().min(-1).required(),
  staffLimit: Joi.number().integer().min(-1).required(),
  storageLimitMB: Joi.number().integer().min(-1).required(),
  imagesPerProduct: Joi.number().integer().min(1).required(),
  couponLimit: Joi.number().integer().min(-1).required(),
  commissionType: Joi.string().valid('percentage', 'fixed').default('percentage'),
  commissionValue: Joi.number().min(0).default(0),
  features: Joi.object({
    advancedAnalytics: Joi.boolean().default(false),
    advancedReports: Joi.boolean().default(false),
    exportReports: Joi.boolean().default(false),
    prioritySupport: Joi.boolean().default(false),
    apiAccess: Joi.boolean().default(false),
    bulkProductUpload: Joi.boolean().default(false),
    bulkOrderExport: Joi.boolean().default(false),
    promotionalTools: Joi.boolean().default(false),
    customStorefront: Joi.boolean().default(false),
    verifiedSellerBadge: Joi.boolean().default(false),
  }),
  isPopular: Joi.boolean().default(false),
  isActive: Joi.boolean().default(true),
  sortOrder: Joi.number().integer().min(0).default(0),
});

const updatePlan = Joi.object({
  name: Joi.string().trim().min(2).max(100),
  description: Joi.string().trim().max(1000).allow(''),
  price: Joi.number().integer().min(0),
  currency: Joi.string().valid('INR'),
  billingCycle: Joi.string().valid('monthly', 'yearly', 'lifetime', 'custom'),
  customDurationDays: Joi.number().integer().min(1),
  productLimit: Joi.number().integer().min(-1),
  monthlyOrderLimit: Joi.number().integer().min(-1),
  staffLimit: Joi.number().integer().min(-1),
  storageLimitMB: Joi.number().integer().min(-1),
  imagesPerProduct: Joi.number().integer().min(1),
  couponLimit: Joi.number().integer().min(-1),
  commissionType: Joi.string().valid('percentage', 'fixed'),
  commissionValue: Joi.number().min(0),
  features: Joi.object({
    advancedAnalytics: Joi.boolean(),
    advancedReports: Joi.boolean(),
    exportReports: Joi.boolean(),
    prioritySupport: Joi.boolean(),
    apiAccess: Joi.boolean(),
    bulkProductUpload: Joi.boolean(),
    bulkOrderExport: Joi.boolean(),
    promotionalTools: Joi.boolean(),
    customStorefront: Joi.boolean(),
    verifiedSellerBadge: Joi.boolean(),
  }),
  isPopular: Joi.boolean(),
  isActive: Joi.boolean(),
  sortOrder: Joi.number().integer().min(0),
}).min(1);

module.exports = { checkout, verify, upgrade, createPlan, updatePlan };
