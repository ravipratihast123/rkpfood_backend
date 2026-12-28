const mongoose = require('mongoose');

const { Schema } = mongoose;

const statusHistorySchema = new Schema(
  {
    status: { type: String, required: true },
    lastEvent: { type: String, default: null },
    source: { type: String, default: 'provider' },
    eventId: { type: String, default: null },
    at: { type: Date, default: Date.now }
  },
  { _id: false }
);

/**
 * Email Delivery Schema
 * Tracks provider acceptance and later delivery events (delivered, bounced, failed...)
 * without changing existing business collections.
 */
const emailDeliverySchema = new Schema(
  {
    provider: { type: String, default: 'resend', trim: true, index: true },
    providerMessageId: { type: String, required: true, unique: true, trim: true },
    idempotencyKey: { type: String, default: null, index: true },
    workflow: { type: String, default: 'email', trim: true, index: true },
    recipients: { type: [String], default: [] },
    subject: { type: String, default: '' },
    status: {
      type: String,
      enum: [
        'accepted',
        'sent',
        'delivered',
        'delivery_delayed',
        'bounced',
        'complained',
        'failed',
        'suppressed',
        'canceled',
        'unknown'
      ],
      default: 'accepted',
      index: true
    },
    lastEvent: { type: String, default: 'accepted' },
    error: {
      code: { type: String, default: null },
      message: { type: String, default: null }
    },
    statusHistory: { type: [statusHistorySchema], default: [] },
    acceptedAt: { type: Date, default: Date.now },
    sentAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    lastSyncedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

emailDeliverySchema.index({ createdAt: -1 });
emailDeliverySchema.index({ recipients: 1, createdAt: -1 });

const EmailDelivery = mongoose.model('EmailDelivery', emailDeliverySchema);

module.exports = EmailDelivery;
