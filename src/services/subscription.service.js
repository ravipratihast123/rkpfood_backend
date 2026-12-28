/**
 * @file Subscription Service
 * @description Plan CRUD, subscription purchase/activate/renew/upgrade/cancel/expiry
 */

const { razorpay } = require('../config/razorpay');
const config = require('../config');
const { SubscriptionPlan, SellerSubscription, SubscriptionPayment, Seller, Invoice, Notification } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination, generateInvoiceNumber, addMonths, addYears } = require('../utils/helpers');
const paymentService = require('./payment.service');
const logger = require('../utils/logger');

const createRazorpayOrderSafe = async (options) => {
  try {
    return await razorpay.orders.create(options);
  } catch (err) {
    const desc = err?.error?.description || err?.message || 'Unable to initiate Razorpay payment order';
    const status = Number(err?.statusCode) || 502;
    logger.error('Razorpay order creation failed:', { status, desc });
    if (status >= 400 && status < 500) {
      throw ApiError.badRequest(`Payment gateway error: ${desc}`, [], 'PAYMENT_GATEWAY_ERROR');
    }
    throw new ApiError(502, `Payment gateway unavailable: ${desc}`, [], 'PAYMENT_GATEWAY_UNAVAILABLE');
  }
};

// ── Plan CRUD ─────────────────────────────────────────
const getPlans = async (filters = {}) => {
  const filter = { isActive: true };
  if (filters.billingCycle) filter.billingCycle = filters.billingCycle;
  return SubscriptionPlan.find(filter).sort({ sortOrder: 1 }).lean();
};

const getPlanById = async (planId) => {
  const plan = await SubscriptionPlan.findById(planId);
  if (!plan) throw ApiError.notFound('Subscription plan not found');
  return plan;
};

const createPlan = async (planData) => {
  const existing = await SubscriptionPlan.findOne({ name: planData.name });
  if (existing) throw ApiError.conflict('Plan with this name already exists');
  return SubscriptionPlan.create(planData);
};

const updatePlan = async (planId, planData) => {
  const plan = await SubscriptionPlan.findById(planId);
  if (!plan) throw ApiError.notFound('Plan not found');
  Object.assign(plan, planData);
  await plan.save();
  return plan;
};

const deletePlan = async (planId) => {
  const plan = await SubscriptionPlan.findById(planId);
  if (!plan) throw ApiError.notFound('Plan not found');

  const activeSubscriptions = await SellerSubscription.countDocuments({
    planId,
    status: 'active'
  });
  if (activeSubscriptions > 0) {
    plan.isActive = false;
    await plan.save();
    return { deactivated: true, message: 'Plan deactivated (active subscriptions exist)' };
  }

  await SubscriptionPlan.findByIdAndDelete(planId);
  return { deleted: true };
};

// ── Calculate end date ────────────────────────────────
const calculateEndDate = (startDate, billingCycle, customDurationDays) => {
  switch (billingCycle) {
    case 'monthly':
      return addMonths(startDate, 1);
    case 'yearly':
      return addYears(startDate, 1);
    case 'lifetime':
      return null;
    case 'custom':
      if (!customDurationDays) return addMonths(startDate, 1);
      const end = new Date(startDate);
      end.setUTCDate(end.getUTCDate() + customDurationDays);
      return end;
    default:
      return addMonths(startDate, 1);
  }
};

// ── Subscribe to plan ─────────────────────────────────
const subscribeToPlan = async (sellerId, planId, origin = null) => {
  const seller = await Seller.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');

  const plan = await SubscriptionPlan.findById(planId);
  if (!plan) throw ApiError.notFound('Plan not found');
  if (!plan.isActive) throw ApiError.badRequest('This plan is no longer available', [], 'PLAN_INACTIVE');

  // For free plan: activate directly
  if (plan.price === 0) {
    const now = new Date();
    const endDate = calculateEndDate(now, plan.billingCycle, plan.customDurationDays);

    const subscription = await SellerSubscription.create({
      sellerId: seller._id,
      planId: plan._id,
      planName: plan.name,
      amount: 0,
      currency: 'INR',
      billingCycle: plan.billingCycle,
      startDate: now,
      endDate,
      status: 'active',
      autoRenew: false,
      productLimit: plan.productLimit,
      monthlyOrderLimit: plan.monthlyOrderLimit,
      staffLimit: plan.staffLimit,
      storageLimitMB: plan.storageLimitMB,
      imagesPerProduct: plan.imagesPerProduct,
      couponLimit: plan.couponLimit,
      features: plan.features,
      commission: { type: plan.commissionType, value: plan.commissionValue }
    });

    seller.currentSubscriptionId = subscription._id;
    seller.currentPlanId = plan._id;
    seller.subscriptionStatus = 'active';
    seller.subscriptionEndDate = endDate;
    await seller.save();

    return { subscription, requiresPayment: false };
  }

  // For paid plan: create Razorpay order
  const rzpOrder = await createRazorpayOrderSafe({
    amount: plan.price,
    currency: 'INR',
    receipt: `sub_${seller._id}_${Date.now()}`,
    notes: { sellerId: seller._id.toString(), planId: plan._id.toString(), planName: plan.name }
  });

  // Create pending subscription
  const subscription = await SellerSubscription.create({
    sellerId: seller._id,
    planId: plan._id,
    planName: plan.name,
    amount: plan.price,
    currency: 'INR',
    billingCycle: plan.billingCycle,
    status: 'pending',
    razorpayOrderId: rzpOrder.id,
    productLimit: plan.productLimit,
    monthlyOrderLimit: plan.monthlyOrderLimit,
    staffLimit: plan.staffLimit,
    storageLimitMB: plan.storageLimitMB,
    imagesPerProduct: plan.imagesPerProduct,
    couponLimit: plan.couponLimit,
    features: plan.features,
    commission: { type: plan.commissionType, value: plan.commissionValue }
  });

  // Create pending payment record
  await SubscriptionPayment.create({
    sellerId: seller._id,
    planId: plan._id,
    subscriptionId: subscription._id,
    razorpayOrderId: rzpOrder.id,
    amount: plan.price,
    currency: 'INR',
    status: 'created'
  });

  const sessionToken = paymentService.signCheckoutSession({
    flow: 'subscription',
    razorpayOrderId: rzpOrder.id,
    amount: plan.price,
    currency: 'INR',
    userId: seller.userId,
    sellerId: seller._id,
    subscriptionId: subscription._id,
    name: 'Seller Hub Subscription',
    description: `${plan.name} Subscription Plan (${plan.billingCycle})`,
    prefill: {
      name: seller.businessName || '',
      email: seller.businessEmail || '',
      contact: seller.businessPhone || ''
    }
  });
  const checkoutUrl = paymentService.buildCheckoutUrl(sessionToken, origin);

  return {
    subscription,
    requiresPayment: true,
    keyId: config.razorpay.keyId,
    razorpayOrderId: rzpOrder.id,
    amount: plan.price,
    currency: 'INR',
    checkoutUrl,
    checkoutSessionToken: sessionToken,
    plan: { name: plan.name, price: plan.price, billingCycle: plan.billingCycle }
  };
};

// ── Activate subscription after payment ───────────────
const activateSubscription = async (subscriptionId, paymentDetails, options = {}) => {
  const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = paymentDetails;

  if (!options.skipClientSignature) {
    paymentService.verifyRazorpayPayment(razorpayOrderId, razorpayPaymentId, razorpaySignature);
  }

  const subscription = subscriptionId
    ? await SellerSubscription.findById(subscriptionId)
    : await SellerSubscription.findOne({ razorpayOrderId });
  if (!subscription) throw ApiError.notFound('Subscription not found');

  // Idempotency: already active
  if (subscription.status === 'active') {
    await SubscriptionPayment.updateOne(
      { razorpayOrderId, status: { $ne: 'success' } },
      { $set: { razorpayPaymentId, ...(razorpaySignature ? { razorpaySignature } : {}), status: 'success' } }
    );
    return subscription;
  }

  if (subscription.razorpayOrderId !== razorpayOrderId) {
    throw ApiError.badRequest('Razorpay order ID mismatch', [], 'ORDER_MISMATCH');
  }

  // Prevent reusing the same razorpayPaymentId across different subscriptions
  const duplicateSubPayment = await SubscriptionPayment.findOne({
    razorpayPaymentId,
    razorpayOrderId: { $ne: razorpayOrderId },
    status: 'success'
  });
  if (duplicateSubPayment) {
    throw ApiError.conflict('Duplicate Razorpay payment ID detected', 'DUPLICATE_PAYMENT');
  }

  // Verify amount and payment status with Razorpay server-side
  let rzpPayment;
  try {
    rzpPayment = await razorpay.payments.fetch(razorpayPaymentId);
  } catch (err) {
    const desc = err?.error?.description || err?.message || 'Unable to verify payment with Razorpay';
    throw ApiError.badRequest(`Payment gateway verification error: ${desc}`, [], 'PAYMENT_GATEWAY_ERROR');
  }
  if (String(rzpPayment.order_id || '') !== String(razorpayOrderId)) {
    throw ApiError.badRequest('Razorpay order ID mismatch', [], 'ORDER_MISMATCH');
  }
  if (Number(rzpPayment.amount) !== Number(subscription.amount)) {
    throw ApiError.badRequest('Payment amount mismatch', [], 'AMOUNT_MISMATCH');
  }
  if (String(rzpPayment.currency || 'INR').toUpperCase() !== String(subscription.currency || 'INR').toUpperCase()) {
    throw ApiError.badRequest('Payment currency mismatch', [], 'CURRENCY_MISMATCH');
  }
  if (rzpPayment.status === 'authorized') {
    try {
      rzpPayment = await razorpay.payments.capture(razorpayPaymentId, Number(subscription.amount), subscription.currency || 'INR');
    } catch (captureErr) {
      logger.warn(`Razorpay subscription capture failed for ${razorpayPaymentId}: ${captureErr?.error?.description || captureErr.message}`);
    }
  }
  if (rzpPayment.status !== 'captured') {
    throw ApiError.badRequest(`Payment is not captured (status: ${rzpPayment.status})`, [], 'PAYMENT_NOT_CAPTURED');
  }

  const now = new Date();
  const plan = await SubscriptionPlan.findById(subscription.planId);
  const endDate = calculateEndDate(now, subscription.billingCycle, plan ? plan.customDurationDays : null);

  // Deactivate prior active subscriptions for this seller on new paid activation
  await SellerSubscription.updateMany(
    { sellerId: subscription.sellerId, _id: { $ne: subscription._id }, status: 'active' },
    { $set: { status: 'cancelled' } }
  );

  subscription.status = 'active';
  subscription.startDate = now;
  subscription.endDate = endDate;
  subscription.razorpayPaymentId = razorpayPaymentId;
  await subscription.save();

  // Update seller
  const seller = await Seller.findById(subscription.sellerId);
  if (seller) {
    seller.currentSubscriptionId = subscription._id;
    seller.currentPlanId = subscription.planId;
    seller.subscriptionStatus = 'active';
    seller.subscriptionEndDate = endDate;
    await seller.save();
  }

  // Update payment record
  const updatedPayment = await SubscriptionPayment.findOneAndUpdate(
    { razorpayOrderId },
    {
      razorpayPaymentId,
      ...(razorpaySignature ? { razorpaySignature } : {}),
      status: 'success',
      paymentMethod: rzpPayment.method || null
    },
    { new: true }
  );

  // Generate invoice idempotently
  let invoice = await Invoice.findOne({
    $or: [{ subscription: subscription._id }, { razorpayPaymentId }]
  });
  if (!invoice) {
    invoice = await Invoice.create({
      invoiceNumber: generateInvoiceNumber(),
      type: 'subscription',
      seller: subscription.sellerId,
      subscription: subscription._id,
      payment: updatedPayment?._id || null,
      businessName: seller?.businessName || '',
      gstNumber: seller?.gstNumber || null,
      address: seller?.address || {},
      planName: subscription.planName,
      amount: subscription.amount,
      tax: Math.round(subscription.amount * 0.18),
      total: subscription.amount + Math.round(subscription.amount * 0.18),
      currency: 'INR',
      billingCycle: subscription.billingCycle,
      razorpayOrderId,
      razorpayPaymentId,
      paidAt: now,
      periodStart: now,
      periodEnd: endDate,
      status: 'paid'
    });
  }

  // Update payment with invoice
  await SubscriptionPayment.findOneAndUpdate(
    { razorpayOrderId },
    { invoiceId: invoice._id }
  );

  // Send notification
  if (seller) {
    await Notification.create({
      user: seller.userId,
      title: 'Subscription Activated',
      body: `Your ${subscription.planName} subscription is now active!`,
      type: 'subscription',
      data: {
        entity: 'SellerSubscription',
        entityId: subscription._id,
        action: 'subscription_activated'
      }
    });
  }

  return subscription;
};

const activateSubscriptionFromWebhook = async (razorpayOrderId, razorpayPaymentId) => {
  return activateSubscription(
    null,
    { razorpayOrderId, razorpayPaymentId, razorpaySignature: null },
    { skipClientSignature: true }
  );
};

// ── Cancel subscription ───────────────────────────────
const cancelSubscription = async (subscriptionId, reason) => {
  const subscription = await SellerSubscription.findById(subscriptionId);
  if (!subscription) throw ApiError.notFound('Subscription not found');

  subscription.status = 'cancelled';
  subscription.autoRenew = false;
  await subscription.save();

  await Seller.findByIdAndUpdate(subscription.sellerId, {
    subscriptionStatus: 'cancelled'
  });

  return subscription;
};

// ── Renew subscription ───────────────────────────────
const renewSubscription = async (subscriptionId, origin = null) => {
  const subscription = await SellerSubscription.findById(subscriptionId);
  if (!subscription) throw ApiError.notFound('Subscription not found');

  const plan = await SubscriptionPlan.findById(subscription.planId);
  if (!plan) throw ApiError.notFound('Plan no longer exists');
  if (!plan.isActive) throw ApiError.badRequest('This plan is no longer available');

  const seller = await Seller.findById(subscription.sellerId);

  // Create new Razorpay order for renewal
  const rzpOrder = await createRazorpayOrderSafe({
    amount: plan.price,
    currency: 'INR',
    receipt: `renew_${subscription.sellerId}_${Date.now()}`,
    notes: {
      sellerId: subscription.sellerId.toString(),
      planId: plan._id.toString(),
      type: 'renewal',
      originalSubscriptionId: subscriptionId
    }
  });

  await SubscriptionPayment.create({
    sellerId: subscription.sellerId,
    planId: plan._id,
    subscriptionId: subscription._id,
    razorpayOrderId: rzpOrder.id,
    amount: plan.price,
    currency: 'INR',
    status: 'created',
    type: 'renewal'
  });

  const sessionToken = paymentService.signCheckoutSession({
    flow: 'subscription',
    razorpayOrderId: rzpOrder.id,
    amount: plan.price,
    currency: 'INR',
    userId: seller?.userId || null,
    sellerId: subscription.sellerId,
    subscriptionId: subscription._id,
    name: 'Seller Hub Subscription Renewal',
    description: `${plan.name} Renewal (${plan.billingCycle})`,
    prefill: {
      name: seller?.businessName || '',
      email: seller?.businessEmail || '',
      contact: seller?.businessPhone || ''
    }
  });
  const checkoutUrl = paymentService.buildCheckoutUrl(sessionToken, origin);

  return {
    keyId: config.razorpay.keyId,
    razorpayOrderId: rzpOrder.id,
    amount: plan.price,
    currency: 'INR',
    checkoutUrl,
    checkoutSessionToken: sessionToken,
    plan: { name: plan.name, price: plan.price, billingCycle: plan.billingCycle }
  };
};

// ── Upgrade subscription ─────────────────────────────
const upgradeSubscription = async (sellerId, newPlanId, origin = null) => {
  const seller = await Seller.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');

  const newPlan = await SubscriptionPlan.findById(newPlanId);
  if (!newPlan) throw ApiError.notFound('Plan not found');
  if (!newPlan.isActive) throw ApiError.badRequest('This plan is not available');

  let upgradeAmount = newPlan.price;

  // Calculate proration if there's an active subscription (keep old plan active until payment succeeds)
  if (seller.currentSubscriptionId) {
    const currentSub = await SellerSubscription.findById(seller.currentSubscriptionId);
    if (currentSub && currentSub.status === 'active' && currentSub.endDate) {
      const now = new Date();
      const totalDays = (new Date(currentSub.endDate) - new Date(currentSub.startDate)) / (1000 * 60 * 60 * 24);
      const remainingDays = Math.max(0, (new Date(currentSub.endDate) - now) / (1000 * 60 * 60 * 24));
      const dailyRate = totalDays > 0 ? (currentSub.amount / totalDays) : 0;
      const credit = Math.round(dailyRate * remainingDays);
      upgradeAmount = Math.max(0, newPlan.price - credit);
    }
  }

  if (upgradeAmount === 0 || newPlan.price === 0) {
    // Free upgrade — activate directly
    return subscribeToPlan(sellerId, newPlanId, origin);
  }

  const rzpOrder = await createRazorpayOrderSafe({
    amount: upgradeAmount,
    currency: 'INR',
    receipt: `upgrade_${sellerId}_${Date.now()}`,
    notes: {
      sellerId: sellerId.toString(),
      planId: newPlanId.toString(),
      type: 'upgrade'
    }
  });

  // Create pending subscription
  const subscription = await SellerSubscription.create({
    sellerId,
    planId: newPlan._id,
    planName: newPlan.name,
    amount: upgradeAmount,
    currency: 'INR',
    billingCycle: newPlan.billingCycle,
    status: 'pending',
    razorpayOrderId: rzpOrder.id,
    productLimit: newPlan.productLimit,
    monthlyOrderLimit: newPlan.monthlyOrderLimit,
    staffLimit: newPlan.staffLimit,
    storageLimitMB: newPlan.storageLimitMB,
    imagesPerProduct: newPlan.imagesPerProduct,
    couponLimit: newPlan.couponLimit,
    features: newPlan.features,
    commission: { type: newPlan.commissionType, value: newPlan.commissionValue }
  });

  await SubscriptionPayment.create({
    sellerId,
    planId: newPlan._id,
    subscriptionId: subscription._id,
    razorpayOrderId: rzpOrder.id,
    amount: upgradeAmount,
    currency: 'INR',
    status: 'created',
    type: 'upgrade'
  });

  const sessionToken = paymentService.signCheckoutSession({
    flow: 'subscription',
    razorpayOrderId: rzpOrder.id,
    amount: upgradeAmount,
    currency: 'INR',
    userId: seller.userId,
    sellerId: seller._id,
    subscriptionId: subscription._id,
    name: 'Seller Hub Plan Upgrade',
    description: `Upgrade to ${newPlan.name} (${newPlan.billingCycle})`,
    prefill: {
      name: seller.businessName || '',
      email: seller.businessEmail || '',
      contact: seller.businessPhone || ''
    }
  });
  const checkoutUrl = paymentService.buildCheckoutUrl(sessionToken, origin);

  return {
    subscription,
    requiresPayment: true,
    keyId: config.razorpay.keyId,
    razorpayOrderId: rzpOrder.id,
    amount: upgradeAmount,
    currency: 'INR',
    checkoutUrl,
    checkoutSessionToken: sessionToken,
    plan: { name: newPlan.name, price: newPlan.price, billingCycle: newPlan.billingCycle }
  };
};

// ── Get seller subscription ──────────────────────────
const getSellerSubscription = async (sellerId) => {
  const seller = await Seller.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');

  if (!seller.currentSubscriptionId) {
    return { subscription: null, usage: null };
  }

  const subscription = await SellerSubscription.findById(seller.currentSubscriptionId)
    .populate('planId', 'name slug description price');

  if (!subscription) {
    return { subscription: null, usage: null };
  }

  return { subscription, usage: subscription.getUsage() };
};

// ── Get subscription history ─────────────────────────
const getSubscriptionHistory = async (sellerId, query = {}) => {
  const { page, limit, skip } = getPagination(query);

  const [subscriptions, total] = await Promise.all([
    SellerSubscription.find({ sellerId })
      .populate('planId', 'name slug')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    SellerSubscription.countDocuments({ sellerId })
  ]);

  return { subscriptions, pagination: calculatePagination(page, limit, total) };
};

// ── Admin: get all subscriptions ──────────────────────
const getAllSubscriptions = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};

  if (filters.status) filter.status = filters.status;
  if (filters.planId) filter.planId = filters.planId;

  const [subscriptions, total] = await Promise.all([
    SellerSubscription.find(filter)
      .populate('sellerId', 'businessName userId')
      .populate('planId', 'name price')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    SellerSubscription.countDocuments(filter)
  ]);

  return { subscriptions, pagination: calculatePagination(page, limit, total) };
};

// ── Subscription revenue ─────────────────────────────
const getSubscriptionRevenue = async (startDate, endDate) => {
  const match = { status: 'success' };
  if (startDate && endDate) {
    match.createdAt = { $gte: new Date(startDate), $lte: new Date(endDate) };
  }

  const revenue = await SubscriptionPayment.aggregate([
    { $match: match },
    {
      $group: {
        _id: null,
        totalRevenue: { $sum: '$amount' },
        totalPayments: { $sum: 1 }
      }
    }
  ]);

  const monthlyRevenue = await SubscriptionPayment.aggregate([
    { $match: match },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
        revenue: { $sum: '$amount' },
        count: { $sum: 1 }
      }
    },
    { $sort: { _id: 1 } }
  ]);

  return {
    total: revenue[0] || { totalRevenue: 0, totalPayments: 0 },
    monthly: monthlyRevenue
  };
};

// ── Check/expire subscriptions (for job) ──────────────
const checkSubscriptionExpiry = async () => {
  const now = new Date();
  const expired = await SellerSubscription.find({
    status: 'active',
    endDate: { $ne: null, $lt: now }
  });

  for (const sub of expired) {
    sub.status = 'expired';
    await sub.save();
    await Seller.findByIdAndUpdate(sub.sellerId, { subscriptionStatus: 'expired' });
  }

  return expired.length;
};

const resetMonthlyUsage = async () => {
  const result = await SellerSubscription.updateMany(
    { status: 'active' },
    { $set: { usedOrders: 0 } }
  );
  return result.modifiedCount;
};

module.exports = {
  getPlans,
  getPlanById,
  createPlan,
  updatePlan,
  deletePlan,
  subscribeToPlan,
  activateSubscription,
  activateSubscriptionFromWebhook,
  cancelSubscription,
  renewSubscription,
  upgradeSubscription,
  getSellerSubscription,
  getSubscriptionHistory,
  getAllSubscriptions,
  getSubscriptionRevenue,
  checkSubscriptionExpiry,
  resetMonthlyUsage
};
