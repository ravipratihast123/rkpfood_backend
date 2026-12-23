const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const deliveryService = require('../services/delivery.service');
const { User } = require('../models');

const listAssigned = catchAsync(async (req, res) => {
  const data = await deliveryService.listAssigned(req.user._id);
  ApiResponse.success(res, 'Assigned deliveries fetched', data.orders);
});

const listHistory = catchAsync(async (req, res) => {
  const result = await deliveryService.listHistory(req.user._id, req.query);
  ApiResponse.success(res, 'Delivery history fetched', {
    orders: result.orders,
    summary: result.summary
  }, 200, result.pagination);
});

const listPartners = catchAsync(async (req, res) => {
  const partners = await deliveryService.listActivePartners();
  ApiResponse.success(res, 'Delivery partners fetched', partners);
});

const accept = catchAsync(async (req, res) => {
  const sub = await deliveryService.acceptDelivery(req.params.id, req.user._id);
  ApiResponse.success(res, 'Delivery accepted', sub);
});

const pickup = catchAsync(async (req, res) => {
  const sub = await deliveryService.pickupDelivery(req.params.id, req.user._id);
  ApiResponse.success(res, 'Order picked up', sub);
});

const updateStatus = catchAsync(async (req, res) => {
  const result = await deliveryService.updateStatus(req.params.id, req.user._id, req.body.status);
  ApiResponse.success(res, 'Delivery status updated', result);
});

const verifyOtp = catchAsync(async (req, res) => {
  const sub = await deliveryService.verifyOtp(req.params.id, req.user._id, req.body.otp);
  ApiResponse.success(res, 'Delivery verified', sub);
});

const fail = catchAsync(async (req, res) => {
  const sub = await deliveryService.failDelivery(req.params.id, req.user._id, req.body.reason);
  ApiResponse.success(res, 'Delivery marked as failed', sub);
});

const assign = catchAsync(async (req, res) => {
  const { deliveryManId } = req.body;
  if (!deliveryManId) {
    return ApiResponse.error(res, 'deliveryManId is required', 400);
  }
  const sub = await deliveryService.assignDelivery(req.params.id, deliveryManId, req.user);
  try {
    const adminService = require('../services/admin.service');
    await adminService.createAuditLog({
      actorId: req.user._id,
      actorRole: req.user.role,
      action: 'ASSIGN_DELIVERY',
      entity: 'SubOrder',
      entityId: req.params.id,
      metadata: { deliveryManId },
      ip: req.ip,
      userAgent: req.get('user-agent')
    });
  } catch (err) { /* audit failure must not break assignment */ }
  ApiResponse.success(res, 'Delivery assigned', sub);
});

const ensureCodQr = catchAsync(async (req, res) => {
  const sub = await deliveryService.ensureCodQr(req.params.id, req.user);
  ApiResponse.success(res, 'COD QR ready', sub);
});

const getProfile = catchAsync(async (req, res) => {
  const dm = await deliveryService.getProfile(req.user._id);
  ApiResponse.success(res, 'Profile fetched', dm);
});

const updateProfile = catchAsync(async (req, res) => {
  const dm = await deliveryService.updateProfile(req.user._id, req.body);
  ApiResponse.success(res, 'Profile updated', dm);
});

const updateAvailability = catchAsync(async (req, res) => {
  const dm = await deliveryService.updateAvailability(req.user._id, req.body.isAvailable);
  ApiResponse.success(res, 'Availability updated', dm);
});

const updateLocation = catchAsync(async (req, res) => {
  const tracking = require('../services/deliveryTracking.service');
  const payload = { ...req.body, subOrderId: req.params.id };
  const result = await tracking.updatePartnerLocation(req.user._id, payload);
  ApiResponse.success(res, 'Location updated', result);
});

module.exports = {
  listAssigned, listHistory, listPartners, accept, pickup, updateStatus, verifyOtp, fail, assign,
  ensureCodQr, getProfile, updateProfile, updateAvailability, updateLocation
};