const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Transaction Schema definition
 * Unified ledger of all financial movements across orders, commissions, subscriptions, and refunds.
 */
const transactionSchema = new Schema(
  {
    transactionId: {
      type: String,
      unique: true
    },
    type: {
      type: String,
      enum: {
        values: ['order_payment', 'commission', 'subscription', 'refund', 'payout'],
        message: '{VALUE} is not a valid transaction type'
      },
      required: [true, 'Transaction type is required'],
      index: true
    },
    entity: {
      type: String,
      required: [true, 'Entity type is required'],
      trim: true
    },
    entityId: {
      type: Schema.Types.ObjectId,
      required: [true, 'Entity ID is required'],
      index: true
    },
    amount: {
      type: Number,
      required: [true, 'Amount is required'],
      min: 0,
      comment: 'Amount in paise'
    },
    currency: {
      type: String,
      default: 'INR',
      uppercase: true,
      trim: true
    },
    status: {
      type: String,
      enum: {
        values: ['pending', 'success', 'failed', 'reversed'],
        message: '{VALUE} is not a valid transaction status'
      },
      default: 'pending',
      index: true
    },
    direction: {
      type: String,
      enum: {
        values: ['credit', 'debit'],
        message: '{VALUE} is not a valid direction'
      },
      required: [true, 'Transaction direction is required']
    },
    razorpayPaymentId: {
      type: String,
      trim: true,
      sparse: true,
      default: null
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true
    },
    seller: {
      type: Schema.Types.ObjectId,
      ref: 'Seller',
      default: null,
      index: true
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {}
    },
    description: {
      type: String,
      trim: true,
      maxlength: [500, 'Description cannot exceed 500 characters'],
      default: ''
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
transactionSchema.index({ type: 1, status: 1 });
transactionSchema.index({ user: 1, createdAt: -1 });
transactionSchema.index({ seller: 1, createdAt: -1 });
transactionSchema.index({ entity: 1, entityId: 1 });
transactionSchema.index({ createdAt: -1 });

/**
 * Pre-validate hook: generate transactionId if not present
 */
transactionSchema.pre('validate', function (next) {
  if (!this.transactionId) {
    const today = new Date();
    const yyyy = today.getUTCFullYear();
    const mm = String(today.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(today.getUTCDate()).padStart(2, '0');
    const randomHex = Math.random().toString(36).substring(2, 8).toUpperCase();
    this.transactionId = `TXN-${yyyy}${mm}${dd}-${randomHex}`;
  }
  next();
});

/**
 * Static method to get transaction summary for a seller within a date range
 * @param {mongoose.Types.ObjectId} sellerId
 * @param {Date} startDate
 * @param {Date} endDate
 * @returns {Promise<Array>}
 */
transactionSchema.statics.getSellerSummary = async function (sellerId, startDate, endDate) {
  const match = {
    seller: new mongoose.Types.ObjectId(sellerId),
    status: 'success'
  };

  if (startDate || endDate) {
    match.createdAt = {};
    if (startDate) match.createdAt.$gte = startDate;
    if (endDate) match.createdAt.$lte = endDate;
  }

  return this.aggregate([
    { $match: match },
    {
      $group: {
        _id: '$type',
        totalAmount: { $sum: '$amount' },
        count: { $sum: 1 }
      }
    },
    { $sort: { _id: 1 } }
  ]);
};

const Transaction = mongoose.model('Transaction', transactionSchema);

module.exports = Transaction;
