const mongoose = require('mongoose');

const { Schema } = mongoose;

const idempotencyKeySchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    key: {
      type: String,
      required: true,
      trim: true
    },
    status: {
      type: String,
      enum: ['processing', 'completed', 'failed'],
      default: 'processing',
      index: true
    },
    orderId: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      default: null
    },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 30 * 60 * 1000)
    }
  },
  { timestamps: true }
);

// One in-flight/completed checkout intent per user + key.
idempotencyKeySchema.index({ user: 1, key: 1 }, { unique: true });
// Auto-remove stale records so a crashed attempt does not block retries forever.
idempotencyKeySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('IdempotencyKey', idempotencyKeySchema);
