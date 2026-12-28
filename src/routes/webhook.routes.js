/**
 * @file Webhook Routes
 */
const router = require('express').Router();
const webhookController = require('../controllers/webhook.controller');

// Razorpay webhook — NO JWT, uses signature verification
router.post('/razorpay', webhookController.razorpayWebhook);

// Resend email delivery webhook — NO JWT, uses Svix signature verification
router.post('/resend', webhookController.resendWebhook);

module.exports = router;
