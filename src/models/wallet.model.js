const mongoose = require('mongoose');

const walletSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  mainBalancePaise: { type: Number, default: 0, min: 0 },
  promotionalBalancePaise: { type: Number, default: 0, min: 0 },
  totalAddedPaise: { type: Number, default: 0, min: 0 },
  totalSpentPaise: { type: Number, default: 0, min: 0 },
  totalCashbackPaise: { type: Number, default: 0, min: 0 },
  totalRefundPaise: { type: Number, default: 0, min: 0 },
}, { timestamps: true });

module.exports = mongoose.model('Wallet', walletSchema);
