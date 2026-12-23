const { Seller, SellerSubscription, Product, Staff, Coupon } = require('../models');
const ApiResponse = require('../utils/apiResponse');

/**
 * Load seller and active subscription onto req
 */
const getSellerSubscription = async (req, res, next) => {
  try {
    const seller = await Seller.findOne({ userId: req.user._id });
    if (!seller) {
      return ApiResponse.error(res, 'Seller profile not found.', 404, 'SELLER_NOT_FOUND');
    }
    if (seller.approvalStatus === 'blocked' || seller.approvalStatus === 'suspended' || !seller.isActive) {
      return ApiResponse.error(res, 'Your seller account has been suspended.', 403, 'SELLER_BLOCKED');
    }
    if (seller.approvalStatus === 'rejected') {
      return ApiResponse.error(res, 'Your seller application was rejected.', 403, 'SELLER_REJECTED');
    }
    req.seller = seller;

    if (seller.currentSubscriptionId) {
      const subscription = await SellerSubscription.findById(seller.currentSubscriptionId);
      if (subscription && subscription.status === 'active') {
        if (subscription.endDate && new Date(subscription.endDate) < new Date()) {
          subscription.status = 'expired';
          await subscription.save();
          seller.subscriptionStatus = 'expired';
          await seller.save();
          req.subscription = null;
        } else {
          req.subscription = subscription;
        }
      } else {
        req.subscription = null;
      }
    } else {
      req.subscription = null;
    }
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Require any subscription (active or not)
 */
const requireSubscription = (req, res, next) => {
  if (!req.seller) {
    return ApiResponse.error(res, 'Seller profile required.', 403, 'SELLER_NOT_FOUND');
  }
  if (!req.seller.currentSubscriptionId) {
    return ApiResponse.error(res, 'A subscription is required to access this feature. Please subscribe to a plan.', 403, 'SUBSCRIPTION_REQUIRED');
  }
  next();
};

/**
 * Require active subscription
 */
const requireActiveSubscription = (req, res, next) => {
  if (!req.subscription || req.subscription.status !== 'active') {
    const statusCode = req.seller && req.seller.subscriptionStatus === 'expired' ? 403 : 403;
    const code = req.seller && req.seller.subscriptionStatus === 'expired' ? 'SUBSCRIPTION_EXPIRED' : 'SUBSCRIPTION_REQUIRED';
    const message = code === 'SUBSCRIPTION_EXPIRED'
      ? 'Your subscription has expired. Please renew to continue using this feature.'
      : 'An active subscription is required. Please subscribe to a plan.';
    return ApiResponse.error(res, message, statusCode, code);
  }
  next();
};

/**
 * Check if a specific feature is available in current subscription
 */
const requireFeature = (featureName) => {
  return (req, res, next) => {
    if (!req.subscription) {
      return ApiResponse.error(res, 'An active subscription is required.', 403, 'SUBSCRIPTION_REQUIRED');
    }
    if (!req.subscription.features || !req.subscription.features[featureName]) {
      return ApiResponse.error(
        res,
        `This feature (${featureName}) is not available on your current plan. Please upgrade to access it.`,
        403,
        'FEATURE_NOT_AVAILABLE'
      );
    }
    next();
  };
};

/**
 * Check product limit before creation
 */
const checkProductLimit = async (req, res, next) => {
  try {
    if (!req.subscription) {
      return ApiResponse.error(res, 'An active subscription is required to create products.', 403, 'SUBSCRIPTION_REQUIRED');
    }
    const limit = req.subscription.productLimit;
    if (limit === -1) return next(); // unlimited
    const count = await Product.countDocuments({ seller: req.seller._id });
    if (count >= limit) {
      return res.status(403).json({
        success: false,
        message: 'Your current subscription plan has reached its product limit.',
        code: 'PRODUCT_LIMIT_REACHED',
        upgradeRequired: true,
        usage: { used: count, limit }
      });
    }
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Check monthly order limit
 */
const checkOrderLimit = async (req, res, next) => {
  try {
    if (!req.subscription) return next(); // allow if no sub check needed at this point
    const limit = req.subscription.monthlyOrderLimit;
    if (limit === -1) return next();
    const used = req.subscription.usedOrders || 0;
    if (used >= limit) {
      return res.status(403).json({
        success: false,
        message: 'Monthly order limit reached for your subscription plan.',
        code: 'ORDER_LIMIT_REACHED',
        upgradeRequired: true,
        usage: { used, limit }
      });
    }
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Check storage limit before upload
 */
const checkStorageLimit = (fileSizeBytes) => {
  return (req, res, next) => {
    if (!req.subscription) {
      return ApiResponse.error(res, 'An active subscription is required.', 403, 'SUBSCRIPTION_REQUIRED');
    }
    const limit = req.subscription.storageLimitMB;
    if (limit === -1) return next();
    const fileSizeMB = (fileSizeBytes || 0) / (1024 * 1024);
    const usedMB = req.subscription.usedStorageMB || 0;
    if (usedMB + fileSizeMB > limit) {
      return res.status(403).json({
        success: false,
        message: 'Storage limit reached for your subscription plan.',
        code: 'STORAGE_LIMIT_REACHED',
        upgradeRequired: true,
        usage: { usedMB: Math.round(usedMB * 100) / 100, limitMB: limit }
      });
    }
    next();
  };
};

/**
 * Dynamic storage check using req.file size
 */
const checkStorageLimitDynamic = async (req, res, next) => {
  try {
    if (!req.subscription) {
      return ApiResponse.error(res, 'An active subscription is required.', 403, 'SUBSCRIPTION_REQUIRED');
    }
    const limit = req.subscription.storageLimitMB;
    if (limit === -1) return next();
    let totalFileSize = 0;
    if (req.file) totalFileSize = req.file.size;
    if (req.files && Array.isArray(req.files)) {
      totalFileSize = req.files.reduce((sum, f) => sum + f.size, 0);
    }
    const fileSizeMB = totalFileSize / (1024 * 1024);
    const usedMB = req.subscription.usedStorageMB || 0;
    if (usedMB + fileSizeMB > limit) {
      return res.status(403).json({
        success: false,
        message: 'Storage limit reached for your subscription plan.',
        code: 'STORAGE_LIMIT_REACHED',
        upgradeRequired: true,
        usage: { usedMB: Math.round(usedMB * 100) / 100, limitMB: limit }
      });
    }
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Check image per product limit
 */
const checkImageLimit = async (req, res, next) => {
  try {
    if (!req.subscription) {
      return ApiResponse.error(res, 'An active subscription is required.', 403, 'SUBSCRIPTION_REQUIRED');
    }
    const limit = req.subscription.imagesPerProduct;
    if (limit === -1) return next();
    const productId = req.params.productId || req.params.id;
    if (!productId) return next();
    const product = await Product.findById(productId);
    if (!product) return next();
    const currentImages = (product.images || []).length;
    const newImages = req.files ? req.files.length : (req.file ? 1 : 0);
    if (currentImages + newImages > limit) {
      return res.status(403).json({
        success: false,
        message: `Image limit reached. Your plan allows ${limit} images per product.`,
        code: 'IMAGE_LIMIT_REACHED',
        upgradeRequired: true,
        usage: { used: currentImages, limit, adding: newImages }
      });
    }
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Check staff limit before creation
 */
const checkStaffLimit = async (req, res, next) => {
  try {
    if (!req.subscription) {
      return ApiResponse.error(res, 'An active subscription is required.', 403, 'SUBSCRIPTION_REQUIRED');
    }
    const limit = req.subscription.staffLimit;
    if (limit === -1) return next();
    const count = await Staff.countDocuments({ seller: req.seller._id, isActive: true });
    if (count >= limit) {
      return res.status(403).json({
        success: false,
        message: 'Staff limit reached for your subscription plan.',
        code: 'STAFF_LIMIT_REACHED',
        upgradeRequired: true,
        usage: { used: count, limit }
      });
    }
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Check coupon limit before creation
 */
const checkCouponLimit = async (req, res, next) => {
  try {
    if (!req.subscription) {
      return ApiResponse.error(res, 'An active subscription is required.', 403, 'SUBSCRIPTION_REQUIRED');
    }
    const limit = req.subscription.couponLimit;
    if (limit === -1) return next();
    const count = await Coupon.countDocuments({ seller: req.seller._id, isActive: true });
    if (count >= limit) {
      return res.status(403).json({
        success: false,
        message: 'Coupon limit reached for your subscription plan.',
        code: 'COUPON_LIMIT_REACHED',
        upgradeRequired: true,
        usage: { used: count, limit }
      });
    }
    next();
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getSellerSubscription,
  requireSubscription,
  requireActiveSubscription,
  requireFeature,
  checkProductLimit,
  checkOrderLimit,
  checkStorageLimit,
  checkStorageLimitDynamic,
  checkImageLimit,
  checkStaffLimit,
  checkCouponLimit
};
