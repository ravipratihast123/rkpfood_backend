/**
 * @file Seller <-> Admin Chat Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const chatService = require('../services/chat.service');

const getSellerThread = catchAsync(async (req, res) => {
  const thread = await chatService.getOrCreateSellerThread(req.user._id);
  ApiResponse.success(res, 'Conversation fetched', thread);
});

const listThreads = catchAsync(async (req, res) => {
  const result = await chatService.listThreadsForAdmin(req.query);
  ApiResponse.success(res, 'Conversations fetched', result.threads, 200, result.pagination);
});

const getMessages = catchAsync(async (req, res) => {
  const result = await chatService.getMessages(req.params.id, req.user, req.query);
  ApiResponse.success(res, 'Messages fetched', result);
});

const sendMessage = catchAsync(async (req, res) => {
  const result = await chatService.sendMessage(req.params.id, req.user, req.body.message);
  ApiResponse.success(res, 'Message sent', result, 201);
});

const markRead = catchAsync(async (req, res) => {
  const thread = await chatService.markRead(req.params.id, req.user);
  ApiResponse.success(res, 'Conversation marked as read', thread);
});

module.exports = { getSellerThread, listThreads, getMessages, sendMessage, markRead };
