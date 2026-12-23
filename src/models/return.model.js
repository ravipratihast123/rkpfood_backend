const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Return Item Sub-Schema
 */
const returnItemSchema = new Schema(
  {
    product: {
      type: Schema.Types.ObjectId,
      ref: 'Product',
      required: true
    },
    name: {
      type: String,
      required: true
    },
    quantity: {
      type: Number,
      required: true,
      min: [1, 'Return quantity must be at least 1']
    },
    price: {
      type: Number,
      required: true,
      min: 0,
      comment: 'Unit price in paise'
    },
    reason: {
      type: String,
      trim: true,
      default: ''
    }
  },
  { _id: true }
);

/**
 * Return Schema definition
 * Manages product return requests with multi-step status tracking and refund linkage.
 */
const returnSchema = new Schema(
  {
    returnId: {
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
      required: [true, 'Seller reference is required'],
      index: true
    },
    items: {
      type: [returnItemSchema],
      validate: {
        validator: (items) => items.length > 0,
        message: 'At least one item is required for a return request'
      }
    },
    reason: {
      type: String,
      enum: {
        values: [
          'defective',
          'wrong_item',
          'not_as_described',
          'damaged_in_transit',
          'size_mismatch',
          'quality_issue',
          'changed_mind',
          'other'
        ],
        message: '{VALUE} is not a valid return reason'
      },
      required: [true, 'Return reason is required']
    },
    description: {
      type: String,
      trim: true,
      maxlength: [2000, 'Description cannot exceed 2000 characters'],
      default: ''
    },
    images: [
      {
        publicId: {
          type: String,
          required: true
        },
        secureUrl: {
          type: String,
          required: true
        }
      }
    ],
    status: {
      type: String,
      enum: {
        values: ['requested', 'approved', 'rejected', 'picked_up', 'received', 'refunded'],
        message: '{VALUE} is not a valid return status'
      },
      default: 'requested',
      index: true
    },
    statusHistory: [
      {
        status: { type: String, required: true },
        timestamp: { type: Date, default: Date.now },
        note: { type: String, default: null },
        updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null }
      }
    ],
    refundAmount: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Refund amount in paise'
    },
    refundStatus: {
      type: String,
      enum: {
        values: ['pending', 'processing', 'completed', 'failed', 'not_applicable'],
        message: '{VALUE} is not a valid refund status'
      },
      default: 'pending'
    },
    refundId: {
      type: Schema.Types.ObjectId,
      ref: 'Refund',
      default: null
    },
    adminNote: {
      type: String,
      trim: true,
      maxlength: [1000, 'Admin note cannot exceed 1000 characters'],
      default: null
    },
    pickupDate: {
      type: Date,
      default: null
    },
    receivedDate: {
      type: Date,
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
returnSchema.index({ user: 1, createdAt: -1 });
returnSchema.index({ seller: 1, status: 1 });
returnSchema.index({ createdAt: -1 });

/**
 * Pre-validate hook: generate returnId if not already present
 */
returnSchema.pre('validate', function (next) {
  if (!this.returnId) {
    const today = new Date();
    const yyyy = today.getUTCFullYear();
    const mm = String(today.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(today.getUTCDate()).padStart(2, '0');
    const randomHex = Math.random().toString(36).substring(2, 7).toUpperCase();
    this.returnId = `RET-${yyyy}${mm}${dd}-${randomHex}`;
  }

  if (!this.statusHistory || this.statusHistory.length === 0) {
    this.statusHistory = [
      {
        status: this.status || 'requested',
        timestamp: new Date(),
        note: 'Return request created'
      }
    ];
  }

  next();
});

/**
 * Update return status and log to history
 * @param {string} newStatus
 * @param {string} note
 * @param {mongoose.Types.ObjectId} updatedBy
 * @returns {Promise<Return>}
 */
returnSchema.methods.updateStatus = function (newStatus, note, updatedBy) {
  this.status = newStatus;
  this.statusHistory.push({
    status: newStatus,
    timestamp: new Date(),
    note: note || `Status updated to ${newStatus}`,
    updatedBy: updatedBy || null
  });

  if (newStatus === 'picked_up') {
    this.pickupDate = new Date();
  } else if (newStatus === 'received') {
    this.receivedDate = new Date();
  }

  return this.save();
};

const Return = mongoose.model('Return', returnSchema);

module.exports = Return;
