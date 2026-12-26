const jwt = require('jsonwebtoken');
const admin = require('firebase-admin');
const config = require('../config');
const { User, RefreshSession } = require('../models');
const ApiResponse = require('../utils/apiResponse');

/**
 * Verify Firebase ID token from Authorization header
 */
const verifyFirebaseToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return ApiResponse.error(res, 'Authentication required. Please provide a valid Firebase token.', 401, 'AUTH_REQUIRED');
    }
    const token = authHeader.split(' ')[1];
    if (!token || typeof token !== 'string' || token.trim() === '') {
      return ApiResponse.error(res, 'Invalid Authorization header format. Firebase ID token string is required.', 401, 'INVALID_TOKEN');
    }
    const decodedToken = await admin.auth().verifyIdToken(token.trim());
    req.firebaseUser = decodedToken;
    next();
  } catch (error) {
    if (error.code === 'auth/id-token-expired') {
      return ApiResponse.error(res, 'Firebase token has expired. Please re-authenticate.', 401, 'TOKEN_EXPIRED');
    }
    return ApiResponse.error(res, 'Invalid Firebase token.', 401, 'INVALID_TOKEN');
  }
};

/**
 * Verify JWT from Authorization header and attach user to request
 */
const verifyJWT = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return ApiResponse.error(res, 'Authentication required. Please provide a valid token.', 401, 'AUTH_REQUIRED');
    }
    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, config.jwt.secret);
    const user = await User.findById(decoded.userId).select('-__v');
    if (!user) {
      return ApiResponse.error(res, 'User not found. Account may have been deleted.', 401, 'USER_NOT_FOUND');
    }
    if (user.isBlocked) {
      return ApiResponse.error(res, 'Your account has been blocked. Please contact support.', 403, 'ACCOUNT_BLOCKED');
    }
    if (!user.isActive) {
      return ApiResponse.error(res, 'Your account is inactive.', 403, 'ACCOUNT_INACTIVE');
    }
    if (decoded.sid) {
      const session = await RefreshSession.findOne({ sessionId: decoded.sid }).select('revokedAt revokeReason expiresAt');
      if (session && session.revokedAt && session.revokeReason !== 'rotated') {
        return ApiResponse.error(res, 'Session has been revoked. Please login again.', 401, 'SESSION_REVOKED');
      }
      req.authSessionId = decoded.sid;
    }
    req.user = user;
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return ApiResponse.error(res, 'Token has expired. Please login again.', 401, 'TOKEN_EXPIRED');
    }
    return ApiResponse.error(res, 'Invalid authentication token.', 401, 'INVALID_TOKEN');
  }
};

/**
 * Require specific roles
 */
const requireRole = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return ApiResponse.error(res, 'Authentication required.', 401, 'AUTH_REQUIRED');
    }
    if (!roles.includes(req.user.role)) {
      return ApiResponse.error(res, 'You do not have permission to access this resource.', 403, 'FORBIDDEN');
    }
    if (req.user.role === 'delivery_man' && req.user.mustChangePassword === true) {
      return ApiResponse.error(
        res,
        'You must change your temporary password before accessing the delivery dashboard.',
        403,
        'PASSWORD_CHANGE_REQUIRED'
      );
    }
    next();
  };
};

/**
 * Attach authenticated seller profile onto req.seller.
 * Auto-provisions a pending Seller record if a user with role 'seller' does not yet have one.
 */
const requireKycApproved = async (req, res, next) => {
  try {
    if (!req.seller) {
      const { Seller } = require('../models');
      req.seller = await Seller.findOne({ userId: req.user?._id });
    }
    if (!req.seller || req.seller.kycStatus !== 'approved') {
      return ApiResponse.error(res, 'KYC verification required before this action.', 403, 'KYC_REQUIRED');
    }
    next();
  } catch (error) {
    next(error);
  }
};

const attachSeller = async (req, res, next) => {
  try {
    if (!req.user) {
      return ApiResponse.error(res, 'Authentication required.', 401, 'AUTH_REQUIRED');
    }
    if (req.user.role !== 'seller') {
      return ApiResponse.error(res, 'You do not have permission to access seller resources.', 403, 'FORBIDDEN');
    }
    const { Seller } = require('../models');
    let seller = await Seller.findOne({ userId: req.user._id });
    if (!seller) {
      const authService = require('../services/auth.service');
      seller = await authService.ensureSellerProfileForUser(req.user);
    }
    if (seller.approvalStatus === 'blocked' || seller.approvalStatus === 'suspended') {
      return ApiResponse.error(res, 'Your seller account has been suspended.', 403, 'SELLER_BLOCKED');
    }
    req.seller = seller;
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Require specific permissions (for admin staff)
 */
const requirePermission = (...permissions) => {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return ApiResponse.error(res, 'Authentication required.', 401, 'AUTH_REQUIRED');
      }
      // Super admin has all permissions
      if (req.user.role === 'super_admin') {
        return next();
      }
      // For other admin roles, check granular permissions from Staff model or user metadata
      const { Staff } = require('../models');
      const staff = await Staff.findOne({ user: req.user._id, isActive: true });
      if (!staff) {
        return ApiResponse.error(res, 'Staff record not found.', 403, 'FORBIDDEN');
      }
      const hasPermission = permissions.every((p) => staff.permissions.includes(p));
      if (!hasPermission) {
        return ApiResponse.error(res, 'You do not have the required permissions.', 403, 'INSUFFICIENT_PERMISSIONS');
      }
      next();
    } catch (error) {
      next(error);
    }
  };
};

/**
 * Optional authentication — try to authenticate but don't fail
 */
const optionalAuth = async (req, _res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next();
    }
    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, config.jwt.secret);
    const user = await User.findById(decoded.userId).select('-__v');
    if (user && !user.isBlocked && user.isActive) {
      req.user = user;
    }
  } catch (_ignored) {
    // Silently continue without authentication
  }
  next();
};

module.exports = { verifyFirebaseToken, verifyJWT, requireRole, attachSeller, requirePermission, optionalAuth, requireKycApproved };
