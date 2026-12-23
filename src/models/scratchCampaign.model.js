const mongoose = require('mongoose');

const { Schema } = mongoose;

const rewardTierSchema = new Schema(
  {
    tierId: {
      type: String,
      required: true,
      trim: true
    },
    label: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120
    },
    rewardType: {
      type: String,
      enum: ['cashback', 'no_reward', 'promo'],
      required: true,
      default: 'cashback'
    },
    amountPaise: {
      type: Number,
      required: true,
      min: 0
    },
    weight: {
      type: Number,
      required: true,
      min: 0
    },
    expiryDays: {
      type: Number,
      default: 90,
      min: 1,
      max: 3650
    },
    maxQuantity: {
      type: Number,
      default: null,
      min: 1
    },
    issuedCount: {
      type: Number,
      default: 0,
      min: 0
    }
  },
  { _id: false }
);

const campaignAuditSchema = new Schema(
  {
    action: { type: String, required: true },
    actor: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    note: { type: String, default: '' },
    snapshot: { type: Schema.Types.Mixed, default: {} },
    createdAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

const scratchCampaignSchema = new Schema(
  {
    campaignId: {
      type: String,
      unique: true,
      trim: true,
      uppercase: true
    },
    campaignName: {
      type: String,
      required: [true, 'Campaign name is required'],
      trim: true,
      maxlength: 160
    },
    description: {
      type: String,
      trim: true,
      maxlength: 800,
      default: ''
    },
    validFrom: {
      type: Date,
      default: null
    },
    validUntil: {
      type: Date,
      default: null
    },
    status: {
      type: String,
      enum: ['draft', 'active', 'paused', 'ended', 'archived'],
      default: 'active',
      index: true
    },
    eligibilityRules: {
      customerSegment: {
        type: String,
        enum: ['all', 'new', 'existing'],
        default: 'all'
      },
      products: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
      categories: [{ type: Schema.Types.ObjectId, ref: 'Category' }],
      sellers: [{ type: Schema.Types.ObjectId, ref: 'Seller' }],
      minPurchasePaise: { type: Number, default: 0, min: 0 },
      eligiblePaymentMethods: {
        type: [String],
        enum: ['cod', 'razorpay', 'wallet'],
        default: []
      },
      issueTrigger: {
        type: String,
        enum: ['order_placed', 'order_paid', 'order_delivered'],
        default: 'order_placed'
      },
      maxCardsPerCustomer: { type: Number, default: 5, min: 1 },
      maxCardsPerOrder: { type: Number, default: 1, min: 1 },
      cardExpiryDays: { type: Number, default: 30, min: 1, max: 365 },
      guaranteedWin: { type: Boolean, default: false }
    },
    rewardTiers: {
      type: [rewardTierSchema],
      validate: {
        validator: (tiers) => Array.isArray(tiers) && tiers.length > 0,
        message: 'At least one reward tier is required'
      }
    },
    totalBudgetPaise: {
      type: Number,
      required: true,
      min: 0
    },
    remainingBudgetPaise: {
      type: Number,
      required: true,
      min: 0
    },
    maxTotalRewards: {
      type: Number,
      default: null,
      min: 1
    },
    issuedCardsCount: {
      type: Number,
      default: 0,
      min: 0
    },
    scratchedCardsCount: {
      type: Number,
      default: 0,
      min: 0
    },
    issuedRewardsCount: {
      type: Number,
      default: 0,
      min: 0
    },
    auditLogs: [campaignAuditSchema],
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

scratchCampaignSchema.index({ status: 1, validFrom: 1, validUntil: 1 });

scratchCampaignSchema.pre('validate', function (next) {
  if (!this.campaignId) {
    const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
    this.campaignId = `SC-${Date.now().toString().slice(-6)}-${rand}`;
  }
  if (this.isNew && (this.remainingBudgetPaise === undefined || this.remainingBudgetPaise === null)) {
    this.remainingBudgetPaise = this.totalBudgetPaise;
  }
  if (Array.isArray(this.rewardTiers)) {
    const totalWeight = this.rewardTiers.reduce((s, t) => s + Number(t.weight || 0), 0);
    if (totalWeight <= 0) {
      return next(new Error('Sum of reward tier weights must be greater than 0'));
    }
    if (this.eligibilityRules?.guaranteedWin) {
      const hasNoReward = this.rewardTiers.some((t) => t.rewardType === 'no_reward' && Number(t.weight || 0) > 0);
      if (hasNoReward) {
        return next(new Error('Guaranteed-win campaign cannot have positive weight on a No Reward tier'));
      }
    }
  }
  next();
});

module.exports = mongoose.model('ScratchCampaign', scratchCampaignSchema);
