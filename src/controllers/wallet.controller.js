const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const walletService = require('../services/wallet.service');

const getWallet = catchAsync(async (req, res) => {
  const balance = await walletService.getBalance(req.user._id);
  ApiResponse.success(res, 'Wallet fetched', balance);
});

const getBalance = catchAsync(async (req, res) => {
  const balance = await walletService.getBalance(req.user._id);
  ApiResponse.success(res, 'Balance fetched', balance);
});

const getTransactions = catchAsync(async (req, res) => {
  const result = await walletService.listTransactions(req.user._id, req.query);
  ApiResponse.success(res, 'Transactions fetched', result);
});

const createRechargeOrder = catchAsync(async (req, res) => {
  const { amountPaise, idempotencyKey } = req.body;
  const result = await walletService.createRechargeOrder(req.user._id, Number(amountPaise), idempotencyKey);
  ApiResponse.success(res, 'Recharge order created', result);
});

const verifyRecharge = catchAsync(async (req, res) => {
  const result = await walletService.verifyRecharge(req.user._id, req.body, req.body.idempotencyKey);
  ApiResponse.success(res, 'Recharge verified', result);
});

const getRechargeStatus = catchAsync(async (req, res) => {
  const { WalletRecharge } = require('../models');
  const { razorpay } = require('../config/razorpay');
  let recharge = await WalletRecharge.findOne({ razorpayOrderId: req.params.orderId }).lean();
  if (!recharge) {
    return ApiResponse.success(res, 'Recharge not found', { verified: false, status: 'not_found' });
  }
  if (recharge.user && String(recharge.user) !== String(req.user._id)) {
    return res.status(403).json({ success: false, message: 'Forbidden' });
  }

  if (recharge.status !== 'verified' && req.query.reconcile === 'true') {
    try {
      const payments = await razorpay.orders.fetchPayments(req.params.orderId);
      const items = payments?.items || [];
      const paid = items.find((p) => p.status === 'captured' || p.status === 'authorized');
      if (paid) {
        await walletService.processWalletRechargeFromWebhook(req.params.orderId, paid.id, paid);
        recharge = await WalletRecharge.findOne({ razorpayOrderId: req.params.orderId }).lean();
      }
    } catch (_) {
      // Non-fatal reconcile skip
    }
  }

  ApiResponse.success(res, 'Recharge status', {
    verified: recharge.status === 'verified',
    status: recharge.status,
    paymentId: recharge.razorpayPaymentId || null
  });
});

const walletCheckoutPage = catchAsync(async (req, res) => {
  const { orderId, keyId, amount, token } = req.query;
  const safe = (v) => String(v || '').replace(/[<>&"']/g, '');
  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Wallet Recharge</title></head>
<body style="font-family:sans-serif;text-align:center;padding:40px;">
<h2>Wallet Recharge</h2>
<p>Amount: ₹${(Number(amount || 0) / 100).toFixed(2)}</p>
<p id="status">Opening Razorpay checkout...</p>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script>
(function(){
  var options = {
    key: "${safe(keyId)}",
    amount: ${Number(amount) || 0},
    currency: "INR",
    name: "Wallet Recharge",
    description: "Add money to wallet",
    order_id: "${safe(orderId)}",
    handler: function(response){
      document.getElementById('status').innerText = 'Verifying payment...';
      fetch('/api/v1/wallet/recharge/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ${safe(token)}' },
        body: JSON.stringify({ razorpayOrderId: response.razorpay_order_id, razorpayPaymentId: response.razorpay_payment_id, razorpaySignature: response.razorpay_signature })
      }).then(function(r){ return r.json(); }).then(function(d){
        document.getElementById('status').innerText = d.success ? 'Payment successful! Your wallet has been credited. You can close this tab.' : ('Verification failed: ' + (d.message || ''));
      }).catch(function(e){ document.getElementById('status').innerText = 'Verification error: ' + e; });
    },
    modal: { ondismiss: function(){ document.getElementById('status').innerText = 'Payment cancelled. You can close this tab.'; } }
  };
  var rzp = new Razorpay(options);
  rzp.open();
})();
</script>
</body></html>`;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self' https://*.razorpay.com; script-src 'self' 'unsafe-inline' https://checkout.razorpay.com https://*.razorpay.com; style-src 'self' 'unsafe-inline'; frame-src https://*.razorpay.com; connect-src 'self' https://*.razorpay.com; img-src * data:"
  );
  res.status(200).send(html);
});

module.exports = { getWallet, getBalance, getTransactions, createRechargeOrder, verifyRecharge, getRechargeStatus, walletCheckoutPage };
