/**
 * @file Category Validator Schemas
 * @description Joi validation schemas for category and subcategory CRUD operations
 */

const Joi = require('joi');
const { mongoId } = require('./common.validator');

/**
 * Schema for creating a category
 */
const createCategory = Joi.object({
  name: Joi.string().trim().min(2).max(100).required()
    .messages({
      'string.min': 'Category name must be at least 2 characters',
      'string.max': 'Category name cannot exceed 100 characters',
      'any.required': 'Category name is required'
    }),
  description: Joi.string().trim().max(1000).allow('', null),
  image: Joi.object({
    publicId: Joi.string().trim().allow(null),
    secureUrl: Joi.string().trim().uri().allow(null)
  }),
  icon: Joi.string().trim().allow('', null),
  isFeatured: Joi.boolean(),
  seoTitle: Joi.string().trim().max(200).allow('', null),
  seoDescription: Joi.string().trim().max(500).allow('', null),
  parent: mongoId.allow(null),
  isActive: Joi.boolean().default(true),
  sortOrder: Joi.number().integer().min(0).default(0)
});

/**
 * Schema for updating a category
 */
const updateCategory = Joi.object({
  name: Joi.string().trim().min(2).max(100),
  description: Joi.string().trim().max(1000).allow('', null),
  image: Joi.object({
    publicId: Joi.string().trim().allow(null),
    secureUrl: Joi.string().trim().uri().allow(null)
  }),
  icon: Joi.string().trim().allow('', null),
  isFeatured: Joi.boolean(),
  seoTitle: Joi.string().trim().max(200).allow('', null),
  seoDescription: Joi.string().trim().max(500).allow('', null),
  parent: mongoId.allow(null),
  isActive: Joi.boolean(),
  sortOrder: Joi.number().integer().min(0)
}).min(1).messages({
  'object.min': 'At least one field is required to update'
});

/**
 * Schema for creating a subcategory
 */
const createSubcategory = Joi.object({
  name: Joi.string().trim().min(2).max(100).required()
    .messages({
      'string.min': 'Subcategory name must be at least 2 characters',
      'string.max': 'Subcategory name cannot exceed 100 characters',
      'any.required': 'Subcategory name is required'
    }),
  description: Joi.string().trim().max(1000).allow('', null),
  image: Joi.object({
    publicId: Joi.string().trim().allow(null),
    secureUrl: Joi.string().trim().uri().allow(null)
  }),
  category: mongoId.required()
    .messages({ 'any.required': 'Parent category is required' }),
  isActive: Joi.boolean().default(true),
  sortOrder: Joi.number().integer().min(0).default(0)
});

/**
 * Schema for updating a subcategory
 */
const updateSubcategory = Joi.object({
  name: Joi.string().trim().min(2).max(100),
  description: Joi.string().trim().max(1000).allow('', null),
  image: Joi.object({
    publicId: Joi.string().trim().allow(null),
    secureUrl: Joi.string().trim().uri().allow(null)
  }),
  category: mongoId,
  isActive: Joi.boolean(),
  sortOrder: Joi.number().integer().min(0)
}).min(1).messages({
  'object.min': 'At least one field is required to update'
});

module.exports = {
  createCategory,
  updateCategory,
  createSubcategory,
  updateSubcategory
};
