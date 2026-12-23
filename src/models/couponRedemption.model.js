const mongoose = require('mongoose');

const { Schema } = mongoose;

const couponRedemptionSchema = new Schema(
  {
    coupon: {
      type: Schema.Types.ObjectId,
      ref: 'Coupon',
      required: true,
      index: true
    },
    couponCode: {
      type: String,
      required: true,
      uppercase: true,
      trim: true
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    order: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      default: null,
      index: true
    },
    reservationId: {
      type: String,
      required: true,
      unique: true
    },
    discountAmount: {
      type: Number,
      default: 0,
      min: 0
    },
    eligibleSubtotal: {
      type: Number,
      default: 0,
      min: 0
    },
    status: {
      type: String,
      enum: ['reserved', 'redeemed', 'released', 'expired'],
      default: 'reserved',
      index: true
    },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 20 * 60 * 1000),
      index: true
    },
    redeemedAt: {
      type: Date,
      default: null
    },
    releasedAt: {
      type: Date,
      default: null
    },
    releaseReason: {
      type: String,
      default: null
    }
  },
  { timestamps: true }
);

couponRedemptionSchema.index({ coupon: 1, user: 1, status: 1 });
couponRedemptionSchema.index({ coupon: 1, status: 1 });

module.exports = mongoose.model('CouponRedemption', couponRedemptionSchema);
