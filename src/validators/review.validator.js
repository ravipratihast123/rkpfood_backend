/**
 * @file Review Validator Schemas
 * @description Joi validation schemas for review creation and seller replies
 */

const Joi = require('joi');
const { mongoId } = require('./common.validator');

/**
 * Schema for creating a review
 */
const createReview = Joi.object({
  productId: mongoId.optional(),
  product: mongoId.optional(),
  orderId: mongoId.allow('', null).optional(),
  rating: Joi.number().min(1).max(5).required()
    .messages({
      'number.min': 'Rating must be at least 1',
      'number.max': 'Rating cannot exceed 5',
      'any.required': 'Rating is required'
    }),
  title: Joi.string().trim().max(200).allow('', null),
  comment: Joi.string().trim().max(2000).allow('', null),
  images: Joi.any().optional()
}).or('productId', 'product');

/**
 * Schema for seller reply to a review
 */
const sellerReply = Joi.object({
  reply: Joi.string().trim().min(1).max(1000).required()
    .messages({
      'string.min': 'Reply cannot be empty',
      'string.max': 'Reply cannot exceed 1000 characters',
      'any.required': 'Reply is required'
    })
});

/**
 * Schema for moderating a review
 */
const moderateReview = Joi.object({
  isApproved: Joi.boolean().required()
    .messages({ 'any.required': 'Approval decision is required' }),
  note: Joi.string().trim().max(500).allow('', null)
});

module.exports = {
  createReview,
  sellerReply,
  moderateReview
};
