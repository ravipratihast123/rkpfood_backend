/**
 * @file Admin Validator
 */
const Joi = require('joi');

const blockUser = Joi.object({
  reason: Joi.string().trim().min(5).max(500).required(),
});

const manageBanners = Joi.object({
  action: Joi.string().valid('create', 'update', 'delete', 'activate', 'deactivate').required(),
  bannerId: Joi.when('action', { is: Joi.valid('update', 'delete', 'activate', 'deactivate'), then: Joi.string().hex().length(24).required() }),
  title: Joi.when('action', { is: 'create', then: Joi.string().trim().min(2).max(200).required() }),
  image: Joi.object({ publicId: Joi.string(), secureUrl: Joi.string().uri() }),
  link: Joi.string().uri().allow(''),
  position: Joi.string().valid('home_top', 'home_middle', 'home_bottom', 'category', 'product'),
  isActive: Joi.boolean(),
  sortOrder: Joi.number().integer().min(0),
  startDate: Joi.date().iso(),
  endDate: Joi.date().iso().greater(Joi.ref('startDate')),
});

const manageStaff = Joi.object({
  action: Joi.string().valid('create', 'update', 'delete', 'activate', 'deactivate').required(),
  staffId: Joi.when('action', { is: Joi.valid('update', 'delete', 'activate', 'deactivate'), then: Joi.string().hex().length(24).required() }),
  userId: Joi.when('action', { is: 'create', then: Joi.string().hex().length(24).required() }),
  role: Joi.string().valid('admin', 'support', 'finance', 'operations'),
  permissions: Joi.array().items(Joi.string()),
  isActive: Joi.boolean(),
});

const approveProduct = Joi.object({});

const rejectProduct = Joi.object({
  reason: Joi.string().trim().min(5).max(500).required(),
});

const sendBulkNotification = Joi.object({
  title: Joi.string().trim().min(2).max(200).required(),
  body: Joi.string().trim().min(2).max(1000).required(),
  data: Joi.object(),
  userIds: Joi.array().items(Joi.string().hex().length(24)),
  roles: Joi.array().items(Joi.string().valid('customer', 'seller', 'admin', 'super_admin', 'support', 'finance', 'operations', 'delivery_man')),
});

module.exports = { blockUser, manageBanners, manageStaff, approveProduct, rejectProduct, sendBulkNotification };
