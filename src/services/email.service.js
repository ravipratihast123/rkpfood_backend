/**
 * @file Email Service
 */
const { transporter } = require('../config/email');
const config = require('../config');
const logger = require('../utils/logger');
const { formatCurrency } = require('../utils/helpers');

const sendEmail = async (to, subject, html, attachments = []) => {
  try {
    const info = await transporter.sendMail({
      from: config.email.from,
      to,
      subject,
      html,
      ...(attachments && attachments.length ? { attachments } : {})
    });
    logger.info(`Email sent to ${to}: ${info.messageId}`);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    logger.error(`Email failed to ${to}:`, error);
    return { success: false, error: error.message };
  }
};

const buildTemplate = (title, content) => `
<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{margin:0;padding:0;font-family:Arial,sans-serif;background:#f4f4f4}
.container{max-width:600px;margin:0 auto;background:#fff}
.header{background:#1a237e;color:#fff;padding:24px;text-align:center}
.header h1{margin:0;font-size:22px}
.body{padding:24px}
.footer{background:#f4f4f4;padding:16px;text-align:center;font-size:12px;color:#888}
.btn{display:inline-block;padding:12px 24px;background:#1a237e;color:#fff;text-decoration:none;border-radius:6px;margin:16px 0}
.info-row{padding:8px 0;border-bottom:1px solid #eee}
.info-label{font-weight:bold;color:#555}
</style></head>
<body><div class="container">
<div class="header"><h1>${config.platform.name}</h1></div>
<div class="body"><h2>${title}</h2>${content}</div>
<div class="footer"><p>&copy; ${new Date().getFullYear()} ${config.platform.name}. All rights reserved.</p></div>
</div></body></html>`;

const sendWelcomeEmail = async (user) => {
  const html = buildTemplate('Welcome!', `
    <p>Hi ${user.name},</p>
    <p>Welcome to ${config.platform.name}! Your account has been created successfully.</p>
    <p>Start exploring our marketplace to find amazing products.</p>
    <a href="${config.urls.client}" class="btn">Start Shopping</a>
  `);
  return sendEmail(user.email, `Welcome to ${config.platform.name}`, html);
};

const sendOrderConfirmationEmail = async (user, order) => {
  const itemsHtml = order.items.map((item) => `
    <div class="info-row"><span>${item.name} x${item.quantity}</span> <span>${formatCurrency(item.total)}</span></div>
  `).join('');
  const html = buildTemplate('Order Confirmed', `
    <p>Hi ${user.name},</p>
    <p>Your order <strong>${order.orderId}</strong> has been placed successfully!</p>
    ${itemsHtml}
    <div class="info-row"><span class="info-label">Subtotal</span> <span>${formatCurrency(order.subtotal)}</span></div>
    <div class="info-row"><span class="info-label">Shipping</span> <span>${formatCurrency(order.shippingCost)}</span></div>
    <div class="info-row"><span class="info-label">Tax</span> <span>${formatCurrency(order.tax)}</span></div>
    <div class="info-row"><span class="info-label">Total</span> <span><strong>${formatCurrency(order.total)}</strong></span></div>
    <p>Payment Method: ${order.paymentMethod.toUpperCase()}</p>
  `);
  return sendEmail(user.email, `Order Confirmation - ${order.orderId}`, html);
};

const sendSellerApprovalEmail = async (user, seller, status) => {
  const statusMsg = status === 'approved'
    ? 'Congratulations! Your seller account has been approved. You can now start selling on our platform.'
    : status === 'rejected'
      ? `Your seller application has been reviewed and unfortunately was not approved. Reason: ${seller.approvalNote || 'N/A'}`
      : 'Your seller account status has been updated.';
  const html = buildTemplate('Seller Account Update', `
    <p>Hi ${user.name},</p>
    <p>${statusMsg}</p>
    ${status === 'approved' ? `<a href="${config.urls.seller}" class="btn">Go to Seller Dashboard</a>` : ''}
  `);
  return sendEmail(user.email, 'Seller Account Update', html);
};

const sendSubscriptionPurchaseEmail = async (user, subscription, plan) => {
  const html = buildTemplate('Subscription Activated', `
    <p>Hi ${user.name},</p>
    <p>Your <strong>${plan.name}</strong> subscription has been activated successfully!</p>
    <div class="info-row"><span class="info-label">Plan</span> <span>${plan.name}</span></div>
    <div class="info-row"><span class="info-label">Amount</span> <span>${formatCurrency(subscription.amount)}</span></div>
    <div class="info-row"><span class="info-label">Billing Cycle</span> <span>${subscription.billingCycle}</span></div>
    <div class="info-row"><span class="info-label">Start Date</span> <span>${new Date(subscription.startDate).toLocaleDateString()}</span></div>
    ${subscription.endDate ? `<div class="info-row"><span class="info-label">End Date</span> <span>${new Date(subscription.endDate).toLocaleDateString()}</span></div>` : ''}
    <a href="${config.urls.seller}/subscription" class="btn">View Subscription</a>
  `);
  return sendEmail(user.email, `${plan.name} Subscription Activated`, html);
};

const sendSubscriptionExpiryEmail = async (user, subscription) => {
  const html = buildTemplate('Subscription Expiring Soon', `
    <p>Hi ${user.name},</p>
    <p>Your <strong>${subscription.planName}</strong> subscription is expiring on <strong>${new Date(subscription.endDate).toLocaleDateString()}</strong>.</p>
    <p>Renew now to avoid losing access to your features.</p>
    <a href="${config.urls.seller}/subscription" class="btn">Renew Subscription</a>
  `);
  return sendEmail(user.email, 'Subscription Expiring Soon', html);
};

const sendRefundEmail = async (user, refund) => {
  const html = buildTemplate('Refund Processed', `
    <p>Hi ${user.name},</p>
    <p>Your refund of <strong>${formatCurrency(refund.amount)}</strong> has been processed successfully.</p>
    <p>Reason: ${refund.reason}</p>
    <p>The amount will be credited to your original payment method within 5-7 business days.</p>
  `);
  return sendEmail(user.email, 'Refund Processed', html);
};

const sendPasswordResetEmail = async (user, resetUrl, resetToken) => {
  const html = buildTemplate('Password Reset Request', `
    <p>Hi ${user.name},</p>
    <p>You requested a password reset for your ${config.platform.name} account.</p>
    <p>Please click the button below to reset your password. This link is valid for 30 minutes.</p>
    <a href="${resetUrl}" class="btn">Reset Password</a>
    <p>If you are using the mobile app, your reset code is:</p>
    <h3 style="letter-spacing: 2px; background: #eee; padding: 10px; display: inline-block;">${resetToken}</h3>
    <p>If you did not request this, please ignore this email and your password will remain unchanged.</p>
  `);
  return sendEmail(user.email, `Password Reset Request - ${config.platform.name}`, html);
};

const sendInvoiceEmail = async (recipient, invoice, pdfBuffer) => {
  const total = formatCurrency(invoice.total, invoice.currency || 'INR');
  const html = buildTemplate('Subscription invoice', `
    <p>Hi ${recipient.name || 'there'},</p>
    <p>Please find attached invoice <strong>${invoice.invoiceNumber}</strong> for your subscription purchase.</p>
    <div class="info-row"><span class="info-label">Invoice</span> <span>${invoice.invoiceNumber}</span></div>
    <div class="info-row"><span class="info-label">Plan</span> <span>${invoice.planName || '—'}</span></div>
    <div class="info-row"><span class="info-label">Billing cycle</span> <span>${invoice.billingCycle || '—'}</span></div>
    <div class="info-row"><span class="info-label">Amount paid</span> <span><strong>${total}</strong></span></div>
    <p>The invoice PDF is attached to this email for your records.</p>
    <p>Thank you for selling with ${config.platform.name}.</p>
  `);

  return sendEmail(
    recipient.email,
    `Invoice ${invoice.invoiceNumber} - ${config.platform.name}`,
    html,
    [{
      filename: `invoice-${invoice.invoiceNumber}.pdf`,
      content: pdfBuffer,
      contentType: 'application/pdf'
    }]
  );
};

const sendAdminOtpEmail = async (email, otp) => {
  const html = buildTemplate('Admin Registration OTP', `
    <p>Hello,</p>
    <p>Your one-time password (OTP) for admin registration is:</p>
    <h2 style="letter-spacing: 4px; background: #eee; padding: 12px; display: inline-block;">${otp}</h2>
    <p>This OTP is valid for <strong>5 minutes</strong>. Do not share it with anyone.</p>
    <p>If you did not request this, please ignore this email.</p>
  `);
  return sendEmail(email, 'Your Admin Registration OTP', html);
};

const sendAdminCredentialsEmail = async (email, username, password, adminUrl) => {
  const html = buildTemplate('Admin Account Created', `
    <p>Hello Admin,</p>
    <p>Your Admin Panel account has been successfully created.</p>
    <h3>Admin Login Details:</h3>
    <div class="info-row"><span class="info-label">Email</span> <span>${email}</span></div>
    <div class="info-row"><span class="info-label">Username</span> <span>${username}</span></div>
    <div class="info-row"><span class="info-label">Password</span> <span>${password}</span></div>
    <div class="info-row"><span class="info-label">Login URL</span> <span>${adminUrl}</span></div>
    <p>For security reasons, please change your password immediately after your first login.</p>
  `);
  return sendEmail(email, 'Your Admin Panel Account Has Been Created Successfully.', html);
};

const sendBackInStockEmail = async (user, product) => {
  const html = buildTemplate('Back in Stock!', `
    <p>Hi ${user.name || 'there'},</p>
    <p>Good news! <strong>${product.name}</strong> is back in stock.</p>
    <p>Order now before it sells out again.</p>
    <a href="${config.urls.client}" class="btn">Shop Now</a>
  `);
  return sendEmail(user.email, `${product.name} is back in stock`, html);
};

const sendOrderInvoiceEmail = async ({
  to,
  customerName,
  orderNumber,
  invoiceNumber,
  grandTotalPaise,
  currency = 'INR',
  pdfBuffer
}) => {
  const numericRupees = (Number(grandTotalPaise || 0) / 100).toFixed(2);
  const formattedTotal = formatCurrency(grandTotalPaise, currency);
  const safeName = customerName || 'Customer';
  const subject = `Your Order Invoice - ${invoiceNumber}`;

  const text = [
    `Dear ${safeName},`,
    '',
    'Thank you for shopping with us.',
    '',
    'Your order has been packed successfully.',
    '',
    'Your invoice is attached to this email.',
    '',
    `Order ID: ${orderNumber}`,
    `Invoice Number: ${invoiceNumber}`,
    `Invoice Amount: ₹${numericRupees}`,
    '',
    'You can also download your invoice from your account.',
    '',
    'Thank you for shopping with us!'
  ].join('\n');

  const html = buildTemplate('Your Order Invoice', `
    <p>Dear ${safeName},</p>
    <p>Thank you for shopping with us.</p>
    <p>Your order has been packed successfully.</p>
    <p>Your invoice is attached to this email.</p>
    <div class="info-row"><span class="info-label">Order ID:</span> <span>${orderNumber}</span></div>
    <div class="info-row"><span class="info-label">Invoice Number:</span> <span>${invoiceNumber}</span></div>
    <div class="info-row"><span class="info-label">Invoice Amount:</span> <span><strong>${formattedTotal}</strong></span></div>
    <p style="margin-top:16px;">You can also download your invoice from your account.</p>
    <p>Thank you for shopping with us!</p>
  `);

  try {
    const info = await transporter.sendMail({
      from: config.email.from,
      to,
      subject,
      text,
      html,
      attachments: [
        {
          filename: `invoice-${invoiceNumber}.pdf`,
          content: pdfBuffer,
          contentType: 'application/pdf'
        }
      ]
    });
    logger.info(`Order invoice email sent to ${to}: ${info.messageId}`);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    logger.error(`Order invoice email failed to ${to}:`, error);
    return { success: false, error: error.message };
  }
};

const escapeHtml = (value) => String(value == null ? '' : value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const sendKycApprovalEmail = async (user, seller, approvalDate) => {
  const sellerName = escapeHtml(user?.name || seller?.sellerLegalName || 'Seller');
  const businessName = escapeHtml(seller?.businessName || seller?.businessLegalName || 'Business');
  const sellerId = escapeHtml(seller?._id || seller?.id);
  const applicationId = escapeHtml(seller?._id || seller?.id);
  const dateStr = escapeHtml((approvalDate || new Date()).toLocaleString());
  const supportEmail = escapeHtml(config?.admin?.supportEmail || config?.email?.from || 'support@example.com');
  const sellerUrl = escapeHtml(config?.urls?.seller || '');
  const html = buildTemplate('KYC Approved', `
    <h2>Congratulations! Your Seller Account is Verified.</h2>
    <p>Hi ${sellerName},</p>
    <p>Your KYC documents and required verification checks have been successfully reviewed and approved by our Admin team. You can now access the selling features available to your account, subject to your subscription and account permissions.</p>
    <div class="info-row"><span class="info-label">Seller Name</span> <span>${sellerName}</span></div>
    <div class="info-row"><span class="info-label">Business Name</span> <span>${businessName}</span></div>
    <div class="info-row"><span class="info-label">Seller ID</span> <span>${sellerId}</span></div>
    <div class="info-row"><span class="info-label">KYC Application ID</span> <span>${applicationId}</span></div>
    <div class="info-row"><span class="info-label">KYC Status</span> <span>APPROVED</span></div>
    <div class="info-row"><span class="info-label">Approval Date</span> <span>${dateStr}</span></div>
    <p style="margin-top:16px;">Log in to your seller panel to start selling.</p>
    ${sellerUrl ? `<a href="${sellerUrl}" class="btn">Go to Seller Panel</a>` : ''}
    <p>Support: ${supportEmail}</p>
  `);
  return sendEmail(user.email, 'Congratulations! Your Seller KYC Has Been Approved', html);
};

const sendVideoKycOutcomeEmail = async (user, seller, session, outcome) => {
  const to = (user && user.email) || seller?.businessEmail || '';
  if (!to) {
    return { success: false, error: 'No recipient email configured' };
  }
  const sellerName = escapeHtml(user?.name || seller?.sellerLegalName || 'Seller');
  const businessName = escapeHtml(seller?.businessName || seller?.businessLegalName || 'Business');
  const sessionId = escapeHtml(session?._id || session?.id || '');
  const notes = escapeHtml(session?.notes || '');
  const dateStr = escapeHtml((session?.completedAt || new Date()).toLocaleString());
  const sellerUrl = escapeHtml(config?.urls?.seller || '');
  const supportEmail = escapeHtml(config?.admin?.supportEmail || config?.email?.from || 'support@example.com');

  let subject = 'Video KYC Update';
  let title = 'Video KYC Update';
  let message = '';
  let statusLabel = 'UPDATED';
  if (outcome === 'verified') {
    subject = 'Video KYC Completed Successfully';
    title = 'Video KYC Completed';
    statusLabel = 'VERIFIED';
    message = 'Your Video KYC verification is complete and has been successfully verified by our team.';
  } else if (outcome === 'failed') {
    subject = 'Video KYC Verification Failed';
    title = 'Video KYC Verification Failed';
    statusLabel = 'FAILED';
    message = 'Your Video KYC verification could not be completed. Please schedule a new Video KYC session or contact support.';
  } else if (outcome === 'reschedule_required') {
    subject = 'Video KYC Reschedule Required';
    title = 'Video KYC Reschedule Required';
    statusLabel = 'RESCHEDULE REQUIRED';
    message = 'Our verification team has requested a new Video KYC session for your account. Please schedule a new slot from your seller panel.';
  }

  const html = buildTemplate(title, `
    <p>Hi ${sellerName},</p>
    <p>${message}</p>
    <div class="info-row"><span class="info-label">Seller Name:</span> <span>${sellerName}</span></div>
    <div class="info-row"><span class="info-label">Business Name:</span> <span>${businessName}</span></div>
    <div class="info-row"><span class="info-label">Session ID:</span> <span>${sessionId}</span></div>
    <div class="info-row"><span class="info-label">Video KYC Status:</span> <span>${statusLabel}</span></div>
    <div class="info-row"><span class="info-label">Completed At:</span> <span>${dateStr}</span></div>
    ${notes ? `<div class="info-row"><span class="info-label">Verifier Notes:</span> <span>${notes}</span></div>` : ''}
    ${(outcome === 'verified' && sellerUrl) ? `<a href="${sellerUrl}" class="btn">Go to Seller Panel</a>` : ''}
    <p>Support: ${supportEmail}</p>
  `);
  return sendEmail(to, subject, html);
};

const sendDeliveryOtpEmail = async (user, otp, orderLabel) => {
  const html = buildTemplate('Delivery OTP', `
    <p>Hi ${user.name || 'Customer'},</p>
    <p>Your delivery partner has arrived for order <strong>${orderLabel}</strong>.</p>
    <p>Your one-time delivery OTP is:</p>
    <h2 style="letter-spacing: 4px; background: #eee; padding: 12px; display: inline-block;">${otp}</h2>
    <p>This OTP is valid for <strong>10 minutes</strong>. Share it with your delivery partner to complete the delivery.</p>
    <p><strong>Note:</strong> The OTP shown in your app is the authoritative one. If the email and app OTP differ, use the one from the app.</p>
    <p>Do not share this OTP with anyone else.</p>
  `);
  return sendEmail(user.email, `Delivery OTP for order ${orderLabel}`, html);
};

module.exports = {
  sendEmail, sendWelcomeEmail, sendOrderConfirmationEmail,
  sendVideoKycOutcomeEmail,
  sendSellerApprovalEmail, sendSubscriptionPurchaseEmail,
  sendSubscriptionExpiryEmail, sendRefundEmail, sendPasswordResetEmail,
  sendInvoiceEmail, sendOrderInvoiceEmail, sendAdminOtpEmail, sendAdminCredentialsEmail,
  sendBackInStockEmail,
  sendKycApprovalEmail,
  sendDeliveryOtpEmail,
  sendPasswordResetOtpEmail: async (email, otp) => {
    const html = buildTemplate('Password Reset OTP', `
    <p>Hello,</p>
    <p>Your one-time password (OTP) for resetting your password is:</p>
    <h2 style="letter-spacing: 4px; background: #eee; padding: 12px; display: inline-block;">${otp}</h2>
    <p>This OTP is valid for <strong>5 minutes</strong>. Do not share it with anyone.</p>
    <p>If you did not request this, please ignore this email.</p>
  `);
    return sendEmail(email, 'Your Password Reset OTP', html);
  }
};
