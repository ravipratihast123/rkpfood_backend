const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Commission Schema definition
 * Tracks platform commissions on seller sub-orders with settlement lifecycle.
 */
const commissionSchema = new Schema(
  {
    order: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      required: [true, 'Order reference is required'],
      index: true
    },
    subOrder: {
      type: Schema.Types.ObjectId,
      ref: 'SubOrder',
      required: [true, 'SubOrder reference is required']
    },
    seller: {
      type: Schema.Types.ObjectId,
      ref: 'Seller',
      required: [true, 'Seller reference is required'],
      index: true
    },
    orderAmount: {
      type: Number,
      required: [true, 'Order amount is required'],
      min: 0,
      comment: 'Sub-order amount in paise'
    },
    percentage: {
      type: Number,
      required: [true, 'Commission percentage is required'],
      min: [0, 'Commission percentage cannot be negative'],
      max: [100, 'Commission percentage cannot exceed 100']
    },
    amount: {
      type: Number,
      required: [true, 'Commission amount is required'],
      min: 0,
      comment: 'Commission amount in paise'
    },
    status: {
      type: String,
      enum: {
        values: ['pending', 'settled', 'cancelled'],
        message: '{VALUE} is not a valid commission status'
      },
      default: 'pending',
      index: true
    },
    settledAt: {
      type: Date,
      default: null
    },
    transactionId: {
      type: String,
      trim: true,
      default: null
    },
    note: {
      type: String,
      trim: true,
      maxlength: [500, 'Note cannot exceed 500 characters'],
      default: null
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
commissionSchema.index({ seller: 1, status: 1 });
commissionSchema.index({ seller: 1, createdAt: -1 });
commissionSchema.index({ subOrder: 1 }, { unique: true });
commissionSchema.index({ status: 1, createdAt: -1 });

/**
 * Mark commission as settled
 * @param {string} transactionId
 * @returns {Promise<Commission>}
 */
commissionSchema.methods.settle = function (transactionId) {
  this.status = 'settled';
  this.settledAt = new Date();
  if (transactionId) this.transactionId = transactionId;
  return this.save();
};

/**
 * Mark commission as cancelled
 * @param {string} note
 * @returns {Promise<Commission>}
 */
commissionSchema.methods.cancel = function (note) {
  this.status = 'cancelled';
  if (note) this.note = note;
  return this.save();
};

/**
 * Static method to get total pending commissions for a seller
 * @param {mongoose.Types.ObjectId} sellerId
 * @returns {Promise<number>}
 */
commissionSchema.statics.getPendingTotal = async function (sellerId) {
  const result = await this.aggregate([
    {
      $match: {
        seller: new mongoose.Types.ObjectId(sellerId),
        status: 'pending'
      }
    },
    {
      $group: {
        _id: null,
        total: { $sum: '$amount' }
      }
    }
  ]);
  return result.length > 0 ? result[0].total : 0;
};

const Commission = mongoose.model('Commission', commissionSchema);

module.exports = Commission;
