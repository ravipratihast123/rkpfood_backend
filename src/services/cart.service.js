/**
 * @file Cart Service
 */
const { Cart, Product } = require('../models');
const ApiError = require('../utils/apiError');

const PRODUCT_POPULATE = {
  path: 'items.product',
  select: 'name slug images price compareAtPrice discount stock status approvalStatus seller variants',
  populate: { path: 'seller', select: 'businessName' }
};

const getCart = async (userId) => {
  let cart = await Cart.findOne({ user: userId })
    .populate(PRODUCT_POPULATE)
    .populate({
      path: 'savedItems.product',
      select: 'name slug images price compareAtPrice discount stock status approvalStatus seller variants',
      populate: { path: 'seller', select: 'businessName' }
    });
  if (!cart) {
    cart = await Cart.create({ user: userId, items: [] });
  }
  return cart;
};

/**
 * Variants are stored as { name, option } subdocuments that default to nulls,
 * so compare them by value instead of by object identity/JSON shape.
 */
const variantKey = (variant) => {
  const name = variant && variant.name ? String(variant.name).trim().toLowerCase() : '';
  const option = variant && variant.option ? String(variant.option).trim().toLowerCase() : '';
  return `${name}|${option}`;
};

const hasVariantOptions = (product) =>
  Array.isArray(product.variants) && product.variants.some((g) => (g.options || []).length > 0);

/** Resolve a variant option id or { name, option } selection to the real option. */
const resolveVariantSelection = (product, selection) => {
  if (!selection) return null;
  const groups = Array.isArray(product.variants) ? product.variants : [];
  if (typeof selection === 'string') {
    for (const group of groups) {
      const option = (group.options || []).find((o) => String(o._id) === String(selection));
      if (option) return { variant: { name: group.name, option: option.name }, option };
    }
    return null;
  }
  if (typeof selection === 'object') {
    const gName = selection.name ? String(selection.name).trim().toLowerCase() : '';
    const oName = selection.option ? String(selection.option).trim().toLowerCase() : '';
    if (!gName && !oName) return null;
    for (const group of groups) {
      if (gName && String(group.name || '').trim().toLowerCase() !== gName) continue;
      const option = (group.options || []).find(
        (o) => !oName || String(o.name || '').trim().toLowerCase() === oName
      );
      if (option) return { variant: { name: group.name, option: option.name }, option };
    }
  }
  return null;
};

const isEmptySelection = (selection) => {
  if (!selection) return true;
  if (typeof selection !== 'object') return false;
  return !selection.name && !selection.option && !selection._id && !selection.id;
};

const resolveForProduct = (product, selection) => {
  if (isEmptySelection(selection)) {
    if (hasVariantOptions(product)) {
      throw ApiError.badRequest('Please select a product variant');
    }
    return null;
  }
  const resolved = resolveVariantSelection(product, selection);
  if (!resolved) throw ApiError.badRequest('Selected variant is not available');
  return resolved;
};

/**
 * Merges cart rows that describe the same product + variant, so a product can
 * never appear twice in the cart.
 */
const consolidateCartItems = (cart) => {
  const seen = new Map();
  const duplicates = [];

  cart.items.forEach((item) => {
    const key = `${item.product.toString()}::${variantKey(item.variant)}`;
    const existing = seen.get(key);

    if (existing) {
      existing.quantity += item.quantity;
      duplicates.push(item._id);
    } else {
      seen.set(key, item);
    }
  });

  duplicates.forEach((id) => cart.items.pull(id));
  return duplicates.length > 0;
};

const addToCart = async (userId, productId, quantity = 1, variantSelection = null) => {
  const product = await Product.findById(productId);
  if (!product) throw ApiError.notFound('Product not found');
  if (!product.isPurchasable()) throw ApiError.badRequest('Product is not available for purchase');

  const resolved = resolveForProduct(product, variantSelection);
  const availableStock = resolved ? resolved.option.stock : product.stock;
  const unitPrice = resolved ? resolved.option.price : product.calculateEffectivePrice();
  const variantData = resolved ? resolved.variant : {};
  if (availableStock < quantity) throw ApiError.badRequest(`Only ${availableStock} items available`);

  let cart = await Cart.findOne({ user: userId });
  if (!cart) cart = await Cart.create({ user: userId, items: [] });

  const existingIdx = cart.items.findIndex(
    (item) =>
      item.product.toString() === String(productId) &&
      variantKey(item.variant) === variantKey(variantData)
  );

  if (existingIdx >= 0) {
    const newQty = cart.items[existingIdx].quantity + quantity;
    if (newQty > availableStock) throw ApiError.badRequest(`Only ${availableStock} items available`);
    cart.items[existingIdx].quantity = newQty;
    cart.items[existingIdx].price = unitPrice;
  } else {
    cart.items.push({
      product: productId,
      quantity,
      price: unitPrice,
      variant: variantData
    });
  }

  consolidateCartItems(cart);

  await cart.save();
  return getCart(userId);
};

const updateCartItem = async (userId, itemId, quantity) => {
  const cart = await Cart.findOne({ user: userId });
  if (!cart) throw ApiError.notFound('Cart not found');

  let item = cart.items.id(itemId);
  if (!item) {
    item = cart.items.find((i) => i.product.toString() === String(itemId));
  }
  if (!item) throw ApiError.notFound('Cart item not found');

  const product = await Product.findById(item.product);
  if (!product) throw ApiError.notFound('Product no longer exists');

  const resolved = resolveForProduct(product, item.variant);
  const availableStock = resolved ? resolved.option.stock : product.stock;
  const unitPrice = resolved ? resolved.option.price : product.calculateEffectivePrice();
  if (quantity > availableStock) throw ApiError.badRequest(`Only ${availableStock} items available`);

  if (quantity <= 0) {
    cart.items.pull(item._id);
  } else {
    item.quantity = quantity;
    item.price = unitPrice;
  }

  await cart.save();
  return getCart(userId);
};

const removeFromCart = async (userId, itemId) => {
  const cart = await Cart.findOne({ user: userId });
  if (!cart) throw ApiError.notFound('Cart not found');
  const item = cart.items.id(itemId) || cart.items.find((i) => i.product.toString() === String(itemId));
  if (item) {
    cart.items.pull(item._id);
  }
  await cart.save();
  return getCart(userId);
};

const clearCart = async (userId) => {
  await Cart.findOneAndUpdate({ user: userId }, { items: [] });
  return { items: [] };
};

const findLineItem = (list, itemId) =>
  list.id(itemId) || list.find((i) => i.product.toString() === String(itemId));

/** Move a cart line to "Saved for later" without losing its variant. */
const saveForLater = async (userId, itemId) => {
  const cart = await Cart.findOne({ user: userId });
  if (!cart) throw ApiError.notFound('Cart not found');

  const item = findLineItem(cart.items, itemId);
  if (!item) throw ApiError.notFound('Cart item not found');

  const key = `${item.product.toString()}::${variantKey(item.variant)}`;
  const existing = cart.savedItems.find(
    (s) => `${s.product.toString()}::${variantKey(s.variant)}` === key
  );

  if (existing) {
    existing.quantity += item.quantity;
    existing.price = item.price;
  } else {
    cart.savedItems.push({
      product: item.product,
      quantity: item.quantity,
      price: item.price,
      variant: item.variant || {}
    });
  }

  cart.items.pull(item._id);
  await cart.save();
  return getCart(userId);
};

/** Move a saved line back into the active cart after checking stock. */
const moveToCart = async (userId, itemId) => {
  const cart = await Cart.findOne({ user: userId });
  if (!cart) throw ApiError.notFound('Cart not found');

  const item = findLineItem(cart.savedItems, itemId);
  if (!item) throw ApiError.notFound('Saved item not found');

  const product = await Product.findById(item.product);
  if (!product) throw ApiError.notFound('Product no longer exists');
  if (!product.isPurchasable()) {
    throw ApiError.badRequest('Product is not available for purchase');
  }

  const resolved = resolveForProduct(product, item.variant);
  const availableStock = resolved ? resolved.option.stock : product.stock;
  const unitPrice = resolved ? resolved.option.price : product.calculateEffectivePrice();

  const key = `${item.product.toString()}::${variantKey(item.variant)}`;
  const existing = cart.items.find(
    (i) => `${i.product.toString()}::${variantKey(i.variant)}` === key
  );
  const targetQty = (existing ? existing.quantity : 0) + item.quantity;
  if (targetQty > availableStock) {
    throw ApiError.badRequest(`Only ${availableStock} items available`);
  }

  if (existing) {
    existing.quantity = targetQty;
    existing.price = unitPrice;
  } else {
    cart.items.push({
      product: item.product,
      quantity: item.quantity,
      price: unitPrice,
      variant: item.variant || {}
    });
  }

  cart.savedItems.pull(item._id);
  await cart.save();
  return getCart(userId);
};

const removeSavedItem = async (userId, itemId) => {
  const cart = await Cart.findOne({ user: userId });
  if (!cart) throw ApiError.notFound('Cart not found');
  const item = findLineItem(cart.savedItems, itemId);
  if (item) cart.savedItems.pull(item._id);
  await cart.save();
  return getCart(userId);
};

const getCartCount = async (userId) => {
  const cart = await Cart.findOne({ user: userId });
  if (!cart) return 0;
  return cart.items.reduce((sum, item) => sum + item.quantity, 0);
};

const validateCart = async (userId) => {
  const cart = await getCart(userId);
  const validItems = [];
  const invalidItems = [];
  const priceChanges = [];

  for (const item of cart.items) {
    const product = item.product;
    if (!product || !product.isPurchasable || !product.isPurchasable()) {
      invalidItems.push({ itemId: item._id, reason: 'Product unavailable' });
      continue;
    }
    let resolved = null;
    try {
      resolved = resolveForProduct(product, item.variant);
    } catch (_) {
      invalidItems.push({ itemId: item._id, reason: 'Selected variant unavailable' });
      continue;
    }
    const availableStock = resolved ? resolved.option.stock : product.stock;
    const currentPrice = resolved ? resolved.option.price : product.calculateEffectivePrice();
    if (item.quantity > availableStock) {
      invalidItems.push({ itemId: item._id, reason: `Only ${availableStock} available`, availableStock });
      continue;
    }
    if (currentPrice !== item.price) {
      priceChanges.push({ itemId: item._id, oldPrice: item.price, newPrice: currentPrice });
    }
    validItems.push(item);
  }

  return { valid: invalidItems.length === 0, items: validItems, invalidItems, priceChanges };
};

module.exports = {
  getCart, addToCart, updateCartItem, removeFromCart, clearCart, getCartCount, validateCart,
  saveForLater, moveToCart, removeSavedItem
};
