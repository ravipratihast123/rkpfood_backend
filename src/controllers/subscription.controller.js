/**
 * @file Subscription Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const subscriptionService = require('../services/subscription.service');

// Public
const getPlans = catchAsync(async (req, res) => {
  const plans = await subscriptionService.getPlans({ isActive: true });
  ApiResponse.success(res, 'Subscription plans fetched', plans);
});

const getPlanById = catchAsync(async (req, res) => {
  const plan = await subscriptionService.getPlanById(req.params.id);
  ApiResponse.success(res, 'Plan fetched', plan);
});

// Seller endpoints
const getCurrentSubscription = catchAsync(async (req, res) => {
  const result = await subscriptionService.getSellerSubscription(req.seller._id);
  const subscription = result && result.subscription ? result.subscription : null;
  ApiResponse.success(res, 'Current subscription fetched', subscription);
});

const getSubscriptionUsage = catchAsync(async (req, res) => {
  const result = await subscriptionService.getSellerSubscription(req.seller._id);
  const subscription = result && result.subscription ? result.subscription : null;
  if (!subscription) {
    return ApiResponse.success(res, 'No active subscription', null);
  }
  const isUnlimited = (val) => val === -1;
  const calcRemaining = (used, limit) => isUnlimited(limit) ? -1 : Math.max(0, (limit || 0) - (used || 0));
  const usage = {
    products: { used: subscription.usedProducts || 0, limit: subscription.productLimit || 0, remaining: calcRemaining(subscription.usedProducts, subscription.productLimit) },
    orders: { used: subscription.usedOrders || 0, limit: subscription.monthlyOrderLimit || 0, remaining: calcRemaining(subscription.usedOrders, subscription.monthlyOrderLimit) },
    storage: { usedMB: subscription.usedStorageMB || 0, limitMB: subscription.storageLimitMB || 0, remainingMB: calcRemaining(subscription.usedStorageMB, subscription.storageLimitMB) },
    staff: { used: subscription.usedStaff || 0, limit: subscription.staffLimit || 0, remaining: calcRemaining(subscription.usedStaff, subscription.staffLimit) },
    coupons: { used: subscription.usedCoupons || 0, limit: subscription.couponLimit || 0, remaining: calcRemaining(subscription.usedCoupons, subscription.couponLimit) },
  };
  ApiResponse.success(res, 'Subscription usage fetched', usage);
});

const getSubscriptionHistory = catchAsync(async (req, res) => {
  const result = await subscriptionService.getSubscriptionHistory(req.seller._id, req.query);
  ApiResponse.success(res, 'Subscription history fetched', result.subscriptions || result.data || [], 200, result.pagination);
});

const checkoutSubscription = catchAsync(async (req, res) => {
  const origin = `${req.protocol}://${req.get('host')}`;
  const result = await subscriptionService.subscribeToPlan(req.seller._id, req.body.planId, origin);
  ApiResponse.success(res, 'Subscription checkout created', result, 201);
});

const verifySubscription = catchAsync(async (req, res) => {
  const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body;
  const result = await subscriptionService.activateSubscription(null, {
    razorpayOrderId, razorpayPaymentId, razorpaySignature
  });
  ApiResponse.success(res, 'Subscription activated', result);
});

const renewSubscription = catchAsync(async (req, res) => {
  const current = await subscriptionService.getSellerSubscription(req.seller._id);
  const subscription = current && current.subscription ? current.subscription : null;
  if (!subscription) {
    return ApiResponse.error(res, 'No subscription found', 404, 'SUBSCRIPTION_NOT_FOUND');
  }
  const origin = `${req.protocol}://${req.get('host')}`;
  const result = await subscriptionService.renewSubscription(subscription._id, origin);
  ApiResponse.success(res, 'Renewal initiated', result);
});

const upgradeSubscription = catchAsync(async (req, res) => {
  const origin = `${req.protocol}://${req.get('host')}`;
  const result = await subscriptionService.upgradeSubscription(req.seller._id, req.body.planId || req.body.newPlanId, origin);
  ApiResponse.success(res, 'Upgrade initiated', result);
});

const getSubscriptionInvoices = catchAsync(async (req, res) => {
  const invoiceService = require('../services/invoice.service');
  const result = await invoiceService.getSellerInvoices(req.seller._id, req.query);
  ApiResponse.success(res, 'Invoices fetched', result.invoices || result.data || [], 200, result.pagination);
});

// Admin endpoints
const adminGetPlans = catchAsync(async (req, res) => {
  const plans = await subscriptionService.getPlans(req.query);
  ApiResponse.success(res, 'Plans fetched', plans);
});

const adminCreatePlan = catchAsync(async (req, res) => {
  const plan = await subscriptionService.createPlan(req.body);
  ApiResponse.success(res, 'Plan created', plan, 201);
});

const adminUpdatePlan = catchAsync(async (req, res) => {
  const plan = await subscriptionService.updatePlan(req.params.id, req.body);
  ApiResponse.success(res, 'Plan updated', plan);
});

const adminDeletePlan = catchAsync(async (req, res) => {
  await subscriptionService.deletePlan(req.params.id);
  ApiResponse.success(res, 'Plan deleted/deactivated');
});

const adminGetSubscriptions = catchAsync(async (req, res) => {
  const { status, planId, search } = req.query;
  const filters = {};
  if (status) filters.status = status;
  if (planId) filters.planId = planId;
  if (search) filters.search = search;
  const result = await subscriptionService.getAllSubscriptions(filters, req.query);
  ApiResponse.success(res, 'Subscriptions fetched', result.subscriptions || result.data || [], 200, result.pagination);
});

const adminGetSubscriptionRevenue = catchAsync(async (req, res) => {
  const { startDate, endDate } = req.query;
  const revenue = await subscriptionService.getSubscriptionRevenue(
    startDate ? new Date(startDate) : new Date(new Date().setMonth(new Date().getMonth() - 1)),
    endDate ? new Date(endDate) : new Date()
  );
  ApiResponse.success(res, 'Subscription revenue fetched', revenue);
});

const adminGetSubscriptionReports = catchAsync(async (req, res) => {
  const { startDate, endDate } = req.query;
  const start = startDate ? new Date(startDate) : new Date(new Date().setMonth(new Date().getMonth() - 1));
  const end = endDate ? new Date(endDate) : new Date();
  const [revenue, allSubs] = await Promise.all([
    subscriptionService.getSubscriptionRevenue(start, end),
    subscriptionService.getAllSubscriptions({}, { page: 1, limit: 5 })
  ]);
  ApiResponse.success(res, 'Subscription reports fetched', { revenue, recentSubscriptions: allSubs.subscriptions || allSubs.data || [], summary: allSubs.pagination });
});

module.exports = {
  getPlans, getPlanById, getCurrentSubscription, getSubscriptionUsage, getSubscriptionHistory,
  checkoutSubscription, verifySubscription, renewSubscription, upgradeSubscription,
  getSubscriptionInvoices, adminGetPlans, adminCreatePlan, adminUpdatePlan, adminDeletePlan,
  adminGetSubscriptions, adminGetSubscriptionRevenue, adminGetSubscriptionReports
};
