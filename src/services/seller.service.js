/**
 * @file Seller Service
 */
const { Seller, User, Product, Order, SubOrder, SellerSubscription, Commission, Transaction, Return } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');
const uploadService = require('./upload.service');

const getSellerById = async (sellerId) => {
  const seller = await Seller.findById(sellerId).populate('userId', 'name email phone profileImage');
  if (!seller) throw ApiError.notFound('Seller not found');
  return seller;
};

const getSellerByUserId = async (userId) => {
  const seller = await Seller.findOne({ userId }).populate('userId', 'name email phone profileImage');
  if (!seller) throw ApiError.notFound('Seller profile not found');
  return seller;
};

const updateSellerProfile = async (sellerId, data) => {
  const allowed = ['businessName', 'businessType', 'businessEmail', 'businessPhone', 'description', 'address', 'gstNumber', 'panNumber', 'bankDetails', 'businessLegalName', 'businessDisplayName', 'businessRegistrationType', 'district', 'sellerLegalName', 'dateOfBirth', 'identityMethod', 'identityDocumentType', 'identityNumber'];
  const update = {};
  allowed.forEach((f) => { if (data[f] !== undefined) update[f] = data[f]; });
  const seller = await Seller.findByIdAndUpdate(sellerId, update, { new: true, runValidators: true });
  if (!seller) throw ApiError.notFound('Seller not found');
  return seller;
};

const updateSellerLogo = async (sellerId, imageData) => {
  const seller = await Seller.findByIdAndUpdate(sellerId, { logo: imageData }, { new: true });
  if (!seller) throw ApiError.notFound('Seller not found');
  return seller;
};

const uploadSellerLogo = async (sellerId, file) => {
  const uploaded = await uploadService.uploadImage(file, 'sellers/logos');
  const seller = await updateSellerLogo(sellerId, {
    publicId: uploaded.publicId,
    secureUrl: uploaded.secureUrl
  });
  return { ...uploaded, seller };
};

const updateSellerBanner = async (sellerId, imageData) => {
  const seller = await Seller.findByIdAndUpdate(sellerId, { banner: imageData }, { new: true });
  if (!seller) throw ApiError.notFound('Seller not found');
  return seller;
};

const uploadSellerBanner = async (sellerId, file) => {
  const uploaded = await uploadService.uploadImage(file, 'sellers/banners');
  const seller = await updateSellerBanner(sellerId, {
    publicId: uploaded.publicId,
    secureUrl: uploaded.secureUrl
  });
  return { ...uploaded, seller };
};

const getDocumentAccessUrl = async (sellerId, documentId) => {
  const { getSignedDocumentUrl } = require('./upload.service');
  const seller = await Seller.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');
  const doc = seller.documents.id(documentId);
  if (!doc) throw ApiError.notFound('Document not found');
  const url = getSignedDocumentUrl(doc.publicId, doc.resourceType || 'image', 300);
  return { url, expiresIn: 300 };
};

const deleteSellerDocument = async (sellerId, documentId) => {
  const seller = await Seller.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');
  const doc = seller.documents.id(documentId);
  if (!doc) throw ApiError.notFound('Document not found');
  doc.deleteOne();
  await seller.save();
  return seller;
};

const uploadSellerDocument = async (sellerId, fileOrDocData, documentType = 'document') => {
  const seller = await Seller.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');

  let docData = fileOrDocData;
  if (fileOrDocData && fileOrDocData.buffer) {
    const uploaded = await uploadService.uploadDocument(fileOrDocData, 'sellers/documents');
    docData = {
      name: documentType || fileOrDocData.originalname || 'document',
      publicId: uploaded.publicId,
      secureUrl: uploaded.secureUrl,
      resourceType: uploaded.resourceType || 'image'
    };
  }
  seller.documents.push({ ...docData, status: 'pending' });
  await seller.save();
  return seller;
};

const getSellerDashboard = async (sellerId) => {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [totalProducts, activeProducts, outOfStock, totalOrders, pendingOrders, processingOrders, deliveredOrders, cancelledOrders, todayOrders, paidOrders] = await Promise.all([
    Product.countDocuments({ seller: sellerId }),
    Product.countDocuments({ seller: sellerId, status: 'active' }),
    Product.countDocuments({ seller: sellerId, stock: 0 }),
    SubOrder.countDocuments({ seller: sellerId }),
    SubOrder.countDocuments({ seller: sellerId, status: { $in: ['pending', 'confirmed'] } }),
    SubOrder.countDocuments({ seller: sellerId, status: 'processing' }),
    SubOrder.countDocuments({ seller: sellerId, status: 'delivered' }),
    SubOrder.countDocuments({ seller: sellerId, status: 'cancelled' }),
    SubOrder.countDocuments({ seller: sellerId, createdAt: { $gte: startOfDay } }),
    SubOrder.countDocuments({ seller: sellerId, $or: [{ paymentStatus: 'paid' }, { codPaymentStatus: 'paid' }] })
  ]);

  const revenueAgg = await SubOrder.aggregate([
    {
      $match: {
        seller: require('mongoose').Types.ObjectId.createFromHexString(sellerId.toString()),
        status: 'delivered',
        $or: [{ paymentStatus: 'paid' }, { codPaymentStatus: 'paid' }]
      }
    },
    { $group: { _id: null, totalRevenue: { $sum: '$subtotal' } } }
  ]);

  const recentOrders = await SubOrder.find({ seller: sellerId })
    .populate('user', 'name email')
    .populate('parentOrder', 'orderId total subtotal shippingCost tax discount paymentMethod paymentStatus subOrders')
    .sort({ createdAt: -1 }).limit(10).lean();

  const topProducts = await Product.find({ seller: sellerId })
    .sort({ totalSold: -1 }).limit(5).lean();

  const seller = await Seller.findById(sellerId);
  let subscriptionUsage = null;
  if (seller && seller.currentSubscriptionId) {
    const sub = await SellerSubscription.findById(seller.currentSubscriptionId);
    if (sub) subscriptionUsage = sub.getUsage();
  }

  return {
    totalProducts, activeProducts, outOfStock,     totalOrders, pendingOrders,
    processingOrders, deliveredOrders, cancelledOrders,
    todayOrders, paidOrders,
    totalRevenue: revenueAgg[0] ? revenueAgg[0].totalRevenue : 0,
    recentOrders, topProducts, subscriptionUsage
  };
};

const getSellerAnalytics = async (sellerId, dateRange = {}) => {
  const match = { seller: require('mongoose').Types.ObjectId.createFromHexString(sellerId.toString()) };
  if (dateRange.startDate && dateRange.endDate) {
    match.createdAt = { $gte: new Date(dateRange.startDate), $lte: new Date(dateRange.endDate) };
  }

  const revenueChart = await SubOrder.aggregate([
    {
      $match: {
        ...match,
        status: 'delivered',
        $or: [{ paymentStatus: 'paid' }, { codPaymentStatus: 'paid' }]
      }
    },
    { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, revenue: { $sum: '$subtotal' }, orders: { $sum: 1 } } },
    { $sort: { _id: 1 } }
  ]);

  const orderStats = await SubOrder.aggregate([
    { $match: match },
    { $group: { _id: '$status', count: { $sum: 1 } } }
  ]);

  return { revenueChart, orderStats };
};

const getSellers = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.approvalStatus) filter.approvalStatus = filters.approvalStatus;
  if (filters.subscriptionStatus) filter.subscriptionStatus = filters.subscriptionStatus;
  if (filters.kycStatus) filter.kycStatus = filters.kycStatus;
  if (filters.isActive !== undefined) filter.isActive = filters.isActive;
  if (filters.search) {
    filter.$or = [
      { businessName: { $regex: filters.search, $options: 'i' } },
      { businessEmail: { $regex: filters.search, $options: 'i' } }
    ];
  }

  const [sellers, total] = await Promise.all([
    Seller.find(filter).populate('userId', 'name email phone').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Seller.countDocuments(filter)
  ]);
  return { sellers, pagination: calculatePagination(page, limit, total) };
};

const saveKycDraft = async (sellerId, data) => {
  const allowed = ['businessName', 'businessType', 'businessEmail', 'businessPhone', 'description', 'address', 'gstNumber', 'panNumber', 'bankDetails', 'businessLegalName', 'businessDisplayName', 'businessRegistrationType', 'district', 'sellerLegalName', 'dateOfBirth', 'identityMethod', 'identityDocumentType', 'identityNumber'];
  const update = {};
  allowed.forEach((f) => { if (data[f] !== undefined) update[f] = data[f]; });
  const seller = await Seller.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');
  Object.assign(seller, update);
  if (seller.kycStatus === 'not_submitted' || seller.kycStatus === 'rejected') {
    seller.kycStatus = 'in_progress';
  }
  await seller.save();
  return seller;
};

const submitKyc = async (sellerId) => {
  const seller = await Seller.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');
  if (seller.kycStatus === 'submitted') {
    throw ApiError.badRequest('KYC is already submitted and awaiting verification');
  }
  if (seller.kycStatus === 'approved') {
    throw ApiError.badRequest('KYC is already approved');
  }
  if (!seller.documents || seller.documents.length === 0) {
    throw ApiError.badRequest('Please upload at least one KYC document before submitting');
  }
  seller.kycStatus = 'submitted';
  seller.kycSubmittedAt = new Date();
  seller.kycNote = null;
  await seller.save();
  return seller;
};

const reviewSellerDocument = async (sellerId, documentId, status, adminId, reason) => {
  const seller = await Seller.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');
  const doc = seller.documents.id(documentId);
  if (!doc) throw ApiError.notFound('Document not found');
  doc.status = status;
  doc.verified = status === 'verified';
  doc.reviewedBy = adminId;
  doc.reviewedAt = new Date();
  doc.rejectionReason = status === 'rejected' ? (reason || 'Rejected') : null;
  await seller.save();
  return seller;
};

const verifyKyc = async (sellerId, adminId, note) => {
  const sellerCheck = await Seller.findById(sellerId);
  if (!sellerCheck) throw ApiError.notFound('Seller not found');
  const pendingDocs = (sellerCheck.documents || []).filter((d) => d.status !== 'verified');
  if (pendingDocs.length > 0) {
    throw ApiError.badRequest('All documents must be verified before KYC approval');
  }
  const now = new Date();
  const seller = await Seller.findByIdAndUpdate(sellerId, {
    kycStatus: 'approved',
    kycVerifiedAt: now,
    kycVerifiedBy: adminId,
    kycNote: note || 'KYC verified',
    kycApprovedAt: now
  }, { new: true });
  if (seller) {
    try {
      const { AuditLog } = require('../models');
      await AuditLog.logAction({ actorId: adminId, actorRole: 'admin', action: 'KYC_APPROVED', entity: 'Seller', entityId: sellerId, newState: { kycStatus: 'approved' } });
    } catch (e) {}
  }
  if (!seller) throw ApiError.notFound('Seller not found');

  // Idempotent approval email
  try {
    const { KycEmailEvent, User } = require('../models');
    const emailService = require('./email.service');
    const user = await User.findById(seller.userId);
    const version = seller.kycVersion || 1;
    const idempotencyKey = `SELLER_KYC_APPROVED:${sellerId}:${version}`;
    let event = await KycEmailEvent.findOne({ idempotencyKey });
    if (!event) {
      event = await KycEmailEvent.create({
        sellerId,
        applicationId: sellerId,
        approvalVersion: version,
        recipientEmail: user?.email || '',
        idempotencyKey,
        deliveryStatus: 'PENDING'
      });
    }
    if (event.deliveryStatus !== 'SENT') {
      // Send email asynchronously; do not block KYC approval
      emailService.sendKycApprovalEmail(user, seller, now).then(async (result) => {
        if (result && result.success) {
          event.deliveryStatus = 'SENT';
          event.sentAt = new Date();
          event.lastError = null;
        } else {
          event.deliveryStatus = 'FAILED';
          event.lastError = (result && result.error) || 'Unknown error';
          event.retryCount = (event.retryCount || 0) + 1;
        }
        await event.save();
      }).catch(async (err) => {
        event.deliveryStatus = 'FAILED';
        event.lastError = err.message;
        event.retryCount = (event.retryCount || 0) + 1;
        await event.save();
      });
    }
  } catch (e) {
    // Do not fail KYC approval due to email
  }

  return seller;
};

const requestResubmission = async (sellerId, adminId, note, documentIds) => {
  const seller = await Seller.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');
  seller.kycStatus = 'rejected';
  seller.kycRejectionReason = note || 'Resubmission required';
  seller.kycReviewedAt = new Date();
  seller.kycVerifiedBy = adminId;
  if (Array.isArray(documentIds)) {
    documentIds.forEach((id) => {
      const doc = seller.documents.id(id);
      if (doc) {
        doc.status = 'rejected';
        doc.rejectionReason = note || 'Resubmission required';
        doc.reviewedBy = adminId;
        doc.reviewedAt = new Date();
      }
    });
  }
  seller.kycVersion = (seller.kycVersion || 1) + 1;
  await seller.save();
  return seller;
};

const rejectKyc = async (sellerId, adminId, note) => {
  const seller = await Seller.findByIdAndUpdate(sellerId, {
    kycStatus: 'rejected',
    kycVerifiedBy: adminId,
    kycNote: note || 'KYC rejected'
  }, { new: true });
  if (!seller) throw ApiError.notFound('Seller not found');
  return seller;
};

const approveSeller = async (sellerId, adminId, note) => {
  const seller = await Seller.findByIdAndUpdate(sellerId, {
    approvalStatus: 'approved', approvedAt: new Date(), approvedBy: adminId, approvalNote: note || 'Approved'
  }, { new: true });
  if (!seller) throw ApiError.notFound('Seller not found');
  try {
    if (seller.userId) {
      require('./notification.service').sendToUser(String(seller.userId), {
        title: 'Seller account approved',
        body: 'Your seller account is approved. You can start adding products.',
        type: 'seller_update',
        clickAction: 'seller_dashboard',
        data: { event: 'seller_approved', entity: 'Seller', entityId: seller._id, action: 'seller_approved' }
      }).catch(() => {});
    }
  } catch (_) {}
  return seller;
};

const retryKycApprovalEmail = async (sellerId) => {
  const { KycEmailEvent, User } = require('../models');
  const emailService = require('./email.service');
  const seller = await Seller.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');
  const user = await User.findById(seller.userId);
  const version = seller.kycVersion || 1;
  const idempotencyKey = `SELLER_KYC_APPROVED:${sellerId}:${version}`;
  let event = await KycEmailEvent.findOne({ sellerId }).sort({ createdAt: -1 });
  if (!event) {
    event = await KycEmailEvent.create({
      sellerId,
      applicationId: sellerId,
      approvalVersion: version,
      recipientEmail: user?.email || '',
      idempotencyKey,
      deliveryStatus: 'PENDING'
    });
  }
  const result = await emailService.sendKycApprovalEmail(user, seller, seller.kycApprovedAt || new Date());
  if (result && result.success) {
    event.deliveryStatus = 'SENT';
    event.sentAt = new Date();
    event.lastError = null;
  } else {
    event.deliveryStatus = 'FAILED';
    event.lastError = (result && result.error) || 'Unknown error';
    event.retryCount = (event.retryCount || 0) + 1;
  }
  await event.save();
  return event;
};

const rejectSeller = async (sellerId, adminId, note) => {
  const seller = await Seller.findByIdAndUpdate(sellerId, {
    approvalStatus: 'rejected', approvedBy: adminId, approvalNote: note || 'Rejected'
  }, { new: true });
  if (!seller) throw ApiError.notFound('Seller not found');
  try {
    if (seller.userId) {
      require('./notification.service').sendToUser(String(seller.userId), {
        title: 'Seller account rejected',
        body: `Your seller account was rejected${note ? `: ${note}` : '.'}`,
        type: 'seller_update',
        clickAction: 'seller_dashboard',
        data: { event: 'seller_rejected', entity: 'Seller', entityId: seller._id, action: 'seller_rejected' }
      }).catch(() => {});
    }
  } catch (_) {}
  return seller;
};

const blockSeller = async (sellerId, adminId, note) => {
  const seller = await Seller.findByIdAndUpdate(sellerId, {
    approvalStatus: 'blocked', approvedBy: adminId, approvalNote: note || 'Blocked'
  }, { new: true });
  if (!seller) throw ApiError.notFound('Seller not found');
  return seller;
};

const unblockSeller = async (sellerId, adminId, note) => {
  const seller = await Seller.findByIdAndUpdate(sellerId, {
    approvalStatus: 'approved', approvedBy: adminId, approvalNote: note || 'Unblocked'
  }, { new: true });
  if (!seller) throw ApiError.notFound('Seller not found');
  return seller;
};

const getSellerPayouts = async (sellerId, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const [transactions, total] = await Promise.all([
    Transaction.find({ seller: sellerId }).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Transaction.countDocuments({ seller: sellerId })
  ]);
  return { transactions, pagination: calculatePagination(page, limit, total) };
};

const getSellerCommission = async (sellerId, query = {}) => {
  const seller = await Seller.findById(sellerId).lean();
  if (!seller) throw ApiError.notFound('Seller not found');
  const { page, limit, skip } = getPagination(query);
  const [records, total] = await Promise.all([
    Commission.find({ seller: sellerId }).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Commission.countDocuments({ seller: sellerId })
  ]);
  return {
    commission: seller.commission || { type: 'percentage', value: 10 },
    records,
    pagination: calculatePagination(page, limit, total)
  };
};

const updateSellerCommission = async (sellerId, commissionData) => {
  const seller = await Seller.findByIdAndUpdate(sellerId, { commission: commissionData }, { new: true });
  if (!seller) throw ApiError.notFound('Seller not found');
  return seller;
};

const getSellerCustomerStats = async (sellerId) => {
  const sid = new (require('mongoose')).Types.ObjectId(sellerId);
  const match = { seller: sid };
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const [distinctUsers, aggTotals, newCustomersAgg, returningAgg] = await Promise.all([
    SubOrder.distinct('user', match),
    SubOrder.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          totalOrders: { $sum: 1 },
          totalPurchase: { $sum: '$total' },
          completedOrders: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } },
          cancelledOrders: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } }
        }
      }
    ]),
    SubOrder.aggregate([
      { $match: match },
      { $group: { _id: '$user', firstOrder: { $min: '$createdAt' } } },
      { $match: { firstOrder: { $gte: thirtyDaysAgo } } },
      { $count: 'count' }
    ]),
    SubOrder.aggregate([
      { $match: match },
      { $group: { _id: '$user', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $count: 'count' }
    ])
  ]);

  const totalOrders = aggTotals[0]?.totalOrders || 0;
  const totalPurchase = aggTotals[0]?.totalPurchase || 0;
  const completedOrders = aggTotals[0]?.completedOrders || 0;
  const cancelledOrders = aggTotals[0]?.cancelledOrders || 0;
  const pendingOrders = Math.max(0, totalOrders - completedOrders - cancelledOrders);

  return {
    totalCustomers: distinctUsers.length,
    newCustomers: newCustomersAgg[0]?.count || 0,
    returningCustomers: returningAgg[0]?.count || 0,
    totalOrders,
    completedOrders,
    pendingOrders,
    cancelledOrders,
    totalPurchaseValue: totalPurchase,
    averageOrderValue: totalOrders ? Math.round(totalPurchase / totalOrders) : 0
  };
};

const getSellerCustomers = async (sellerId, filters = {}, query = {}) => {
  const mongoose = require('mongoose');
  const { page, limit, skip } = getPagination(query);
  const sid = new mongoose.Types.ObjectId(sellerId);
  const match = { seller: sid };
  if (filters.status) match.status = filters.status;
  if (filters.startDate && filters.endDate) {
    match.createdAt = { $gte: new Date(filters.startDate), $lte: new Date(filters.endDate) };
  }

  const sortField = query.sortBy || 'lastOrderDate';
  const sortOrder = query.sortOrder === 'asc' ? 1 : -1;
  const sortKey = sortField === 'name' ? 'user.name' : sortField;

  const pipeline = [
    { $match: match },
    {
      $group: {
        _id: '$user',
        totalOrders: { $sum: 1 },
        totalPurchase: { $sum: '$total' },
        lastOrderDate: { $max: '$createdAt' },
        firstOrderDate: { $min: '$createdAt' }
      }
    },
    { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
    { $unwind: '$user' }
  ];

  if (filters.search) {
    const regex = new RegExp(String(filters.search).trim(), 'i');
    const or = [
      { 'user.name': regex },
      { 'user.email': regex },
      { 'user.phone': regex }
    ];
    if (mongoose.Types.ObjectId.isValid(filters.search)) {
      or.push({ _id: new mongoose.Types.ObjectId(filters.search) });
    }
    pipeline.push({ $match: { $or: or } });
  }

  pipeline.push({ $sort: { [sortKey]: sortOrder } });
  pipeline.push({
    $facet: {
      data: [{ $skip: skip }, { $limit: limit }],
      total: [{ $count: 'count' }]
    }
  });

  const agg = await SubOrder.aggregate(pipeline);
  const rows = agg[0]?.data || [];
  const total = agg[0]?.total?.[0]?.count || 0;

  const customers = rows.map((c) => ({
    customerId: c._id,
    name: c.user.name,
    email: c.user.email,
    phone: c.user.phone,
    profileImage: c.user.profileImage,
    totalOrders: c.totalOrders,
    totalPurchase: c.totalPurchase,
    lastOrderDate: c.lastOrderDate,
    firstOrderDate: c.firstOrderDate,
    status: c.user.isActive ? 'active' : 'inactive',
    createdAt: c.user.createdAt
  }));

  return { customers, pagination: calculatePagination(page, limit, total) };
};

const getSellerCustomerDetails = async (sellerId, customerId, actorId = null) => {
  const mongoose = require('mongoose');
  const sid = new mongoose.Types.ObjectId(sellerId);
  const cid = new mongoose.Types.ObjectId(customerId);
  const exists = await SubOrder.exists({ seller: sid, user: cid });
  if (!exists) throw ApiError.forbidden('You do not have access to this customer');
  const user = await User.findById(cid).lean();
  if (!user) throw ApiError.notFound('Customer not found');

  const orders = await SubOrder.find({ seller: sid, user: cid })
    .populate('parentOrder', 'orderId shippingAddress paymentMethod paymentStatus')
    .sort({ createdAt: -1 })
    .lean();

  const productMap = {};
  for (const o of orders) {
    for (const it of (o.items || [])) {
      const pid = String(it.product);
      if (!productMap[pid]) {
        productMap[pid] = { productId: it.product, name: it.name, image: it.image, quantity: 0, total: 0 };
      }
      productMap[pid].quantity += it.quantity || 0;
      productMap[pid].total += it.total || 0;
    }
  }

  const returns = await Return.find({ seller: sid, user: cid }).sort({ createdAt: -1 }).lean();

  if (actorId) {
    try {
      const { AuditLog } = require('../models');
      await AuditLog.logAction({
        actorId,
        actorRole: 'seller',
        action: 'CUSTOMER_DETAIL_VIEWED',
        entity: 'User',
        entityId: cid,
        metadata: { sellerId }
      });
    } catch (e) { /* non-fatal */ }
  }

  return {
    customer: {
      _id: user._id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      profileImage: user.profileImage,
      createdAt: user.createdAt,
      isActive: user.isActive
    },
    stats: {
      totalOrders: orders.length,
      totalPurchase: orders.reduce((s, o) => s + (o.total || 0), 0),
      lastOrderDate: orders[0]?.createdAt || null
    },
    orders,
    purchasedProducts: Object.values(productMap),
    returns
  };
};

const getSellerAdminStats = async () => {
  const mongoose = require('mongoose');
  const [total, active, pendingApproval, blocked, suspended, kycAgg, subAgg, revenueAgg] = await Promise.all([
    Seller.countDocuments({}),
    Seller.countDocuments({ approvalStatus: 'approved', isActive: true }),
    Seller.countDocuments({ approvalStatus: 'pending' }),
    Seller.countDocuments({ approvalStatus: 'blocked' }),
    Seller.countDocuments({ approvalStatus: 'suspended' }),
    Seller.aggregate([{ $group: { _id: '$kycStatus', count: { $sum: 1 } } }]),
    Seller.aggregate([{ $group: { _id: '$subscriptionStatus', count: { $sum: 1 } } }]),
    Seller.aggregate([{ $group: { _id: null, total: { $sum: '$totalRevenue' } } }])
  ]);

  const kycMap = {};
  kycAgg.forEach((k) => { kycMap[k._id || 'not_submitted'] = k.count; });
  const subMap = {};
  subAgg.forEach((s) => { subMap[s._id || 'none'] = s.count; });

  return {
    totalSellers: total,
    activeSellers: active,
    pendingApprovals: pendingApproval,
    blockedSellers: blocked,
    suspendedSellers: suspended,
    pendingKycSellers: (kycMap.submitted || 0) + (kycMap.under_review || 0) + (kycMap.in_progress || 0),
    verifiedSellers: kycMap.approved || 0,
    rejectedSellers: kycMap.rejected || 0,
    activeSubscriptions: subMap.active || 0,
    expiredSubscriptions: subMap.expired || 0,
    totalSellerRevenue: revenueAgg[0]?.total || 0,
    pendingSellerPayouts: 0
  };
};

module.exports = {
  getSellerById,
  getSellerProfile: getSellerById,
  getSellerByUserId,
  submitKyc,
  saveKycDraft,
  verifyKyc,
  rejectKyc,
  updateSellerProfile,
  updateSellerLogo,
  uploadSellerLogo,
  updateSellerBanner,
  uploadSellerBanner,
  uploadSellerDocument,
  deleteSellerDocument,
  getDocumentAccessUrl,
  reviewSellerDocument,
  getSellerDashboard,
  getSellerAnalytics,
  getSellers,
  approveSeller,
  verifyKyc,
  rejectKyc,
  requestResubmission,
  retryKycApprovalEmail,
  reviewSellerDocument,
  rejectSeller,
  blockSeller,
  unblockSeller,
  getSellerPayouts,
  getSellerCommission,
  updateSellerCommission,
  getSellerCustomerStats,
  getSellerCustomers,
  getSellerCustomerDetails,
  getSellerAdminStats
};
