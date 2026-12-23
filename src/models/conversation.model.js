const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema(
  {
    sender: { type: String, enum: ['user', 'bot', 'system'], required: true },
    text: { type: String, required: true, maxlength: 2000 },
    products: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Product' }],
    quickReplies: [{ type: String, maxlength: 120 }],
    language: { type: String, default: 'en' },
    createdAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

const conversationSchema = new mongoose.Schema(
  {
    conversationId: { type: String, required: true, unique: true, index: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    status: { type: String, enum: ['active', 'resolved', 'escalated'], default: 'active' },
    language: { type: String, default: 'en' },
    messages: { type: [messageSchema], default: [] },
    context: { type: mongoose.Schema.Types.Mixed, default: {} },
    lastMessageAt: { type: Date, default: Date.now }
  },
  { timestamps: true }
);

module.exports = mongoose.model('Conversation', conversationSchema);
