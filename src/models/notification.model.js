const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Notification Schema definition
 * Manages user notifications with multi-channel delivery tracking (FCM, email).
 */
const notificationSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true
    },
    title: {
      type: String,
      required: [true, 'Notification title is required'],
      trim: true,
      maxlength: [200, 'Title cannot exceed 200 characters']
    },
    body: {
      type: String,
      required: [true, 'Notification body is required'],
      trim: true,
      maxlength: [2000, 'Body cannot exceed 2000 characters']
    },
    type: {
      type: String,
      enum: {
        values: ['order', 'payment', 'subscription', 'promotion', 'system', 'return', 'review', 'support'],
        message: '{VALUE} is not a valid notification type'
      },
      required: [true, 'Notification type is required'],
      index: true
    },
    data: {
      entity: {
        type: String,
        default: null
      },
      entityId: {
        type: Schema.Types.ObjectId,
        default: null
      },
      action: {
        type: String,
        default: null
      }
    },
    isRead: {
      type: Boolean,
      default: false,
      index: true
    },
    readAt: {
      type: Date,
      default: null
    },
    sentVia: {
      type: String,
      enum: {
        values: ['fcm', 'email', 'both', 'none'],
        message: '{VALUE} is not a valid delivery channel'
      },
      default: 'fcm'
    },
    fcmSent: {
      type: Boolean,
      default: false
    },
    emailSent: {
      type: Boolean,
      default: false
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
notificationSchema.index({ user: 1, isRead: 1, createdAt: -1 });
notificationSchema.index({ user: 1, type: 1 });
notificationSchema.index({ createdAt: -1 });
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

/**
 * Mark notification as read
 * @returns {Promise<Notification>}
 */
notificationSchema.methods.markAsRead = function () {
  this.isRead = true;
  this.readAt = new Date();
  return this.save();
};

/**
 * Static method to mark all notifications as read for a user
 * @param {mongoose.Types.ObjectId} userId
 * @returns {Promise<import('mongoose').UpdateWriteOpResult>}
 */
notificationSchema.statics.markAllReadForUser = function (userId) {
  return this.updateMany(
    { user: userId, isRead: false },
    { $set: { isRead: true, readAt: new Date() } }
  );
};

/**
 * Static method to get unread count for a user
 * @param {mongoose.Types.ObjectId} userId
 * @returns {Promise<number>}
 */
notificationSchema.statics.getUnreadCount = function (userId) {
  return this.countDocuments({ user: userId, isRead: false });
};

const Notification = mongoose.model('Notification', notificationSchema);

module.exports = Notification;
