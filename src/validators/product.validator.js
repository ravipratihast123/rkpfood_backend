/**
 * @file Product Validator Schemas
 * @description Joi validation schemas for product CRUD and search operations
 */

const Joi = require('joi');
const { mongoId } = require('./common.validator');

/**
 * Image sub-schema
 */
const imageSchema = Joi.alternatives().try(
  Joi.object({
    publicId: Joi.string().trim().allow('', null).default(''),
    secureUrl: Joi.string().trim().uri().allow('', null),
    url: Joi.string().trim().uri().allow('', null),
    isPrimary: Joi.boolean().default(false),
    isMain: Joi.boolean().default(false),
    sortOrder: Joi.number().integer().min(0).default(0)
  }),
  Joi.string().trim().uri()
);

/**
 * Variant option sub-schema
 */
const variantOptionSchema = Joi.object({
  name: Joi.string().trim().required(),
  sku: Joi.string().trim().allow('', null),
  price: Joi.number().integer().min(0).required(),
  stock: Joi.number().integer().min(0).default(0),
  images: Joi.array().items(Joi.object({
    publicId: Joi.string().trim(),
    secureUrl: Joi.string().trim().uri()
  })).default([])
});

/**
 * Variant sub-schema
 */
const variantSchema = Joi.object({
  name: Joi.string().trim().required(),
  options: Joi.array().items(variantOptionSchema).min(1).required()
});

/**
 * Attribute sub-schema
 */
const attributeSchema = Joi.object({
  key: Joi.string().trim(),
  name: Joi.string().trim(),
  value: Joi.any(),
  values: Joi.array().items(Joi.any())
}).or('key', 'name');

/**
 * Schema for creating a product
 */
const createProduct = Joi.object({
  name: Joi.string().trim().min(2).max(200),
  title: Joi.string().trim().min(2).max(200),
  description: Joi.string().trim().required()
    .messages({ 'any.required': 'Product description is required' }),
  shortDescription: Joi.string().trim().max(500).allow('', null),
  category: mongoId.required()
    .messages({ 'any.required': 'Product category is required' }),
  subcategory: mongoId.allow(null),
  brand: mongoId.allow(null),
  images: Joi.array().items(imageSchema).min(1).required()
    .messages({
      'array.min': 'At least one product image is required',
      'any.required': 'Product images are required'
    }),
  videos: Joi.array().items(Joi.object({
    publicId: Joi.string().trim().required(),
    secureUrl: Joi.string().trim().uri().required()
  })).default([]),
  sku: Joi.string().trim().uppercase().allow('', null),
  price: Joi.number().integer().min(0).required()
    .messages({
      'number.min': 'Price must be non-negative (in paise)',
      'any.required': 'Selling price is required'
    }),
  compareAtPrice: Joi.number().integer().min(0).allow(null),
  costPrice: Joi.number().integer().min(0).allow(null),
  discount: Joi.object({
    type: Joi.string().valid('percentage', 'fixed').default('percentage'),
    value: Joi.number().min(0).default(0)
  }),
  tax: Joi.object({
    type: Joi.string().valid('percentage', 'fixed').default('percentage'),
    value: Joi.number().min(0).default(0),
    hsnCode: Joi.string().trim().allow('', null)
  }),
  stock: Joi.number().integer().min(0),
  stockQuantity: Joi.number().integer().min(0),
  lowStockThreshold: Joi.number().integer().min(0).default(5),
  weight: Joi.number().min(0).allow(null),
  dimensions: Joi.object({
    length: Joi.number().min(0).default(0),
    width: Joi.number().min(0).default(0),
    height: Joi.number().min(0).default(0),
    unit: Joi.string().trim().default('cm')
  }),
  variants: Joi.array().items(variantSchema).default([]),
  attributes: Joi.array().items(attributeSchema).default([]),
  status: Joi.string().valid('draft', 'active', 'inactive').default('draft'),
  tags: Joi.array().items(Joi.string().trim()).default([]),
  seoTitle: Joi.string().trim().allow('', null),
  seoDescription: Joi.string().trim().allow('', null),
  isFeatured: Joi.boolean().default(false)
}).or('name', 'title').or('stock', 'stockQuantity');

/**
 * Schema for updating a product
 */
const updateProduct = Joi.object({
  name: Joi.string().trim().min(2).max(200),
  description: Joi.string().trim(),
  shortDescription: Joi.string().trim().max(500).allow('', null),
  category: mongoId,
  subcategory: mongoId.allow(null),
  brand: mongoId.allow(null),
  images: Joi.array().items(imageSchema).min(1),
  videos: Joi.array().items(Joi.object({
    publicId: Joi.string().trim().required(),
    secureUrl: Joi.string().trim().uri().required()
  })),
  sku: Joi.string().trim().uppercase().allow('', null),
  price: Joi.number().integer().min(0),
  compareAtPrice: Joi.number().integer().min(0).allow(null),
  costPrice: Joi.number().integer().min(0).allow(null),
  discount: Joi.object({
    type: Joi.string().valid('percentage', 'fixed'),
    value: Joi.number().min(0)
  }),
  tax: Joi.object({
    type: Joi.string().valid('percentage', 'fixed'),
    value: Joi.number().min(0),
    hsnCode: Joi.string().trim().allow('', null)
  }),
  stock: Joi.number().integer().min(0),
  lowStockThreshold: Joi.number().integer().min(0),
  weight: Joi.number().min(0).allow(null),
  dimensions: Joi.object({
    length: Joi.number().min(0),
    width: Joi.number().min(0),
    height: Joi.number().min(0),
    unit: Joi.string().trim()
  }),
  variants: Joi.array().items(variantSchema),
  attributes: Joi.array().items(attributeSchema),
  status: Joi.string().valid('draft', 'active', 'inactive', 'discontinued'),
  tags: Joi.array().items(Joi.string().trim()),
  seoTitle: Joi.string().trim().allow('', null),
  seoDescription: Joi.string().trim().allow('', null),
  isFeatured: Joi.boolean()
}).min(1).messages({
  'object.min': 'At least one field is required to update'
});

/**
 * Schema for searching products
 */
const searchProducts = Joi.object({
  query: Joi.string().trim().allow(''),
  category: mongoId,
  subcategory: mongoId,
  brand: mongoId,
  seller: mongoId,
  minPrice: Joi.number().integer().min(0),
  maxPrice: Joi.number().integer().min(0),
  rating: Joi.number().min(0).max(5),
  status: Joi.string().valid('draft', 'active', 'inactive', 'out_of_stock', 'discontinued'),
  approvalStatus: Joi.string().valid('pending', 'approved', 'rejected'),
  isFeatured: Joi.boolean(),
  sort: Joi.string().valid(
    'createdAt', '-createdAt', 'price', '-price',
    'rating', '-rating', 'name', '-name',
    'totalSold', '-totalSold', 'views', '-views'
  ).default('-createdAt'),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20)
});

/**
 * Schema for approving/rejecting a product
 */
const approveProduct = Joi.object({
  approvalStatus: Joi.string().valid('approved', 'rejected').required()
    .messages({ 'any.required': 'Approval status is required' }),
  approvalNote: Joi.string().trim().max(1000).allow('', null)
});

module.exports = {
  createProduct,
  updateProduct,
  searchProducts,
  approveProduct
};
