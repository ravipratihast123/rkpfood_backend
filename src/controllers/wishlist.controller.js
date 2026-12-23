/**
 * @file Wishlist Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const wishlistService = require('../services/wishlist.service');

const getWishlist = catchAsync(async (req, res) => {
  const result = await wishlistService.getWishlist(req.user._id, req.query);
  ApiResponse.success(res, 'Wishlist fetched', result.data, 200, result.pagination);
});

const addToWishlist = catchAsync(async (req, res) => {
  const wishlist = await wishlistService.addToWishlist(req.user._id, req.body.productId);
  ApiResponse.success(res, 'Product added to wishlist', wishlist, 201);
});

const removeFromWishlist = catchAsync(async (req, res) => {
  const productId = req.params.productId || req.body.productId;
  await wishlistService.removeFromWishlist(req.user._id, productId);
  ApiResponse.success(res, 'Product removed from wishlist');
});

const isInWishlist = catchAsync(async (req, res) => {
  const result = await wishlistService.isInWishlist(req.user._id, req.params.productId);
  ApiResponse.success(res, 'Wishlist status fetched', { isInWishlist: result });
});

const clearWishlist = catchAsync(async (req, res) => {
  await wishlistService.clearWishlist(req.user._id);
  ApiResponse.success(res, 'Wishlist cleared');
});

const getWishlistCount = catchAsync(async (req, res) => {
  const count = await wishlistService.getWishlistCount(req.user._id);
  ApiResponse.success(res, 'Wishlist count fetched', { count });
});

module.exports = { getWishlist, addToWishlist, removeFromWishlist, isInWishlist, clearWishlist, getWishlistCount };
