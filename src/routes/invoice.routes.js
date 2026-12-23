/**
 * @file Invoice Routes
 */
const router = require('express').Router();
const invoiceController = require('../controllers/invoice.controller');
const { verifyJWT, requireRole, attachSeller } = require('../middleware/auth.middleware');

router.use(verifyJWT);

// Seller invoice listing
router.get('/seller', requireRole('seller'), attachSeller, invoiceController.getSellerInvoices);

// Customer / Seller / Admin order invoices lookup (specific path before :invoiceId)
router.get('/order/:orderId', invoiceController.getOrderInvoices);

// Download & Resend Email
router.get('/:invoiceId/download', invoiceController.downloadInvoice);
router.post(
  '/:invoiceId/resend-email',
  requireRole('seller', 'admin', 'super_admin', 'finance', 'operations'),
  invoiceController.emailInvoice
);
router.post(
  '/:invoiceId/email',
  requireRole('seller', 'admin', 'super_admin', 'finance', 'operations'),
  invoiceController.emailInvoice
);

// Authorized invoice details
router.get('/:invoiceId', invoiceController.getInvoiceById);

module.exports = router;
