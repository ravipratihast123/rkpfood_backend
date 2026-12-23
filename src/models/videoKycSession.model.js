const mongoose = require('mongoose');
const { Schema } = mongoose;

const videoKycSessionSchema = new Schema({
  sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, index: true },
  verifierId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  sessionStatus: {
    type: String,
    enum: ['scheduled', 'in_progress', 'completed', 'failed', 'cancelled', 'reschedule_required'],
    default: 'scheduled',
    index: true
  },
  scheduledAt: { type: Date, required: true },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  verificationOutcome: {
    type: String,
    enum: ['verified', 'failed', 'reschedule_required', 'manual_review_required', null],
    default: null
  },
  consentRecordReference: { type: String, default: null },
  permittedEvidenceReference: { type: String, default: null },
  notes: { type: String, default: null },
  emailStatus: {
    type: String,
    enum: ['PENDING', 'SENT', 'FAILED', null],
    default: null
  },
  emailSentAt: { type: Date, default: null },
  emailError: { type: String, default: null },
  auditEvents: [{ action: String, actorId: Schema.Types.ObjectId, timestamp: { type: Date, default: Date.now }, metadata: Schema.Types.Mixed }]
}, { timestamps: true });

module.exports = mongoose.model('VideoKycSession', videoKycSessionSchema);
