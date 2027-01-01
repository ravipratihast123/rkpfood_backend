/**
 * @file Order Validator Schemas
 * @description Joi validation schemas for order creation and status updates
 */

const Joi = require('joi');
const { mongoId } = require('./common.validator');

/**
 * Schema for creating an order
 */
const createOrder = Joi.object({
  addressId: mongoId,
  shippingAddress: Joi.alternatives().try(mongoId, Joi.object().unknown(true)),
  billingAddressId: mongoId.allow(null),
  billingAddress: Joi.alternatives().try(mongoId, Joi.object().unknown(true)).allow(null),
  items: Joi.array().items(Joi.object({
    productId: mongoId,
    product: mongoId,
    quantity: Joi.number().integer().min(1).default(1),
    variant: Joi.object().unknown(true)
  })).allow(null),
  paymentMethod: Joi.string().valid('cod', 'razorpay', 'wallet').default('cod'),
  couponCode: Joi.string().trim().uppercase().allow('', null),
  reservationId: Joi.string().trim().allow('', null),
  usePromoWallet: Joi.boolean().default(true),
  idempotencyKey: Joi.string().trim().allow('', null),
  useWalletAmountPaise: Joi.number().integer().min(0).default(0),
  notes: Joi.string().trim().max(500).allow('', null),
  razorpayOrderId: Joi.string().trim().allow('', null),
  razorpayPaymentId: Joi.string().trim().allow('', null),
  razorpaySignature: Joi.string().trim().allow('', null)
});

/**
 * Schema for updating order status
 */
const updateOrderStatus = Joi.object({
  status: Joi.string().valid(
    'confirmed',
    'processing',
    'packed',
    'shipped',
    'out_for_delivery',
    'delivered',
    'cancelled',
    'return_requested',
    'returned',
    'refunded'
  ).required()
    .messages({
      'any.only': 'Invalid order status',
      'any.required': 'Status is required'
    }),
  note: Joi.string().trim().max(500).allow('', null),
  trackingNumber: Joi.string().trim().allow('', null),
  trackingUrl: Joi.string().trim().uri().allow('', null),
  shippingProvider: Joi.string().trim().allow('', null)
});

/**
 * Schema for cancelling an order
 */
const cancelOrder = Joi.object({
  reason: Joi.string().trim().max(500).required()
    .messages({ 'any.required': 'Cancellation reason is required' })
});

/**
 * Schema for verifying Razorpay payment
 */
const verifyPayment = Joi.object({
  orderId: mongoId,
  razorpayOrderId: Joi.string().trim().required()
    .messages({ 'any.required': 'Razorpay order ID is required' }),
  razorpayPaymentId: Joi.string().trim().required()
    .messages({ 'any.required': 'Razorpay payment ID is required' }),
  razorpaySignature: Joi.string().trim().required()
    .messages({ 'any.required': 'Razorpay signature is required' })
});

module.exports = {
  createOrder,
  updateOrderStatus,
  cancelOrder,
  verifyPayment
};
