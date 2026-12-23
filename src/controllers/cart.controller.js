/**
 * @file Cart Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const cartService = require('../services/cart.service');

const getCart = catchAsync(async (req, res) => {
  const cart = await cartService.getCart(req.user._id);
  ApiResponse.success(res, 'Cart fetched', cart);
});

const addToCart = catchAsync(async (req, res) => {
  const { productId, quantity, variantId, variant } = req.body;
  const cart = await cartService.addToCart(req.user._id, productId, quantity, variantId || variant || null);
  ApiResponse.success(res, 'Item added to cart', cart);
});

const updateCartItem = catchAsync(async (req, res) => {
  const itemId = req.params.itemId || req.body.itemId || req.body.productId;
  const quantity = req.body.quantity;
  const cart = await cartService.updateCartItem(req.user._id, itemId, quantity);
  ApiResponse.success(res, 'Cart item updated', cart);
});

const removeFromCart = catchAsync(async (req, res) => {
  const itemId = req.params.itemId || req.body.itemId || req.body.productId;
  const cart = await cartService.removeFromCart(req.user._id, itemId);
  ApiResponse.success(res, 'Item removed from cart', cart);
});

const clearCart = catchAsync(async (req, res) => {
  await cartService.clearCart(req.user._id);
  ApiResponse.success(res, 'Cart cleared');
});

const getCartCount = catchAsync(async (req, res) => {
  const count = await cartService.getCartCount(req.user._id);
  ApiResponse.success(res, 'Cart count fetched', { count });
});

const validateCart = catchAsync(async (req, res) => {
  const result = await cartService.validateCart(req.user._id);
  ApiResponse.success(res, 'Cart validated', result);
});

const saveForLater = catchAsync(async (req, res) => {
  const itemId = req.params.itemId || req.body.itemId || req.body.productId;
  const cart = await cartService.saveForLater(req.user._id, itemId);
  ApiResponse.success(res, 'Item saved for later', cart);
});

const moveToCart = catchAsync(async (req, res) => {
  const itemId = req.params.itemId || req.body.itemId || req.body.productId;
  const cart = await cartService.moveToCart(req.user._id, itemId);
  ApiResponse.success(res, 'Item moved to cart', cart);
});

const removeSavedItem = catchAsync(async (req, res) => {
  const itemId = req.params.itemId || req.body.itemId || req.body.productId;
  const cart = await cartService.removeSavedItem(req.user._id, itemId);
  ApiResponse.success(res, 'Saved item removed', cart);
});

module.exports = {
  getCart, addToCart, updateCartItem, removeFromCart, clearCart, getCartCount, validateCart,
  saveForLater, moveToCart, removeSavedItem
};
