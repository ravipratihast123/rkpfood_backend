const mongoose = require('mongoose');
const { Schema } = mongoose;

const kycEmailEventSchema = new Schema({
  sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, index: true },
  applicationId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, index: true },
  approvalVersion: { type: Number, required: true, default: 1 },
  eventType: { type: String, default: 'SELLER_KYC_APPROVED' },
  recipientEmail: { type: String, required: true },
  deliveryStatus: { type: String, enum: ['PENDING', 'SENT', 'FAILED'], default: 'PENDING', index: true },
  idempotencyKey: { type: String, required: true, unique: true },
  sentAt: { type: Date, default: null },
  retryCount: { type: Number, default: 0 },
  lastError: { type: String, default: null }
}, { timestamps: true });

module.exports = mongoose.model('KycEmailEvent', kycEmailEventSchema);
