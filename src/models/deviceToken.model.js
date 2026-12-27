const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Device Token Schema
 * Stores one FCM registration token per physical device/app install.
 * The owner (user + role) is always set by the backend from the JWT,
 * never from the request body.
 */
const deviceTokenSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true
    },
    role: {
      type: String,
      enum: ['customer', 'seller', 'admin', 'super_admin', 'support', 'finance', 'operations', 'delivery_man'],
      default: 'customer',
      index: true
    },
    appType: {
      type: String,
      enum: ['client', 'seller', 'admin', 'delivery', 'unknown'],
      default: 'unknown'
    },
    token: {
      type: String,
      required: [true, 'FCM token is required'],
      unique: true,
      trim: true
    },
    deviceId: {
      type: String,
      default: '',
      trim: true,
      maxlength: 200
    },
    platform: {
      type: String,
      enum: ['android', 'ios', 'web', 'windows', 'macos', 'linux', 'unknown'],
      default: 'unknown'
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true
    },
    lastSeenAt: {
      type: Date,
      default: Date.now
    }
  },
  { timestamps: true }
);

deviceTokenSchema.index({ user: 1, isActive: 1 });
deviceTokenSchema.index({ user: 1, appType: 1, isActive: 1 });
deviceTokenSchema.index({ role: 1, isActive: 1 });

const DeviceToken = mongoose.model('DeviceToken', deviceTokenSchema);

module.exports = DeviceToken;
