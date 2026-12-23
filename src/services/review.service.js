/**
 * @file Review Service
 */
const { Review, Product, Order } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');

const recalculateProductRating = async (productId) => {
  const mongoose = require('mongoose');
  const targetId = mongoose.Types.ObjectId.isValid(productId)
    ? new mongoose.Types.ObjectId(productId)
    : productId;
  const stats = await Review.aggregate([
    { $match: { product: targetId, isApproved: true } },
    { $group: { _id: null, avgRating: { $avg: '$rating' }, count: { $sum: 1 } } }
  ]);
  const avg = stats.length > 0 ? Math.round(stats[0].avgRating * 10) / 10 : 0;
  const count = stats.length > 0 ? stats[0].count : 0;
  await Product.findByIdAndUpdate(productId, { rating: avg, reviewCount: count });
};

const createReview = async (userId, data) => {
  const productId = data.product || data.productId;
  const rating = Number(data.rating);
  const { title, comment, images } = data;
  const existingReview = await Review.findOne({ user: userId, product: productId });
  if (existingReview) throw ApiError.conflict('You have already reviewed this product');

  const delivered = await Order.findOne({
    user: userId,
    'items.product': productId,
    status: 'delivered'
  });
  if (!delivered) throw ApiError.forbidden('You can only review products you have received');

  const review = await Review.create({
    user: userId,
    product: productId,
    order: delivered._id,
    rating,
    title,
    comment,
    images: images || [],
    isVerifiedPurchase: true,
    isApproved: true
  });
  await recalculateProductRating(productId);
  return review;
};

const updateReview = async (reviewId, userId, data) => {
  const review = await Review.findOne({ _id: reviewId, user: userId });
  if (!review) throw ApiError.notFound('Review not found');
  if (data.rating) review.rating = data.rating;
  if (data.title) review.title = data.title;
  if (data.comment) review.comment = data.comment;
  if (data.images) review.images = data.images;
  await review.save();
  await recalculateProductRating(review.product);
  return review;
};

const deleteReview = async (reviewId, userId) => {
  const review = await Review.findOne({ _id: reviewId, user: userId });
  if (!review) throw ApiError.notFound('Review not found');
  const productId = review.product;
  await Review.findByIdAndDelete(reviewId);
  await recalculateProductRating(productId);
  return true;
};

const getProductReviews = async (productId, query = {}, sort = 'newest') => {
  const { page, limit, skip } = getPagination(query);
  let sortOption = { createdAt: -1 };
  if (sort === 'rating_high') sortOption = { rating: -1 };
  if (sort === 'rating_low') sortOption = { rating: 1 };

  const [reviews, total] = await Promise.all([
    Review.find({ product: productId, isApproved: true })
      .populate('user', 'name profileImage')
      .sort(sortOption).skip(skip).limit(limit).lean(),
    Review.countDocuments({ product: productId, isApproved: true })
  ]);
  return { reviews, pagination: calculatePagination(page, limit, total) };
};

const getUserReviews = async (userId, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const [reviews, total] = await Promise.all([
    Review.find({ user: userId }).populate('product', 'name slug images').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Review.countDocuments({ user: userId })
  ]);
  return { reviews, pagination: calculatePagination(page, limit, total) };
};

const getReviewById = async (reviewId) => {
  const review = await Review.findById(reviewId).populate('user', 'name').populate('product', 'name slug');
  if (!review) throw ApiError.notFound('Review not found');
  return review;
};

const updateReviewStatus = async (reviewId, status) => {
  const isApproved = typeof status === 'boolean' ? status : status === 'approved';
  const review = await Review.findByIdAndUpdate(reviewId, { isApproved }, { new: true });
  if (!review) throw ApiError.notFound('Review not found');
  await recalculateProductRating(review.product);
  return review;
};

const getReviewStats = async (productId) => {
  const mongoose = require('mongoose');
  const targetId = mongoose.Types.ObjectId.isValid(productId)
    ? new mongoose.Types.ObjectId(productId)
    : productId;
  const stats = await Review.aggregate([
    { $match: { product: targetId, isApproved: true } },
    { $group: { _id: '$rating', count: { $sum: 1 } } },
    { $sort: { _id: -1 } }
  ]);
  const total = stats.reduce((sum, s) => sum + s.count, 0);
  const avgRating = total > 0 ? stats.reduce((sum, s) => sum + s._id * s.count, 0) / total : 0;
  const distribution = {};
  for (let i = 1; i <= 5; i++) {
    const found = stats.find((s) => s._id === i);
    distribution[i] = found ? found.count : 0;
  }
  return {
    average: Math.round(avgRating * 10) / 10,
    averageRating: Math.round(avgRating * 10) / 10,
    total,
    totalReviews: total,
    distribution
  };
};

module.exports = { createReview, updateReview, deleteReview, getProductReviews, getUserReviews, getReviewById, updateReviewStatus, getReviewStats };
