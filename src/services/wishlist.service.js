/**
 * @file Wishlist Service
 */
const { Wishlist, User } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');

const getWishlist = async (userId, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const user = await User.findById(userId).populate({
    path: 'wishlist',
    select: 'name slug images price compareAtPrice discount rating reviewCount stock status',
    options: { skip, limit, sort: { createdAt: -1 } }
  });
  if (!user) throw ApiError.notFound('User not found');
  const items = user.wishlist || [];
  return { data: items, items, pagination: calculatePagination(page, limit, items.length) };
};

const addToWishlist = async (userId, productId) => {
  const user = await User.findById(userId);
  if (!user) throw ApiError.notFound('User not found');
  if (user.wishlist.includes(productId)) return user.wishlist;
  user.wishlist.push(productId);
  await user.save();
  return user.wishlist;
};

const removeFromWishlist = async (userId, productId) => {
  const user = await User.findById(userId);
  if (!user) throw ApiError.notFound('User not found');
  user.wishlist = user.wishlist.filter((id) => id.toString() !== productId.toString());
  await user.save();
  return user.wishlist;
};

const isInWishlist = async (userId, productId) => {
  const user = await User.findById(userId);
  if (!user) return false;
  return user.wishlist.some((id) => id.toString() === productId.toString());
};

const clearWishlist = async (userId) => {
  await User.findByIdAndUpdate(userId, { wishlist: [] });
  return true;
};

const getWishlistCount = async (userId) => {
  const user = await User.findById(userId);
  return user ? user.wishlist.length : 0;
};

module.exports = { getWishlist, addToWishlist, removeFromWishlist, isInWishlist, clearWishlist, getWishlistCount };
