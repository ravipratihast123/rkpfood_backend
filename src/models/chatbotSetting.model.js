const mongoose = require('mongoose');

const chatbotSettingSchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: true },
    aiEnabled: { type: Boolean, default: false },
    provider: { type: String, default: 'rule-based' },
    model: { type: String, default: '' },
    rateLimitPerMinute: { type: Number, default: 20, min: 1, max: 300 },
    maxMessageLength: { type: Number, default: 500, min: 50, max: 2000 },
    welcomeMessage: {
      type: String,
      default: 'Hi! I can help you find products, track orders, and answer support questions.'
    },
    suggestedQuestions: {
      type: [String],
      default: ['Show me products under 1000', 'Track my order', 'How do I return a product?']
    },
    supportedLanguages: { type: [String], default: ['en', 'hi', 'hinglish'] },
    defaultLanguage: { type: String, default: 'en' },
    enabledLanguages: { type: [String], default: ['en', 'hi', 'hinglish'] },
    localized: { type: mongoose.Schema.Types.Mixed, default: {} }
  },
  { timestamps: true }
);

module.exports = mongoose.model('ChatbotSetting', chatbotSettingSchema);
