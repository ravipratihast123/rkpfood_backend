/**
 * @file Support, Return, Refund Services
 */
const { SupportTicket, Return, Refund, Order, User } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');

// ── Support Tickets ──
const createTicket = async (userId, data) => {
  const ticket = await SupportTicket.create({
    user: userId,
    subject: data.subject,
    description: data.description || data.message || data.subject || 'Support request',
    category: data.category || 'general',
    priority: data.priority || 'medium',
    relatedOrder: data.orderId || null
  });
  try {
    const notificationService = require('./notification.service');
    const isUrgent = ['high', 'urgent'].includes(ticket.priority);
    notificationService.sendToRole(['admin', 'super_admin', 'support'], {
      title: isUrgent ? 'Support escalation' : 'New support request',
      body: `${ticket.ticketId}: ${ticket.subject}`,
      type: isUrgent ? 'support_update' : 'support_update',
      clickAction: 'support',
      data: { event: 'support_ticket_created', entity: 'SupportTicket', entityId: ticket._id, action: 'support_ticket_created' },
      dedupeKey: `support_created:${ticket._id}`
    }).catch(() => {});
  } catch (_) {}
  return ticket;
};

const getTicketById = async (ticketId, userId = null) => {
  const filter = { _id: ticketId };
  if (userId) filter.user = userId;
  const ticket = await SupportTicket.findOne(filter).populate('user', 'name email').populate('relatedOrder', 'orderId');
  if (!ticket) throw ApiError.notFound('Ticket not found');
  return ticket;
};

const getUserTickets = async (userId, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const [tickets, total] = await Promise.all([
    SupportTicket.find({ user: userId }).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    SupportTicket.countDocuments({ user: userId })
  ]);
  return { data: tickets, tickets, pagination: calculatePagination(page, limit, total) };
};

const getAllTickets = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.status) filter.status = filters.status;
  if (filters.priority) filter.priority = filters.priority;
  const [tickets, total] = await Promise.all([
    SupportTicket.find(filter).populate('user', 'name email').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    SupportTicket.countDocuments(filter)
  ]);
  return { data: tickets, tickets, pagination: calculatePagination(page, limit, total) };
};

const updateTicketStatus = async (ticketId, status, note) => {
  const ticket = await SupportTicket.findByIdAndUpdate(ticketId, { status, ...(note && { resolution: note }) }, { new: true });
  if (!ticket) throw ApiError.notFound('Ticket not found');
  return ticket;
};

const replyToTicket = async (ticketId, userId, message, role = 'customer') => {
  const ticket = await SupportTicket.findById(ticketId);
  if (!ticket) throw ApiError.notFound('Ticket not found');
  await ticket.addMessage(userId, role || 'customer', message);
  try {
    const notificationService = require('./notification.service');
    const adminSide = ['admin', 'super_admin', 'support', 'operations'].includes(role);
    if (adminSide) {
      if (ticket.user) {
        notificationService.sendToUser(String(ticket.user), {
          title: 'Support replied',
          body: `New reply on your ticket ${ticket.ticketId}.`,
          type: 'new_message',
          clickAction: 'support',
          data: { event: 'support_reply', entity: 'SupportTicket', entityId: ticket._id, action: 'support_reply', conversationId: String(ticket._id), senderId: String(userId) },
          dedupeKey: `support_reply:${ticket._id}:${ticket.messages.length}`
        }).catch(() => {});
      }
    } else {
      notificationService.sendToRole(['admin', 'super_admin', 'support'], {
        title: 'New customer message',
        body: `New message on ticket ${ticket.ticketId}: ${String(message || '').slice(0, 120)}`,
        type: 'new_message',
        clickAction: 'support',
        data: { event: 'support_message', entity: 'SupportTicket', entityId: ticket._id, action: 'support_message', senderId: String(userId) },
        dedupeKey: `support_msg:${ticket._id}:${ticket.messages.length}`
      }).catch(() => {});
    }
  } catch (_) {}
  return ticket;
};

// ── Returns ──
const createReturn = async (userId, data) => {
  const order = await Order.findOne({ _id: data.orderId, user: userId, status: 'delivered' });
  if (!order) throw ApiError.badRequest('Only delivered orders can be returned');

  const returnRequest = await Return.create({
    order: data.orderId,
    user: userId,
    items: data.items || [],
    reason: data.reason,
    description: data.description || '',
    images: data.images || [],
    status: 'requested'
  });
  try {
    require('./notification.service').sendToRole(['admin', 'super_admin', 'operations', 'finance'], {
      title: 'New return request',
      body: `Return requested for order ${order.orderId}. Reason: ${String(data.reason || '').slice(0, 100)}`,
      type: 'return_update',
      clickAction: 'return_request',
      data: { orderId: String(order._id), event: 'return_requested', entity: 'Return', entityId: returnRequest._id, action: 'return_requested' },
      dedupeKey: `return_requested:${returnRequest._id}`
    }).catch(() => {});
  } catch (_) {}
  return returnRequest;
};

const getUserReturns = async (userId, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const [returns, total] = await Promise.all([
    Return.find({ user: userId }).populate('order', 'orderId total').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Return.countDocuments({ user: userId })
  ]);
  return { data: returns, returns, pagination: calculatePagination(page, limit, total) };
};

const getAllReturns = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.status) filter.status = filters.status;
  const [returns, total] = await Promise.all([
    Return.find(filter).populate('user', 'name email').populate('order', 'orderId').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Return.countDocuments(filter)
  ]);
  return { data: returns, returns, pagination: calculatePagination(page, limit, total) };
};

const updateReturnStatus = async (returnId, status, note) => {
  const ret = await Return.findByIdAndUpdate(returnId, { status, ...(note && { adminNote: note }) }, { new: true });
  if (!ret) throw ApiError.notFound('Return not found');
  if (status === 'approved' || status === 'refunded') {
    await Order.findByIdAndUpdate(ret.order, {
      status: status === 'refunded' ? 'returned' : 'return_requested'
    });
    const orderDoc = await Order.findById(ret.order);
    if (orderDoc) {
      const scratchCashbackService = require('./scratchCashback.service');
      await scratchCashbackService
        .onOrderCancelledOrReturned(orderDoc, `Return ${status}${note ? `: ${note}` : ''}`)
        .catch(() => {});
    }
  }
  try {
    const notificationService = require('./notification.service');
    const orderDoc = await Order.findById(ret.order).select('_id orderId user').lean();
    if (orderDoc?.user && ['approved', 'refunded'].includes(status)) {
      notificationService.sendOrderNotification(String(orderDoc.user), status === 'refunded' ? 'refund_processed' : 'return_approved', {
        orderId: String(orderDoc._id),
        displayOrderId: orderDoc.orderId,
        body: status === 'refunded'
          ? `Refund for order ${orderDoc.orderId} was processed.`
          : `Your return for order ${orderDoc.orderId} was approved.`
      }).catch(() => {});
    }
    if (orderDoc?._id) {
      const { SubOrder, Seller } = require('../models');
      const sellerIds = await SubOrder.distinct('seller', { parentOrder: orderDoc._id });
      const sellers = await Seller.find({ _id: { $in: sellerIds } }).select('userId').lean();
      for (const s of sellers) {
        if (!s.userId) continue;
        notificationService.sendToUser(String(s.userId), {
          title: 'Refund update',
          body: `Return for order ${orderDoc.orderId} is now ${status}.`,
          type: 'refund_update',
          clickAction: 'order_detail',
          data: { orderId: String(orderDoc._id), event: 'return_status', entity: 'Return', entityId: ret._id, action: 'return_status' },
          dedupeKey: `return_status:${ret._id}:${status}:${s.userId}`
        }).catch(() => {});
      }
    }
  } catch (_) {}
  return ret;
};

// ── Refunds ──
const getUserRefunds = async (userId, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const [refunds, total] = await Promise.all([
    Refund.find({ user: userId }).populate('order', 'orderId').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Refund.countDocuments({ user: userId })
  ]);
  return { data: refunds, refunds, pagination: calculatePagination(page, limit, total) };
};

const getAllRefunds = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.status) filter.status = filters.status;
  const [refunds, total] = await Promise.all([
    Refund.find(filter).populate('user', 'name email').populate('order', 'orderId').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Refund.countDocuments(filter)
  ]);
  return { data: refunds, refunds, pagination: calculatePagination(page, limit, total) };
};

module.exports = {
  createTicket, getTicketById, getUserTickets, getAllTickets, updateTicketStatus, replyToTicket,
  createReturn, getUserReturns, getAllReturns, updateReturnStatus,
  getUserRefunds, getAllRefunds
};
