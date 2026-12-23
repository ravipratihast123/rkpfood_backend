const mongoose = require('mongoose');

const { Schema } = mongoose;

const cashbackLedgerSchema = new Schema(
  {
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
    scratchCard: {
      type: Schema.Types.ObjectId,
      ref: 'ScratchCard',
      required: true
    },
    order: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
      index: true
    },
    amountPaise: {
      type: Number,
      required: true,
      min: 1
    },
    rewardType: {
      type: String,
      enum: ['cashback', 'promo'],
      default: 'cashback'
    },
    status: {
      type: String,
      enum: ['pending', 'settled', 'credited', 'expired', 'reversed', 'cancelled'],
      default: 'pending',
      index: true
    },
    returnWindowDays: {
      type: Number,
      default: 7,
      min: 0
    },
    policySnapshot: {
      returnWindowDays: { type: Number, default: 7 },
      resolvedFrom: { type: String, default: 'platform' },
      capturedAt: { type: Date, default: Date.now }
    },
    eligibleAt: {
      type: Date,
      default: null,
      index: true
    },
    creditedAt: {
      type: Date,
      default: null
    },
    reversedAt: {
      type: Date,
      default: null
    },
    expiredAt: {
      type: Date,
      default: null
    },
    promoExpiresAt: {
      type: Date,
      default: null
    },
    reversalReason: {
      type: String,
      default: null
    },
    cancellationReason: {
      type: String,
      default: null
    },
    settledAt: {
      type: Date,
      default: null
    },
    settledBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    walletTransaction: {
      type: Schema.Types.ObjectId,
      ref: 'WalletTransaction',
      default: null
    },
    reversalTransaction: {
      type: Schema.Types.ObjectId,
      ref: 'WalletTransaction',
      default: null
    }
  },
  { timestamps: true }
);

// Single pending/credited cashback per scratch card
cashbackLedgerSchema.index({ scratchCard: 1 }, { unique: true });
cashbackLedgerSchema.index({ status: 1, eligibleAt: 1 });
cashbackLedgerSchema.index({ customer: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('CashbackLedger', cashbackLedgerSchema);
