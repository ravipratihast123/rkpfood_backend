/**
 * @file Cart Validator Schemas
 * @description Joi validation schemas for cart operations
 */

const Joi = require('joi');
const { mongoId } = require('./common.validator');

/**
 * Schema for adding item to cart
 */
const addToCart = Joi.object({
  productId: mongoId.required()
    .messages({ 'any.required': 'Product ID is required' }),
  quantity: Joi.number().integer().min(1).default(1)
    .messages({ 'number.min': 'Quantity must be at least 1' }),
  variantId: Joi.string().trim().allow('', null)
});

/**
 * Schema for updating cart item quantity
 */
const updateCartItem = Joi.object({
  quantity: Joi.number().integer().min(1).required()
    .messages({
      'number.min': 'Quantity must be at least 1',
      'any.required': 'Quantity is required'
    })
});

/**
 * Schema for cart item ID in params
 */
const removeCartItem = Joi.object({
  itemId: mongoId.required()
    .messages({ 'any.required': 'Cart item ID is required' })
});

module.exports = {
  addToCart,
  updateCartItem,
  removeCartItem
};
