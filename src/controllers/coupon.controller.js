/**
 * @file Coupon Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const couponService = require('../services/coupon.service');
const { Cart } = require('../models');

const _resolveCartContext = async (req) => {
  if (req.body.items && Array.isArray(req.body.items) && req.body.items.length > 0) {
    const cartTotal = req.body.cartTotal !== undefined && req.body.cartTotal !== null
      ? Number(req.body.cartTotal) || 0
      : req.body.items.reduce((s, it) => s + ((Number(it.lineSubtotal) || (Number(it.price) || 0) * (Number(it.quantity) || 1))), 0);
    return { cartTotal, items: req.body.items };
  }

  const cart = await Cart.findOne({ user: req.user._id }).populate('items.product', 'seller category price');
  if (cart && Array.isArray(cart.items) && cart.items.length > 0) {
    const items = cart.items.map((ci) => ({
      product: ci.product?._id || ci.product,
      seller: ci.product?.seller,
      category: ci.product?.category,
      quantity: ci.quantity,
      price: ci.price,
      lineSubtotal: (ci.price || 0) * (ci.quantity || 1)
    }));
    const cartTotal = req.body.cartTotal !== undefined && req.body.cartTotal !== null
      ? Number(req.body.cartTotal) || 0
      : (cart.totalPrice || items.reduce((s, i) => s + i.lineSubtotal, 0));
    return { cartTotal, items };
  }

  const fallbackTotal = req.body.cartTotal !== undefined && req.body.cartTotal !== null
    ? Number(req.body.cartTotal) || 0
    : 0;
  return { cartTotal: fallbackTotal, items: null };
};

// Seller actions
const createCoupon = catchAsync(async (req, res) => {
  const coupon = await couponService.createCoupon(req.seller._id, req.body, req.user._id);
  ApiResponse.success(res, 'Coupon created', coupon, 201);
});

const updateCoupon = catchAsync(async (req, res) => {
  const coupon = await couponService.updateCoupon(req.params.id, req.seller._id, req.body);
  ApiResponse.success(res, 'Coupon updated', coupon);
});

const deleteCoupon = catchAsync(async (req, res) => {
  const result = await couponService.deleteCoupon(req.params.id, req.seller._id);
  ApiResponse.success(res, result.archived ? 'Coupon archived' : 'Coupon deleted', result);
});

const getSellerCoupons = catchAsync(async (req, res) => {
  const result = await couponService.getSellerCoupons(req.seller._id, req.query);
  ApiResponse.success(res, 'Seller coupons fetched', result.coupons, 200, result.pagination);
});

// Customer actions
const getAvailableCoupons = catchAsync(async (req, res) => {
  const cartTotal = req.query.cartTotal ? Number(req.query.cartTotal) : 0;
  const paymentMethod = req.query.paymentMethod || null;
  const coupons = await couponService.getAvailableCoupons(req.user._id, {
    cartTotal,
    paymentMethod
  });
  ApiResponse.success(res, 'Available coupons fetched', coupons);
});

const validateCoupon = catchAsync(async (req, res) => {
  const { cartTotal, items } = await _resolveCartContext(req);
  const coupon = await couponService.validateCoupon(req.body.code, req.user._id, cartTotal, null, {
    items,
    paymentMethod: req.body.paymentMethod || null
  });
  const ev = coupon._lastEvaluation || { discount: coupon.calculateDiscount(cartTotal), eligibleSubtotal: cartTotal };
  ApiResponse.success(res, 'Coupon is valid', {
    coupon,
    discount: ev.discount,
    eligibleSubtotal: ev.eligibleSubtotal
  });
});

const applyCoupon = catchAsync(async (req, res) => {
  const { cartTotal, items } = await _resolveCartContext(req);
  const result = await couponService.applyCoupon(req.body.code, req.user._id, cartTotal, {
    items,
    paymentMethod: req.body.paymentMethod || null,
    reserve: req.body.reserve !== false
  });
  ApiResponse.success(res, 'Coupon applied', result);
});

const removeCoupon = catchAsync(async (req, res) => {
  const result = await couponService.releaseCouponReservation(
    req.user._id,
    req.body?.reservationId || null,
    req.body?.code || null
  );
  ApiResponse.success(res, 'Coupon removed successfully', { discount: 0, ...result });
});

// Admin actions
const getAdminCoupons = catchAsync(async (req, res) => {
  const result = await couponService.getAdminCoupons(req.query, req.query);
  ApiResponse.success(res, 'All coupons fetched', result.coupons, 200, result.pagination);
});

const adminGenerateCode = catchAsync(async (req, res) => {
  const code = await couponService.generateRandomCode(req.query.prefix || 'SAVE');
  ApiResponse.success(res, 'Coupon code generated', { code });
});

const adminCreateCoupon = catchAsync(async (req, res) => {
  const sellerId = req.body.seller || null;
  const coupon = await couponService.createCoupon(sellerId, req.body, req.user._id);
  ApiResponse.success(res, 'Coupon created', coupon, 201);
});

const adminBulkCreateCoupons = catchAsync(async (req, res) => {
  const created = await couponService.bulkCreateCoupons(req.user._id, req.body);
  ApiResponse.success(res, `${created.length} coupons created`, created, 201);
});

const adminUpdateCoupon = catchAsync(async (req, res) => {
  const coupon = await couponService.updateCoupon(req.params.id, null, req.body);
  ApiResponse.success(res, 'Coupon updated', coupon);
});

const adminToggleCouponStatus = catchAsync(async (req, res) => {
  const coupon = await couponService.setCouponStatus(req.params.id, req.body.isActive);
  ApiResponse.success(res, coupon.isActive ? 'Coupon activated' : 'Coupon deactivated', coupon);
});

const adminDuplicateCoupon = catchAsync(async (req, res) => {
  const coupon = await couponService.duplicateCoupon(req.params.id, req.body?.code || null, req.user._id);
  ApiResponse.success(res, 'Coupon duplicated', coupon, 201);
});

const adminDeleteCoupon = catchAsync(async (req, res) => {
  const forceDelete = req.query.force === 'true';
  const result = await couponService.deleteCoupon(req.params.id, null, { forceDelete });
  ApiResponse.success(res, result.archived ? 'Coupon archived' : 'Coupon deleted', result);
});

const adminGetCouponAnalytics = catchAsync(async (req, res) => {
  const stats = await couponService.getAdminCouponAnalytics();
  ApiResponse.success(res, 'Coupon analytics fetched', stats);
});

const adminGetRedemptions = catchAsync(async (req, res) => {
  const result = await couponService.getAdminCouponRedemptions(req.query, req.query);
  ApiResponse.success(res, 'Coupon redemptions fetched', result.redemptions, 200, result.pagination);
});

const adminExportCoupons = catchAsync(async (req, res) => {
  const csv = await couponService.exportCouponsCsv();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="coupons-report.csv"');
  res.status(200).send(csv);
});

module.exports = {
  createCoupon,
  updateCoupon,
  deleteCoupon,
  getSellerCoupons,
  getAvailableCoupons,
  validateCoupon,
  applyCoupon,
  removeCoupon,
  getAdminCoupons,
  adminGenerateCode,
  adminCreateCoupon,
  adminBulkCreateCoupons,
  adminUpdateCoupon,
  adminToggleCouponStatus,
  adminDuplicateCoupon,
  adminDeleteCoupon,
  adminGetCouponAnalytics,
  adminGetRedemptions,
  adminExportCoupons
};
