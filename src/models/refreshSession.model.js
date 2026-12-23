const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * RefreshSession Schema
 * Stores SHA-256 hashed refresh tokens (never plaintext) to support
 * persistent login, token rotation, reuse detection, and server-side revocation.
 */
const refreshSessionSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    sessionId: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    familyId: {
      type: String,
      required: true,
      index: true
    },
    tokenHash: {
      type: String,
      required: true,
      select: false,
      index: true
    },
    role: {
      type: String,
      required: true
    },
    deviceInfo: {
      type: String,
      default: 'unknown'
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true
    },
    revokedAt: {
      type: Date,
      default: null,
      index: true
    },
    revokeReason: {
      type: String,
      enum: ['logout', 'rotated', 'reuse_detected', 'password_changed', 'account_disabled', 'logout_all', null],
      default: null
    },
    lastUsedAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    timestamps: true
  }
);

refreshSessionSchema.index({ user: 1, revokedAt: 1 });

const RefreshSession = mongoose.model('RefreshSession', refreshSessionSchema);

module.exports = RefreshSession;
