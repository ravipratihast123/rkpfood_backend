/**
 * @file Admin Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const adminService = require('../services/admin.service');
const { testRazorpayAuthentication } = require('../config/razorpay');

const getDashboardStats = catchAsync(async (req, res) => {
  const stats = await adminService.getDashboardStats();
  ApiResponse.success(res, 'Dashboard stats fetched', stats);
});

const getUserManagement = catchAsync(async (req, res) => {
  const { role, isBlocked, search } = req.query;
  const filters = {};
  if (role) filters.role = role;
  if (isBlocked !== undefined) filters.isBlocked = isBlocked === 'true';
  if (search) filters.search = search;
  const result = await adminService.getUserManagement(filters, req.query);
  ApiResponse.success(res, 'Users fetched', result.data || result.users, 200, result.pagination);
});

const blockUser = catchAsync(async (req, res) => {
  const user = await adminService.blockUser(req.params.id, req.body.reason);
  await adminService.createAuditLog({
    actorId: req.user._id, actorRole: req.user.role, action: 'BLOCK_USER',
    entity: 'User', entityId: req.params.id, metadata: { reason: req.body.reason },
    ip: req.ip, userAgent: req.get('user-agent')
  });
  ApiResponse.success(res, 'User blocked', user);
});

const unblockUser = catchAsync(async (req, res) => {
  const user = await adminService.unblockUser(req.params.id);
  await adminService.createAuditLog({
    actorId: req.user._id, actorRole: req.user.role, action: 'UNBLOCK_USER',
    entity: 'User', entityId: req.params.id, ip: req.ip, userAgent: req.get('user-agent')
  });
  ApiResponse.success(res, 'User unblocked', user);
});

const getRevenueReport = catchAsync(async (req, res) => {
  const { startDate, endDate } = req.query;
  const start = startDate ? new Date(startDate) : new Date(new Date().setMonth(new Date().getMonth() - 1));
  const end = endDate ? new Date(endDate) : new Date();
  const report = await adminService.getRevenueReport(start, end);
  ApiResponse.success(res, 'Revenue report fetched', report);
});

const getOrderReport = catchAsync(async (req, res) => {
  const { startDate, endDate } = req.query;
  const start = startDate ? new Date(startDate) : new Date(new Date().setMonth(new Date().getMonth() - 1));
  const end = endDate ? new Date(endDate) : new Date();
  const report = await adminService.getOrderReport(start, end);
  ApiResponse.success(res, 'Order report fetched', report);
});

const manageBanners = catchAsync(async (req, res) => {
  const result = await adminService.manageBanners(req.body.action, req.body);
  await adminService.createAuditLog({
    actorId: req.user._id, actorRole: req.user.role, action: `BANNER_${req.body.action.toUpperCase()}`,
    entity: 'Banner', entityId: result._id, ip: req.ip, userAgent: req.get('user-agent')
  });
  ApiResponse.success(res, `Banner ${req.body.action} successful`, result);
});

const manageStaff = catchAsync(async (req, res) => {
  const result = await adminService.manageStaff(req.body.action, req.body);
  ApiResponse.success(res, `Staff ${req.body.action} successful`, result);
});

const getAuditLogs = catchAsync(async (req, res) => {
  const { action, entity, actorId, startDate, endDate } = req.query;
  const filters = {};
  if (action) filters.action = action;
  if (entity) filters.entity = entity;
  if (actorId) filters.actorId = actorId;
  if (startDate) filters.startDate = startDate;
  if (endDate) filters.endDate = endDate;
  const result = await adminService.getAuditLogs(filters, req.query);
  ApiResponse.success(res, 'Audit logs fetched', result.data || result.logs, 200, result.pagination);
});

const getProducts = catchAsync(async (req, res) => {
  const productService = require('../services/product.service');
  const { category, subcategory, brand, seller, search, q, sort, approvalStatus, status } = req.query;
  const result = await productService.getProducts(
    { category, subcategory, brand, seller, search: search || q, sort, approvalStatus, status, isAdminRequest: true },
    req.query
  );
  ApiResponse.success(res, 'Admin products fetched', result.products, 200, result.pagination);
});

const approveProduct = catchAsync(async (req, res) => {
  const productService = require('../services/product.service');
  const product = await productService.updateProductStatus(
    req.params.id,
    'approved',
    req.body?.note || null,
    req.user._id
  );
  await adminService.createAuditLog({
    actorId: req.user._id, actorRole: req.user.role, action: 'APPROVE_PRODUCT',
    entity: 'Product', entityId: req.params.id, ipAddress: req.ip, userAgent: req.get('user-agent')
  });
  ApiResponse.success(res, 'Product approved', product);
});

const rejectProduct = catchAsync(async (req, res) => {
  const productService = require('../services/product.service');
  const product = await productService.updateProductStatus(
    req.params.id,
    'rejected',
    req.body.reason,
    req.user._id
  );
  await adminService.createAuditLog({
    actorId: req.user._id, actorRole: req.user.role, action: 'REJECT_PRODUCT',
    entity: 'Product', entityId: req.params.id, metadata: { reason: req.body.reason },
    ipAddress: req.ip, userAgent: req.get('user-agent')
  });
  ApiResponse.success(res, 'Product rejected', product);
});

const getInvoices = catchAsync(async (req, res) => {
  const invoiceService = require('../services/invoice.service');
  const { type, invoiceStatus, emailStatus, seller, customer, search, startDate, endDate } = req.query;
  const result = await invoiceService.getAdminInvoices(
    { type, invoiceStatus, emailStatus, seller, customer, search, startDate, endDate },
    req.query
  );
  ApiResponse.success(res, 'Admin invoices fetched', {
    invoices: result.invoices,
    stats: result.stats
  }, 200, result.pagination);
});

const getCompanySettings = catchAsync(async (req, res) => {
  const invoiceService = require('../services/invoice.service');
  const settings = await invoiceService.getCompanySettings();
  ApiResponse.success(res, 'Company settings fetched', settings);
});

const updateCompanySettings = catchAsync(async (req, res) => {
  const invoiceService = require('../services/invoice.service');
  const settings = await invoiceService.updateCompanySettings(req.body, req.user._id);
  await adminService.createAuditLog({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'UPDATE_COMPANY_SETTINGS',
    entity: 'PlatformSettings',
    entityId: settings._id,
    ipAddress: req.ip,
    userAgent: req.get('user-agent')
  });
  ApiResponse.success(res, 'Company settings updated', settings);
});

const listDeliveryPartners = catchAsync(async (req, res) => {
  const deliveryService = require('../services/delivery.service');
  const result = await deliveryService.adminListDeliveryMen(req.query);
  ApiResponse.success(
    res,
    'Delivery partners fetched',
    result.partners,
    200,
    result.pagination
  );
});

const createDeliveryPartner = catchAsync(async (req, res) => {
  const deliveryService = require('../services/delivery.service');
  const result = await deliveryService.createDeliveryPartner(req.body, req.user._id);
  await adminService.createAuditLog({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'CREATE_DELIVERY_PARTNER',
    entity: 'DeliveryMan',
    entityId: result.deliveryMan._id,
    metadata: {
      email: result.deliveryMan.email,
      invitationStatus: result.invitation?.status
    },
    ip: req.ip,
    userAgent: req.get('user-agent')
  });
  const msg = result.invitation?.sent
    ? 'Delivery partner account created and login credentials sent via email.'
    : 'Delivery partner account created, but invitation email failed to send. You can resend the invitation.';
  ApiResponse.success(res, msg, result, 201);
});

const resendDeliveryPartnerInvitation = catchAsync(async (req, res) => {
  const deliveryService = require('../services/delivery.service');
  const result = await deliveryService.resendDeliveryPartnerInvitation(req.params.id);
  await adminService.createAuditLog({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'RESEND_DELIVERY_PARTNER_INVITATION',
    entity: 'DeliveryMan',
    entityId: req.params.id,
    metadata: { invitationStatus: result.invitation?.status },
    ip: req.ip,
    userAgent: req.get('user-agent')
  });
  const msg = result.invitation?.sent
    ? 'Fresh temporary credentials sent via email.'
    : 'Failed to deliver invitation email. Please check SMTP settings and retry.';
  ApiResponse.success(res, msg, result);
});

const resetDeliveryPartnerPassword = catchAsync(async (req, res) => {
  const deliveryService = require('../services/delivery.service');
  const result = await deliveryService.resetDeliveryPartnerPassword(req.params.id);
  await adminService.createAuditLog({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'RESET_DELIVERY_PARTNER_PASSWORD',
    entity: 'DeliveryMan',
    entityId: req.params.id,
    metadata: { invitationStatus: result.invitation?.status },
    ip: req.ip,
    userAgent: req.get('user-agent')
  });
  const msg = result.invitation?.sent
    ? 'Temporary password reset and sent via email.'
    : 'Password reset, but email delivery failed. Please resend the invitation.';
  ApiResponse.success(res, msg, result);
});

const setDeliveryPartnerStatus = catchAsync(async (req, res) => {
  const deliveryService = require('../services/delivery.service');
  const dm = await deliveryService.setDeliveryPartnerActive(req.params.id, req.body.isActive);
  await adminService.createAuditLog({
    actorId: req.user._id, actorRole: req.user.role, action: 'SET_DELIVERY_PARTNER_STATUS',
    entity: 'DeliveryMan', entityId: req.params.id, metadata: { isActive: req.body.isActive },
    ip: req.ip, userAgent: req.get('user-agent')
  });
  ApiResponse.success(res, 'Delivery partner status updated', dm);
});

const getDeliveryOverview = catchAsync(async (req, res) => {
  const deliveryService = require('../services/delivery.service');
  const overview = await deliveryService.adminGetOverview();
  ApiResponse.success(res, 'Delivery overview fetched', overview);
});

const listDeliveryAssignments = catchAsync(async (req, res) => {
  const deliveryService = require('../services/delivery.service');
  const result = await deliveryService.adminListAssignments(req.query);
  ApiResponse.success(res, 'Delivery assignments fetched', {
    assignments: result.assignments
  }, 200, result.pagination);
});

const getDeliveryPartnerPerformance = catchAsync(async (req, res) => {
  const deliveryService = require('../services/delivery.service');
  const performance = await deliveryService.adminPartnerPerformance();
  ApiResponse.success(res, 'Delivery partner performance fetched', performance);
});

const adminAssignDelivery = catchAsync(async (req, res) => {
  const deliveryService = require('../services/delivery.service');
  const { deliveryManId } = req.body;
  if (!deliveryManId) {
    return ApiResponse.error(res, 'deliveryManId is required', 400);
  }
  const sub = await deliveryService.assignDelivery(req.params.id, deliveryManId, req.user);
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
  ApiResponse.success(res, 'Delivery assigned', sub);
});

const getRazorpayStatus = catchAsync(async (req, res) => {
  const status = await testRazorpayAuthentication();
  ApiResponse.success(res, 'Razorpay status', status);
});

module.exports = {
  getDashboardStats, getUserManagement, blockUser, unblockUser, getRazorpayStatus,
  getRevenueReport, getOrderReport, manageBanners, manageStaff,
  getAuditLogs, getProducts, approveProduct, rejectProduct,
  getInvoices, getCompanySettings, updateCompanySettings,
  listDeliveryPartners, createDeliveryPartner, resendDeliveryPartnerInvitation,
  resetDeliveryPartnerPassword, setDeliveryPartnerStatus,
  getDeliveryOverview, listDeliveryAssignments, getDeliveryPartnerPerformance,
  adminAssignDelivery
};
