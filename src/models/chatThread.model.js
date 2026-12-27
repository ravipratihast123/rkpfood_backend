const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Seller <-> Admin support chat thread.
 * One thread per seller. Admins share the admin side of the thread.
 */
const chatThreadSchema = new Schema(
  {
    seller: {
      type: Schema.Types.ObjectId,
      ref: 'Seller',
      required: true,
      index: true
    },
    sellerUser: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      index: true
    },
    lastMessage: {
      type: String,
      default: '',
      maxlength: 500
    },
    lastMessageAt: {
      type: Date,
      default: Date.now,
      index: true
    },
    lastSenderRole: {
      type: String,
      enum: ['seller', 'admin'],
      default: null
    },
    sellerUnread: {
      type: Number,
      default: 0,
      min: 0
    },
    adminUnread: {
      type: Number,
      default: 0,
      min: 0
    }
  },
  { timestamps: true }
);

chatThreadSchema.index({ lastMessageAt: -1 });

const ChatThread = mongoose.model('ChatThread', chatThreadSchema);

module.exports = ChatThread;
