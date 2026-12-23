/**
 * @file Seller Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const sellerService = require('../services/seller.service');

const getSellerProfile = catchAsync(async (req, res) => {
  const seller = await sellerService.getSellerProfile(req.seller._id);
  ApiResponse.success(res, 'Seller profile fetched', seller);
});

const updateSellerProfile = catchAsync(async (req, res) => {
  const seller = await sellerService.updateSellerProfile(req.seller._id, req.body);
  ApiResponse.success(res, 'Seller profile updated', seller);
});

const uploadSellerLogo = catchAsync(async (req, res) => {
  const result = await sellerService.uploadSellerLogo(req.seller._id, req.file);
  ApiResponse.success(res, 'Logo uploaded', result);
});

const uploadSellerBanner = catchAsync(async (req, res) => {
  const result = await sellerService.uploadSellerBanner(req.seller._id, req.file);
  ApiResponse.success(res, 'Banner uploaded', result);
});

const uploadSellerDocument = catchAsync(async (req, res) => {
  const result = await sellerService.uploadSellerDocument(req.seller._id, req.file, req.body.documentType);
  ApiResponse.success(res, 'Document uploaded', result);
});

const deleteSellerDocument = catchAsync(async (req, res) => {
  const seller = await sellerService.deleteSellerDocument(req.seller._id, req.params.documentId);
  ApiResponse.success(res, 'Document deleted', seller);
});

const getDocumentAccess = catchAsync(async (req, res) => {
  const result = await sellerService.getDocumentAccessUrl(req.params.id || req.seller._id, req.params.documentId);
  ApiResponse.success(res, 'Document access URL generated', result);
});

const getSellerDashboard = catchAsync(async (req, res) => {
  const dashboard = await sellerService.getSellerDashboard(req.seller._id);
  ApiResponse.success(res, 'Dashboard data fetched', dashboard);
});

const getSellerAnalytics = catchAsync(async (req, res) => {
  const analytics = await sellerService.getSellerAnalytics(req.seller._id, req.query);
  ApiResponse.success(res, 'Analytics fetched', analytics);
});

const updateBankDetails = catchAsync(async (req, res) => {
  const bankDetails = {
    ...req.body,
    branch: req.body.branch || req.body.branchName || ''
  };
  const seller = await sellerService.updateSellerProfile(req.seller._id, { bankDetails });
  ApiResponse.success(res, 'Bank details updated', seller);
});

const submitKyc = catchAsync(async (req, res) => {
  const seller = await sellerService.submitKyc(req.seller._id);
  ApiResponse.success(res, 'KYC submitted for verification', seller);
});

const saveKycDraft = catchAsync(async (req, res) => {
  const seller = await sellerService.saveKycDraft(req.seller._id, req.body);
  ApiResponse.success(res, 'KYC draft saved', seller);
});

// Admin endpoints
const getSellers = catchAsync(async (req, res) => {
  const { status, approvalStatus, search, isBlocked, kycStatus, subscriptionStatus } = req.query;
  const filters = {};
  if (approvalStatus || status) filters.approvalStatus = approvalStatus || status;
  if (search) filters.search = search;
  if (kycStatus) filters.kycStatus = kycStatus;
  if (subscriptionStatus) filters.subscriptionStatus = subscriptionStatus;
  if (isBlocked !== undefined) filters.isActive = isBlocked !== 'true';
  const result = await sellerService.getSellers(filters, req.query);
  ApiResponse.success(res, 'Sellers fetched', result.sellers || result.data || [], 200, result.pagination);
});

const getKycStats = catchAsync(async (req, res) => {
  const { Seller } = require('../models');
  const stats = await Seller.aggregate([
    { $group: { _id: '$kycStatus', count: { $sum: 1 } } }
  ]);
  const map = {};
  stats.forEach((s) => { map[s._id || 'not_submitted'] = s.count; });
  ApiResponse.success(res, 'KYC stats fetched', map);
});

const getSellerById = catchAsync(async (req, res) => {
  const seller = await sellerService.getSellerProfile(req.params.id);
  ApiResponse.success(res, 'Seller fetched', seller);
});

const verifyKyc = catchAsync(async (req, res) => {
  const seller = await sellerService.verifyKyc(req.params.id, req.user._id, req.body?.note);
  ApiResponse.success(res, 'Seller KYC verified', seller);
});

const rejectKyc = catchAsync(async (req, res) => {
  const seller = await sellerService.rejectKyc(req.params.id, req.user._id, req.body?.reason || req.body?.note);
  ApiResponse.success(res, 'Seller KYC rejected', seller);
});

const requestResubmission = catchAsync(async (req, res) => {
  const seller = await sellerService.requestResubmission(req.params.id, req.user._id, req.body?.note || req.body?.reason, req.body?.documentIds);
  ApiResponse.success(res, 'Resubmission requested', seller);
});

const reviewDocument = catchAsync(async (req, res) => {
  const seller = await sellerService.reviewSellerDocument(req.params.id, req.params.documentId, req.body?.status || 'pending', req.user._id, req.body?.reason);
  ApiResponse.success(res, 'Document reviewed', seller);
});

const retryKycEmail = catchAsync(async (req, res) => {
  const event = await sellerService.retryKycApprovalEmail(req.params.id);
  ApiResponse.success(res, 'KYC email retry processed', event);
});

const approveSeller = catchAsync(async (req, res) => {
  const seller = await sellerService.approveSeller(req.params.id, req.user._id, req.body?.note);
  ApiResponse.success(res, 'Seller approved', seller);
});

const rejectSeller = catchAsync(async (req, res) => {
  const seller = await sellerService.rejectSeller(req.params.id, req.user._id, req.body.reason);
  ApiResponse.success(res, 'Seller rejected', seller);
});

const blockSeller = catchAsync(async (req, res) => {
  const seller = await sellerService.blockSeller(req.params.id, req.user._id, req.body.reason);
  ApiResponse.success(res, 'Seller blocked', seller);
});

const unblockSeller = catchAsync(async (req, res) => {
  const seller = await sellerService.unblockSeller(req.params.id, req.user._id, req.body?.reason);
  ApiResponse.success(res, 'Seller unblocked', seller);
});

const getSellerCustomers = catchAsync(async (req, res) => {
  const result = await sellerService.getSellerCustomers(req.seller._id, {
    status: req.query.status,
    search: req.query.search,
    startDate: req.query.startDate,
    endDate: req.query.endDate
  }, req.query);
  ApiResponse.success(res, 'Customers fetched', result.customers, 200, result.pagination);
});

const getSellerCustomerStats = catchAsync(async (req, res) => {
  const stats = await sellerService.getSellerCustomerStats(req.seller._id);
  ApiResponse.success(res, 'Customer stats fetched', stats);
});

const getSellerCustomerDetails = catchAsync(async (req, res) => {
  const details = await sellerService.getSellerCustomerDetails(req.seller._id, req.params.customerId, req.user._id);
  ApiResponse.success(res, 'Customer details fetched', details);
});

const getSellerAdminStats = catchAsync(async (req, res) => {
  const stats = await sellerService.getSellerAdminStats();
  ApiResponse.success(res, 'Seller stats fetched', stats);
});

const getSellerPayouts = catchAsync(async (req, res) => {
  const payouts = await sellerService.getSellerPayouts(req.seller._id, req.query);
  ApiResponse.success(res, 'Payouts fetched', payouts.transactions || payouts.data || [], 200, payouts.pagination);
});

const getSellerCommission = catchAsync(async (req, res) => {
  const commission = await sellerService.getSellerCommission(req.seller._id, req.query);
  ApiResponse.success(res, 'Commission data fetched', commission);
});

module.exports = {
  getSellerProfile, updateSellerProfile, uploadSellerLogo, uploadSellerBanner,
  uploadSellerDocument, deleteSellerDocument, getDocumentAccess, submitKyc, saveKycDraft, getSellerDashboard, getSellerAnalytics, updateBankDetails,
  getSellers, getSellerById, approveSeller, verifyKyc, rejectKyc, requestResubmission, reviewDocument, retryKycEmail, getKycStats, rejectSeller, blockSeller, unblockSeller,
  getSellerPayouts, getSellerCommission,
  getSellerCustomers, getSellerCustomerStats, getSellerCustomerDetails, getSellerAdminStats
};
