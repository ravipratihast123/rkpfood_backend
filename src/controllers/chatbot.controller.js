const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const chatbotService = require('../services/chatbot.service');

const getConfig = catchAsync(async (req, res) => {
  const config = await chatbotService.getPublicConfig(req.query?.lang);
  ApiResponse.success(res, 'Chatbot config fetched', config);
});

const message = catchAsync(async (req, res) => {
  const { conversationId, message, language, productId, variantId, compareProductIds } = req.body || {};
  if (typeof message !== 'string' || !message.trim()) {
    return ApiResponse.error(res, 'Message is required', 400, 'INVALID_MESSAGE');
  }
  const result = await chatbotService.processMessage({
    conversationId: typeof conversationId === 'string' ? conversationId.trim() : undefined,
    userId: req.user?._id || null,
    message,
    language: typeof language === 'string' ? language : undefined,
    productId: typeof productId === 'string' ? productId.trim() : undefined,
    variantId: typeof variantId === 'string' ? variantId.trim() : undefined,
    compareProductIds: Array.isArray(compareProductIds) ? compareProductIds.map((id) => String(id).trim()).filter(Boolean) : undefined
  });
  ApiResponse.success(res, 'Chatbot response generated', result);
});

const history = catchAsync(async (req, res) => {
  const conversation = await chatbotService.getConversationForUser(req.params.conversationId, req.user._id);
  ApiResponse.success(res, 'Chat history fetched', conversation);
});

const getSettings = catchAsync(async (_req, res) => {
  const settings = await chatbotService.getSettings();
  ApiResponse.success(res, 'Chatbot settings fetched', settings);
});

const updateSettings = catchAsync(async (req, res) => {
  const settings = await chatbotService.updateSettings(req.body || {});
  ApiResponse.success(res, 'Chatbot settings updated', settings);
});

module.exports = { getConfig, message, history, getSettings, updateSettings };
