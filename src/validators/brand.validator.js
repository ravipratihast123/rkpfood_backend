/**
 * @file Brand Validator Schemas
 * @description Joi validation schemas for brand CRUD operations
 */

const Joi = require('joi');

/**
 * Schema for creating a brand
 */
const createBrand = Joi.object({
  name: Joi.string().trim().min(2).max(100).required()
    .messages({
      'string.min': 'Brand name must be at least 2 characters',
      'string.max': 'Brand name cannot exceed 100 characters',
      'any.required': 'Brand name is required'
    }),
  description: Joi.string().trim().max(1500).allow('', null),
  logo: Joi.object({
    publicId: Joi.string().trim().allow(null),
    secureUrl: Joi.string().trim().uri().allow(null)
  }),
  website: Joi.string().trim().uri().allow('', null),
  isActive: Joi.boolean().default(true)
});

/**
 * Schema for updating a brand
 */
const updateBrand = Joi.object({
  name: Joi.string().trim().min(2).max(100),
  description: Joi.string().trim().max(1500).allow('', null),
  logo: Joi.object({
    publicId: Joi.string().trim().allow(null),
    secureUrl: Joi.string().trim().uri().allow(null)
  }),
  website: Joi.string().trim().uri().allow('', null),
  isActive: Joi.boolean()
}).min(1).messages({
  'object.min': 'At least one field is required to update'
});

module.exports = {
  createBrand,
  updateBrand
};
