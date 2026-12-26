/**
 * @file Coupon Service
 * @description Comprehensive multi-vendor coupon engine with eligible-item evaluation,
 * concurrency-safe reservations, admin analytics, bulk ops, and report exports.
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const { Coupon, CouponRedemption, Cart, Product, Order } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');

const RESERVATION_TTL_MS = 20 * 60 * 1000;

const normalizeCode = (code) => String(code || '').trim().toUpperCase();

const generateRandomCode = async (prefix = 'SAVE') => {
  const cleanPrefix = normalizeCode(prefix).replace(/[^A-Z0-9_-]/g, '').slice(0, 8) || 'SAVE';
  for (let i = 0; i < 8; i++) {
    const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const candidate = `${cleanPrefix}${suffix}`;
    // eslint-disable-next-line no-await-in-loop
    const exists = await Coupon.exists({ code: candidate });
    if (!exists) return candidate;
  }
  return `${cleanPrefix}${Date.now().toString(36).toUpperCase()}`;
};

/**
 * Map flat or nested API/validator fields onto the coupon schema.
 */
const mapCouponInput = (data = {}) => {
  const mapped = {};
  if (data.code !== undefined) mapped.code = normalizeCode(data.code);
  if (data.title !== undefined) mapped.title = String(data.title || '').trim();
  if (data.description !== undefined) mapped.description = String(data.description || '').trim();
  if (data.type !== undefined) mapped.type = data.type;
  if (data.value !== undefined) mapped.value = Number(data.value);
  if (data.stackable !== undefined) mapped.stackable = Boolean(data.stackable);
  if (data.priority !== undefined) mapped.priority = Number(data.priority) || 0;
  if (data.isActive !== undefined) mapped.isActive = Boolean(data.isActive);
  if (data.isArchived !== undefined) mapped.isArchived = Boolean(data.isArchived);

  const srcCond = data.conditions && typeof data.conditions === 'object' ? data.conditions : data;
  const conditions = {};
  if (srcCond.minOrderAmount !== undefined) conditions.minOrderAmount = Number(srcCond.minOrderAmount) || 0;
  if (srcCond.maxOrderAmount !== undefined) {
    conditions.maxOrderAmount = srcCond.maxOrderAmount === null || srcCond.maxOrderAmount === '' ? null : Number(srcCond.maxOrderAmount);
  }
  if (srcCond.maxDiscount !== undefined) {
    conditions.maxDiscount = srcCond.maxDiscount === null || srcCond.maxDiscount === '' ? null : Number(srcCond.maxDiscount);
  }
  if (srcCond.startDate !== undefined) conditions.startDate = srcCond.startDate || null;
  if (srcCond.expiryDate !== undefined) conditions.expiryDate = srcCond.expiryDate || null;
  if (srcCond.usageLimit !== undefined) {
    conditions.usageLimit = srcCond.usageLimit === null || srcCond.usageLimit === '' ? null : Number(srcCond.usageLimit);
  }
  if (srcCond.perUserLimit !== undefined) conditions.perUserLimit = Math.max(1, Number(srcCond.perUserLimit) || 1);
  if (srcCond.firstOrderOnly !== undefined) conditions.firstOrderOnly = Boolean(srcCond.firstOrderOnly);
  if (srcCond.customerSegment !== undefined) conditions.customerSegment = srcCond.customerSegment || 'all';
  if (srcCond.eligiblePaymentMethods !== undefined) {
    conditions.eligiblePaymentMethods = Array.isArray(srcCond.eligiblePaymentMethods) ? srcCond.eligiblePaymentMethods : [];
  }
  if (Object.keys(conditions).length) mapped.conditions = conditions;

  const srcApp = data.applicability && typeof data.applicability === 'object' ? data.applicability : data;
  const applicability = {};
  const prodIds = srcApp.applicableProducts !== undefined ? srcApp.applicableProducts : srcApp.products;
  const catIds = srcApp.applicableCategories !== undefined ? srcApp.applicableCategories : srcApp.categories;
  const userIds = srcApp.applicableUsers !== undefined ? srcApp.applicableUsers : srcApp.users;
  if (prodIds !== undefined) applicability.products = prodIds;
  if (catIds !== undefined) applicability.categories = catIds;
  if (userIds !== undefined) applicability.users = userIds;
  if (srcApp.seller !== undefined) applicability.seller = srcApp.seller || null;
  if (data.sellerId !== undefined) applicability.seller = data.sellerId || null;
  if (Object.keys(applicability).length) mapped.applicability = applicability;

  return mapped;
};

const releaseExpiredReservations = async (couponId = null) => {
  const filter = { status: 'reserved', expiresAt: { $lte: new Date() } };
  if (couponId) filter.coupon = couponId;
  await CouponRedemption.updateMany(filter, {
    $set: { status: 'expired', releasedAt: new Date(), releaseReason: 'Reservation expired' }
  });
};

const createCoupon = async (sellerId, data, createdBy = null) => {
  const code = normalizeCode(data.code);
  const existing = await Coupon.findOne({ code });
  if (existing) throw ApiError.conflict('Coupon code already exists');

  const mapped = mapCouponInput(data);
  if (mapped.type === 'percentage' && (mapped.value <= 0 || mapped.value > 100)) {
    throw ApiError.badRequest('Percentage discount must be between 1 and 100');
  }

  const payload = {
    ...mapped,
    code,
    createdBy: createdBy || null,
    applicability: {
      ...(mapped.applicability || {}),
      seller: sellerId || mapped.applicability?.seller || null
    }
  };
  return Coupon.create(payload);
};

const bulkCreateCoupons = async (adminId, data) => {
  const count = Math.min(100, Math.max(1, Number(data.count) || 5));
  const prefix = normalizeCode(data.prefix || 'BULK').replace(/[^A-Z0-9_-]/g, '') || 'BULK';
  const created = [];

  for (let i = 0; i < count; i++) {
    // eslint-disable-next-line no-await-in-loop
    const code = await generateRandomCode(prefix);
    // eslint-disable-next-line no-await-in-loop
    const doc = await createCoupon(null, { ...data, code }, adminId);
    created.push(doc);
  }
  return created;
};

const duplicateCoupon = async (couponId, newCode = null, adminId = null) => {
  const source = await Coupon.findById(couponId).lean();
  if (!source) throw ApiError.notFound('Coupon not found');

  const code = newCode ? normalizeCode(newCode) : await generateRandomCode(source.code.slice(0, 6));
  const exists = await Coupon.exists({ code });
  if (exists) throw ApiError.conflict('Coupon code already exists');

  return Coupon.create({
    code,
    title: source.title ? `${source.title} (Copy)` : `${code}`,
    description: source.description,
    type: source.type,
    value: source.value,
    conditions: source.conditions,
    applicability: source.applicability,
    stackable: source.stackable,
    priority: source.priority,
    isActive: false,
    isArchived: false,
    createdBy: adminId || source.createdBy || null
  });
};

const updateCoupon = async (couponId, sellerId, data) => {
  const filter = { _id: couponId };
  if (sellerId) filter['applicability.seller'] = sellerId;
  const coupon = await Coupon.findOne(filter);
  if (!coupon) throw ApiError.notFound('Coupon not found');

  const mapped = mapCouponInput(data);
  if (mapped.code && mapped.code !== coupon.code) {
    const dup = await Coupon.exists({ code: mapped.code, _id: { $ne: coupon._id } });
    if (dup) throw ApiError.conflict('Coupon code already exists');
  }

  for (const key of ['code', 'title', 'description', 'type', 'value', 'stackable', 'priority', 'isActive', 'isArchived']) {
    if (mapped[key] !== undefined) coupon[key] = mapped[key];
  }
  if (mapped.conditions) {
    Object.assign(coupon.conditions, mapped.conditions);
  }
  if (mapped.applicability) {
    if (mapped.applicability.products !== undefined) coupon.applicability.products = mapped.applicability.products;
    if (mapped.applicability.categories !== undefined) coupon.applicability.categories = mapped.applicability.categories;
    if (mapped.applicability.users !== undefined) coupon.applicability.users = mapped.applicability.users;
    if (!sellerId && mapped.applicability.seller !== undefined) {
      coupon.applicability.seller = mapped.applicability.seller;
    }
  }
  await coupon.save();
  return coupon;
};

const setCouponStatus = async (couponId, isActive) => {
  const coupon = await Coupon.findByIdAndUpdate(
    couponId,
    { $set: { isActive: Boolean(isActive), ...(isActive ? { isArchived: false } : {}) } },
    { new: true }
  );
  if (!coupon) throw ApiError.notFound('Coupon not found');
  return coupon;
};

const deleteCoupon = async (couponId, sellerId = null, { forceDelete = false } = {}) => {
  const filter = { _id: couponId };
  if (sellerId) filter['applicability.seller'] = sellerId;
  const coupon = await Coupon.findOne(filter);
  if (!coupon) throw ApiError.notFound('Coupon not found');

  const redemptionCount = await CouponRedemption.countDocuments({ coupon: coupon._id, status: 'redeemed' });
  if (!forceDelete && (coupon.usedCount > 0 || redemptionCount > 0)) {
    coupon.isActive = false;
    coupon.isArchived = true;
    await coupon.save();
    return { archived: true, deleted: false, coupon };
  }

  await Coupon.deleteOne({ _id: coupon._id });
  return { archived: false, deleted: true };
};

const getCouponByCode = async (code) => {
  const normalized = normalizeCode(code);
  const coupon = await Coupon.findOne({ code: normalized, isArchived: { $ne: true } });
  if (!coupon) throw ApiError.notFound('Invalid coupon code');
  if (!coupon.isActive) throw ApiError.badRequest('This coupon is currently inactive');

  const now = new Date();
  const cond = coupon.conditions || {};
  if (cond.startDate && now < cond.startDate) {
    throw ApiError.badRequest('This coupon is not yet active');
  }
  if (cond.expiryDate && now > cond.expiryDate) {
    throw ApiError.badRequest('This coupon has expired');
  }
  return coupon;
};

/**
 * Hydrate product/category/seller metadata for line items if needed.
 */
const resolveItemsMetadata = async (items = []) => {
  if (!Array.isArray(items) || items.length === 0) return [];
  const productIds = items
    .map((i) => i.product || i.productId || (i.product?._id))
    .filter(Boolean)
    .map((id) => String(id));
  const uniqueIds = [...new Set(productIds)];
  const docs = uniqueIds.length
    ? await Product.find({ _id: { $in: uniqueIds } })
        .select('seller category subcategory price')
        .lean()
    : [];
  const byId = new Map(docs.map((d) => [String(d._id), d]));

  return items.map((item) => {
    const pid = String(item.product?._id || item.product || item.productId || '');
    const p = byId.get(pid);
    const qty = Math.max(1, Number(item.quantity) || 1);
    const unitPrice = Number(item.price) || Number(p?.price) || 0;
    const lineSubtotal = Number(item.lineSubtotal) || unitPrice * qty;
    return {
      productId: pid,
      sellerId: String(item.seller?._id || item.seller || p?.seller || ''),
      categoryId: String(item.category?._id || item.category || p?.category || ''),
      quantity: qty,
      unitPrice,
      lineSubtotal
    };
  });
};

const evaluateEligibility = async ({
  coupon,
  userId,
  cartTotal,
  items = null,
  paymentMethod = null,
  sellerId = null,
  reservationId = null,
  excludeUserReservations = false
}) => {
  const cond = coupon.conditions || {};
  const app = coupon.applicability || {};
  const now = new Date();

  if (!coupon.isActive || coupon.isArchived) {
    return { eligible: false, reason: 'This coupon is currently inactive', eligibleSubtotal: 0, discount: 0 };
  }
  if (cond.startDate && now < cond.startDate) {
    return { eligible: false, reason: 'Coupon is not yet active', eligibleSubtotal: 0, discount: 0 };
  }
  if (cond.expiryDate && now > cond.expiryDate) {
    return { eligible: false, reason: 'Coupon has expired', eligibleSubtotal: 0, discount: 0 };
  }

  await releaseExpiredReservations(coupon._id);

  const activeReservedTotal = await CouponRedemption.countDocuments({
    coupon: coupon._id,
    status: 'reserved',
    expiresAt: { $gt: now }
  });
  const effectiveUsedCount = (coupon.usedCount || 0) + activeReservedTotal;
  if (cond.usageLimit !== null && cond.usageLimit !== undefined && effectiveUsedCount >= cond.usageLimit) {
    return { eligible: false, reason: 'Coupon usage limit reached', eligibleSubtotal: 0, discount: 0 };
  }

  if (userId) {
    if (app.users && app.users.length > 0 && !app.users.some((u) => String(u) === String(userId))) {
      return { eligible: false, reason: 'This coupon is not valid for your account', eligibleSubtotal: 0, discount: 0 };
    }

    const perUserLimit = cond.perUserLimit || 1;
    const usage = (coupon.usedBy || []).find((entry) => entry.user && String(entry.user) === String(userId));
    let userReserved = 0;
    if (!excludeUserReservations) {
      const userReservedFilter = {
        coupon: coupon._id,
        user: userId,
        status: 'reserved',
        expiresAt: { $gt: now }
      };
      // A reservation that this request is about to consume is not an extra use.
      if (reservationId) userReservedFilter.reservationId = { $ne: reservationId };
      userReserved = await CouponRedemption.countDocuments(userReservedFilter);
    }
    const userEffectiveCount = (usage?.count || 0) + userReserved;
    if (userEffectiveCount >= perUserLimit) {
      return {
        eligible: false,
        reason: 'You have already used this coupon the maximum number of times',
        eligibleSubtotal: 0,
        discount: 0
      };
    }

    // Customer segment / first-order verification from actual persisted Orders
    const needsOrderHistoryCheck =
      Boolean(cond.firstOrderOnly) ||
      (cond.customerSegment && cond.customerSegment !== 'all' && cond.customerSegment !== 'selected');
    if (needsOrderHistoryCheck) {
      const priorOrdersCount = await Order.countDocuments({
        user: userId,
        status: { $nin: ['cancelled'] }
      });
      if (cond.firstOrderOnly && priorOrdersCount > 0) {
        return {
          eligible: false,
          reason: 'This coupon is valid only on your first order',
          eligibleSubtotal: 0,
          discount: 0
        };
      }
      if (cond.customerSegment === 'new' && priorOrdersCount > 0) {
        return {
          eligible: false,
          reason: 'This coupon is exclusively for new customers',
          eligibleSubtotal: 0,
          discount: 0
        };
      }
      if (cond.customerSegment === 'existing' && priorOrdersCount === 0) {
        return {
          eligible: false,
          reason: 'This coupon is exclusively for existing customers',
          eligibleSubtotal: 0,
          discount: 0
        };
      }
    }

    if (cond.customerSegment === 'selected' && (!app.users || !app.users.some((u) => String(u) === String(userId)))) {
      return { eligible: false, reason: 'This coupon is restricted to selected customers', eligibleSubtotal: 0, discount: 0 };
    }
  }

  if (
    paymentMethod &&
    Array.isArray(cond.eligiblePaymentMethods) &&
    cond.eligiblePaymentMethods.length > 0 &&
    !cond.eligiblePaymentMethods.includes(paymentMethod)
  ) {
    return {
      eligible: false,
      reason: `Valid only for ${cond.eligiblePaymentMethods.map((m) => m.toUpperCase()).join(', ')} payments`,
      eligibleSubtotal: 0,
      discount: 0
    };
  }

  if (sellerId && app.seller && String(app.seller) !== String(sellerId)) {
    return { eligible: false, reason: 'This coupon is not valid for this seller', eligibleSubtotal: 0, discount: 0 };
  }

  // Compute eligible item subtotal when item details exist
  let eligibleSubtotal = Number(cartTotal) || 0;
  let eligibleItems = [];
  const hasProductScope = Array.isArray(app.products) && app.products.length > 0;
  const hasCategoryScope = Array.isArray(app.categories) && app.categories.length > 0;
  const hasSellerScope = Boolean(app.seller);

  if (Array.isArray(items) && items.length > 0) {
    const resolved = await resolveItemsMetadata(items);
    const prodSet = new Set((app.products || []).map(String));
    const catSet = new Set((app.categories || []).map(String));

    eligibleItems = resolved.filter((it) => {
      if (hasSellerScope && it.sellerId !== String(app.seller)) return false;
      if (hasProductScope && !prodSet.has(it.productId)) return false;
      if (hasCategoryScope && !catSet.has(it.categoryId)) return false;
      return true;
    });

    if (eligibleItems.length === 0) {
      return {
        eligible: false,
        reason: 'None of the items in your cart qualify for this coupon',
        eligibleSubtotal: 0,
        discount: 0
      };
    }

    eligibleSubtotal = eligibleItems.reduce((sum, it) => sum + it.lineSubtotal, 0);
  } else if (hasSellerScope || hasProductScope || hasCategoryScope) {
    // Load customer cart from DB when caller omitted explicit items
    if (userId) {
      const cart = await Cart.findOne({ user: userId }).populate('items.product', 'seller category price');
      if (cart && Array.isArray(cart.items) && cart.items.length > 0) {
        const mappedCartItems = cart.items.map((ci) => ({
          productId: String(ci.product?._id || ci.product),
          sellerId: String(ci.product?.seller || ''),
          categoryId: String(ci.product?.category || ''),
          quantity: ci.quantity,
          unitPrice: ci.price,
          lineSubtotal: (ci.price || 0) * (ci.quantity || 1)
        }));
        const prodSet = new Set((app.products || []).map(String));
        const catSet = new Set((app.categories || []).map(String));
        eligibleItems = mappedCartItems.filter((it) => {
          if (hasSellerScope && it.sellerId !== String(app.seller)) return false;
          if (hasProductScope && !prodSet.has(it.productId)) return false;
          if (hasCategoryScope && !catSet.has(it.categoryId)) return false;
          return true;
        });
        if (eligibleItems.length === 0) {
          return {
            eligible: false,
            reason: 'None of the items in your cart qualify for this coupon',
            eligibleSubtotal: 0,
            discount: 0
          };
        }
        eligibleSubtotal = eligibleItems.reduce((sum, it) => sum + it.lineSubtotal, 0);
      }
    }
  }

  if (cond.minOrderAmount && eligibleSubtotal < cond.minOrderAmount) {
    return {
      eligible: false,
      reason: `Minimum eligible order amount is ₹${(cond.minOrderAmount / 100).toFixed(0)}`,
      eligibleSubtotal,
      discount: 0
    };
  }

  if (cond.maxOrderAmount !== null && cond.maxOrderAmount !== undefined && eligibleSubtotal > cond.maxOrderAmount) {
    return {
      eligible: false,
      reason: `Maximum eligible order amount is ₹${(cond.maxOrderAmount / 100).toFixed(0)}`,
      eligibleSubtotal,
      discount: 0
    };
  }

  const discount = Math.min(coupon.calculateDiscount(eligibleSubtotal), eligibleSubtotal);
  if (discount <= 0) {
    return {
      eligible: false,
      reason: 'Coupon discount is zero for current items',
      eligibleSubtotal,
      discount: 0
    };
  }

  return {
    eligible: true,
    reason: null,
    eligibleSubtotal,
    discount,
    eligibleItemCount: eligibleItems.length || null
  };
};

const validateCoupon = async (code, userId, cartTotal, sellerId = null, options = {}) => {
  const coupon = await getCouponByCode(code);
  const evaluation = await evaluateEligibility({
    coupon,
    userId,
    cartTotal,
    items: options.items || null,
    paymentMethod: options.paymentMethod || null,
    sellerId,
    reservationId: options.reservationId || null,
    excludeUserReservations: options.excludeUserReservations === true
  });
  if (!evaluation.eligible) {
    throw ApiError.badRequest(evaluation.reason || 'Coupon is not valid');
  }
  coupon._lastEvaluation = evaluation;
  return coupon;
};

const applyCoupon = async (code, userId, orderTotal, options = {}) => {
  // Re-applying reuses the user's active reservation, so own active reservations
  // must not count as completed uses here.
  const coupon = await validateCoupon(code, userId, orderTotal, options.sellerId || null, {
    ...options,
    excludeUserReservations: true
  });
  const evalResult = coupon._lastEvaluation || {
    discount: Math.min(coupon.calculateDiscount(orderTotal), orderTotal),
    eligibleSubtotal: orderTotal
  };

  let reservation = null;
  if (userId && options.reserve !== false) {
    // Release any previous active reservation by this user for other codes
    await CouponRedemption.updateMany(
      { user: userId, status: 'reserved', coupon: { $ne: coupon._id } },
      { $set: { status: 'released', releasedAt: new Date(), releaseReason: 'Replaced by another coupon' } }
    );

    const existing = await CouponRedemption.findOne({
      user: userId,
      coupon: coupon._id,
      status: 'reserved',
      expiresAt: { $gt: new Date() }
    });
    if (existing) {
      existing.discountAmount = evalResult.discount;
      existing.eligibleSubtotal = evalResult.eligibleSubtotal;
      existing.expiresAt = new Date(Date.now() + RESERVATION_TTL_MS);
      reservation = await existing.save();
    } else {
      reservation = await CouponRedemption.create({
        coupon: coupon._id,
        couponCode: coupon.code,
        user: userId,
        reservationId: `CRES-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        discountAmount: evalResult.discount,
        eligibleSubtotal: evalResult.eligibleSubtotal,
        status: 'reserved',
        expiresAt: new Date(Date.now() + RESERVATION_TTL_MS)
      });
    }
  }

  return {
    coupon,
    discount: evalResult.discount,
    eligibleSubtotal: evalResult.eligibleSubtotal,
    reservationId: reservation ? reservation.reservationId : null,
    breakdown: {
      code: coupon.code,
      title: coupon.title || coupon.code,
      type: coupon.type,
      value: coupon.value,
      eligibleSubtotal: evalResult.eligibleSubtotal,
      discountAmount: evalResult.discount,
      maxDiscount: coupon.conditions?.maxDiscount ?? null
    }
  };
};

const releaseCouponReservation = async (userId, reservationId = null, code = null, reason = 'Removed by customer') => {
  const filter = { user: userId, status: 'reserved' };
  if (reservationId) filter.reservationId = reservationId;
  if (code) filter.couponCode = normalizeCode(code);
  const res = await CouponRedemption.updateMany(filter, {
    $set: { status: 'released', releasedAt: new Date(), releaseReason: reason }
  });
  return { releasedCount: res.modifiedCount || 0 };
};

/**
 * Atomically confirm coupon redemption when creating/finalizing an Order.
 */
const consumeCouponForOrder = async ({
  couponId,
  userId,
  orderId,
  discountAmount,
  eligibleSubtotal,
  reservationId = null
}) => {
  const coupon = await Coupon.findById(couponId);
  if (!coupon) throw ApiError.notFound('Coupon not found');

  const cond = coupon.conditions || {};
  const now = new Date();
  if (!coupon.isActive || coupon.isArchived || (cond.expiryDate && now > cond.expiryDate)) {
    throw ApiError.badRequest('Coupon is no longer valid');
  }

  // Atomic usage increment honoring usageLimit
  const atomicFilter = { _id: coupon._id, isActive: true, isArchived: { $ne: true } };
  if (cond.usageLimit !== null && cond.usageLimit !== undefined) {
    atomicFilter.usedCount = { $lt: cond.usageLimit };
  }

  const updated = await Coupon.findOneAndUpdate(
    atomicFilter,
    {
      $inc: {
        usedCount: 1,
        totalDiscountGranted: Math.max(0, Number(discountAmount) || 0)
      }
    },
    { new: true }
  );
  if (!updated) {
    throw ApiError.badRequest('Coupon usage limit reached during checkout');
  }

  // Update per-user count
  const hasUserEntry = (updated.usedBy || []).some((e) => e.user && String(e.user) === String(userId));
  if (hasUserEntry) {
    await Coupon.updateOne(
      { _id: updated._id, 'usedBy.user': userId },
      { $inc: { 'usedBy.$.count': 1 }, $set: { 'usedBy.$.lastUsedAt': new Date() } }
    );
  } else {
    await Coupon.updateOne(
      { _id: updated._id },
      { $push: { usedBy: { user: userId, count: 1, lastUsedAt: new Date() } } }
    );
  }

  {
    const reservationFilter = reservationId
      ? { reservationId, user: userId, coupon: updated._id, status: 'reserved' }
      : { user: userId, coupon: updated._id, status: 'reserved', expiresAt: { $gt: new Date() } };
    const claimed = await CouponRedemption.findOneAndUpdate(
      reservationFilter,
      {
        $set: {
          status: 'redeemed',
          order: orderId,
          discountAmount: Math.max(0, Number(discountAmount) || 0),
          eligibleSubtotal: Math.max(0, Number(eligibleSubtotal) || 0),
          redeemedAt: new Date()
        }
      },
      { new: true }
    );
    if (claimed) return claimed;
  }

  return CouponRedemption.create({
    coupon: updated._id,
    couponCode: updated.code,
    user: userId,
    order: orderId,
    reservationId: reservationId || `ORD-${orderId}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    discountAmount: Math.max(0, Number(discountAmount) || 0),
    eligibleSubtotal: Math.max(0, Number(eligibleSubtotal) || 0),
    status: 'redeemed',
    redeemedAt: new Date()
  });
};

const rollbackCouponForCancelledOrder = async (order, reason = 'Order cancelled') => {
  if (!order || !order.coupon) return;
  const redemption = await CouponRedemption.findOneAndUpdate(
    { order: order._id, coupon: order.coupon, status: 'redeemed' },
    { $set: { status: 'released', releasedAt: new Date(), releaseReason: reason } },
    { new: true }
  );
  if (!redemption) return;

  await Coupon.updateOne(
    { _id: order.coupon, usedCount: { $gt: 0 } },
    {
      $inc: {
        usedCount: -1,
        totalDiscountGranted: -(redemption.discountAmount || 0)
      }
    }
  );
  await Coupon.updateOne(
    { _id: order.coupon, 'usedBy.user': order.user, 'usedBy.count': { $gt: 0 } },
    { $inc: { 'usedBy.$.count': -1 } }
  );
};

const getAvailableCoupons = async (userId, { cartTotal = 0, items = null, paymentMethod = null } = {}) => {
  const now = new Date();
  let resolvedCartTotal = Number(cartTotal) || 0;
  let resolvedItems = items;

  if ((!resolvedItems || resolvedItems.length === 0) && userId) {
    const cart = await Cart.findOne({ user: userId }).populate('items.product', 'seller category price');
    if (cart && Array.isArray(cart.items) && cart.items.length > 0) {
      resolvedItems = cart.items.map((ci) => ({
        product: ci.product?._id || ci.product,
        seller: ci.product?.seller,
        category: ci.product?.category,
        quantity: ci.quantity,
        price: ci.price,
        lineSubtotal: (ci.price || 0) * (ci.quantity || 1)
      }));
      if (!resolvedCartTotal) {
        resolvedCartTotal = resolvedItems.reduce((s, i) => s + i.lineSubtotal, 0);
      }
    }
  }

  const coupons = await Coupon.find({
    isActive: true,
    isArchived: { $ne: true },
    $and: [
      { $or: [{ 'conditions.startDate': null }, { 'conditions.startDate': { $lte: now } }] },
      { $or: [{ 'conditions.expiryDate': null }, { 'conditions.expiryDate': { $gte: now } }] }
    ]
  })
    .populate('applicability.seller', 'businessName')
    .sort({ priority: -1, createdAt: -1 })
    .lean();

  const evaluated = [];
  for (const raw of coupons) {
    const hydrated = new Coupon(raw);
    // eslint-disable-next-line no-await-in-loop
    const check = await evaluateEligibility({
      coupon: hydrated,
      userId,
      cartTotal: resolvedCartTotal,
      items: resolvedItems,
      paymentMethod
    });
    evaluated.push({
      ...raw,
      eligible: check.eligible,
      ineligibleReason: check.reason,
      estimatedDiscount: check.discount,
      eligibleSubtotal: check.eligibleSubtotal
    });
  }

  // Flag highest-savings eligible coupon as recommended
  let bestIdx = -1;
  let bestSavings = 0;
  evaluated.forEach((c, idx) => {
    if (c.eligible && c.estimatedDiscount > bestSavings) {
      bestSavings = c.estimatedDiscount;
      bestIdx = idx;
    }
  });
  return evaluated.map((c, idx) => ({
    ...c,
    recommended: idx === bestIdx && bestIdx !== -1
  }));
};

const getSellerCoupons = async (sellerId, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = { 'applicability.seller': sellerId, isArchived: { $ne: true } };
  const [coupons, total] = await Promise.all([
    Coupon.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Coupon.countDocuments(filter)
  ]);
  return { coupons, pagination: calculatePagination(page, limit, total) };
};

const incrementUsage = async (couponId, userId) => {
  const coupon = await Coupon.findById(couponId);
  if (coupon) await coupon.recordUsage(userId);
};

const getAdminCoupons = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.isArchived !== undefined && filters.isArchived !== '') {
    filter.isArchived = filters.isArchived === true || filters.isArchived === 'true';
  } else {
    filter.isArchived = { $ne: true };
  }
  if (filters.isActive !== undefined && filters.isActive !== '') {
    filter.isActive = filters.isActive === true || filters.isActive === 'true';
  }
  if (filters.type) filter.type = filters.type;
  if (filters.seller && mongoose.Types.ObjectId.isValid(filters.seller)) {
    filter['applicability.seller'] = filters.seller;
  }
  if (filters.search) {
    filter.$or = [
      { code: { $regex: filters.search, $options: 'i' } },
      { title: { $regex: filters.search, $options: 'i' } },
      { description: { $regex: filters.search, $options: 'i' } }
    ];
  }
  const [coupons, total] = await Promise.all([
    Coupon.find(filter)
      .populate('applicability.seller', 'businessName')
      .populate('applicability.categories', 'name')
      .populate('applicability.products', 'name')
      .sort({ priority: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Coupon.countDocuments(filter)
  ]);
  return { coupons, pagination: calculatePagination(page, limit, total) };
};

const getAdminCouponAnalytics = async () => {
  const now = new Date();
  const [
    totalCoupons,
    activeCoupons,
    archivedCoupons,
    expiredCoupons,
    redemptionAgg,
    totalPaidOrders,
    topCoupons
  ] = await Promise.all([
    Coupon.countDocuments({ isArchived: { $ne: true } }),
    Coupon.countDocuments({
      isActive: true,
      isArchived: { $ne: true },
      $or: [{ 'conditions.expiryDate': null }, { 'conditions.expiryDate': { $gte: now } }]
    }),
    Coupon.countDocuments({ isArchived: true }),
    Coupon.countDocuments({ isArchived: { $ne: true }, 'conditions.expiryDate': { $lt: now } }),
    CouponRedemption.aggregate([
      { $match: { status: 'redeemed' } },
      {
        $group: {
          _id: null,
          totalRedemptions: { $sum: 1 },
          totalDiscountPaise: { $sum: '$discountAmount' }
        }
      }
    ]),
    Order.countDocuments({ status: { $ne: 'cancelled' } }),
    Coupon.find({ isArchived: { $ne: true } })
      .sort({ usedCount: -1, totalDiscountGranted: -1 })
      .limit(8)
      .select('code title type value usedCount totalDiscountGranted isActive')
      .lean()
  ]);

  const totalRedemptions = redemptionAgg[0]?.totalRedemptions || 0;
  const totalDiscountPaise = redemptionAgg[0]?.totalDiscountPaise || 0;
  const conversionRate = totalPaidOrders > 0 ? Number(((totalRedemptions / totalPaidOrders) * 100).toFixed(2)) : 0;

  return {
    totalCoupons,
    activeCoupons,
    archivedCoupons,
    expiredCoupons,
    totalRedemptions,
    totalDiscountPaise,
    totalOrders: totalPaidOrders,
    conversionRate,
    topCoupons
  };
};

const getAdminCouponRedemptions = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.couponId && mongoose.Types.ObjectId.isValid(filters.couponId)) {
    filter.coupon = filters.couponId;
  }
  if (filters.status) filter.status = filters.status;
  if (filters.search) filter.couponCode = { $regex: filters.search, $options: 'i' };

  const [redemptions, total] = await Promise.all([
    CouponRedemption.find(filter)
      .populate('user', 'name email')
      .populate('order', 'orderId total status paymentStatus createdAt')
      .populate('coupon', 'code title type value')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    CouponRedemption.countDocuments(filter)
  ]);

  return { redemptions, pagination: calculatePagination(page, limit, total) };
};

const exportCouponsCsv = async () => {
  const coupons = await Coupon.find({}).sort({ createdAt: -1 }).lean();
  const header = [
    'Code',
    'Title',
    'Type',
    'Value',
    'MinOrderINR',
    'MaxDiscountINR',
    'UsedCount',
    'UsageLimit',
    'TotalDiscountINR',
    'Active',
    'Archived',
    'ExpiryDate'
  ].join(',');
  const rows = coupons.map((c) => {
    const val = c.type === 'fixed' ? (c.value / 100).toFixed(2) : `${c.value}%`;
    const minOrd = ((c.conditions?.minOrderAmount || 0) / 100).toFixed(2);
    const maxDisc = c.conditions?.maxDiscount != null ? (c.conditions.maxDiscount / 100).toFixed(2) : '';
    const totalDisc = ((c.totalDiscountGranted || 0) / 100).toFixed(2);
    const exp = c.conditions?.expiryDate ? new Date(c.conditions.expiryDate).toISOString() : '';
    const esc = (s) => `"${String(s || '').replace(/"/g, '""')}"`;
    return [
      esc(c.code),
      esc(c.title),
      esc(c.type),
      esc(val),
      minOrd,
      maxDisc,
      c.usedCount || 0,
      c.conditions?.usageLimit ?? '',
      totalDisc,
      c.isActive ? 'YES' : 'NO',
      c.isArchived ? 'YES' : 'NO',
      esc(exp)
    ].join(',');
  });
  return [header, ...rows].join('\n');
};

module.exports = {
  normalizeCode,
  generateRandomCode,
  createCoupon,
  bulkCreateCoupons,
  duplicateCoupon,
  updateCoupon,
  setCouponStatus,
  deleteCoupon,
  getCouponByCode,
  evaluateEligibility,
  validateCoupon,
  applyCoupon,
  releaseCouponReservation,
  consumeCouponForOrder,
  rollbackCouponForCancelledOrder,
  getAvailableCoupons,
  getSellerCoupons,
  incrementUsage,
  getAdminCoupons,
  getAdminCouponAnalytics,
  getAdminCouponRedemptions,
  exportCouponsCsv
};
