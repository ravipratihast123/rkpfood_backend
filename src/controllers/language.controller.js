const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const languageService = require('../services/language.service');

const getLanguages = catchAsync(async (_req, res) => {
  const languages = await languageService.getLanguages();
  ApiResponse.success(res, 'Languages fetched', languages);
});

const getEnabledLanguages = catchAsync(async (_req, res) => {
  const languages = await languageService.getEnabledLanguages();
  ApiResponse.success(res, 'Enabled languages fetched', languages);
});

const getTranslations = catchAsync(async (req, res) => {
  const data = await languageService.getTranslations(req.params.languageCode);
  ApiResponse.success(res, 'Translations fetched', data);
});

const updateLanguage = catchAsync(async (req, res) => {
  const language = await languageService.updateLanguage(req.params.languageCode, req.body || {});
  ApiResponse.success(res, 'Language updated', language);
});

module.exports = { getLanguages, getEnabledLanguages, getTranslations, updateLanguage };
