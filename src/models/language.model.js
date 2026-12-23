const mongoose = require('mongoose');

const languageSchema = new mongoose.Schema(
  {
    languageCode: { type: String, required: true, unique: true, trim: true, lowercase: true },
    nativeName: { type: String, required: true, trim: true },
    englishName: { type: String, required: true, trim: true },
    enabled: { type: Boolean, default: true },
    isDefault: { type: Boolean, default: false },
    direction: { type: String, enum: ['ltr', 'rtl'], default: 'ltr' },
    translationVersion: { type: Number, default: 1 }
  },
  { timestamps: true }
);

module.exports = mongoose.model('Language', languageSchema);
