/**
 * @file Review Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const reviewService = require('../services/review.service');

const createReview = catchAsync(async (req, res) => {
  if (req.files && req.files.length > 0) {
    const uploadService = require('../services/upload.service');
    req.body.images = await uploadService.uploadMultipleImages(req.files, 'reviews');
  }
  if (!req.body.product && req.body.productId) {
    req.body.product = req.body.productId;
  }
  const review = await reviewService.createReview(req.user._id, req.body);
  ApiResponse.success(res, 'Review submitted', review, 201);
});

const updateReview = catchAsync(async (req, res) => {
  if (req.files && req.files.length > 0) {
    const uploadService = require('../services/upload.service');
    req.body.images = await uploadService.uploadMultipleImages(req.files, 'reviews');
  }
  const review = await reviewService.updateReview(req.params.id, req.user._id, req.body);
  ApiResponse.success(res, 'Review updated', review);
});

const deleteReview = catchAsync(async (req, res) => {
  await reviewService.deleteReview(req.params.id, req.user._id);
  ApiResponse.success(res, 'Review deleted');
});

const getProductReviews = catchAsync(async (req, res) => {
  const result = await reviewService.getProductReviews(req.params.productId, req.query);
  ApiResponse.success(res, 'Reviews fetched', result.data || result.reviews, 200, result.pagination);
});

const getReviewStats = catchAsync(async (req, res) => {
  const stats = await reviewService.getReviewStats(req.params.productId);
  ApiResponse.success(res, 'Review stats fetched', stats);
});

module.exports = { createReview, updateReview, deleteReview, getProductReviews, getReviewStats };
