/**
 * @file Invoice Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const invoiceService = require('../services/invoice.service');
const { Seller } = require('../models');

const buildRequester = async (req) => {
  let sellerId = req.seller?._id || null;
  if (!sellerId && req.user?.role === 'seller') {
    const sellerDoc = await Seller.findOne({ userId: req.user._id }).select('_id').lean();
    sellerId = sellerDoc?._id || null;
  }
  return {
    userId: req.user?._id,
    role: req.user?.role,
    sellerId
  };
};

const getSellerInvoices = catchAsync(async (req, res) => {
  const result = await invoiceService.getSellerInvoices(req.seller._id, req.query);
  ApiResponse.success(res, 'Invoices fetched', result.data || result.invoices, 200, result.pagination);
});

const getOrderInvoices = catchAsync(async (req, res) => {
  const requester = await buildRequester(req);
  const invoices = await invoiceService.getOrderInvoices(req.params.orderId, requester);
  ApiResponse.success(res, 'Order invoices fetched', invoices);
});

const getInvoiceById = catchAsync(async (req, res) => {
  const requester = await buildRequester(req);
  const idParam = req.params.invoiceId || req.params.id;
  const invoice = await invoiceService.getAuthorizedInvoice(idParam, requester);
  ApiResponse.success(res, 'Invoice fetched', invoice);
});

const downloadInvoice = catchAsync(async (req, res) => {
  const requester = await buildRequester(req);
  const idParam = req.params.invoiceId || req.params.id;
  const channel = req.query.channel || (req.query.inline === 'true' || req.query.inline === '1' ? 'preview' : 'download');
  const { buffer, filename } = await invoiceService.downloadAuthorizedInvoicePdf(idParam, requester, channel);

  const inline = req.query.inline === 'true' || req.query.inline === '1';
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
    'Content-Length': buffer.length,
    'Cache-Control': 'private, no-store'
  });
  res.send(buffer);
});

const emailInvoice = catchAsync(async (req, res) => {
  const requester = await buildRequester(req);
  const idParam = req.params.invoiceId || req.params.id;
  const result = await invoiceService.resendOrderInvoiceEmail(idParam, requester);
  ApiResponse.success(res, `Invoice emailed to ${result.sentTo}`, result);
});

module.exports = {
  getSellerInvoices,
  getOrderInvoices,
  getInvoiceById,
  downloadInvoice,
  emailInvoice
};
