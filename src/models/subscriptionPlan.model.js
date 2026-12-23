const mongoose = require('mongoose');
const slugify = require('slugify');
const { Schema } = mongoose;

const subscriptionPlanSchema = new Schema(
  {
    name: { type: String, required: [true, 'Plan name is required'], trim: true, unique: true },
    slug: { type: String, unique: true, lowercase: true, trim: true },
    description: { type: String, trim: true, default: '' },
    price: { type: Number, required: [true, 'Plan price is required'], min: 0 },
    currency: { type: String, default: 'INR', enum: ['INR'] },
    billingCycle: {
      type: String,
      enum: ['monthly', 'yearly', 'lifetime', 'custom'],
      required: [true, 'Billing cycle is required']
    },
    customDurationDays: { type: Number, default: null, min: 1 },
    productLimit: { type: Number, required: true, default: 10 },
    monthlyOrderLimit: { type: Number, required: true, default: 50 },
    staffLimit: { type: Number, required: true, default: 1 },
    storageLimitMB: { type: Number, required: true, default: 500 },
    imagesPerProduct: { type: Number, required: true, default: 5 },
    couponLimit: { type: Number, required: true, default: 2 },
    commissionType: { type: String, enum: ['percentage', 'fixed'], default: 'percentage' },
    commissionValue: { type: Number, default: 10, min: 0 },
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
    isPopular: { type: Boolean, default: false, index: true },
    isActive: { type: Boolean, default: true, index: true },
    sortOrder: { type: Number, default: 0 }
  },
  { timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

subscriptionPlanSchema.index({ isActive: 1, sortOrder: 1 });

subscriptionPlanSchema.pre('validate', function (next) {
  if (this.isModified('name') || !this.slug) {
    this.slug = slugify(this.name, { lower: true, strict: true, trim: true }) || `plan-${Date.now()}`;
  }
  next();
});

subscriptionPlanSchema.methods.isUnlimited = function (field) {
  return this[field] === -1;
};

subscriptionPlanSchema.virtual('isFree').get(function () {
  return this.price === 0;
});

module.exports = mongoose.model('SubscriptionPlan', subscriptionPlanSchema);
