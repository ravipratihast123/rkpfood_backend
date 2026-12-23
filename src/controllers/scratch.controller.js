/**
 * @file Scratch & Cashback Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const scratchCashbackService = require('../services/scratchCashback.service');

// Customer endpoints
const getMyScratchCards = catchAsync(async (req, res) => {
  const data = await scratchCashbackService.getCustomerScratchCards(req.user._id);
  ApiResponse.success(res, 'Scratch cards fetched', data);
});

const updateScratchProgress = catchAsync(async (req, res) => {
  const card = await scratchCashbackService.updateScratchProgress(
    req.user._id,
    req.params.id,
    req.body?.progress ?? 0
  );
  ApiResponse.success(res, 'Scratch progress updated', card);
});

const revealScratchCard = catchAsync(async (req, res) => {
  const result = await scratchCashbackService.revealScratchCard(req.user._id, req.params.id);
  ApiResponse.success(res, 'Scratch card revealed', result);
});

const getMyCashback = catchAsync(async (req, res) => {
  const list = await scratchCashbackService.getCustomerCashback(
    req.user._id,
    req.query.status || null
  );
  ApiResponse.success(res, 'Cashback history fetched', list);
});

// Admin endpoints
const adminCreateCampaign = catchAsync(async (req, res) => {
  const campaign = await scratchCashbackService.createCampaign(req.user._id, req.body);
  ApiResponse.success(res, 'Scratch campaign created', campaign, 201);
});

const adminUpdateCampaign = catchAsync(async (req, res) => {
  const campaign = await scratchCashbackService.updateCampaign(req.params.id, req.user._id, req.body);
  ApiResponse.success(res, 'Scratch campaign updated', campaign);
});

const adminListCampaigns = catchAsync(async (req, res) => {
  const result = await scratchCashbackService.listCampaigns(req.query, req.query);
  ApiResponse.success(res, 'Scratch campaigns fetched', result.campaigns, 200, result.pagination);
});

const adminGetCampaignStats = catchAsync(async (req, res) => {
  const stats = await scratchCashbackService.getCampaignStats(req.params.id);
  ApiResponse.success(res, 'Campaign stats fetched', stats);
});

const adminListScratchCards = catchAsync(async (req, res) => {
  const result = await scratchCashbackService.listAdminScratchCards(req.query, req.query);
  ApiResponse.success(res, 'Scratch cards fetched', result.cards, 200, result.pagination);
});

const adminListCashbackLiabilities = catchAsync(async (req, res) => {
  const result = await scratchCashbackService.listAdminCashbackLiabilities(req.query, req.query);
  ApiResponse.success(res, 'Cashback liabilities fetched', result.entries, 200, result.pagination);
});

const adminGetRewardAnalytics = catchAsync(async (req, res) => {
  const stats = await scratchCashbackService.getAdminRewardAnalytics();
  ApiResponse.success(res, 'Reward analytics fetched', stats);
});

const adminSettleEligibleCashback = catchAsync(async (req, res) => {
  const result = await scratchCashbackService.runCashbackSettlement(req.user?._id || null);
  ApiResponse.success(res, 'Cashback settlement sweep completed', result);
});

module.exports = {
  getMyScratchCards,
  updateScratchProgress,
  revealScratchCard,
  getMyCashback,
  adminCreateCampaign,
  adminUpdateCampaign,
  adminListCampaigns,
  adminGetCampaignStats,
  adminListScratchCards,
  adminListCashbackLiabilities,
  adminGetRewardAnalytics,
  adminSettleEligibleCashback
};
