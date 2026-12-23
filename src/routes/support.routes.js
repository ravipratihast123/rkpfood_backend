/**
 * @file Support Routes (Tickets, Returns, Refunds)
 */
const router = require('express').Router();
const supportController = require('../controllers/support.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');

router.use(verifyJWT);

// Tickets — admin (before parameterized :id)
router.get('/tickets/admin/all', requireRole('admin', 'super_admin', 'support'), supportController.getAllTickets);

// Tickets — customer
router.post('/tickets', supportController.createTicket);
router.get('/tickets', supportController.getUserTickets);
router.get('/tickets/:id', supportController.getTicketById);
router.post('/tickets/:id/reply', supportController.replyToTicket);
router.put('/tickets/:id/status', requireRole('admin', 'super_admin', 'support'), supportController.updateTicketStatus);

// Returns — customer
router.post('/returns', supportController.createReturn);
router.get('/returns', supportController.getUserReturns);

// Returns — admin
router.get('/returns/admin/all', requireRole('admin', 'super_admin', 'operations'), supportController.getAllReturns);
router.put('/returns/:id/status', requireRole('admin', 'super_admin', 'operations'), supportController.updateReturnStatus);

// Refunds — customer
router.get('/refunds', supportController.getUserRefunds);

// Refunds — admin
router.get('/refunds/admin/all', requireRole('admin', 'super_admin', 'finance'), supportController.getAllRefunds);

module.exports = router;
