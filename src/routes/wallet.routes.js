const router = require('express').Router();
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');
const walletController = require('../controllers/wallet.controller');

router.get('/', verifyJWT, requireRole('customer'), walletController.getWallet);
router.get('/balance', verifyJWT, walletController.getBalance);
router.get('/transactions', verifyJWT, walletController.getTransactions);
router.post('/recharge/order', verifyJWT, walletController.createRechargeOrder);
router.post('/recharge/verify', verifyJWT, walletController.verifyRecharge);
router.get('/recharge/status/:orderId', verifyJWT, walletController.getRechargeStatus);
router.get('/checkout', walletController.walletCheckoutPage);

module.exports = router;
