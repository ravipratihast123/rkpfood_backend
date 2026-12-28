const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Webhook Event Schema
 * Stores a unique provider event ID so repeated Razorpay webhook deliveries
 * are processed only once.
 */
const webhookEventSchema = new Schema(
  {
    eventId: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    provider: {
      type: String,
      default: 'razorpay',
      trim: true
    },
    event: {
      type: String,
      required: true,
      trim: true
    },
    status: {
      type: String,
      enum: ['processing', 'processed', 'failed'],
      default: 'processing',
      index: true
    },
    processedAt: {
      type: Date,
      default: null
    },
    error: {
      type: String,
      default: null
    }
  },
  { timestamps: true }
);

webhookEventSchema.index({ provider: 1, event: 1, createdAt: -1 });

const WebhookEvent = mongoose.model('WebhookEvent', webhookEventSchema);

module.exports = WebhookEvent;
