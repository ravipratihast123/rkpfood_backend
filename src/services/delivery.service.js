const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { SubOrder, DeliveryMan, User, Seller, Order, PlatformSettings, RefreshSession } = require('../models');
const config = require('../config');
const ApiError = require('../utils/apiError');
const { razorpay } = require('../config/razorpay');
const notificationService = require('./notification.service');
const emailService = require('./email.service');
const logger = require('../utils/logger');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');
const QRCode = require('qrcode');
const { encryptDeliveryOtp, decryptDeliveryOtp } = require('../utils/deliveryOtp');
let sockets = null;
try { sockets = require('../sockets'); } catch (e) { sockets = null; }

const ACTIVE_DELIVERY_STATUSES = ['assigned', 'accepted', 'picked_up', 'out_for_delivery', 'arrived'];
const TERMINAL_DELIVERY_STATUSES = ['delivered', 'failed'];

const getDeliveryManByUser = async (userId) => {
  const dm = await DeliveryMan.findOne({ user: userId });
  if (!dm) throw ApiError.forbidden('Delivery partner profile not found');
  if (!dm.isActive) throw ApiError.forbidden('Delivery partner account inactive');
  return dm;
};

const ensureAssignment = async (subOrderId, deliveryManId) => {
  const sub = await SubOrder.findById(subOrderId).populate('parentOrder', 'paymentMethod paymentStatus orderId total subtotal shippingCost tax discount subOrders');
  if (!sub) throw ApiError.notFound('Order not found');
  if (!sub.deliveryMan || String(sub.deliveryMan) !== String(deliveryManId)) {
    throw ApiError.forbidden('You are not assigned to this order');
  }
  return sub;
};

const generateOtp = () => String(Math.floor(100000 + Math.random() * 900000));

/**
 * Actual payable amount for a shipment in paise.
 * For single-shipment orders this is the parent order total (items + shipping + tax - discount).
 * Multi-seller orders fall back to the sub-order total.
 */
const getSubOrderPayablePaise = (sub) => {
  const parent = sub && sub.parentOrder;
  if (parent && typeof parent === 'object') {
    const subCount = Array.isArray(parent.subOrders) ? parent.subOrders.length : 1;
    const parentTotal = Number(parent.total || 0);
    if (subCount <= 1 && parentTotal > 0) return parentTotal;
  }
  return Number((sub && sub.total) || 0);
};

const pushDeliveryHistory = (sub, status, note, updatedBy = null) => {
  if (!Array.isArray(sub.deliveryHistory)) sub.deliveryHistory = [];
  sub.deliveryHistory.push({
    status,
    timestamp: new Date(),
    note: note || `Delivery ${status.replace(/_/g, ' ')}`,
    updatedBy: updatedBy || null
  });
};

const getCustomerUserId = (sub) => {
  if (!sub || !sub.user) return null;
  return sub.user._id ? sub.user._id.toString() : sub.user.toString();
};

const getSellerUserId = async (sub) => {
  if (!sub || !sub.seller) return null;
  const sellerId = sub.seller._id ? sub.seller._id : sub.seller;
  const seller = await Seller.findById(sellerId).select('userId').lean();
  return seller && seller.userId ? seller.userId.toString() : null;
};

const getPartnerUserId = async (sub) => {
  if (!sub || !sub.deliveryMan) return null;
  const dmId = sub.deliveryMan._id ? sub.deliveryMan._id : sub.deliveryMan;
  const dm = await DeliveryMan.findById(dmId).select('user').lean();
  return dm && dm.user ? dm.user.toString() : null;
};

/**
 * Emit delivery socket events only to authorized recipients for this shipment:
 * the customer who owns the sub-order, the assigned partner, the owning seller
 * and admin/ops rooms. Also creates in-app notifications for the user recipients.
 */
const dispatchDeliveryEvent = async (sub, event, {
  title,
  body,
  type = 'order',
  customer = true,
  partner = true,
  seller = true,
  admin = true,
  extra = {},
  notify = true
} = {}) => {
  const customerId = getCustomerUserId(sub);
  const partnerId = await getPartnerUserId(sub);
  const sellerId = await getSellerUserId(sub);
  const orderLabel = (sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId || String(sub._id);
  const payload = {
    subOrderId: String(sub._id),
    orderId: orderLabel,
    status: event,
    ...extra
  };

  if (sockets) {
    try {
      if (admin) sockets.emitToAdmins(event, payload);
      if (customer && customerId) sockets.emitToUser(customerId, event, payload);
      if (partner && partnerId) sockets.emitToUser(partnerId, event, payload);
      if (seller && sellerId) sockets.emitToUser(sellerId, event, payload);
    } catch (err) {
      logger.warn(`Socket emit failed for ${event}: ${err.message}`);
    }

    // Unified delivery status event for tracking screens and status timelines.
    try {
      const tracking = require('./deliveryTracking.service');
      const deliveryStatus = tracking.STATUS_EVENT_MAP[event];
      const parentRef = sub.parentOrder && sub.parentOrder._id ? sub.parentOrder._id : sub.parentOrder;
      if (deliveryStatus && parentRef) {
        const statusPayload = {
          orderId: orderLabel,
          parentOrderId: String(parentRef),
          subOrderId: String(sub._id),
          deliveryStatus,
          statusEvent: event,
          updatedAt: new Date().toISOString(),
          ...extra
        };
        if (typeof sockets.emitToTracking === 'function') {
          sockets.emitToTracking(String(parentRef), 'delivery:status:updated', statusPayload);
        }
        if (customer && customerId) sockets.emitToUser(customerId, 'delivery:status:updated', statusPayload);
        if (partner && partnerId) sockets.emitToUser(partnerId, 'delivery:status:updated', statusPayload);
        if (seller && sellerId) sockets.emitToUser(sellerId, 'delivery:status:updated', statusPayload);
        if (admin) sockets.emitToAdmins('delivery:status:updated', statusPayload);
      }
    } catch (err) {
      logger.warn(`Tracking status emit failed for ${event}: ${err.message}`);
    }
  }

  if (!notify) return;
  const notificationTitle = title || `Delivery update: ${event.replace(/_/g, ' ')}`;
  const notificationBody = body || `Order ${orderLabel} is now ${event.replace(/_/g, ' ')}.`;
  const parentRef = sub.parentOrder && sub.parentOrder._id ? sub.parentOrder._id : sub.parentOrder;
  const orderRef = String(parentRef || sub._id);
  const isPaymentEvent = ['cod_qr_created', 'cod_payment_success', 'cod_qr_expired'].includes(event);

  try {
    if (customer && customerId) {
      if (isPaymentEvent) {
        await notificationService.sendToUser(customerId, {
          title: notificationTitle,
          body: notificationBody,
          type: 'payment_update',
          clickAction: 'order_detail',
          data: { orderId: orderRef, subOrderId: String(sub._id), event, entity: 'SubOrder', entityId: sub._id, action: event, extra },
          dedupeKey: `delivery:${event}:${sub._id}:customer`
        });
      } else {
        await notificationService.sendDeliveryNotification(customerId, event, {
          orderId: orderRef,
          subOrderId: String(sub._id),
          displayOrderId: orderLabel,
          title: notificationTitle,
          body: notificationBody,
          type: event === 'delivery_completed' ? 'order_update' : 'delivery_update',
          extra,
          dedupeKey: `delivery:${event}:${sub._id}:customer`
        });
      }
    }
    if (partner && partnerId) {
      await notificationService.sendDeliveryNotification(partnerId, event === 'delivery_assigned' ? 'delivery_assigned' : 'delivery_update', {
        orderId: orderRef,
        subOrderId: String(sub._id),
        displayOrderId: orderLabel,
        title: notificationTitle,
        body: notificationBody,
        extra,
        type: event === 'delivery_assigned' ? 'delivery_assigned' : 'delivery_update',
        dedupeKey: `delivery:${event}:${sub._id}:partner`
      });
    }
    if (seller && sellerId) {
      await notificationService.sendToUser(sellerId, {
        title: notificationTitle,
        body: notificationBody,
        type: 'order_update',
        clickAction: 'order_detail',
        data: { orderId: orderRef, subOrderId: String(sub._id), event, entity: 'SubOrder', entityId: sub._id, action: event, extra },
        dedupeKey: `delivery:${event}:${sub._id}:seller`
      });
    }
    if (admin && ['delivery_failed', 'delivery_assigned'].includes(event)) {
      await notificationService.sendToRole(notificationService.ADMIN_ALERT_ROLES, {
        title: event === 'delivery_failed' ? 'Delivery issue' : 'Delivery assigned',
        body: notificationBody,
        type: event === 'delivery_failed' ? 'delivery_update' : 'order_update',
        clickAction: 'order_detail',
        data: { orderId: orderRef, subOrderId: String(sub._id), event, entity: 'SubOrder', entityId: sub._id, action: event, extra },
        dedupeKey: `delivery:${event}:${sub._id}:admin`
      });
    }
  } catch (err) {
    logger.warn(`Notification failed for ${event}: ${err.message}`);
  }
};

const codQrHealCooldown = new Map();
const COD_QR_HEAL_COOLDOWN_MS = 30 * 1000;

const hasActiveCodQr = (sub) => Boolean(
  sub && sub.codQrId && sub.codQrImageUrl && sub.codPaymentStatus === 'pending' &&
  (!sub.codQrExpiresAt || new Date() < new Date(sub.codQrExpiresAt))
);

// Create or return a COD QR for an already delivered COD order.
// Heals old deliveries that completed before QR generation existed or after a gateway failure.
const ensureCodQr = async (subOrderId, requester = null) => {
  const sub = await SubOrder.findById(subOrderId)
    .populate('parentOrder', 'orderId paymentMethod paymentStatus total subtotal shippingCost tax discount subOrders');
  if (!sub) throw ApiError.notFound('Order not found');

  if (requester) {
    const requesterId = requester._id || requester.userId;
    if (requester.role === 'delivery_man') {
      const dm = await getDeliveryManByUser(requesterId);
      if (!sub.deliveryMan || String(sub.deliveryMan) !== String(dm._id)) {
        throw ApiError.forbidden('You are not assigned to this order');
      }
    } else if (requester.role === 'seller') {
      const seller = await Seller.findOne({ userId: requesterId }).select('_id').lean();
      if (!seller || String(sub.seller) !== String(seller._id)) {
        throw ApiError.forbidden('Not authorized for this shipment');
      }
    } else if (requester.role === 'customer') {
      if (String(sub.user) !== String(requesterId)) {
        throw ApiError.forbidden('Not authorized for this order');
      }
    }
  }

  const isCod = sub.parentOrder && sub.parentOrder.paymentMethod === 'cod';
  if (!isCod) throw ApiError.badRequest('Order is not a COD order');
  const delivered = sub.deliveryStatus === 'delivered' || sub.status === 'delivered';
  if (!delivered) {
    throw ApiError.badRequest('COD QR is generated only after OTP-verified delivery');
  }
  if (sub.codPaymentStatus === 'paid' || sub.paymentStatus === 'paid') return sub;
  if (hasActiveCodQr(sub)) return sub;

  const key = String(sub._id);
  if (!requester) {
    const last = codQrHealCooldown.get(key);
    if (last && Date.now() - last < COD_QR_HEAL_COOLDOWN_MS) return sub;
    codQrHealCooldown.set(key, Date.now());
  }

  const amountPaise = getSubOrderPayablePaise(sub);
  const orderLabel = (sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId || String(sub._id);
  try {
    const qrResult = await createCodPaymentQr(sub, orderLabel);
    codQrHealCooldown.delete(key);
    pushDeliveryHistory(sub, 'cod_qr_created', `COD QR generated (${qrResult.id}, ${qrResult.provider})`, requester ? (requester._id || requester.userId) : null);
    await sub.save();
    await dispatchDeliveryEvent(sub, 'cod_qr_created', {
      title: 'COD payment QR ready',
      body: `Pay ₹${(amountPaise / 100).toFixed(2)} for order ${orderLabel} with the QR.`,
      type: 'payment',
      customer: true,
      partner: true,
      seller: true,
      admin: true,
      extra: {
        qrId: qrResult.id,
        imageUrl: qrResult.imageUrl,
        paymentUrl: qrResult.paymentUrl,
        provider: qrResult.provider,
        amount: amountPaise,
        expiresAt: sub.codQrExpiresAt
      }
    });
  } catch (e) {
    logger.error(`COD QR generation failed for ${sub._id}: ${e.error?.description || e.message || 'unknown error'}`);
    throw ApiError.badRequest('Could not generate COD QR now. Please try again.');
  }
  return sub;
};

const listAssigned = async (userId) => {
  const dm = await getDeliveryManByUser(userId);
  const orders = await SubOrder.find({ deliveryMan: dm._id })
    .select('-deliveryOtpHash -deliveryOtpCipher')
    .populate('user', 'name phone email')
    .populate('parentOrder', 'orderId shippingAddress paymentMethod paymentStatus total subtotal shippingCost tax discount subOrders')
    .sort({ createdAt: -1 })
    .lean();

  // Heal old delivered COD orders that have no active QR (max 1 per call).
  let healedCount = 0;
  for (const o of orders) {
    if (healedCount >= 1) break;
    const isCod = o.parentOrder && o.parentOrder.paymentMethod === 'cod';
    const delivered = o.deliveryStatus === 'delivered' || o.status === 'delivered';
    if (!isCod || !delivered || o.codPaymentStatus !== 'pending' || hasActiveCodQr(o)) continue;
    healedCount += 1;
    try {
      const healed = await ensureCodQr(o._id);
      Object.assign(o, {
        codQrId: healed.codQrId,
        codQrImageUrl: healed.codQrImageUrl,
        codPaymentLinkUrl: healed.codPaymentLinkUrl,
        codPaymentProvider: healed.codPaymentProvider,
        codQrExpiresAt: healed.codQrExpiresAt,
        codPaymentStatus: healed.codPaymentStatus
      });
    } catch (e) {
      logger.warn(`Auto COD QR heal failed for ${o._id}: ${e.message}`);
    }
  }

  // Reconcile pending COD payments directly with Razorpay (webhook fallback).
  for (const o of orders) {
    if (o.codPaymentStatus !== 'pending' || !o.codQrId) continue;
    try {
      const updated = await reconcileCodPayment(o);
      if (updated && updated.codPaymentStatus === 'paid') {
        Object.assign(o, {
          codPaymentStatus: updated.codPaymentStatus,
          codPaymentId: updated.codPaymentId,
          codPaidAt: updated.codPaidAt,
          paymentStatus: updated.paymentStatus
        });
      }
    } catch (e) {
      logger.warn(`COD reconcile failed for ${o._id}: ${e.message}`);
    }
  }
  return { deliveryMan: dm, orders };
};

const listHistory = async (userId, query = {}) => {
  const dm = await getDeliveryManByUser(userId);
  const { page, limit, skip } = getPagination(query);
  const filter = {
    deliveryMan: dm._id,
    deliveryStatus: { $in: TERMINAL_DELIVERY_STATUSES }
  };
  if (query.outcome === 'delivered' || query.status === 'delivered') {
    filter.deliveryStatus = 'delivered';
  } else if (query.outcome === 'failed' || query.status === 'failed') {
    filter.deliveryStatus = 'failed';
  }
  if (query.startDate || query.endDate) {
    filter.deliveredAt = {};
    if (query.startDate) filter.deliveredAt.$gte = new Date(query.startDate);
    if (query.endDate) filter.deliveredAt.$lte = new Date(query.endDate);
  }

  const [orders, total, summaryAgg] = await Promise.all([
    SubOrder.find(filter)
      .select('-deliveryOtpHash -deliveryOtpCipher')
      .populate('user', 'name phone email')
      .populate('parentOrder', 'orderId shippingAddress paymentMethod paymentStatus total subtotal shippingCost tax discount subOrders')
      .sort({ deliveredAt: -1, updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    SubOrder.countDocuments(filter),
    SubOrder.aggregate([
      { $match: { deliveryMan: dm._id, deliveryStatus: { $in: TERMINAL_DELIVERY_STATUSES } } },
      {
        $lookup: {
          from: 'orders',
          localField: 'parentOrder',
          foreignField: '_id',
          as: 'parentOrder'
        }
      },
      { $unwind: { path: '$parentOrder', preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: null,
          deliveredCount: { $sum: { $cond: [{ $eq: ['$deliveryStatus', 'delivered'] }, 1, 0] } },
          failedCount: { $sum: { $cond: [{ $eq: ['$deliveryStatus', 'failed'] }, 1, 0] } },
          codCollected: {
            $sum: {
              $cond: [
                { $and: [{ $eq: ['$parentOrder.paymentMethod', 'cod'] }, { $eq: ['$codPaymentStatus', 'paid'] }] },
                '$total',
                0
              ]
            }
          },
          codPending: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$parentOrder.paymentMethod', 'cod'] },
                    { $eq: ['$deliveryStatus', 'delivered'] },
                    { $ne: ['$codPaymentStatus', 'paid'] }
                  ]
                },
                '$total',
                0
              ]
            }
          }
        }
      }
    ])
  ]);

  const summary = summaryAgg[0] || {
    deliveredCount: 0,
    failedCount: 0,
    codCollected: 0,
    codPending: 0
  };
  delete summary._id;

  return {
    orders,
    summary,
    pagination: calculatePagination(page, limit, total)
  };
};

const assignDelivery = async (subOrderId, deliveryManId, requester) => {
  const sub = await SubOrder.findById(subOrderId);
  if (!sub) throw ApiError.notFound('Order not found');

  const requesterId = requester._id || requester.userId;
  // Seller ownership: a seller can assign only its own sub-orders.
  if (requester.role === 'seller') {
    const seller = await Seller.findOne({ userId: requesterId }).select('_id').lean();
    if (!seller || String(sub.seller) !== String(seller._id)) {
      throw ApiError.forbidden('Not authorized for this shipment');
    }
  }

  if (sub.deliveryStatus === 'delivered' || sub.status === 'delivered') {
    throw ApiError.badRequest('Order is already delivered and cannot be assigned');
  }
  if (TERMINAL_DELIVERY_STATUSES.includes(sub.deliveryStatus) ||
      ['cancelled', 'refunded', 'returned'].includes(sub.status)) {
    throw ApiError.badRequest('Order cannot be assigned in current state');
  }

  const dm = await DeliveryMan.findById(deliveryManId);
  if (!dm || !dm.isActive) throw ApiError.notFound('Delivery partner not found');

  // Remove from previous partner's active list when reassigning.
  if (sub.deliveryMan && String(sub.deliveryMan) !== String(dm._id)) {
    await DeliveryMan.updateOne(
      { _id: sub.deliveryMan },
      { $pull: { assignedOrders: sub._id } }
    );
    // The previous partner's live location is no longer valid for this shipment.
    try {
      const tracking = require('./deliveryTracking.service');
      await tracking.stopTrackingForSubOrder(sub._id, 'reassigned', { deliveryStatus: 'assigned' });
    } catch (err) {
      logger.warn(`Stop tracking on reassign failed for ${sub._id}: ${err.message}`);
    }
  }

  const isReassign = Boolean(sub.deliveryMan);
  const previousPartnerUserId = isReassign ? await getPartnerUserId({ deliveryMan: sub.deliveryMan }) : null;
  sub.deliveryMan = dm._id;
  sub.deliveryStatus = 'assigned';
  sub.deliveryAssignedAt = new Date();
  sub.deliveryAcceptedAt = null;
  sub.pickedUpAt = null;
  sub.outForDeliveryAt = null;
  sub.arrivedAt = null;
  sub.deliveredAt = null;
  sub.deliveryFailureReason = null;
  // Keep the delivery OTP generated at "shipped" so the customer's emailed OTP stays valid.
  // The OTP is cleared only after verification or a failed delivery.
  pushDeliveryHistory(
    sub,
    'assigned',
    isReassign ? `Reassigned to ${dm.name}` : `Assigned to ${dm.name}`,
    requesterId
  );
  await sub.save();

  dm.assignedOrders = dm.assignedOrders || [];
  if (!dm.assignedOrders.some((id) => String(id) === String(sub._id))) {
    dm.assignedOrders.push(sub._id);
  }
  await dm.save();

  await sub.populate([
    { path: 'user', select: 'name phone email' },
    { path: 'parentOrder', select: 'orderId shippingAddress paymentMethod paymentStatus' },
    { path: 'deliveryMan', select: 'name phone vehicleType vehicleNumber isAvailable' }
  ]);

  await dispatchDeliveryEvent(sub, 'delivery_assigned', {
    title: isReassign ? 'Delivery reassigned' : 'Delivery assigned',
    body: `Order ${(sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId} was assigned to ${dm.name}.`,
    extra: {
      deliveryManId: String(dm._id),
      deliveryManName: dm.name
    }
  });

  if (isReassign && previousPartnerUserId && previousPartnerUserId !== (await getPartnerUserId(sub))) {
    try {
      const displayOrderId = (sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId || '';
      await notificationService.sendDeliveryNotification(previousPartnerUserId, 'delivery_cancelled', {
        orderId: String((sub.parentOrder && sub.parentOrder._id) || sub.parentOrder || sub._id),
        subOrderId: String(sub._id),
        displayOrderId,
        title: 'Assignment cancelled',
        body: `Order ${displayOrderId} was reassigned to another delivery partner.`,
        dedupeKey: `delivery_reassigned:${sub._id}:${previousPartnerUserId}`
      });
    } catch (err) {
      logger.warn(`Reassign notification failed: ${err.message}`);
    }
  }

  return sub;
};

const acceptDelivery = async (subOrderId, userId) => {
  const dm = await getDeliveryManByUser(userId);
  const sub = await ensureAssignment(subOrderId, dm._id);
  if (!['assigned', 'accepted'].includes(sub.deliveryStatus)) {
    throw ApiError.badRequest('Order cannot be accepted in current state');
  }
  sub.deliveryStatus = 'accepted';
  sub.deliveryAcceptedAt = sub.deliveryAcceptedAt || new Date();
  pushDeliveryHistory(sub, 'accepted', 'Accepted by delivery partner', userId);
  await sub.save();
  await sub.populate('parentOrder', 'orderId paymentMethod paymentStatus total subtotal shippingCost tax discount subOrders');
  await dispatchDeliveryEvent(sub, 'delivery_accepted', {
    title: 'Delivery accepted',
    body: `${dm.name} accepted order ${(sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId}.`,
    partner: false
  });
  return sub;
};

const pickupDelivery = async (subOrderId, userId) => {
  const dm = await getDeliveryManByUser(userId);
  const sub = await ensureAssignment(subOrderId, dm._id);
  if (!['accepted', 'picked_up'].includes(sub.deliveryStatus)) {
    throw ApiError.badRequest('Order must be accepted before pickup');
  }
  sub.deliveryStatus = 'picked_up';
  sub.pickedUpAt = sub.pickedUpAt || new Date();
  sub.status = 'shipped';
  pushDeliveryHistory(sub, 'picked_up', 'Picked up by delivery partner', userId);
  await sub.save();
  await dispatchDeliveryEvent(sub, 'delivery_picked_up', {
    title: 'Order picked up',
    body: `${dm.name} picked up order ${(sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId}.`,
    partner: false
  });
  return sub;
};

const updateStatus = async (subOrderId, userId, newStatus) => {
  const dm = await getDeliveryManByUser(userId);
  const sub = await ensureAssignment(subOrderId, dm._id);
  if (!sub.user || !sub.user.email) {
    await sub.populate('user', 'name email');
  }
  const allowed = ['out_for_delivery', 'arrived'];
  if (!allowed.includes(newStatus)) {
    throw ApiError.badRequest('Invalid delivery status');
  }
  if (newStatus === 'out_for_delivery') {
    if (!['picked_up', 'out_for_delivery'].includes(sub.deliveryStatus)) {
      throw ApiError.badRequest('Order must be picked up first');
    }
    sub.deliveryStatus = 'out_for_delivery';
    sub.status = 'out_for_delivery';
    sub.outForDeliveryAt = sub.outForDeliveryAt || new Date();
    pushDeliveryHistory(sub, 'out_for_delivery', 'Out for delivery', userId);
    await sub.save();
    await dispatchDeliveryEvent(sub, 'delivery_out_for_delivery', {
      title: 'Out for delivery',
      body: `Order ${(sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId} is out for delivery.`,
      partner: false
    });
    return { sub };
  }

  if (!['out_for_delivery', 'arrived'].includes(sub.deliveryStatus)) {
    throw ApiError.badRequest('Order must be out for delivery first');
  }
  sub.deliveryStatus = 'arrived';
  sub.arrivedAt = sub.arrivedAt || new Date();
  // Reuse the OTP created at "shipped" (or create one when missing/unreadable).
  let otp = null;
  if (sub.deliveryOtpHash && sub.deliveryOtpCipher) {
    otp = decryptDeliveryOtp(sub._id, sub.deliveryOtpCipher);
  }
  if (!otp) {
    otp = generateOtp();
    sub.deliveryOtpHash = await bcrypt.hash(otp, 10);
    sub.deliveryOtpCipher = encryptDeliveryOtp(sub._id, otp);
    sub.deliveryOtpAttempts = 0;
  }
  sub.deliveryOtpExpires = new Date(Date.now() + 10 * 60 * 1000);
  pushDeliveryHistory(sub, 'arrived', 'Delivery partner arrived at customer location', userId);
  await sub.save();

  // On arrival, always email the OTP to the customer's registered email.
  // The customer then shares this OTP with the partner to complete delivery.
  if (sub.user && sub.user.email) {
    const orderLabel = (sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId;
    try {
      const emailResult = await emailService.sendDeliveryOtpEmail(sub.user, otp, orderLabel);
      if (!emailResult || emailResult.success !== true) {
        logger.warn(`Failed to send delivery OTP email for ${orderLabel}: ${emailResult?.error || 'Unknown email error'}`);
      }
    } catch (err) {
      logger.warn(`Failed to send delivery OTP email for ${orderLabel}: ${err.message}`);
    }
  } else {
    logger.warn(`Delivery OTP email skipped for ${sub.subOrderId}: customer email missing`);
  }
  await dispatchDeliveryEvent(sub, 'delivery_arrived', {
    title: 'Delivery partner arrived',
    body: `Delivery partner arrived for order ${(sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId}. Share the delivery OTP to complete delivery.`,
    partner: false
  });
  // Customer sees this OTP only in their authenticated order detail while active.
  // Non-production API response also returns otp for automated tests.
  return { sub, ...(process.env.NODE_ENV !== 'production' ? { otp } : {}) };
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const createPaymentLinkWithRetry = async (payload) => {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await razorpay.paymentLink.create(payload);
    } catch (err) {
      lastErr = err;
      const desc = String(err?.error?.description || err?.message || '');
      const isRateLimit = err?.statusCode === 429 || /too many requests|rate limit/i.test(desc);
      if (!isRateLimit || attempt === 3) throw err;
      logger.warn(`Razorpay payment link rate limited for ${payload.reference_id}; retry ${attempt}/2`);
      await sleep(2500 * attempt);
    }
  }
  throw lastErr;
};

const createCodPaymentQr = async (sub, orderLabel) => {
  const amountPaise = getSubOrderPayablePaise(sub);
  const closeBy = Math.floor(Date.now() / 1000) + 30 * 60;

  // Preferred: Razorpay Dynamic QR (some accounts return SERVER_ERROR for QR API).
  try {
    const qr = await razorpay.qrCode.create({
      type: 'upi_qr',
      name: 'COD_' + (sub.subOrderId || sub._id),
      usage: 'single_use',
      fixed_amount: true,
      payment_amount: amountPaise,
      description: 'COD payment for order ' + orderLabel,
      close_by: closeBy
    });
    sub.codQrId = qr.id;
    sub.codQrImageUrl = qr.image_url;
    sub.codPaymentLinkUrl = null;
    sub.codPaymentProvider = 'razorpay_qr';
    sub.codQrExpiresAt = new Date(closeBy * 1000);
    sub.codPaymentStatus = 'pending';
    return { id: qr.id, imageUrl: qr.image_url, paymentUrl: null, provider: 'razorpay_qr' };
  } catch (qrErr) {
    logger.warn(`Razorpay Dynamic QR failed for ${sub._id}: ${qrErr.error?.description || qrErr.message || 'unknown error'}. Falling back to payment link.`);
  }

  // Fallback: Razorpay Payment Link + local QR image of the verified payment page.
  const referenceId = `cod_${String(sub._id).slice(-12)}_${Date.now().toString(36)}`;
  const link = await createPaymentLinkWithRetry({
    amount: amountPaise,
    currency: 'INR',
    description: `COD payment for order ${orderLabel}`,
    reference_id: referenceId,
    expire_by: closeBy,
    notify: { sms: false, email: false },
    reminder_enable: false,
    notes: { subOrderId: String(sub._id), type: 'cod' }
  });
  const shortUrl = link.short_url;
  if (!shortUrl) throw new Error('Razorpay payment link did not return a short_url');
  const imageUrl = await QRCode.toDataURL(shortUrl, {
    width: 360,
    margin: 1,
    errorCorrectionLevel: 'M'
  });
  sub.codQrId = link.id;
  sub.codQrImageUrl = imageUrl;
  sub.codPaymentLinkUrl = shortUrl;
  sub.codPaymentProvider = 'razorpay_payment_link';
  sub.codQrExpiresAt = new Date((link.expire_by || closeBy) * 1000);
  sub.codPaymentStatus = 'pending';
  return { id: link.id, imageUrl, paymentUrl: shortUrl, provider: 'razorpay_payment_link' };
};

const verifyOtp = async (subOrderId, userId, otp) => {
  const dm = await getDeliveryManByUser(userId);
  const sub = await ensureAssignment(subOrderId, dm._id);
  if (sub.deliveryStatus !== 'arrived') {
    throw ApiError.badRequest('Order has not arrived yet');
  }
  if (!sub.deliveryOtpHash || !sub.deliveryOtpExpires) {
    throw ApiError.badRequest('No OTP generated');
  }
  if (new Date() > new Date(sub.deliveryOtpExpires)) {
    throw ApiError.badRequest('OTP expired');
  }
  if (sub.deliveryOtpAttempts >= 5) {
    throw ApiError.tooManyRequests('Too many OTP attempts');
  }
  sub.deliveryOtpAttempts += 1;
  const match = await bcrypt.compare(String(otp), sub.deliveryOtpHash);
  if (!match) {
    await sub.save();
    throw ApiError.badRequest('Invalid OTP');
  }
  sub.deliveryStatus = 'delivered';
  sub.deliveredAt = new Date();
  sub.status = 'delivered';
  sub.deliveryOtpHash = null;
  sub.deliveryOtpCipher = null;
  sub.deliveryOtpExpires = null;
  pushDeliveryHistory(sub, 'delivered', 'Delivery completed with OTP verification', userId);
  await sub.save();

  // Update delivery partner stats
  dm.stats = dm.stats || {};
  dm.stats.completedDeliveries = (dm.stats.completedDeliveries || 0) + 1;
  dm.stats.totalDeliveries = (dm.stats.totalDeliveries || 0) + 1;

  const isCod = sub.parentOrder && sub.parentOrder.paymentMethod === 'cod';
  const alreadyPaid = sub.paymentStatus === 'paid' || sub.codPaymentStatus === 'paid';
  if (isCod && !alreadyPaid) {
    dm.stats.codPending = (dm.stats.codPending || 0) + getSubOrderPayablePaise(sub);
    const hasActiveQr = sub.codQrId && sub.codPaymentStatus === 'pending' &&
      (!sub.codQrExpiresAt || new Date() < new Date(sub.codQrExpiresAt));
    if (!hasActiveQr) {
      try {
        const amountPaise = getSubOrderPayablePaise(sub);
        const orderLabel = (sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId || String(sub._id);
        const qrResult = await createCodPaymentQr(sub, orderLabel);
        pushDeliveryHistory(sub, 'cod_qr_created', `COD QR generated (${qrResult.id}, ${qrResult.provider})`);
        await sub.save();
        await dispatchDeliveryEvent(sub, 'cod_qr_created', {
          title: 'COD payment QR ready',
          body: `Pay ₹${(amountPaise / 100).toFixed(2)} for order ${orderLabel} with the QR.`,
          type: 'payment',
          customer: true,
          partner: true,
          seller: true,
          admin: true,
          extra: {
            qrId: qrResult.id,
            imageUrl: qrResult.imageUrl,
            paymentUrl: qrResult.paymentUrl,
            provider: qrResult.provider,
            amount: amountPaise,
            expiresAt: sub.codQrExpiresAt
          }
        });
      } catch (e) {
        // QR generation failed; leave codPaymentStatus pending without QR
        logger.error(`COD QR generation failed for ${sub._id}: ${e.error?.description || e.message || 'unknown error'}`);
        sub.codPaymentStatus = 'pending';
        await sub.save();
      }
    }
  } else if (isCod && alreadyPaid) {
    sub.codPaymentStatus = 'paid';
    await sub.save();
  }

  await dm.save();
  await sub.populate('parentOrder', 'orderId paymentMethod paymentStatus total subtotal shippingCost tax discount subOrders');
  await dispatchDeliveryEvent(sub, 'delivery_completed', {
    title: 'Delivery completed',
    body: `Order ${(sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId} was delivered.`,
    extra: { deliveredAt: sub.deliveredAt }
  });
  // Tracking is closed by the backend only after OTP verification.
  try {
    const tracking = require('./deliveryTracking.service');
    await tracking.stopTrackingForSubOrder(sub._id, 'delivered', { deliveryStatus: 'delivered' });
  } catch (err) {
    logger.warn(`Stop tracking after delivery failed for ${sub._id}: ${err.message}`);
  }
  return sub;
};

const markCodPaymentSuccess = async (qrId, paymentId, raw = {}) => {
  if (!qrId) return null;
  const sub = await SubOrder.findOne({ codQrId: qrId });
  if (!sub) return null;
  // Idempotent: repeated webhook events do not double-credit stats.
  if (sub.codPaymentStatus === 'paid') return sub;

  sub.codPaymentStatus = 'paid';
  sub.codPaymentId = paymentId || sub.codPaymentId;
  sub.codPaidAt = new Date();
  sub.paymentStatus = 'paid';
  pushDeliveryHistory(sub, 'cod_paid', `COD payment verified (${paymentId || qrId})`);
  await sub.save();

  if (sub.deliveryMan) {
    const dm = await DeliveryMan.findById(sub.deliveryMan);
    if (dm) {
      dm.stats = dm.stats || {};
      const collected = Number(raw.amount || getSubOrderPayablePaise(sub) || 0);
      dm.stats.codPending = Math.max(0, (dm.stats.codPending || 0) - collected);
      dm.stats.codCollected = (dm.stats.codCollected || 0) + collected;
      await dm.save();
    }
  }

  if (sub.parentOrder) {
    const unpaid = await SubOrder.countDocuments({
      parentOrder: sub.parentOrder,
      paymentStatus: { $ne: 'paid' }
    });
    if (unpaid === 0) {
      await Order.updateOne({ _id: sub.parentOrder }, { $set: { paymentStatus: 'paid' } });
    }
    try {
      const parentOrder = await Order.findById(sub.parentOrder);
      if (parentOrder) {
        const paymentService = require('./payment.service');
        await paymentService.recordVerifiedOrderLedger(parentOrder, null, 'cod', [sub._id]);
      }
    } catch (ledgerErr) {
      logger.warn(`COD verified ledger write skipped for ${sub._id}: ${ledgerErr.message}`);
    }
  }

  await sub.populate('parentOrder', 'orderId paymentMethod paymentStatus total subtotal shippingCost tax discount subOrders');
  await dispatchDeliveryEvent(sub, 'cod_payment_success', {
    title: 'COD payment received',
    body: `COD payment received for order ${(sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId}.`,
    type: 'payment',
    extra: { qrId, paymentId, amount: getSubOrderPayablePaise(sub) }
  });
  return sub;
};

const markCodQrExpired = async (qrId) => {
  if (!qrId) return null;
  const sub = await SubOrder.findOne({ codQrId: qrId });
  if (!sub || sub.codPaymentStatus === 'paid') return sub;
  if (sub.codPaymentStatus !== 'expired') {
    sub.codPaymentStatus = 'expired';
    pushDeliveryHistory(sub, 'cod_qr_expired', 'COD QR expired');
    await sub.save();
    await sub.populate('parentOrder', 'orderId paymentMethod paymentStatus total subtotal shippingCost tax discount subOrders');
    await dispatchDeliveryEvent(sub, 'cod_qr_expired', {
      title: 'COD QR expired',
      body: `COD QR expired for order ${(sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId}.`,
      type: 'payment',
      extra: { qrId }
    });
  }
  return sub;
};

const codReconcileCooldown = new Map();
const COD_RECONCILE_COOLDOWN_MS = 15 * 1000;

/**
 * Fallback payment verification when the Razorpay webhook is not delivered.
 * Checks the payment link status for a pending COD QR and marks it paid.
 */
const reconcileCodPayment = async (sub) => {
  if (!sub || sub.codPaymentStatus === 'paid' || sub.paymentStatus === 'paid') return sub;
  const qrId = sub.codQrId;
  if (!qrId || !String(qrId).startsWith('plink_')) return sub;
  const key = String(sub._id);
  const last = codReconcileCooldown.get(key);
  if (last && Date.now() - last < COD_RECONCILE_COOLDOWN_MS) return sub;
  codReconcileCooldown.set(key, Date.now());
  try {
    const link = await razorpay.paymentLink.fetch(qrId);
    const paid = link && (link.status === 'paid' || Number(link.amount_paid || 0) > 0);
    if (paid) {
      const payments = Array.isArray(link.payments) ? link.payments : [];
      const first = payments[0] || {};
      const paymentId = first.payment_id || link.payment_id || null;
      const amount = Number(first.amount || link.amount_paid || link.amount || 0);
      const updated = await markCodPaymentSuccess(qrId, paymentId, { amount });
      codReconcileCooldown.delete(key);
      logger.info(`COD payment reconciled without webhook for ${qrId}`);
      return updated || sub;
    }
  } catch (e) {
    logger.warn(`COD payment reconcile failed for ${qrId}: ${e.error?.description || e.message}`);
  }
  return sub;
};

const getProfile = async (userId) => {
  const dm = await getDeliveryManByUser(userId);
  return dm;
};

const updateProfile = async (userId, data) => {
  const dm = await getDeliveryManByUser(userId);
  if (data.name) dm.name = String(data.name).trim();
  if (data.phone) dm.phone = String(data.phone).trim();
  if (data.vehicleType) dm.vehicleType = String(data.vehicleType).trim();
  if (data.vehicleNumber) dm.vehicleNumber = String(data.vehicleNumber).trim();
  if (typeof data.isAvailable === 'boolean') dm.isAvailable = data.isAvailable;
  await dm.save();
  return dm;
};

const updateAvailability = async (userId, isAvailable) => {
  const dm = await getDeliveryManByUser(userId);
  dm.isAvailable = Boolean(isAvailable);
  await dm.save();
  return dm;
};

const failDelivery = async (subOrderId, userId, reason) => {
  if (!reason || String(reason).trim().length < 5) {
    throw ApiError.badRequest('A failure reason is required');
  }
  const dm = await getDeliveryManByUser(userId);
  const sub = await ensureAssignment(subOrderId, dm._id);
  if (TERMINAL_DELIVERY_STATUSES.includes(sub.deliveryStatus)) {
    throw ApiError.badRequest('Delivery already completed');
  }
  sub.deliveryStatus = 'failed';
  sub.deliveryFailureReason = String(reason).trim();
  sub.status = 'cancelled';
  sub.deliveryOtpHash = null;
  sub.deliveryOtpCipher = null;
  sub.deliveryOtpExpires = null;
  pushDeliveryHistory(sub, 'failed', `Delivery failed: ${sub.deliveryFailureReason}`, userId);
  await sub.save();

  dm.stats = dm.stats || {};
  dm.stats.failedDeliveries = (dm.stats.failedDeliveries || 0) + 1;
  await dm.save();

  await sub.populate('parentOrder', 'orderId paymentMethod paymentStatus total subtotal shippingCost tax discount subOrders');
  await dispatchDeliveryEvent(sub, 'delivery_failed', {
    title: 'Delivery failed',
    body: `Delivery failed for order ${(sub.parentOrder && sub.parentOrder.orderId) || sub.subOrderId}: ${sub.deliveryFailureReason}`,
    partner: false,
    extra: { reason: sub.deliveryFailureReason }
  });
  try {
    const tracking = require('./deliveryTracking.service');
    await tracking.stopTrackingForSubOrder(sub._id, 'failed', { deliveryStatus: 'failed' });
  } catch (err) {
    logger.warn(`Stop tracking after failure failed for ${sub._id}: ${err.message}`);
  }
  return sub;
};

const adminListDeliveryMen = async (query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};

  if (query.status === 'active') filter.isActive = true;
  else if (query.status === 'inactive') filter.isActive = false;

  if (query.invitationStatus && ['pending', 'sent', 'failed'].includes(query.invitationStatus)) {
    filter.invitationStatus = query.invitationStatus;
  }

  if (query.search && String(query.search).trim()) {
    const escaped = String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');
    filter.$or = [{ name: regex }, { email: regex }, { phone: regex }, { vehicleNumber: regex }];
  }

  const [list, total, counts] = await Promise.all([
    DeliveryMan.find(filter)
      .populate('user', 'name email username role isActive isBlocked mustChangePassword lastLogin profileImage createdAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    DeliveryMan.countDocuments(filter),
    SubOrder.aggregate([
      { $match: { deliveryMan: { $ne: null } } },
      {
        $group: {
          _id: '$deliveryMan',
          totalAssignments: { $sum: 1 },
          activeAssignments: {
            $sum: { $cond: [{ $in: ['$deliveryStatus', ACTIVE_DELIVERY_STATUSES] }, 1, 0] }
          },
          completedDeliveries: {
            $sum: { $cond: [{ $eq: ['$deliveryStatus', 'delivered'] }, 1, 0] }
          },
          failedDeliveries: {
            $sum: { $cond: [{ $eq: ['$deliveryStatus', 'failed'] }, 1, 0] }
          }
        }
      }
    ])
  ]);

  const countMap = new Map(counts.map((c) => [String(c._id), c]));
  const partners = list.map((dm) => {
    const live = countMap.get(String(dm._id)) || {};
    return {
      ...dm,
      activeAssignments: live.activeAssignments || 0,
      totalAssignments: live.totalAssignments || 0,
      completedDeliveries: live.completedDeliveries || dm.stats?.completedDeliveries || 0,
      failedDeliveries: live.failedDeliveries || dm.stats?.failedDeliveries || 0
    };
  });

  return {
    partners,
    pagination: calculatePagination(page, limit, total)
  };
};

const listActivePartners = async () => {
  const partners = await DeliveryMan.find({ isActive: true })
    .select('name phone vehicleType vehicleNumber isAvailable isActive')
    .sort({ name: 1 })
    .lean();
  const counts = await SubOrder.aggregate([
    { $match: { deliveryMan: { $ne: null }, deliveryStatus: { $in: ACTIVE_DELIVERY_STATUSES } } },
    { $group: { _id: '$deliveryMan', activeAssignments: { $sum: 1 } } }
  ]);
  const countMap = new Map(counts.map((c) => [String(c._id), c.activeAssignments]));
  return partners.map((p) => ({
    ...p,
    activeAssignments: countMap.get(String(p._id)) || 0
  }));
};

const adminListAssignments = async (query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (query.deliveryStatus && query.deliveryStatus !== 'all') {
    if (query.deliveryStatus === 'active') {
      filter.deliveryStatus = { $in: ACTIVE_DELIVERY_STATUSES };
    } else {
      filter.deliveryStatus = query.deliveryStatus;
    }
  }
  if (query.deliveryManId) filter.deliveryMan = query.deliveryManId;
  if (query.codPaymentStatus) filter.codPaymentStatus = query.codPaymentStatus;
  if (query.codPending === 'true') {
    filter.deliveryStatus = 'delivered';
    filter.codPaymentStatus = { $nin: ['paid', 'not_applicable'] };
  }
  if (query.codCollected === 'true') {
    filter.codPaymentStatus = 'paid';
  }
  if (query.qrStatus) {
    if (query.qrStatus === 'created') filter.codQrId = { $ne: null };
    else if (query.qrStatus === 'none') filter.codQrId = null;
    else if (query.qrStatus === 'pending') {
      filter.codQrId = { $ne: null };
      filter.codPaymentStatus = 'pending';
    } else if (query.qrStatus === 'paid') {
      filter.codQrId = { $ne: null };
      filter.codPaymentStatus = 'paid';
    } else if (query.qrStatus === 'expired') {
      filter.codQrId = { $ne: null };
      filter.codPaymentStatus = 'expired';
    }
  }
  if (query.search) {
    const escaped = String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (escaped) filter.subOrderId = { $regex: escaped, $options: 'i' };
  }
  if (query.startDate || query.endDate) {
    filter.createdAt = {};
    if (query.startDate) filter.createdAt.$gte = new Date(query.startDate);
    if (query.endDate) filter.createdAt.$lte = new Date(query.endDate);
  }

  const [assignments, total] = await Promise.all([
    SubOrder.find(filter)
      .select('-deliveryOtpHash -deliveryOtpCipher')
      .populate('user', 'name email phone')
      .populate('seller', 'businessName')
      .populate('deliveryMan', 'name phone email vehicleType vehicleNumber isAvailable isActive')
      .populate('parentOrder', 'orderId paymentMethod paymentStatus shippingAddress total subtotal shippingCost tax discount subOrders')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    SubOrder.countDocuments(filter)
  ]);

  // Attach the latest saved GPS fix for each shipment (admin monitoring only).
  try {
    const tracking = require('./deliveryTracking.service');
    const locationMap = await tracking.getLatestLocationsForSubOrders(assignments.map((a) => a._id));
    for (const a of assignments) {
      a.latestLocation = locationMap.get(String(a._id)) || null;
    }
  } catch (err) {
    logger.warn(`Attach latest locations failed: ${err.message}`);
  }

  return { assignments, pagination: calculatePagination(page, limit, total) };
};

const adminGetOverview = async () => {
  const [
    totalPartners,
    activePartners,
    availablePartners,
    statusAgg,
    codAgg,
    qrAgg,
    totalShipments
  ] = await Promise.all([
    DeliveryMan.countDocuments({}),
    DeliveryMan.countDocuments({ isActive: true }),
    DeliveryMan.countDocuments({ isActive: true, isAvailable: true }),
    SubOrder.aggregate([
      { $match: { deliveryStatus: { $ne: 'unassigned' } } },
      { $group: { _id: '$deliveryStatus', count: { $sum: 1 } } }
    ]),
    SubOrder.aggregate([
      { $match: { deliveryStatus: 'delivered' } },
      { $lookup: { from: 'orders', localField: 'parentOrder', foreignField: '_id', as: 'order' } },
      { $unwind: { path: '$order', preserveNullAndEmptyArrays: true } },
      { $match: { 'order.paymentMethod': 'cod' } },
      {
        $group: {
          _id: null,
          codDeliveredCount: { $sum: 1 },
          codPaidCount: { $sum: { $cond: [{ $eq: ['$codPaymentStatus', 'paid'] }, 1, 0] } },
          codCollectedAmount: { $sum: { $cond: [{ $eq: ['$codPaymentStatus', 'paid'] }, '$total', 0] } },
          codPendingAmount: { $sum: { $cond: [{ $ne: ['$codPaymentStatus', 'paid'] }, '$total', 0] } }
        }
      }
    ]),
    SubOrder.aggregate([
      { $match: { codQrId: { $ne: null } } },
      { $group: { _id: '$codPaymentStatus', count: { $sum: 1 } } }
    ]),
    SubOrder.countDocuments({})
  ]);

  const deliveryCounts = {
    assigned: 0,
    accepted: 0,
    picked_up: 0,
    out_for_delivery: 0,
    arrived: 0,
    delivered: 0,
    failed: 0
  };
  statusAgg.forEach((row) => {
    if (row._id in deliveryCounts) deliveryCounts[row._id] = row.count;
  });
  const totalAssigned = statusAgg.reduce((sum, row) => sum + row.count, 0);
  const activeDeliveries = ACTIVE_DELIVERY_STATUSES.reduce(
    (sum, s) => sum + (deliveryCounts[s] || 0),
    0
  );

  const cod = codAgg[0] || {
    codDeliveredCount: 0,
    codPaidCount: 0,
    codCollectedAmount: 0,
    codPendingAmount: 0
  };
  delete cod._id;
  const codPendingCount = Math.max(0, (cod.codDeliveredCount || 0) - (cod.codPaidCount || 0));

  const qrCounts = { total: 0, pending: 0, paid: 0, expired: 0, failed: 0 };
  qrAgg.forEach((row) => {
    const count = row.count || 0;
    qrCounts.total += count;
    if (row._id in qrCounts) qrCounts[row._id] = count;
  });

  return {
    partners: {
      total: totalPartners,
      active: activePartners,
      available: availablePartners,
      inactive: Math.max(0, totalPartners - activePartners)
    },
    shipments: {
      total: totalShipments,
      totalAssigned,
      active: activeDeliveries,
      unassigned: Math.max(0, totalShipments - totalAssigned),
      ...deliveryCounts
    },
    deliveries: deliveryCounts,
    cod: {
      ...cod,
      pendingCount: codPendingCount
    },
    qr: qrCounts
  };
};

const adminPartnerPerformance = async () => {
  const partners = await DeliveryMan.find({})
    .select('name email phone isActive isAvailable vehicleType vehicleNumber stats user')
    .sort({ name: 1 })
    .lean();

  const agg = await SubOrder.aggregate([
    { $match: { deliveryMan: { $ne: null } } },
    {
      $group: {
        _id: '$deliveryMan',
        totalAssigned: { $sum: 1 },
        delivered: { $sum: { $cond: [{ $eq: ['$deliveryStatus', 'delivered'] }, 1, 0] } },
        failed: { $sum: { $cond: [{ $eq: ['$deliveryStatus', 'failed'] }, 1, 0] } },
        active: { $sum: { $cond: [{ $in: ['$deliveryStatus', ACTIVE_DELIVERY_STATUSES] }, 1, 0] } },
        codCollected: { $sum: { $cond: [{ $eq: ['$codPaymentStatus', 'paid'] }, '$total', 0] } },
        codPending: {
          $sum: {
            $cond: [
              { $and: [{ $eq: ['$deliveryStatus', 'delivered'] }, { $ne: ['$codPaymentStatus', 'paid'] }] },
              '$total',
              0
            ]
          }
        }
      }
    }
  ]);
  const map = new Map(agg.map((row) => [String(row._id), row]));

  return partners.map((p) => {
    const row = map.get(String(p._id)) || {};
    const delivered = row.delivered || 0;
    const failed = row.failed || 0;
    const attempted = delivered + failed;
    return {
      _id: p._id,
      name: p.name,
      email: p.email,
      phone: p.phone,
      isActive: p.isActive,
      isAvailable: p.isAvailable,
      vehicleType: p.vehicleType,
      vehicleNumber: p.vehicleNumber,
      totalAssigned: row.totalAssigned || 0,
      delivered,
      failed,
      active: row.active || 0,
      successRate: attempted > 0 ? Math.round((delivered / attempted) * 100) : 0,
      codCollected: row.codCollected || 0,
      codPending: row.codPending || 0,
      stats: p.stats || {}
    };
  }).sort((a, b) => b.delivered - a.delivered || a.name.localeCompare(b.name));
};

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_REGEX = /^[0-9+\-\s()]{7,20}$/;

const revokePartnerSessions = async (userId, reason = 'admin_action') => {
  try {
    await RefreshSession.updateMany(
      { user: userId, revokedAt: null },
      { $set: { revokedAt: new Date(), revokeReason: reason } }
    );
  } catch (err) {
    logger.warn(`Could not revoke sessions for user ${userId}: ${err.message}`);
  }
};

/**
 * Generate a cryptographically secure 8-character temporary password
 * containing uppercase letters, lowercase letters, and numbers.
 */
const generateSecureTemporaryPassword = (avoidValues = [], length = 8) => {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const all = `${upper}${lower}${digits}`;
  const blocked = avoidValues
    .filter(Boolean)
    .map((v) => String(v).toLowerCase().trim())
    .filter((v) => v.length >= 3);

  for (let attempt = 0; attempt < 20; attempt++) {
    const chars = [
      upper[crypto.randomInt(0, upper.length)],
      lower[crypto.randomInt(0, lower.length)],
      digits[crypto.randomInt(0, digits.length)]
    ];
    while (chars.length < length) {
      chars.push(all[crypto.randomInt(0, all.length)]);
    }
    // Fisher-Yates shuffle using crypto.randomInt
    for (let i = chars.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    const candidate = chars.join('');
    const lowerCandidate = candidate.toLowerCase();
    const overlapsPersonalData = blocked.some(
      (b) => lowerCandidate === b || (b.length >= 4 && lowerCandidate.includes(b))
    );
    if (!overlapsPersonalData) return candidate;
  }

  throw ApiError.internal('Unable to generate a secure temporary password');
};

const getCompanyBrandingSettings = async () => {
  try {
    return await PlatformSettings.findOne({ key: 'company' }).lean();
  } catch (_) {
    return null;
  }
};

const normalizeProfileImage = (raw) => {
  if (!raw || typeof raw !== 'object') return undefined;
  const secureUrl = raw.secureUrl || raw.url || null;
  if (!secureUrl) return undefined;
  return {
    publicId: raw.publicId || null,
    secureUrl: String(secureUrl).trim()
  };
};

const createDeliveryPartner = async (data, createdBy = null) => {
  const name = (data.name || '').toString().trim();
  if (name.length < 2) {
    throw ApiError.badRequest('Full name is required (minimum 2 characters)');
  }

  const normalizedEmail = (data.email || '').toString().trim().toLowerCase();
  if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
    throw ApiError.badRequest('Please provide a valid email address');
  }
  if (normalizedEmail.length > 254) {
    throw ApiError.badRequest('Email address is too long');
  }

  const phone = data.phone ? String(data.phone).trim() : undefined;
  if (phone && !PHONE_REGEX.test(phone)) {
    throw ApiError.badRequest('Please provide a valid mobile number');
  }

  // Enforce duplicate check across both email and username in User and DeliveryMan
  const [existingUser, existingDm] = await Promise.all([
    User.findOne({
      $or: [{ email: normalizedEmail }, { username: normalizedEmail }]
    }).lean(),
    DeliveryMan.findOne({ email: normalizedEmail }).lean()
  ]);
  if (existingUser || existingDm) {
    throw ApiError.conflict('An account with this email address already exists');
  }

  const isActive = data.isActive !== false && data.status !== 'inactive';
  const profileImage = normalizeProfileImage(data.profileImage);

  // Admin may set the password directly. When blank, keep the existing flow:
  // generate a random 8-character temporary password and email it.
  const manualPassword = data.password !== undefined && data.password !== null
    ? String(data.password).trim()
    : '';
  if (manualPassword && (manualPassword.length < 6 || manualPassword.length > 128)) {
    throw ApiError.badRequest('Password must be between 6 and 128 characters');
  }
  const temporaryPassword = manualPassword || generateSecureTemporaryPassword(
    [name, normalizedEmail, phone],
    8
  );

  // Username is always the exact normalized email address.
  let user;
  let dm;
  try {
    user = await User.create({
      name,
      email: normalizedEmail,
      username: normalizedEmail,
      password: temporaryPassword,
      phone,
      profileImage: profileImage || undefined,
      role: 'delivery_man',
      isEmailVerified: true,
      isActive,
      isBlocked: false,
      // A password chosen by the admin is ready to use. Generated passwords
      // must be changed after the partner signs in.
      mustChangePassword: !manualPassword
    });

    dm = await DeliveryMan.create({
      user: user._id,
      name,
      phone,
      email: normalizedEmail,
      profileImage: profileImage || undefined,
      vehicleType: (data.vehicleType || 'bike').toString().trim() || 'bike',
      vehicleNumber: data.vehicleNumber ? String(data.vehicleNumber).trim() : undefined,
      isActive,
      isAvailable: data.isAvailable !== false && isActive,
      invitationStatus: 'pending',
      createdBy
    });
  } catch (err) {
    if (user && !dm) {
      await User.deleteOne({ _id: user._id }).catch(() => {});
    }
    if (err && err.code === 11000) {
      throw ApiError.conflict('An account with this email address already exists');
    }
    throw err;
  }

  // Send credentials email only for generated passwords. When the admin sets
  // the password, the partner gets it from the admin and no email is needed.
  let emailResult = { success: false, skipped: true, error: null };
  if (!manualPassword) {
    const companySettings = await getCompanyBrandingSettings();
    const loginUrl = config.urls.delivery || config.urls.client;
    emailResult = await emailService.sendDeliveryManCredentialsEmail({
      name,
      email: normalizedEmail,
      password: temporaryPassword,
      loginUrl,
      companySettings,
      isResend: false,
      isReset: false
    });
  }

  const attemptTime = new Date();
  dm.invitationStatus = manualPassword
    ? 'manual'
    : (emailResult.success ? 'sent' : 'failed');
  dm.invitationLastAttemptAt = attemptTime;
  dm.invitationAttempts = manualPassword ? 0 : 1;
  if (manualPassword) {
    dm.invitationSentAt = null;
    dm.invitationError = null;
  } else if (emailResult.success) {
    dm.invitationSentAt = attemptTime;
    dm.invitationError = null;
  } else {
    dm.invitationError = emailResult.error || 'Email delivery failed';
  }
  await dm.save();

  const populatedDm = await DeliveryMan.findById(dm._id)
    .populate('user', 'name email username role isActive isBlocked mustChangePassword lastLogin profileImage createdAt')
    .lean();

  // Security: NEVER return plaintext password in API response
  return {
    deliveryMan: {
      ...populatedDm,
      activeAssignments: 0,
      totalAssignments: 0,
      completedDeliveries: 0,
      failedDeliveries: 0
    },
    invitation: {
      sent: emailResult.success,
      manual: Boolean(manualPassword),
      status: dm.invitationStatus,
      sentAt: dm.invitationSentAt,
      error: emailResult.success || manualPassword ? null : dm.invitationError
    }
  };
};

const sendFreshTempPasswordToPartner = async (deliveryManId, { isResend = false, isReset = false } = {}) => {
  const dm = await DeliveryMan.findById(deliveryManId);
  if (!dm) throw ApiError.notFound('Delivery partner not found');

  const user = await User.findById(dm.user).select('+password');
  if (!user) throw ApiError.notFound('Linked user account not found');
  if (user.role !== 'delivery_man') {
    throw ApiError.badRequest('Linked user is not a delivery partner account');
  }

  const temporaryPassword = generateSecureTemporaryPassword(
    [user.name, user.email, user.phone],
    8
  );

  user.password = temporaryPassword;
  user.mustChangePassword = true;
  await user.save();
  await revokePartnerSessions(user._id, isReset ? 'admin_password_reset' : 'invitation_resent');

  const companySettings = await getCompanyBrandingSettings();
  const loginUrl = config.urls.delivery || config.urls.client;
  const emailResult = await emailService.sendDeliveryManCredentialsEmail({
    name: dm.name || user.name,
    email: user.email,
    password: temporaryPassword,
    loginUrl,
    companySettings,
    isResend,
    isReset
  });

  const attemptTime = new Date();
  dm.invitationStatus = emailResult.success ? 'sent' : 'failed';
  dm.invitationLastAttemptAt = attemptTime;
  dm.invitationAttempts = (dm.invitationAttempts || 0) + 1;
  if (emailResult.success) {
    dm.invitationSentAt = attemptTime;
    dm.invitationError = null;
  } else {
    dm.invitationError = emailResult.error || 'Email delivery failed';
  }
  await dm.save();

  const populatedDm = await DeliveryMan.findById(dm._id)
    .populate('user', 'name email username role isActive isBlocked mustChangePassword lastLogin profileImage createdAt')
    .lean();

  // Security: NEVER return plaintext password in API response
  return {
    deliveryMan: populatedDm,
    email: user.email,
    invitation: {
      sent: emailResult.success,
      status: dm.invitationStatus,
      sentAt: dm.invitationSentAt,
      error: emailResult.success ? null : dm.invitationError
    }
  };
};

const resetDeliveryPartnerPassword = async (deliveryManId) => {
  return sendFreshTempPasswordToPartner(deliveryManId, { isReset: true });
};

const resendDeliveryPartnerInvitation = async (deliveryManId) => {
  return sendFreshTempPasswordToPartner(deliveryManId, { isResend: true });
};

const setDeliveryPartnerActive = async (deliveryManId, isActive) => {
  const dm = await DeliveryMan.findById(deliveryManId);
  if (!dm) throw ApiError.notFound('Delivery partner not found');
  const activeFlag = Boolean(isActive);
  dm.isActive = activeFlag;
  if (!activeFlag) dm.isAvailable = false;
  await dm.save();
  await User.findByIdAndUpdate(dm.user, { isActive: activeFlag });
  if (!activeFlag) {
    await revokePartnerSessions(dm.user, 'account_deactivated');
  }
  return DeliveryMan.findById(dm._id)
    .populate('user', 'name email username role isActive isBlocked mustChangePassword lastLogin profileImage createdAt')
    .lean();
};

module.exports = {
  adminListDeliveryMen,
  listActivePartners,
  adminListAssignments,
  adminGetOverview,
  adminPartnerPerformance,
  createDeliveryPartner,
  resetDeliveryPartnerPassword,
  resendDeliveryPartnerInvitation,
  setDeliveryPartnerActive,
  generateSecureTemporaryPassword,
  getDeliveryManByUser,
  listAssigned,
  listHistory,
  assignDelivery,
  acceptDelivery,
  pickupDelivery,
  updateStatus,
  verifyOtp,
  failDelivery,
  ensureCodQr,
  reconcileCodPayment,
  markCodPaymentSuccess,
  markCodQrExpired,
  getProfile,
  updateProfile,
  updateAvailability
};
