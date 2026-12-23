const Language = require('../models/language.model');

const DEFAULT_LANGUAGES = [
  { languageCode: 'en', nativeName: 'English', englishName: 'English', enabled: true, isDefault: true, direction: 'ltr' },
  { languageCode: 'hi', nativeName: 'हिन्दी', englishName: 'Hindi', enabled: true, isDefault: false, direction: 'ltr' },
  { languageCode: 'hinglish', nativeName: 'Hinglish', englishName: 'Hinglish', enabled: true, isDefault: false, direction: 'ltr' },
  { languageCode: 'bn', nativeName: 'বাংলা', englishName: 'Bengali', enabled: true, isDefault: false, direction: 'ltr' },
  { languageCode: 'mr', nativeName: 'मराठी', englishName: 'Marathi', enabled: true, isDefault: false, direction: 'ltr' },
  { languageCode: 'gu', nativeName: 'ગુજરાતી', englishName: 'Gujarati', enabled: true, isDefault: false, direction: 'ltr' },
  { languageCode: 'ta', nativeName: 'தமிழ்', englishName: 'Tamil', enabled: true, isDefault: false, direction: 'ltr' },
  { languageCode: 'te', nativeName: 'తెలుగు', englishName: 'Telugu', enabled: true, isDefault: false, direction: 'ltr' },
  { languageCode: 'kn', nativeName: 'ಕನ್ನಡ', englishName: 'Kannada', enabled: true, isDefault: false, direction: 'ltr' },
  { languageCode: 'ml', nativeName: 'മലയാളം', englishName: 'Malayalam', enabled: true, isDefault: false, direction: 'ltr' },
  { languageCode: 'pa', nativeName: 'ਪੰਜਾਬੀ', englishName: 'Punjabi', enabled: true, isDefault: false, direction: 'ltr' },
  { languageCode: 'ur', nativeName: 'اردو', englishName: 'Urdu', enabled: true, isDefault: false, direction: 'rtl' }
];

const ensureDefaults = async () => {
  const count = await Language.countDocuments();
  if (count === 0) {
    await Language.insertMany(DEFAULT_LANGUAGES);
  }
};

const getLanguages = async () => {
  await ensureDefaults();
  return Language.find().sort({ englishName: 1 }).lean();
};

const getEnabledLanguages = async () => {
  await ensureDefaults();
  return Language.find({ enabled: true }).sort({ englishName: 1 }).lean();
};

const updateLanguage = async (code, payload) => {
  const language = await Language.findOneAndUpdate(
    { languageCode: String(code).toLowerCase() },
    { $set: payload },
    { new: true, runValidators: true }
  );
  if (!language) throw new Error('Language not found');
  if (payload.isDefault) {
    await Language.updateMany({ languageCode: { $ne: language.languageCode } }, { $set: { isDefault: false } });
  }
  return language;
};

const getTranslations = async (languageCode) => {
  return { languageCode, translations: {} };
};

module.exports = { getLanguages, getEnabledLanguages, updateLanguage, getTranslations, ensureDefaults };
