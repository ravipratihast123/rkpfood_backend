const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Refund Schema definition
 * Tracks refund lifecycle from initiation through Razorpay processing to completion.
 */
const refundSchema = new Schema(
  {
    refundId: {
      type: String,
      unique: true
    },
    order: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      required: [true, 'Order reference is required'],
      index: true
    },
    subOrder: {
      type: Schema.Types.ObjectId,
      ref: 'SubOrder',
      default: null,
      index: true
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true
    },
    seller: {
      type: Schema.Types.ObjectId,
      ref: 'Seller',
      default: null,
      index: true
    },
    payment: {
      type: Schema.Types.ObjectId,
      ref: 'Payment',
      required: [true, 'Payment reference is required']
    },
    amount: {
      type: Number,
      required: [true, 'Refund amount is required'],
      min: [1, 'Refund amount must be at least 1 paisa'],
      comment: 'Refund amount in paise'
    },
    reason: {
      type: String,
      trim: true,
      maxlength: [1000, 'Reason cannot exceed 1000 characters'],
      required: [true, 'Refund reason is required']
    },
    status: {
      type: String,
      enum: {
        values: ['pending', 'processing', 'completed', 'failed'],
        message: '{VALUE} is not a valid refund status'
      },
      default: 'pending',
      index: true
    },
    razorpayRefundId: {
      type: String,
      trim: true
    },
    razorpayPaymentId: {
      type: String,
      trim: true,
      default: null
    },
    processedAt: {
      type: Date,
      default: null
    },
    processedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    failureReason: {
      type: String,
      trim: true,
      default: null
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
refundSchema.index({ user: 1, createdAt: -1 });
refundSchema.index({ seller: 1, status: 1 });
refundSchema.index({ createdAt: -1 });

/**
 * Pre-validate hook: generate refundId if not present
 */
refundSchema.pre('validate', function (next) {
  if (!this.refundId) {
    const today = new Date();
    const yyyy = today.getUTCFullYear();
    const mm = String(today.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(today.getUTCDate()).padStart(2, '0');
    const randomHex = Math.random().toString(36).substring(2, 7).toUpperCase();
    this.refundId = `REF-${yyyy}${mm}${dd}-${randomHex}`;
  }
  next();
});

/**
 * Mark refund as completed
 * @param {string} razorpayRefundId
 * @param {mongoose.Types.ObjectId} processedBy
 * @returns {Promise<Refund>}
 */
refundSchema.methods.markCompleted = function (razorpayRefundId, processedBy) {
  this.status = 'completed';
  this.razorpayRefundId = razorpayRefundId;
  this.processedAt = new Date();
  if (processedBy) this.processedBy = processedBy;
  return this.save();
};

/**
 * Mark refund as failed
 * @param {string} failureReason
 * @returns {Promise<Refund>}
 */
refundSchema.methods.markFailed = function (failureReason) {
  this.status = 'failed';
  this.failureReason = failureReason;
  this.processedAt = new Date();
  return this.save();
};

refundSchema.pre('validate', function (next) {
  if (this.razorpayRefundId === null || this.razorpayRefundId === '') {
    this.razorpayRefundId = undefined;
  }
  next();
});

refundSchema.index(
  { razorpayRefundId: 1 },
  { unique: true, partialFilterExpression: { razorpayRefundId: { $type: 'string' } } }
);

const Refund = mongoose.model('Refund', refundSchema);

module.exports = Refund;
