const mongoose = require('mongoose');

const walletRechargeSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  amountPaise: { type: Number, required: true, min: 100 },
  currency: { type: String, default: 'INR' },
  razorpayOrderId: { type: String, required: true, unique: true },
  razorpayPaymentId: { type: String, default: null },
  razorpaySignature: { type: String, default: null },
  status: { type: String, enum: ['created', 'paid', 'verified', 'failed', 'refunded'], default: 'created' },
  idempotencyKey: { type: String, default: null },
  verifiedAt: { type: Date, default: null },
}, { timestamps: true });

walletRechargeSchema.index({ user: 1, createdAt: -1 });

module.exports = mongoose.model('WalletRecharge', walletRechargeSchema);
