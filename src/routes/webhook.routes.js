/**
 * @file Webhook Routes
 */
const router = require('express').Router();
const webhookController = require('../controllers/webhook.controller');

// Razorpay webhook — NO JWT, uses signature verification
router.post('/razorpay', webhookController.razorpayWebhook);

module.exports = router;
