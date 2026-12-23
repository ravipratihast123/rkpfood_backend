const mongoose = require('mongoose');

const walletTransactionSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  walletType: { type: String, enum: ['main', 'promotional'], required: true },
  type: { type: String, enum: ['recharge', 'payment', 'refund', 'cashback', 'adjustment', 'expiry', 'reversal', 'reservation', 'release'], required: true },
  direction: { type: String, enum: ['credit', 'debit'], required: true },
  amountPaise: { type: Number, required: true, min: 1 },
  balanceBeforePaise: { type: Number, required: true, min: 0 },
  balanceAfterPaise: { type: Number, required: true, min: 0 },
  referenceType: { type: String, default: null },
  referenceId: { type: String, default: null },
  orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
  paymentId: { type: String, default: null },
  campaignId: { type: String, default: null },
  idempotencyKey: { type: String, default: null },
  description: { type: String, default: '' },
  status: { type: String, enum: ['pending', 'completed', 'failed', 'reversed'], default: 'completed' },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
}, { timestamps: true });

walletTransactionSchema.index({ user: 1, createdAt: -1 });
walletTransactionSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
walletTransactionSchema.index({ orderId: 1 });

// Immutable: prevent updates
walletTransactionSchema.pre('findOneAndUpdate', function (next) {
  next(new Error('WalletTransaction records are immutable'));
});
walletTransactionSchema.pre('updateOne', function (next) {
  next(new Error('WalletTransaction records are immutable'));
});
walletTransactionSchema.pre('updateMany', function (next) {
  next(new Error('WalletTransaction records are immutable'));
});

module.exports = mongoose.model('WalletTransaction', walletTransactionSchema);
