const mongoose = require('mongoose');

const { Schema } = mongoose;

const scratchCardSchema = new Schema(
  {
    cardCode: {
      type: String,
      unique: true,
      required: true,
      trim: true
    },
    customer: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    campaign: {
      type: Schema.Types.ObjectId,
      ref: 'ScratchCampaign',
      required: true,
      index: true
    },
    qualifyingOrder: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
      index: true
    },
    cardIndexForOrder: {
      type: Number,
      default: 0,
      min: 0
    },
    status: {
      type: String,
      enum: ['locked', 'unscratched', 'scratched', 'expired', 'cancelled'],
      default: 'unscratched',
      index: true
    },
    rewardTierId: { type: String, default: null },
    rewardType: {
      type: String,
      enum: ['cashback', 'no_reward', 'promo', null],
      default: null
    },
    rewardLabel: { type: String, default: null },
    rewardAmountPaise: { type: Number, default: 0, min: 0 },
    rewardExpiryDays: { type: Number, default: 90, min: 1 },
    scratchProgress: { type: Number, default: 0, min: 0, max: 1 },
    unlockCondition: { type: String, default: null },
    issuedAt: { type: Date, default: Date.now },
    unlockedAt: { type: Date, default: null },
    scratchedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true, index: true }
  },
  { timestamps: true }
);

// Prevent duplicate issuance for same order + campaign + cardIndex
scratchCardSchema.index(
  { qualifyingOrder: 1, campaign: 1, cardIndexForOrder: 1 },
  { unique: true }
);
scratchCardSchema.index({ customer: 1, status: 1, expiresAt: 1 });

module.exports = mongoose.model('ScratchCard', scratchCardSchema);
