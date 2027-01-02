/**
 * @file Order Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const orderService = require('../services/order.service');
const paymentService = require('../services/payment.service');
const invoiceService = require('../services/invoice.service');
const { Seller, Order } = require('../models');
const ApiError = require('../utils/apiError');
const { emitToUser, emitToAdmins } = require('../sockets');

const resolveActorSellerId = async (req) => {
  if (req.seller?._id) return req.seller._id;
  if (req.user?.role === 'seller') {
    const seller = await Seller.findOne({ userId: req.user._id }).select('_id').lean();
    return seller?._id || null;
  }
  return null;
};

const createOrder = catchAsync(async (req, res) => {
  const hasPreVerifiedRazorpay =
    req.body.paymentMethod === 'razorpay' &&
    Boolean(req.body.razorpayOrderId && req.body.razorpayPaymentId && req.body.razorpaySignature);

  let rzpOrder = null;
  const origin = `${req.protocol}://${req.get('host')}`;

  let order = await orderService.createOrder(
    req.user._id,
    req.body,
    req.body.paymentMethod === 'razorpay' && !hasPreVerifiedRazorpay
      ? {
          preparePayment: async ({ orderId, orderNumber, total }) => {
            // Fail fast BEFORE creating the DB order or clearing the cart
            // if Razorpay rejects order creation (e.g., Access Denied / outage).
            rzpOrder = await paymentService.createRazorpayOrder(
              total,
              'INR',
              orderNumber,
              { orderId: orderId.toString() },
              {
                userId: req.user._id,
                orderId,
                origin,
                description: `Order ${orderNumber}`,
                prefill: {
                  name: req.user.name || '',
                  email: req.user.email || '',
                  contact: req.user.phone || ''
                }
              }
            );
          }
        }
      : {}
  );

  if (req.body.paymentMethod === 'razorpay') {
    if (hasPreVerifiedRazorpay) {
      const result = await paymentService.processOrderPayment(order._id, {
        razorpayOrderId: req.body.razorpayOrderId,
        razorpayPaymentId: req.body.razorpayPaymentId,
        razorpaySignature: req.body.razorpaySignature
      });
      order = result.order;
      emitToUser(req.user._id.toString(), 'order_confirmed', { orderId: order.orderId });
      emitToAdmins('new_order', { orderId: order.orderId });
      return ApiResponse.success(res, 'Order placed and payment verified', order, 201);
    }

    // A duplicate checkout request returns the existing order without running
    // preparePayment. Reuse the linked Razorpay order so the client can still pay.
    if (!rzpOrder) {
      rzpOrder = await paymentService.getOrCreateOrderPaymentSession(order, req.user, { origin });
    }
    if (rzpOrder && rzpOrder.alreadyPaid) {
      return ApiResponse.success(res, 'Order already paid', {
        order,
        alreadyPaid: true,
        paymentId: rzpOrder.payment?._id || order.paymentId || null
      }, 200);
    }

    return ApiResponse.success(res, 'Order created, payment required', {
      order,
      razorpayOrderId: rzpOrder.id,
      amount: order.total,
      currency: rzpOrder.currency,
      keyId: rzpOrder.keyId,
      prefill: rzpOrder.prefill || {},
      checkoutUrl: rzpOrder.checkoutUrl,
      checkoutSessionToken: rzpOrder.sessionToken
    }, 201);
  }

  emitToAdmins('new_order', { orderId: order.orderId });
  ApiResponse.success(res, 'Order placed successfully', order, 201);
});

const verifyPayment = catchAsync(async (req, res) => {
  const { razorpayOrderId, razorpayPaymentId, razorpaySignature, orderId } = req.body;
  const order = await Order.findById(orderId).select('user').lean();
  if (!order) throw ApiError.notFound('Order not found');
  if (String(order.user) !== String(req.user._id)) {
    throw ApiError.forbidden('You do not have permission to verify this order payment');
  }
  const result = await paymentService.processOrderPayment(orderId, { razorpayOrderId, razorpayPaymentId, razorpaySignature });

  emitToUser(req.user._id.toString(), 'order_confirmed', { orderId: result.order.orderId });
  emitToAdmins('new_order', { orderId: result.order.orderId });

  ApiResponse.success(res, 'Payment verified and order confirmed', result);
});

const getUserOrders = catchAsync(async (req, res) => {
  const { status, startDate, endDate } = req.query;
  const result = await orderService.getUserOrders(req.user._id, { status, startDate, endDate }, req.query);
  ApiResponse.success(res, 'Orders fetched', result.orders, 200, result.pagination);
});

const getOrderById = catchAsync(async (req, res) => {
  const order = await orderService.getOrderById(req.params.id, req.user._id);
  ApiResponse.success(res, 'Order fetched', order);
});

const getOrderByOrderId = catchAsync(async (req, res) => {
  const order = await orderService.getOrderByOrderId(req.params.orderId, req.user._id);
  ApiResponse.success(res, 'Order fetched', order);
});

const updatePaymentStatus = catchAsync(async (req, res) => {
  const { paymentStatus } = req.body;
  const order = await orderService.updatePaymentStatus(req.params.id, paymentStatus, req.user._id);
  ApiResponse.success(res, 'Payment status updated', order);
});

const cancelOrder = catchAsync(async (req, res) => {
  const order = await orderService.cancelOrder(req.params.id, req.user._id, req.body.reason);
  if (order.user) {
    emitToUser(order.user.toString(), 'order_update', {
      orderId: order.orderId || order._id.toString(),
      status: order.status
    });
  }
  ApiResponse.success(res, 'Order cancelled', order);
});

const getSellerOrders = catchAsync(async (req, res) => {
  const { status, startDate, endDate } = req.query;
  const result = await orderService.getSellerOrders(req.seller._id, { status, startDate, endDate }, req.query);
  ApiResponse.success(res, 'Seller orders fetched', result.orders, 200, result.pagination);
});

const updateOrderStatus = catchAsync(async (req, res) => {
  const sellerId = await resolveActorSellerId(req);

  if (req.body.status === 'packed') {
    const packed = await invoiceService.packOrderAndGenerateInvoices(req.params.id, {
      actorId: req.user._id,
      actorRole: req.user.role,
      sellerId,
      note: req.body.note
    });
    const responsePayload = (packed.subOrders && packed.subOrders.length === 1 && String(packed.subOrders[0]._id) === String(req.params.id))
      ? packed.subOrders[0].toObject()
      : packed.order.toObject();
    responsePayload.invoices = packed.invoices;
    return ApiResponse.success(res, 'Order packed and invoice generated', responsePayload);
  }

  const order = await orderService.updateOrderStatus(req.params.id, req.body.status, req.body.note, req.user._id);

  // The target may be an order or a seller sub-order; both carry a user.
  if (order.user) {
    emitToUser(order.user.toString(), 'order_update', {
      orderId: order.orderId || order._id.toString(),
      status: order.status
    });
  }

  ApiResponse.success(res, 'Order status updated', order);
});

const packOrder = catchAsync(async (req, res) => {
  const sellerId = await resolveActorSellerId(req);
  const packed = await invoiceService.packOrderAndGenerateInvoices(req.params.orderId, {
    actorId: req.user._id,
    actorRole: req.user.role,
    sellerId,
    note: req.body?.note
  });

  ApiResponse.success(res, 'Order packed and invoice generated', {
    order: packed.order,
    subOrders: packed.subOrders,
    invoices: packed.invoices
  });
});

const getDeliveryTracking = catchAsync(async (req, res) => {
  const tracking = require('../services/deliveryTracking.service');
  const snapshot = await tracking.getOrderTracking(req.params.id, req.user);
  ApiResponse.success(res, 'Delivery tracking fetched', snapshot);
});

const getDeliveryRoute = catchAsync(async (req, res) => {
  const tracking = require('../services/deliveryTracking.service');
  const route = await tracking.getDeliveryRoute(req.params.id, req.user, req.query.subOrderId || null);
  ApiResponse.success(res, 'Delivery route fetched', route);
});

const getAllOrders = catchAsync(async (req, res) => {
  const { status, paymentStatus, paymentMethod, userId, startDate, endDate } = req.query;
  const result = await orderService.getAllOrders({ status, paymentStatus, paymentMethod, userId, startDate, endDate }, req.query);
  ApiResponse.success(res, 'All orders fetched', result.orders, 200, result.pagination);
});

module.exports = {
  createOrder, verifyPayment, getUserOrders, getOrderById, getOrderByOrderId,
  cancelOrder, getSellerOrders, updateOrderStatus, packOrder, getAllOrders,
  updatePaymentStatus, getDeliveryTracking, getDeliveryRoute
};
