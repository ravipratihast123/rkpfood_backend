/**
 * @file Email Service
 */
const { transporter } = require('../config/email');
const config = require('../config');
const logger = require('../utils/logger');
const { formatCurrency } = require('../utils/helpers');

const toBase64 = (content) =>
  Buffer.isBuffer(content) ? content.toString('base64') : Buffer.from(content || '').toString('base64');

// Picks the transport. HTTPS API keys win over SMTP because Render free web
// services block outbound SMTP ports 25, 465 and 587.
const getEmailTransport = () => {
  const forced = config.email.provider;
  if (forced === 'resend' && config.email.resendApiKey) return 'resend';
  if (forced === 'sendgrid' && config.email.sendgridApiKey) return 'sendgrid';
  if (forced === 'brevo' && config.email.apiKey) return 'brevo';
  if (forced === 'smtp') return 'smtp';
  if (config.email.resendApiKey) return 'resend';
  if (config.email.sendgridApiKey) return 'sendgrid';
  if (config.email.apiKey) return 'brevo';
  return 'smtp';
};

const parseSender = (transport = getEmailTransport()) => {
  const formatSender = (rawValue, fallbackName) => {
    const raw = String(rawValue || '').trim();
    const match = raw.match(/^(.*)<([^>]+)>$/);
    const email = match ? match[2].trim() : (raw.includes('@') && !raw.includes(' ') ? raw : '');
    const name = match && match[1].trim() ? match[1].trim().replace(/^"|"$/g, '') : fallbackName;
    return { name, email };
  };

  const fallbackName = config.email.brevoSenderName || config.platform.name;
  const candidates = [];
  if (transport === 'resend') candidates.push(config.email.resendFrom);
  if (transport === 'sendgrid') candidates.push(config.email.sendgridFrom);
  if (transport === 'brevo') candidates.push(config.email.brevoSenderEmail, config.email.from);
  candidates.push(
    config.email.from,
    config.email.brevoSenderEmail,
    config.email.resendFrom,
    config.email.sendgridFrom,
    config.email.user
  );

  for (const candidate of candidates) {
    const sender = formatSender(candidate, fallbackName);
    // Never use the placeholder default sender; email providers reject unverified senders.
    if (sender.email && sender.email !== 'noreply@yourdomain.com') return sender;
  }
  // Resend lets you send from this address to your own account email without a domain.
  if (transport === 'resend') return { name: fallbackName, email: 'onboarding@resend.dev' };
  return { name: fallbackName, email: '' };
};

const readErrorBody = async (response) => {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch (_) {
    return { message: text };
  }
};

const describeHttpError = (data, fallback) => {
  const message = data?.message || data?.error_description || '';
  const errText = Array.isArray(data?.errors) ? data.errors.map((e) => e.message || e).join('; ') : '';
  return message || errText || data?.error || data?.name || fallback;
};

// Sends mail through the Brevo HTTPS API (port 443).
const sendViaBrevoApi = async (to, subject, html, attachments = []) => {
  const payload = {
    sender: parseSender('brevo'),
    to: [{ email: to }],
    subject,
    htmlContent: html,
    ...(attachments && attachments.length
      ? {
          attachment: attachments.map((a) => ({
            name: a.filename,
            content: toBase64(a.content)
          }))
        }
      : {})
  };
  const response = await fetch(config.email.apiUrl, {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'content-type': 'application/json',
      'api-key': config.email.apiKey
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000)
  });
  const data = await readErrorBody(response);
  if (!response.ok) {
    throw new Error(describeHttpError(data, `Brevo API error (${response.status})`));
  }
  return data.messageId ? String(data.messageId) : 'brevo-accepted';
};

// Sends mail through the Resend HTTPS API (port 443).
const sendViaResendApi = async (to, subject, html, attachments = []) => {
  const sender = parseSender('resend');
  if (!sender.email) throw new Error('RESEND_FROM is not set and no sender email is configured.');
  const payload = {
    from: sender.name ? `${sender.name} <${sender.email}>` : sender.email,
    to: [to],
    subject,
    html,
    ...(attachments && attachments.length
      ? {
          attachments: attachments.map((a) => ({
            filename: a.filename,
            content: toBase64(a.content)
          }))
        }
      : {})
  };
  const response = await fetch(config.email.resendApiUrl, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${config.email.resendApiKey}`
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000)
  });
  const data = await readErrorBody(response);
  if (!response.ok) {
    throw new Error(describeHttpError(data, `Resend API error (${response.status})`));
  }
  return data.id ? String(data.id) : 'resend-accepted';
};

// Sends mail through the SendGrid HTTPS API (port 443).
const sendViaSendGridApi = async (to, subject, html, attachments = []) => {
  const sender = parseSender('sendgrid');
  if (!sender.email) throw new Error('SENDGRID_FROM is not set and no sender email is configured.');
  const payload = {
    personalizations: [{ to: [{ email: to }] }],
    from: { email: sender.email, ...(sender.name ? { name: sender.name } : {}) },
    subject,
    content: [{ type: 'text/html', value: html }],
    ...(attachments && attachments.length
      ? {
          attachments: attachments.map((a) => ({
            filename: a.filename,
            content: toBase64(a.content),
            type: a.contentType || 'application/octet-stream'
          }))
        }
      : {})
  };
  const response = await fetch(config.email.sendgridApiUrl, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${config.email.sendgridApiKey}`
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const data = await readErrorBody(response);
    throw new Error(describeHttpError(data, `SendGrid API error (${response.status})`));
  }
  return response.headers.get('x-message-id') || 'sendgrid-accepted';
};

// Low-level send with attachments. Uses the active transport.
const sendMail = async ({ to, subject, html, text, attachments = [] }) => {
  const transport = getEmailTransport();
  if (transport === 'resend') return sendViaResendApi(to, subject, html, attachments);
  if (transport === 'sendgrid') return sendViaSendGridApi(to, subject, html, attachments);
  if (transport === 'brevo') return sendViaBrevoApi(to, subject, html, attachments);
  const info = await transporter.sendMail({
    from: config.email.from,
    to,
    subject,
    ...(text ? { text } : {}),
    html,
    ...(attachments && attachments.length ? { attachments } : {})
  });
  return info.messageId;
};

const sendEmail = async (to, subject, html, attachments = []) => {
  try {
    const messageId = await sendMail({ to, subject, html, attachments });
    logger.info(`Email sent to ${to}: ${messageId}`);
    return { success: true, messageId };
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
    const messageId = await sendMail({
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
    logger.info(`Order invoice email sent to ${to}: ${messageId}`);
    return { success: true, messageId };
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

const sendDeliveryManCredentialsEmail = async ({
  name,
  email,
  password,
  loginUrl,
  companySettings = null,
  isResend = false,
  isReset = false
}) => {
  const companyName = escapeHtml(
    companySettings?.companyName || companySettings?.legalName || config.platform.name || 'E-Commerce Platform'
  );
  const logoUrl = companySettings?.logoUrl ? escapeHtml(companySettings.logoUrl) : null;
  const supportEmail = escapeHtml(
    companySettings?.email || config.admin?.supportEmail || config.email?.user || 'support@example.com'
  );
  const supportPhone = companySettings?.phone ? escapeHtml(companySettings.phone) : '';
  const safeName = escapeHtml(name || 'Delivery Partner');
  const safeEmail = escapeHtml(email || '');
  const safePassword = escapeHtml(password || '');
  const safeLoginUrl = escapeHtml(loginUrl || config.urls.delivery || config.urls.client || '');

  const subject = isReset
    ? 'Your Delivery Man Password Has Been Reset'
    : 'Your Delivery Man Account Has Been Created';

  const heading = isReset
    ? 'Temporary Password Reset'
    : isResend
      ? 'Delivery Partner Account Invitation'
      : 'Welcome to Our Delivery Team';

  const intro = isReset
    ? 'An administrator has reset your delivery partner account password. Use the fresh temporary credentials below to sign in.'
    : 'Your delivery partner account has been successfully created by the administrator.';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${subject}</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:'Segoe UI',Arial,Helvetica,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5f9;padding:32px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 12px 32px rgba(15,23,42,0.08);border:1px solid #e2e8f0;">
          <tr>
            <td style="background:linear-gradient(135deg,#0f172a 0%,#1e3a8a 60%,#2563eb 100%);padding:30px 28px;text-align:center;">
              ${logoUrl ? `<img src="${logoUrl}" alt="${companyName}" style="max-height:48px;max-width:180px;margin-bottom:12px;border-radius:8px;background:#ffffff;padding:6px;" />` : ''}
              <h1 style="margin:0;color:#ffffff;font-size:22px;font-weight:800;letter-spacing:-0.3px;">${companyName}</h1>
              <p style="margin:6px 0 0;color:#bfdbfe;font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:1px;">${heading}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 28px;">
              <p style="margin:0 0 14px;font-size:16px;font-weight:700;color:#0f172a;">Hello ${safeName},</p>
              <p style="margin:0 0 22px;font-size:14.5px;line-height:1.6;color:#334155;">${intro}</p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;padding:18px 20px;margin:0 0 22px;">
                <tr>
                  <td colspan="2" style="padding:0 0 10px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;color:#1e3a8a;">Login Credentials</td>
                </tr>
                <tr>
                  <td style="padding:8px 0;font-size:13.5px;font-weight:600;color:#475569;border-top:1px solid #e2e8f0;width:42%;">Username</td>
                  <td style="padding:8px 0;font-size:14px;font-weight:700;color:#0f172a;border-top:1px solid #e2e8f0;word-break:break-all;">${safeEmail}</td>
                </tr>
                <tr>
                  <td style="padding:8px 0;font-size:13.5px;font-weight:600;color:#475569;border-top:1px solid #e2e8f0;">Temporary Password</td>
                  <td style="padding:8px 0;border-top:1px solid #e2e8f0;">
                    <span style="display:inline-block;background:#eef2ff;border:1px solid #c7d2fe;color:#1e3a8a;font-family:'Courier New',monospace;font-size:16px;font-weight:800;letter-spacing:2px;padding:5px 12px;border-radius:8px;">${safePassword}</span>
                  </td>
                </tr>
                <tr>
                  <td style="padding:8px 0;font-size:13.5px;font-weight:600;color:#475569;border-top:1px solid #e2e8f0;">Login Application</td>
                  <td style="padding:8px 0;font-size:13px;color:#2563eb;border-top:1px solid #e2e8f0;word-break:break-all;">
                    <a href="${safeLoginUrl}" style="color:#2563eb;text-decoration:underline;">${safeLoginUrl}</a>
                  </td>
                </tr>
              </table>

              <div style="text-align:center;margin:24px 0;">
                <a href="${safeLoginUrl}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-size:14.5px;font-weight:700;padding:13px 28px;border-radius:10px;box-shadow:0 4px 12px rgba(37,99,235,0.28);">Open Delivery Partner App</a>
              </div>

              <div style="background:#f0f9ff;border-left:4px solid #0284c7;border-radius:6px;padding:14px 16px;margin:18px 0;">
                <p style="margin:0 0 6px;font-size:13px;font-weight:700;color:#0c4a6e;">Login Instructions</p>
                <ol style="margin:0;padding-left:18px;font-size:13px;line-height:1.6;color:#334155;">
                  <li>Open the Delivery Partner App using the link above.</li>
                  <li>Enter your registered email address as your username.</li>
                  <li>Enter the temporary password provided above.</li>
                  <li>You will be prompted to create a strong new password on your first login.</li>
                </ol>
              </div>

              <div style="background:#fef2f2;border-left:4px solid #dc2626;border-radius:6px;padding:12px 16px;margin:16px 0 0;">
                <p style="margin:0;font-size:12.5px;line-height:1.5;color:#991b1b;">
                  <strong>Security Notice:</strong> For security, change your temporary password immediately after your first login. Never share your credentials with anyone.
                </p>
              </div>
            </td>
          </tr>
          <tr>
            <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:20px 28px;text-align:center;font-size:12px;color:#64748b;line-height:1.6;">
              <p style="margin:0 0 6px;">Need help? Contact support at <a href="mailto:${supportEmail}" style="color:#2563eb;text-decoration:none;">${supportEmail}</a>${supportPhone ? ` &bull; ${supportPhone}` : ''}</p>
              <p style="margin:0;color:#94a3b8;">&copy; ${new Date().getFullYear()} ${companyName}. All rights reserved.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `Hello ${name || 'Delivery Partner'},`,
    '',
    intro,
    '',
    'Login Credentials:',
    `Username: ${email}`,
    `Temporary Password: ${password}`,
    `Login Application: ${loginUrl || config.urls.delivery || config.urls.client}`,
    '',
    'For security, change your temporary password immediately after your first login.',
    'Do not share these credentials with anyone.',
    '',
    `Support: ${companySettings?.email || config.email?.user || 'support@example.com'}${companySettings?.phone ? ` | ${companySettings.phone}` : ''}`,
    `© ${new Date().getFullYear()} ${companySettings?.companyName || config.platform.name}`
  ].join('\n');

  try {
    const messageId = await sendMail({ to: email, subject, html, text });
    // Security: never log plaintext password or credentials
    logger.info(`Delivery man credentials email sent to ${email}: ${messageId}`);
    return { success: true, messageId };
  } catch (error) {
    logger.error(`Delivery man credentials email failed to ${email}: ${error.message}`);
    return { success: false, error: error.message };
  }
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
  sendEmail,
  getEmailTransport,
  parseSender,
  sendViaBrevoApi,
  sendViaResendApi,
  sendViaSendGridApi,
  sendWelcomeEmail, sendOrderConfirmationEmail,
  sendVideoKycOutcomeEmail,
  sendSellerApprovalEmail, sendSubscriptionPurchaseEmail,
  sendSubscriptionExpiryEmail, sendRefundEmail, sendPasswordResetEmail,
  sendInvoiceEmail, sendOrderInvoiceEmail, sendAdminOtpEmail, sendAdminCredentialsEmail,
  sendBackInStockEmail,
  sendKycApprovalEmail,
  sendDeliveryManCredentialsEmail,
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
