const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Embedded SubOrder Item Schema
 */
const subOrderItemSchema = new Schema(
  {
    product: {
      type: Schema.Types.ObjectId,
      ref: 'Product',
      required: true
    },
    seller: {
      type: Schema.Types.ObjectId,
      ref: 'Seller',
      required: true
    },
    name: { type: String, required: true },
    image: { type: String, default: null },
    sku: { type: String, default: null },
    variant: {
      name: { type: String, default: null },
      option: { type: String, default: null }
    },
    quantity: {
      type: Number,
      required: true,
      min: [1, 'Quantity must be at least 1']
    },
    price: {
      type: Number,
      required: true,
      min: 0,
      comment: 'Unit price in paise'
    },
    discount: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Discount in paise'
    },
    tax: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Tax in paise'
    },
    total: {
      type: Number,
      required: true,
      min: 0,
      comment: 'Total line amount in paise'
    }
  },
  { _id: true }
);

/**
 * Embedded Status History Schema
 */
const statusHistorySchema = new Schema(
  {
    status: {
      type: String,
      required: true
    },
    timestamp: {
      type: Date,
      default: Date.now
    },
    note: {
      type: String,
      default: null
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null
    }
  },
  { _id: false }
);

/**
 * SubOrder Schema definition
 * Represents vendor-specific slice of a multi-vendor customer order.
 */
const subOrderSchema = new Schema(
  {
    subOrderId: {
      type: String,
      required: true,
      unique: true
    },
    parentOrder: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      required: [true, 'Parent order reference is required'],
      index: true
    },
    seller: {
      type: Schema.Types.ObjectId,
      ref: 'Seller',
      required: [true, 'Seller reference is required'],
      index: true
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Customer reference is required'],
      index: true
    },
    items: [subOrderItemSchema],
    subtotal: {
      type: Number,
      required: true,
      min: 0,
      comment: 'Subtotal in paise'
    },
    discount: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Discount in paise'
    },
    tax: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Tax in paise'
    },
    shippingCost: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Shipping cost in paise'
    },
    total: {
      type: Number,
      required: true,
      min: 0,
      comment: 'Total in paise'
    },
    commission: {
      type: {
        type: String,
        enum: ['percentage', 'fixed'],
        default: 'percentage'
      },
      rate: {
        type: Number,
        default: 0
      },
      amount: {
        type: Number,
        default: 0,
        min: 0,
        comment: 'Commission amount in paise'
      }
    },
    sellerPayout: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Payout after commission deduction in paise'
    },
    status: {
      type: String,
      enum: {
        values: [
          'pending',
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
        ],
        message: '{VALUE} is not a valid sub-order status'
      },
      default: 'pending',
      index: true
    },
    statusHistory: [statusHistorySchema],
    paymentStatus: {
      type: String,
      enum: ['pending', 'paid', 'failed', 'refunded', 'partial_refund'],
      default: 'pending',
      index: true
    },
    trackingNumber: {
      type: String,
      default: null,
      trim: true
    },
    trackingUrl: {
      type: String,
      default: null,
      trim: true
    },
    shippingProvider: {
      type: String,
      default: null,
      trim: true
    },
    deliveryMan: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DeliveryMan',
      default: null,
      index: true
    },
    deliveryStatus: {
      type: String,
      enum: ['unassigned', 'assigned', 'accepted', 'picked_up', 'out_for_delivery', 'arrived', 'verification', 'delivered', 'failed'],
      default: 'unassigned',
      index: true
    },
    deliveryOtpHash: { type: String, default: null },
    deliveryOtpCipher: { type: String, default: null },
    deliveryOtpExpires: { type: Date, default: null },
    deliveryOtpAttempts: { type: Number, default: 0 },
    deliveryAssignedAt: { type: Date, default: null },
    deliveryAcceptedAt: { type: Date, default: null },
    pickedUpAt: { type: Date, default: null },
    outForDeliveryAt: { type: Date, default: null },
    arrivedAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    deliveryHistory: [
      {
        status: { type: String, required: true },
        timestamp: { type: Date, default: Date.now },
        note: { type: String, default: null },
        updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null }
      }
    ],
    deliveryFailureReason: { type: String, default: null },
    codQrId: { type: String, default: null },
    codQrImageUrl: { type: String, default: null },
    codPaymentLinkUrl: { type: String, default: null },
    codPaymentProvider: { type: String, default: null },
    codQrExpiresAt: { type: Date, default: null },
    codPaymentStatus: { type: String, enum: ['not_applicable', 'pending', 'paid', 'failed', 'expired'], default: 'not_applicable' },
    codPaymentId: { type: String, default: null },
    codPaidAt: { type: Date, default: null }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
subOrderSchema.index({ seller: 1, status: 1 });
subOrderSchema.index({ user: 1, createdAt: -1 });
subOrderSchema.index({ createdAt: -1 });

/**
 * Pre-validate hook to generate subOrderId if absent
 */
subOrderSchema.pre('validate', function (next) {
  if (!this.subOrderId) {
    const today = new Date();
    const yyyy = today.getUTCFullYear();
    const mm = String(today.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(today.getUTCDate()).padStart(2, '0');
    const randomHex = Math.random().toString(36).substring(2, 7).toUpperCase();
    this.subOrderId = `SUB-${yyyy}${mm}${dd}-${randomHex}`;
  }

  // Calculate seller payout: total - commission amount
  if (this.total !== undefined && this.commission && this.commission.amount !== undefined) {
    this.sellerPayout = Math.max(0, this.total - this.commission.amount);
  }

  // Initialize status history
  if (!this.statusHistory || this.statusHistory.length === 0) {
    this.statusHistory = [
      {
        status: this.status || 'pending',
        timestamp: new Date(),
        note: 'Sub-order created'
      }
    ];
  }

  next();
});

/**
 * Helper to transition sub-order status
 * @param {string} newStatus
 * @param {string} note
 * @param {mongoose.Types.ObjectId} updatedBy
 * @returns {Promise<SubOrder>}
 */
subOrderSchema.methods.updateStatus = function (newStatus, note, updatedBy) {
  this.status = newStatus;
  this.statusHistory.push({
    status: newStatus,
    timestamp: new Date(),
    note: note || `Sub-order transitioned to ${newStatus}`,
    updatedBy: updatedBy || null
  });
  return this.save();
};

const SubOrder = mongoose.model('SubOrder', subOrderSchema);

module.exports = SubOrder;
