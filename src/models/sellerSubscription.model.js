const mongoose = require('mongoose');
const { Schema } = mongoose;

const sellerSubscriptionSchema = new Schema(
  {
    sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, index: true },
    planId: { type: Schema.Types.ObjectId, ref: 'SubscriptionPlan', required: true, index: true },
    planName: { type: String, required: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'INR' },
    billingCycle: { type: String, enum: ['monthly', 'yearly', 'lifetime', 'custom'], required: true },
    startDate: { type: Date, default: null },
    endDate: { type: Date, default: null, index: true },
    status: {
      type: String,
      enum: ['pending', 'active', 'expired', 'cancelled', 'failed', 'suspended', 'refunded'],
      default: 'pending',
      index: true
    },
    paymentId: { type: Schema.Types.ObjectId, ref: 'SubscriptionPayment', default: null },
    razorpayOrderId: { type: String, default: null },
    razorpayPaymentId: { type: String, default: null },
    autoRenew: { type: Boolean, default: false },
    // SNAPSHOT fields — copied from plan at activation time
    productLimit: { type: Number, required: true },
    monthlyOrderLimit: { type: Number, required: true },
    staffLimit: { type: Number, required: true },
    storageLimitMB: { type: Number, required: true },
    imagesPerProduct: { type: Number, required: true },
    couponLimit: { type: Number, required: true },
    features: {
      advancedAnalytics: { type: Boolean, default: false },
      advancedReports: { type: Boolean, default: false },
      exportReports: { type: Boolean, default: false },
      prioritySupport: { type: Boolean, default: false },
      apiAccess: { type: Boolean, default: false },
      bulkProductUpload: { type: Boolean, default: false },
      bulkOrderExport: { type: Boolean, default: false },
      promotionalTools: { type: Boolean, default: false },
      customStorefront: { type: Boolean, default: false },
      verifiedSellerBadge: { type: Boolean, default: false }
    },
    commission: {
      type: { type: String, enum: ['percentage', 'fixed'], default: 'percentage' },
      value: { type: Number, default: 10, min: 0 }
    },
    // Usage tracking
    usedProducts: { type: Number, default: 0, min: 0 },
    usedOrders: { type: Number, default: 0, min: 0 },
    usedStaff: { type: Number, default: 0, min: 0 },
    usedStorageMB: { type: Number, default: 0, min: 0 },
    usedCoupons: { type: Number, default: 0, min: 0 }
  },
  { timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

sellerSubscriptionSchema.index({ sellerId: 1, status: 1 });
sellerSubscriptionSchema.index({ status: 1, endDate: 1 });
sellerSubscriptionSchema.index({ createdAt: -1 });

sellerSubscriptionSchema.methods.isLimitReached = function (field) {
  const limitMap = {
    products: { used: 'usedProducts', limit: 'productLimit' },
    orders: { used: 'usedOrders', limit: 'monthlyOrderLimit' },
    staff: { used: 'usedStaff', limit: 'staffLimit' },
    storage: { used: 'usedStorageMB', limit: 'storageLimitMB' },
    coupons: { used: 'usedCoupons', limit: 'couponLimit' }
  };
  const mapping = limitMap[field];
  if (!mapping) return false;
  const limit = this[mapping.limit];
  if (limit === -1) return false; // unlimited
  return this[mapping.used] >= limit;
};

sellerSubscriptionSchema.methods.hasFeature = function (featureName) {
  return this.features && this.features[featureName] === true;
};

sellerSubscriptionSchema.methods.getUsage = function () {
  const calc = (used, limit) => ({
    used,
    limit: limit === -1 ? 'unlimited' : limit,
    remaining: limit === -1 ? 'unlimited' : Math.max(0, limit - used)
  });
  return {
    products: calc(this.usedProducts, this.productLimit),
    orders: calc(this.usedOrders, this.monthlyOrderLimit),
    storage: { usedMB: this.usedStorageMB, limitMB: this.storageLimitMB === -1 ? 'unlimited' : this.storageLimitMB, remainingMB: this.storageLimitMB === -1 ? 'unlimited' : Math.max(0, this.storageLimitMB - this.usedStorageMB) },
    staff: calc(this.usedStaff, this.staffLimit),
    coupons: calc(this.usedCoupons, this.couponLimit)
  };
};

module.exports = mongoose.model('SellerSubscription', sellerSubscriptionSchema);
