/**
 * @file Admin Service
 */
const { User, Seller, Product, Order, SubOrder, Payment, SellerSubscription, SubscriptionPayment, Banner, Staff, AuditLog } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');

const getDashboardStats = async () => {
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  const [totalUsers, totalSellers, totalProducts, totalOrders, pendingApprovals, pendingKyc, pendingProducts, newOrdersToday, pendingOrders, deliveredOrders, paidOrders] = await Promise.all([
    User.countDocuments({ role: 'customer' }),
    Seller.countDocuments(),
    Product.countDocuments(),
    Order.countDocuments(),
    Seller.countDocuments({ approvalStatus: 'pending' }),
    Seller.countDocuments({
      $or: [
        { kycStatus: { $nin: ['approved'] } },
        { videoKycStatus: { $in: ['pending', 'reschedule_required', 'manual_review', 'failed'] } }
      ]
    }),
    Product.countDocuments({ approvalStatus: 'pending' }),
    Order.countDocuments({ createdAt: { $gte: startOfDay } }),
    Order.countDocuments({ status: { $in: ['pending', 'confirmed', 'processing', 'packed', 'shipped'] } }),
    Order.countDocuments({ status: 'delivered' }),
    Order.countDocuments({ paymentStatus: 'paid' })
  ]);

  const revenueAgg = await Order.aggregate([
    { $match: { paymentStatus: 'paid' } },
    { $group: { _id: null, total: { $sum: '$total' } } }
  ]);

  const monthlyRevenueAgg = await Order.aggregate([
    { $match: { paymentStatus: 'paid', createdAt: { $gte: startOfMonth } } },
    { $group: { _id: null, total: { $sum: '$total' } } }
  ]);

  const revenueChart = await Order.aggregate([
    { $match: { paymentStatus: 'paid' } },
    { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } }, revenue: { $sum: '$total' }, orders: { $sum: 1 } } },
    { $sort: { _id: 1 } },
    { $limit: 12 }
  ]);

  const activeSubscribers = await SellerSubscription.countDocuments({ status: 'active' });

  const recentOrders = await Order.find({})
    .populate('user', 'name email')
    .select('orderId status paymentMethod paymentStatus total createdAt items subOrders')
    .sort({ createdAt: -1 })
    .limit(10)
    .lean();

  return {
    totalUsers, totalSellers, totalProducts, totalOrders,
    pendingApprovals, pendingKyc, pendingProducts, newOrdersToday,
    pendingOrders, deliveredOrders, paidOrders, recentOrders,
    totalRevenue: revenueAgg[0]?.total || 0,
    monthlyRevenue: monthlyRevenueAgg[0]?.total || 0,
    revenueChart, activeSubscribers
  };
};

const getUserManagement = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.role) filter.role = filters.role;
  if (filters.isBlocked !== undefined) filter.isBlocked = filters.isBlocked;
  if (filters.isActive !== undefined) filter.isActive = filters.isActive;
  if (filters.search) {
    filter.$or = [
      { name: { $regex: filters.search, $options: 'i' } },
      { email: { $regex: filters.search, $options: 'i' } }
    ];
  }
  const [users, total] = await Promise.all([
    User.find(filter).select('-__v -fcmTokens').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    User.countDocuments(filter)
  ]);
  return { users, pagination: calculatePagination(page, limit, total) };
};

const blockUser = async (userId, reason) => {
  const user = await User.findByIdAndUpdate(userId, { isBlocked: true }, { new: true });
  if (!user) throw ApiError.notFound('User not found');
  return user;
};

const unblockUser = async (userId) => {
  const user = await User.findByIdAndUpdate(userId, { isBlocked: false }, { new: true });
  if (!user) throw ApiError.notFound('User not found');
  return user;
};

const getRevenueReport = async (startDate, endDate) => {
  const match = { paymentStatus: 'paid' };
  if (startDate && endDate) match.createdAt = { $gte: new Date(startDate), $lte: new Date(endDate) };

  const byDate = await Order.aggregate([
    { $match: match },
    { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, revenue: { $sum: '$total' }, orders: { $sum: 1 } } },
    { $sort: { _id: 1 } }
  ]);

  const total = await Order.aggregate([
    { $match: match },
    { $group: { _id: null, totalRevenue: { $sum: '$total' }, totalOrders: { $sum: 1 } } }
  ]);

  return { byDate, total: total[0] || { totalRevenue: 0, totalOrders: 0 } };
};

const getOrderReport = async (startDate, endDate) => {
  const match = {};
  if (startDate && endDate) match.createdAt = { $gte: new Date(startDate), $lte: new Date(endDate) };
  const byStatus = await Order.aggregate([
    { $match: match },
    { $group: { _id: '$status', count: { $sum: 1 } } }
  ]);
  return byStatus;
};

const manageBanners = async (action, data) => {
  switch (action) {
    case 'create': return Banner.create(data);
    case 'update': {
      const banner = await Banner.findByIdAndUpdate(data.id, data, { new: true });
      if (!banner) throw ApiError.notFound('Banner not found');
      return banner;
    }
    case 'delete': {
      const banner = await Banner.findByIdAndDelete(data.id);
      if (!banner) throw ApiError.notFound('Banner not found');
      return true;
    }
    case 'list': return Banner.find({}).sort({ sortOrder: 1, createdAt: -1 }).lean();
    default: throw ApiError.badRequest('Invalid banner action');
  }
};

const manageStaff = async (action, data) => {
  switch (action) {
    case 'create': return Staff.create(data);
    case 'update': {
      const staff = await Staff.findByIdAndUpdate(data.id, data, { new: true });
      if (!staff) throw ApiError.notFound('Staff not found');
      return staff;
    }
    case 'delete': {
      const staff = await Staff.findByIdAndUpdate(data.id, { isActive: false }, { new: true });
      if (!staff) throw ApiError.notFound('Staff not found');
      return staff;
    }
    case 'list': {
      const filter = {};
      if (data && data.seller) filter.seller = data.seller;
      return Staff.find(filter).populate('user', 'name email').sort({ createdAt: -1 }).lean();
    }
    default: throw ApiError.badRequest('Invalid staff action');
  }
};

const getAuditLogs = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.actorId) filter.actorId = filters.actorId;
  if (filters.action) filter.action = filters.action;
  if (filters.entity) filter.entity = filters.entity;
  const [logs, total] = await Promise.all([
    AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    AuditLog.countDocuments(filter)
  ]);
  return { logs, pagination: calculatePagination(page, limit, total) };
};

const createAuditLog = async (data) => {
  return AuditLog.create({
    actorId: data.actorId,
    actorRole: data.actorRole,
    action: data.action,
    entity: data.entity,
    entityId: data.entityId,
    metadata: data.metadata || {},
    ip: data.ip,
    userAgent: data.userAgent
  });
};

module.exports = {
  getDashboardStats, getUserManagement, blockUser, unblockUser,
  getRevenueReport, getOrderReport, manageBanners, manageStaff,
  getAuditLogs, createAuditLog
};
