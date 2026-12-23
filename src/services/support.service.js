/**
 * @file Support, Return, Refund Services
 */
const { SupportTicket, Return, Refund, Order, User } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');

// ── Support Tickets ──
const createTicket = async (userId, data) => {
  return SupportTicket.create({
    user: userId,
    subject: data.subject,
    description: data.description || data.message || data.subject || 'Support request',
    category: data.category || 'general',
    priority: data.priority || 'medium',
    relatedOrder: data.orderId || null
  });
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
  return ticket;
};

// ── Returns ──
const createReturn = async (userId, data) => {
  const order = await Order.findOne({ _id: data.orderId, user: userId, status: 'delivered' });
  if (!order) throw ApiError.badRequest('Only delivered orders can be returned');

  return Return.create({
    order: data.orderId,
    user: userId,
    items: data.items || [],
    reason: data.reason,
    description: data.description || '',
    images: data.images || [],
    status: 'requested'
  });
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
