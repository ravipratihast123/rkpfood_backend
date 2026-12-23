/**
 * @file Common Validator Schemas
 * @description Reusable Joi validation schemas for MongoDB IDs, pagination, and date ranges
 */

const Joi = require('joi');

/**
 * Validates a MongoDB ObjectId string
 */
const mongoId = Joi.string()
  .regex(/^[0-9a-fA-F]{24}$/)
  .message('Invalid ID format');

/**
 * Validates MongoDB ObjectId in request params
 */
const mongoIdParam = Joi.object({
  id: mongoId.required()
});

/**
 * Validates pagination query parameters
 */
const pagination = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20)
});

/**
 * Validates date range query parameters
 */
const dateRange = Joi.object({
  startDate: Joi.date().iso(),
  endDate: Joi.date().iso().min(Joi.ref('startDate'))
}).with('endDate', 'startDate');

/**
 * Validates sort query parameter
 */
const sortParam = Joi.string().valid(
  'createdAt',
  '-createdAt',
  'price',
  '-price',
  'rating',
  '-rating',
  'name',
  '-name',
  'totalSold',
  '-totalSold'
);

module.exports = {
  mongoId,
  mongoIdParam,
  pagination,
  dateRange,
  sortParam
};
