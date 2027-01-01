const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Embedded Order Address Schema
 */
const orderAddressSchema = new Schema(
  {
    name: { type: String, required: true },
    phone: { type: String, required: true },
    street: { type: String, required: true },
    landmark: { type: String, default: null },
    city: { type: String, required: true },
    state: { type: String, required: true },
    pincode: { type: String, required: true },
    country: { type: String, default: 'India' }
  },
  { _id: false }
);

/**
 * Embedded Order Item Schema
 */
const orderItemSchema = new Schema(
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
      comment: 'Discount per item in paise'
    },
    tax: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Tax per item in paise'
    },
    total: {
      type: Number,
      required: true,
      min: 0,
      comment: 'Line item total in paise'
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
 * Master Order Schema definition
 * Handles the comprehensive multi-seller customer checkout order.
 */
const orderSchema = new Schema(
  {
    orderId: {
      type: String,
      required: true,
      unique: true
    },
    idempotencyKey: {
      type: String,
      default: null
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true
    },
    items: [orderItemSchema],
    shippingAddress: {
      type: orderAddressSchema,
      required: [true, 'Shipping address is required']
    },
    billingAddress: {
      type: orderAddressSchema,
      required: [true, 'Billing address is required']
    },
    sellers: [
      {
        type: Schema.Types.ObjectId,
        ref: 'Seller'
      }
    ],
    subOrders: [
      {
        type: Schema.Types.ObjectId,
        ref: 'SubOrder'
      }
    ],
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
    couponDiscount: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Coupon discount in paise'
    },
    coupon: {
      type: Schema.Types.ObjectId,
      ref: 'Coupon',
      default: null
    },
    couponSnapshot: {
      code: { type: String, default: null },
      title: { type: String, default: null },
      type: { type: String, default: null },
      value: { type: Number, default: 0 },
      discountAmount: { type: Number, default: 0 },
      eligibleSubtotal: { type: Number, default: 0 },
      reservationId: { type: String, default: null }
    },
    walletUsedPaise: {
      type: Number,
      default: 0,
      min: 0
    },
    mainWalletUsedPaise: {
      type: Number,
      default: 0,
      min: 0
    },
    promoWalletUsedPaise: {
      type: Number,
      default: 0,
      min: 0
    },
    policySnapshot: {
      returnWindowDays: { type: Number, default: 7 },
      resolvedFrom: { type: String, default: 'platform' },
      capturedAt: { type: Date, default: Date.now }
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
      comment: 'Final payable order total in paise'
    },
    paymentMethod: {
      type: String,
      enum: {
        values: ['cod', 'razorpay', 'wallet'],
        message: '{VALUE} is not a supported payment method'
      },
      required: [true, 'Payment method is required']
    },
    paymentStatus: {
      type: String,
      enum: {
        values: ['pending', 'paid', 'failed', 'refunded', 'partial_refund'],
        message: '{VALUE} is not a valid payment status'
      },
      default: 'pending',
      index: true
    },
    paymentId: {
      type: Schema.Types.ObjectId,
      ref: 'Payment',
      default: null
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
        message: '{VALUE} is not a valid order status'
      },
      default: 'pending',
      index: true
    },
    statusHistory: [statusHistorySchema],
    expectedDelivery: {
      type: Date,
      default: null
    },
    deliveredAt: {
      type: Date,
      default: null
    },
    cancelledAt: {
      type: Date,
      default: null
    },
    cancelReason: {
      type: String,
      default: null
    },
    notes: {
      type: String,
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
orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ createdAt: -1 });
orderSchema.index({ sellers: 1 });
// Only orders that actually carry an idempotency key participate in the unique
// constraint. A sparse index still indexes explicit null values, which would
// block a customer's second normal order.
orderSchema.index(
  { user: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

/**
 * Pre-validate hook: allocate a unique orderId atomically if not already present.
 * Uses a per-day Counter document with findOneAndUpdate (upsert) so concurrent
 * inserts can never reuse the same business order ID.
 */
orderSchema.pre('validate', async function () {
  if (!this.orderId) {
    const now = new Date();
    const yyyy = now.getUTCFullYear();
    const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(now.getUTCDate()).padStart(2, '0');
    const counterId = `order:${yyyy}${mm}${dd}`;
    const Counter = mongoose.model('Counter');
    const doc = await Counter.findOneAndUpdate(
      { _id: counterId },
      { $inc: { seq: 1 } },
      { new: true, upsert: true }
    );
    this.orderId = `ORD-${yyyy}${mm}${dd}-${String(doc.seq).padStart(6, '0')}`;
  }

  // Ensure unique seller list is maintained from items
  if (this.items && this.items.length > 0) {
    const sellerIds = [...new Set(this.items.map((item) => item.seller.toString()))];
    this.sellers = sellerIds.map((id) => new mongoose.Types.ObjectId(id));
  }

  // Initialize status history if empty
  if (!this.statusHistory || this.statusHistory.length === 0) {
    this.statusHistory = [
      {
        status: this.status || 'pending',
        timestamp: new Date(),
        note: 'Order created'
      }
    ];
  }
});

/**
 * Update order status and log to history
 * @param {string} newStatus
 * @param {string} note
 * @param {mongoose.Types.ObjectId} updatedBy
 * @returns {Promise<Order>}
 */
orderSchema.methods.updateStatus = function (newStatus, note, updatedBy) {
  this.status = newStatus;
  this.statusHistory.push({
    status: newStatus,
    timestamp: new Date(),
    note: note || `Status updated to ${newStatus}`,
    updatedBy: updatedBy || null
  });

  if (newStatus === 'delivered') {
    this.deliveredAt = new Date();
  } else if (newStatus === 'cancelled') {
    this.cancelledAt = new Date();
    if (note) this.cancelReason = note;
  }

  return this.save();
};

const Order = mongoose.model('Order', orderSchema);

module.exports = Order;
