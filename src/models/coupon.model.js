const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Coupon Schema definition
 * Manages promotional discount codes with flexible conditions, applicability scoping,
 * and per-user usage tracking for multi-vendor marketplace.
 */
const couponSchema = new Schema(
  {
    code: {
      type: String,
      required: [true, 'Coupon code is required'],
      unique: true,
      uppercase: true,
      trim: true,
      minlength: [3, 'Coupon code must be at least 3 characters'],
      maxlength: [30, 'Coupon code cannot exceed 30 characters'],
      match: [/^[A-Z0-9_-]+$/, 'Coupon code may only contain uppercase letters, digits, hyphens, and underscores']
    },
    title: {
      type: String,
      trim: true,
      maxlength: [140, 'Title cannot exceed 140 characters'],
      default: ''
    },
    description: {
      type: String,
      trim: true,
      maxlength: [500, 'Description cannot exceed 500 characters'],
      default: ''
    },
    type: {
      type: String,
      enum: {
        values: ['percentage', 'fixed'],
        message: '{VALUE} is not a valid coupon type'
      },
      required: [true, 'Coupon type is required']
    },
    value: {
      type: Number,
      required: [true, 'Coupon value is required'],
      min: [0, 'Coupon value cannot be negative']
    },
    conditions: {
      minOrderAmount: {
        type: Number,
        default: 0,
        min: [0, 'Minimum order amount cannot be negative'],
        comment: 'Minimum order amount in paise'
      },
      maxOrderAmount: {
        type: Number,
        default: null,
        min: [0, 'Maximum order amount cannot be negative'],
        comment: 'Maximum eligible order amount in paise (null for no limit)'
      },
      maxDiscount: {
        type: Number,
        default: null,
        min: [0, 'Maximum discount cannot be negative'],
        comment: 'Maximum discount cap in paise (null for no cap)'
      },
      startDate: {
        type: Date,
        default: null
      },
      expiryDate: {
        type: Date,
        default: null
      },
      usageLimit: {
        type: Number,
        default: null,
        min: [1, 'Usage limit must be at least 1']
      },
      perUserLimit: {
        type: Number,
        default: 1,
        min: [1, 'Per-user limit must be at least 1']
      },
      firstOrderOnly: {
        type: Boolean,
        default: false
      },
      customerSegment: {
        type: String,
        enum: ['all', 'new', 'existing', 'selected'],
        default: 'all'
      },
      eligiblePaymentMethods: {
        type: [String],
        enum: ['cod', 'razorpay', 'wallet'],
        default: []
      }
    },
    applicability: {
      seller: {
        type: Schema.Types.ObjectId,
        ref: 'Seller',
        default: null
      },
      products: [
        {
          type: Schema.Types.ObjectId,
          ref: 'Product'
        }
      ],
      categories: [
        {
          type: Schema.Types.ObjectId,
          ref: 'Category'
        }
      ],
      users: [
        {
          type: Schema.Types.ObjectId,
          ref: 'User'
        }
      ]
    },
    stackable: {
      type: Boolean,
      default: false
    },
    priority: {
      type: Number,
      default: 0
    },
    totalDiscountGranted: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Cumulative discount in paise across confirmed orders'
    },
    isArchived: {
      type: Boolean,
      default: false,
      index: true
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true
    },
    usedCount: {
      type: Number,
      default: 0,
      min: 0
    },
    usedBy: [
      {
        user: {
          type: Schema.Types.ObjectId,
          ref: 'User',
          required: true
        },
        count: {
          type: Number,
          default: 1,
          min: 1
        },
        lastUsedAt: {
          type: Date,
          default: Date.now
        }
      }
    ],
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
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
couponSchema.index({ isActive: 1, 'conditions.expiryDate': 1 });
couponSchema.index({ 'applicability.seller': 1 });
couponSchema.index({ createdAt: -1 });

/**
 * Virtual to check if the coupon is currently valid
 * @returns {boolean}
 */
couponSchema.virtual('isValid').get(function () {
  if (!this.isActive) return false;
  const now = new Date();
  if (this.conditions.startDate && now < this.conditions.startDate) return false;
  if (this.conditions.expiryDate && now > this.conditions.expiryDate) return false;
  if (this.conditions.usageLimit !== null && this.usedCount >= this.conditions.usageLimit) return false;
  return true;
});

/**
 * Check if a specific user can use this coupon
 * @param {mongoose.Types.ObjectId} userId
 * @returns {boolean}
 */
couponSchema.methods.canBeUsedByUser = function (userId) {
  if (!this.isValid) return false;

  if (this.applicability.users.length > 0) {
    const isAllowed = this.applicability.users.some(
      (u) => u.toString() === userId.toString()
    );
    if (!isAllowed) return false;
  }

  const userUsage = this.usedBy.find(
    (entry) => entry.user.toString() === userId.toString()
  );
  if (userUsage && userUsage.count >= this.conditions.perUserLimit) return false;

  return true;
};

/**
 * Record a usage of this coupon by a user
 * @param {mongoose.Types.ObjectId} userId
 * @returns {Promise<Coupon>}
 */
couponSchema.methods.recordUsage = function (userId) {
  this.usedCount += 1;

  const existing = this.usedBy.find(
    (entry) => entry.user.toString() === userId.toString()
  );
  if (existing) {
    existing.count += 1;
    existing.lastUsedAt = new Date();
  } else {
    this.usedBy.push({ user: userId, count: 1, lastUsedAt: new Date() });
  }

  return this.save();
};

/**
 * Calculate discount amount for a given order subtotal
 * @param {number} subtotal - Order subtotal in paise
 * @returns {number} Discount in paise
 */
couponSchema.methods.calculateDiscount = function (subtotal) {
  if (subtotal < this.conditions.minOrderAmount) return 0;

  let discount = 0;
  if (this.type === 'percentage') {
    discount = Math.floor((subtotal * this.value) / 100);
  } else {
    discount = this.value;
  }

  if (this.conditions.maxDiscount !== null && discount > this.conditions.maxDiscount) {
    discount = this.conditions.maxDiscount;
  }

  if (discount > subtotal) {
    discount = subtotal;
  }

  return discount;
};

const Coupon = mongoose.model('Coupon', couponSchema);

module.exports = Coupon;
