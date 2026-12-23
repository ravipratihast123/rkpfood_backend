const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Payment Schema definition
 * Handles transaction tracking for Razorpay, Cash on Delivery (COD), and digital wallets.
 */
const paymentSchema = new Schema(
  {
    orderId: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      index: true,
      default: null
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true
    },
    amount: {
      type: Number,
      required: [true, 'Payment amount is required'],
      min: [0, 'Amount must be non-negative'],
      comment: 'Amount in paise'
    },
    currency: {
      type: String,
      default: 'INR',
      uppercase: true,
      trim: true
    },
    method: {
      type: String,
      enum: {
        values: ['cod', 'razorpay', 'wallet'],
        message: '{VALUE} is not a valid payment method'
      },
      required: [true, 'Payment method is required']
    },
    status: {
      type: String,
      enum: {
        values: ['created', 'pending', 'success', 'failed', 'refunded', 'partial_refund'],
        message: '{VALUE} is not a valid payment status'
      },
      default: 'created',
      index: true
    },
    razorpayOrderId: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
      index: true
    },
    razorpayPaymentId: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
      index: true
    },
    razorpaySignature: {
      type: String,
      default: null
    },
    refundId: {
      type: String,
      default: null
    },
    refundAmount: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Cumulative refund amount in paise'
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {}
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
paymentSchema.index({ user: 1, createdAt: -1 });
paymentSchema.index({ createdAt: -1 });

/**
 * Mark payment as successful
 * @param {string} paymentId
 * @param {string} signature
 * @param {object} meta
 * @returns {Promise<Payment>}
 */
paymentSchema.methods.markAsSuccess = function (paymentId, signature, meta) {
  this.status = 'success';
  if (paymentId) this.razorpayPaymentId = paymentId;
  if (signature) this.razorpaySignature = signature;
  if (meta) this.metadata = { ...this.metadata, ...meta };
  return this.save();
};

const Payment = mongoose.model('Payment', paymentSchema);

module.exports = Payment;
