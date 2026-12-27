const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Single message inside a seller <-> admin chat thread.
 * Messages are marked read only when the recipient opens the conversation.
 */
const chatMessageSchema = new Schema(
  {
    thread: {
      type: Schema.Types.ObjectId,
      ref: 'ChatThread',
      required: true,
      index: true
    },
    sender: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    senderRole: {
      type: String,
      enum: ['seller', 'admin'],
      required: true
    },
    recipientRole: {
      type: String,
      enum: ['seller', 'admin'],
      required: true
    },
    text: {
      type: String,
      required: [true, 'Message text is required'],
      trim: true,
      maxlength: [2000, 'Message cannot exceed 2000 characters']
    },
    readAt: {
      type: Date,
      default: null
    }
  },
  { timestamps: true }
);

chatMessageSchema.index({ thread: 1, createdAt: -1 });

const ChatMessage = mongoose.model('ChatMessage', chatMessageSchema);

module.exports = ChatMessage;
