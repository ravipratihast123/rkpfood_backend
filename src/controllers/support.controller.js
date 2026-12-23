/**
 * @file Support Controller (Tickets, Returns, Refunds)
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const supportService = require('../services/support.service');

// Tickets
const createTicket = catchAsync(async (req, res) => {
  const ticket = await supportService.createTicket(req.user._id, req.body);
  ApiResponse.success(res, 'Support ticket created', ticket, 201);
});

const getTicketById = catchAsync(async (req, res) => {
  const isAdmin = ['admin', 'super_admin', 'support'].includes(req.user.role);
  const ticket = await supportService.getTicketById(req.params.id, isAdmin ? null : req.user._id);
  ApiResponse.success(res, 'Ticket fetched', ticket);
});

const getUserTickets = catchAsync(async (req, res) => {
  const result = await supportService.getUserTickets(req.user._id, req.query);
  ApiResponse.success(res, 'Tickets fetched', result.data, 200, result.pagination);
});

const getAllTickets = catchAsync(async (req, res) => {
  const { status, priority, search } = req.query;
  const filters = {};
  if (status) filters.status = status;
  if (priority) filters.priority = priority;
  if (search) filters.search = search;
  const result = await supportService.getAllTickets(filters, req.query);
  ApiResponse.success(res, 'All tickets fetched', result.data, 200, result.pagination);
});

const updateTicketStatus = catchAsync(async (req, res) => {
  const ticket = await supportService.updateTicketStatus(req.params.id, req.body.status, req.body.note);
  ApiResponse.success(res, 'Ticket status updated', ticket);
});

const replyToTicket = catchAsync(async (req, res) => {
  const ticket = await supportService.replyToTicket(req.params.id, req.user._id, req.body.message, req.user.role);
  ApiResponse.success(res, 'Reply added', ticket);
});

// Returns
const createReturn = catchAsync(async (req, res) => {
  const returnReq = await supportService.createReturn(req.user._id, req.body);
  ApiResponse.success(res, 'Return request created', returnReq, 201);
});

const getUserReturns = catchAsync(async (req, res) => {
  const result = await supportService.getUserReturns(req.user._id, req.query);
  ApiResponse.success(res, 'Returns fetched', result.data, 200, result.pagination);
});

const getAllReturns = catchAsync(async (req, res) => {
  const { status, search } = req.query;
  const filters = {};
  if (status) filters.status = status;
  if (search) filters.search = search;
  const result = await supportService.getAllReturns(filters, req.query);
  ApiResponse.success(res, 'All returns fetched', result.data, 200, result.pagination);
});

const updateReturnStatus = catchAsync(async (req, res) => {
  const returnReq = await supportService.updateReturnStatus(req.params.id, req.body.status, req.body.note);
  ApiResponse.success(res, 'Return status updated', returnReq);
});

// Refunds
const getUserRefunds = catchAsync(async (req, res) => {
  const result = await supportService.getUserRefunds(req.user._id, req.query);
  ApiResponse.success(res, 'Refunds fetched', result.data, 200, result.pagination);
});

const getAllRefunds = catchAsync(async (req, res) => {
  const { status, search } = req.query;
  const filters = {};
  if (status) filters.status = status;
  if (search) filters.search = search;
  const result = await supportService.getAllRefunds(filters, req.query);
  ApiResponse.success(res, 'All refunds fetched', result.data, 200, result.pagination);
});

module.exports = {
  createTicket, getTicketById, getUserTickets, getAllTickets, updateTicketStatus, replyToTicket,
  createReturn, getUserReturns, getAllReturns, updateReturnStatus,
  getUserRefunds, getAllRefunds
};
