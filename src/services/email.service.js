/**
 * @file Email Service
 */
const crypto = require('crypto');
const MailComposer = require('nodemailer/lib/mail-composer');
const { transporter, verifyEmailConnection } = require('../config/email');
const config = require('../config');
const logger = require('../utils/logger');
const { formatCurrency } = require('../utils/helpers');

const toBase64 = (content) =>
  Buffer.isBuffer(content) ? content.toString('base64') : Buffer.from(content || '').toString('base64');

const TRANSPORT_LABELS = {
  smtp: 'smtp',
  gmail_api: 'gmail_api',
  resend: 'resend',
  sendgrid: 'sendgrid',
  brevo: 'brevo'
};

const normalizeProvider = (value = config.email.provider) => String(value || '').trim().toLowerCase().replace(/-/g, '_');

const isGmailApiConfigured = () => Boolean(
  config.email.gmailApi.clientId &&
  config.email.gmailApi.clientSecret &&
  config.email.gmailApi.refreshToken
);

// Picks the transport. HTTPS transports win over SMTP because Render free web
// services block outbound SMTP ports 25, 465 and 587.
const getEmailTransport = () => {
  const forced = normalizeProvider();
  if (forced === 'gmail' || forced === 'gmail_api' || forced === 'gmailapi') return TRANSPORT_LABELS.gmail_api;
  if (forced === 'resend') return TRANSPORT_LABELS.resend;
  if (forced === 'sendgrid') return TRANSPORT_LABELS.sendgrid;
  if (forced === 'brevo') return TRANSPORT_LABELS.brevo;
  if (forced === 'smtp') return TRANSPORT_LABELS.smtp;
  if (isGmailApiConfigured()) return TRANSPORT_LABELS.gmail_api;
  if (config.email.resendApiKey) return TRANSPORT_LABELS.resend;
  if (config.email.sendgridApiKey) return TRANSPORT_LABELS.sendgrid;
  if (config.email.apiKey) return TRANSPORT_LABELS.brevo;
  return TRANSPORT_LABELS.smtp;
};

const PUBLIC_WEBMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.in',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'icloud.com',
  'proton.me',
  'protonmail.com'
]);

const isPublicWebmailSender = (email = '') => {
  const domain = String(email || '').trim().toLowerCase().split('@')[1] || '';
  return PUBLIC_WEBMAIL_DOMAINS.has(domain);
};

const parseSender = (transport = getEmailTransport()) => {
  const formatSender = (rawValue, fallbackName) => {
    const raw = String(rawValue || '').trim();
    const match = raw.match(/^(.*)<([^>]+)>$/);
    const email = match ? match[2].trim() : (raw.includes('@') && !raw.includes(' ') ? raw : '');
    const name = match && match[1].trim() ? match[1].trim().replace(/^"|"$/g, '') : fallbackName;
    return { name, email };
  };

  const fallbackName = config.email.fromName || config.email.brevoSenderName || config.platform.name;
  const candidates = [];
  if (transport === 'gmail_api') candidates.push(config.email.gmailApi.senderEmail, config.email.from, config.email.user);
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
    if (!sender.email || sender.email === 'noreply@yourdomain.com') continue;
    // Resend rejects unverified public webmail domains (e.g. @gmail.com) and cannot verify them.
    if (transport === 'resend' && isPublicWebmailSender(sender.email)) continue;
    return sender;
  }
  // Resend lets you send from this address to your own account email without a domain.
  if (transport === 'resend') return { name: fallbackName, email: 'onboarding@resend.dev' };
  return { name: fallbackName, email: '' };
};

const secretValues = () => [
  config.email.password,
  config.email.apiKey,
  config.email.resendApiKey,
  config.email.sendgridApiKey,
  config.email.gmailApi.clientSecret,
  config.email.gmailApi.refreshToken
].filter((value) => typeof value === 'string' && value.length >= 4);

const redactSecrets = (text) => {
  let output = String(text || '');
  for (const secret of secretValues()) {
    output = output.split(secret).join('[redacted]');
  }
  return output;
};

const emailError = (message, { code = 'EMAIL_SEND_FAILED', provider = getEmailTransport(), retryable } = {}) => {
  const error = new Error(redactSecrets(message));
  error.code = code;
  error.provider = provider;
  if (retryable !== undefined) error.retryable = retryable;
  return error;
};

const isRetryableError = (error) => {
  if (!error) return false;
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return true;
  return ['ETIMEDOUT', 'ECONNRESET', 'ESOCKET', 'EDNS', 'EAI_AGAIN'].includes(error.code);
};

const errorMeta = (error) => ({
  name: error?.name || 'Error',
  code: error?.code || 'EMAIL_SEND_FAILED',
  command: error?.command || null,
  responseCode: error?.responseCode || null,
  provider: error?.provider || null,
  retryable: Boolean(error?.retryable),
  message: redactSecrets(error?.message || 'Unknown email error').slice(0, 500)
});

const maskEmail = (email) => {
  const [local = '', domain = ''] = String(email || '').split('@');
  if (!domain) return '[invalid]';
  return `${local.slice(0, 1) || '*'}***@${domain}`;
};

const isEmailAddress = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || '').trim());

// Accepts one address, comma-separated addresses, or an array of addresses.
const normalizeRecipients = (to) => {
  const rawList = Array.isArray(to) ? to : [to];
  const flattened = rawList
    .flatMap((value) => String(value || '').split(','))
    .map((value) => value.trim())
    .filter(Boolean);
  const unique = [...new Set(flattened.map((value) => value.toLowerCase()))];
  if (unique.length === 0 || unique.some((value) => !isEmailAddress(value))) {
    throw emailError('Invalid recipient email address.', { code: 'EMAIL_INVALID_RECIPIENT' });
  }
  return unique;
};

// Hash sensitive values (such as OTPs) before using them in an idempotency key.
const hashIdempotencyKey = (...parts) =>
  crypto.createHash('sha256').update(parts.map((part) => String(part ?? '')).join('|')).digest('hex');

const readErrorBody = async (response) => {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch (_) {
    return { message: text };
  }
};

const describeHttpError = (data, fallback) =>
  redactSecrets(
    data?.message ||
      data?.error_description ||
      (Array.isArray(data?.errors) ? data.errors.map((e) => e.message || e).join('; ') : '') ||
      data?.error ||
      data?.name ||
      fallback
  );

const requestProvider = async (url, options, { provider, label, timeoutMs = config.email.timeoutMs || 15000 }) => {
  let response;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw emailError(`${label} request failed: ${error.message}`, {
      provider,
      code: error.name === 'TimeoutError' || error.name === 'AbortError' ? 'EMAIL_PROVIDER_TIMEOUT' : 'EMAIL_PROVIDER_NETWORK_ERROR',
      retryable: true
    });
  }
  const data = await readErrorBody(response);
  return { response, data };
};

// Sends mail through the Brevo HTTPS API (port 443).
const sendViaBrevoApi = async (to, subject, html, attachments = [], text = '') => {
  const sender = parseSender('brevo');
  if (!sender.email) throw emailError('BREVO_SENDER_EMAIL (or SMTP_FROM) is not configured.', { provider: 'brevo', code: 'EMAIL_NOT_CONFIGURED' });
  if (!config.email.apiKey) throw emailError('BREVO_API_KEY is not configured.', { provider: 'brevo', code: 'EMAIL_NOT_CONFIGURED' });
  const recipients = normalizeRecipients(to);
  const replyTo = config.email.replyTo && isEmailAddress(config.email.replyTo) ? config.email.replyTo : '';
  const payload = {
    sender,
    to: recipients.map((email) => ({ email })),
    subject,
    htmlContent: html,
    ...(replyTo ? { replyTo: { email: replyTo } } : {}),
    ...(text ? { textContent: text } : {}),
    ...(attachments && attachments.length
      ? {
          attachment: attachments.map((a) => ({
            name: a.filename,
            content: toBase64(a.content)
          }))
        }
      : {})
  };
  const { response, data } = await requestProvider(config.email.apiUrl, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': config.email.apiKey
    },
    body: JSON.stringify(payload)
  }, { provider: 'brevo', label: 'Brevo API' });
  if (!response.ok) {
    throw emailError(describeHttpError(data, `Brevo API error (${response.status})`), {
      provider: 'brevo',
      code: 'EMAIL_PROVIDER_REJECTED',
      retryable: response.status === 429 || response.status >= 500
    });
  }
  if (!data.messageId) {
    throw emailError('Brevo API returned success without a message id.', { provider: 'brevo', code: 'EMAIL_ACCEPTANCE_UNCONFIRMED' });
  }
  return String(data.messageId);
};

// Sends mail through the Resend HTTPS API (port 443).
const sendViaResendApi = async (to, subject, html, attachments = [], text = '', options = {}) => {
  const sender = parseSender('resend');
  if (!sender.email) throw emailError('RESEND_FROM or EMAIL_FROM is not configured.', { provider: 'resend', code: 'EMAIL_NOT_CONFIGURED' });
  if (!config.email.resendApiKey) throw emailError('RESEND_API_KEY is not configured.', { provider: 'resend', code: 'EMAIL_NOT_CONFIGURED' });
  const recipients = normalizeRecipients(to);
  const replyTo = config.email.replyTo && isEmailAddress(config.email.replyTo) ? config.email.replyTo : '';
  const payload = {
    from: sender.name ? `${sender.name} <${sender.email}>` : sender.email,
    to: recipients,
    subject,
    html,
    ...(replyTo ? { reply_to: replyTo } : {}),
    ...(text ? { text } : {}),
    ...(attachments && attachments.length
      ? {
          attachments: attachments.map((a) => ({
            filename: a.filename,
            content: toBase64(a.content)
          }))
        }
      : {})
  };
  // Resend idempotency keys expire after 24 hours; the same key and payload return the same email id.
  const idempotencyKey = options.idempotencyKey ? String(options.idempotencyKey).slice(0, 256) : '';
  const { response, data } = await requestProvider(config.email.resendApiUrl, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${config.email.resendApiKey}`,
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {})
    },
    body: JSON.stringify(payload)
  }, { provider: 'resend', label: 'Resend API', timeoutMs: config.email.timeoutMs || 15000 });
  if (!response.ok) {
    let message = describeHttpError(data, `Resend API error (${response.status})`);
    if (/domain is not verified/i.test(message)) {
      message = `${message} Set RESEND_FROM to an email on the verified domain (for example noreply@email.ravi.com), or switch EMAIL_PROVIDER to gmail_api/brevo/sendgrid.`;
    } else if (/only send testing emails/i.test(message)) {
      message = `${message} Verify a custom domain in Resend to email customer addresses, or switch EMAIL_PROVIDER to gmail_api/brevo/sendgrid.`;
    }
    throw emailError(message, {
      provider: 'resend',
      code: response.status === 409 ? 'EMAIL_IDEMPOTENCY_CONFLICT' : 'EMAIL_PROVIDER_REJECTED',
      retryable: response.status === 429 || response.status >= 500
    });
  }
  if (!data.id) {
    throw emailError('Resend API returned success without a message id.', { provider: 'resend', code: 'EMAIL_ACCEPTANCE_UNCONFIRMED' });
  }
  return String(data.id);
};

const RESEND_STATUS_BY_EVENT = {
  'email.sent': 'sent',
  'email.delivered': 'delivered',
  'email.delivery_delayed': 'delivery_delayed',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.failed': 'failed',
  'email.suppressed': 'suppressed',
  'email.canceled': 'canceled',
  'email.opened': 'delivered',
  'email.clicked': 'delivered'
};

const resendStatusFromEvent = (eventType) => RESEND_STATUS_BY_EVENT[String(eventType || '').toLowerCase()] || 'unknown';

const isDbReady = () => {
  const mongoose = require('mongoose');
  return mongoose.connection.readyState === 1;
};

const _getEmailDeliveryModel = () => require('../models/emailDelivery.model');

const recordEmailAccepted = async ({ provider, messageId, recipients, subject, workflow = 'email', idempotencyKey = null, acceptedAt = new Date() }) => {
  if (!messageId || !isDbReady()) return null;
  try {
    const EmailDelivery = _getEmailDeliveryModel();
    return await EmailDelivery.findOneAndUpdate(
      { providerMessageId: String(messageId) },
      {
        $setOnInsert: {
          provider,
          providerMessageId: String(messageId),
          idempotencyKey: idempotencyKey || null,
          workflow,
          recipients,
          subject: String(subject || '').slice(0, 300),
          status: 'accepted',
          lastEvent: 'accepted',
          acceptedAt,
          statusHistory: [{ status: 'accepted', lastEvent: 'accepted', source: 'provider_accept', at: acceptedAt }]
        }
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  } catch (error) {
    logger.warn('Email delivery tracking save failed.', {
      event: 'email_track_failed',
      provider,
      messageId,
      error: { code: error.code || null, message: redactSecrets(error.message || 'Unknown error').slice(0, 300) }
    });
    return null;
  }
};

const applyDeliveryStatus = async ({ messageId, status, lastEvent, source, eventId = null, recipients = null, subject = null, error = null }) => {
  if (!messageId || !isDbReady()) return null;
  try {
    const EmailDelivery = _getEmailDeliveryModel();
    const now = new Date();
    const update = {
      $push: { statusHistory: { status, lastEvent: lastEvent || status, source, eventId, at: now } },
      $set: { status, lastEvent: lastEvent || status, lastSyncedAt: now }
    };
    if (status === 'sent') update.$set.sentAt = now;
    if (status === 'delivered') update.$set.deliveredAt = now;
    if (['bounced', 'failed', 'suppressed', 'canceled'].includes(status)) update.$set.failedAt = now;
    if (error) {
      update.$set.error = {
        code: error.code ? String(error.code).slice(0, 100) : null,
        message: redactSecrets(error.message || 'Email delivery failed').slice(0, 300)
      };
    }
    return await EmailDelivery.findOneAndUpdate(
      { providerMessageId: String(messageId) },
      {
        ...update,
        $setOnInsert: {
          provider: 'resend',
          providerMessageId: String(messageId),
          workflow: 'email',
          recipients: Array.isArray(recipients) ? recipients : [],
          subject: subject ? String(subject).slice(0, 300) : '',
          acceptedAt: now
        }
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  } catch (err) {
    logger.warn('Email delivery status update failed.', {
      event: 'email_track_failed',
      provider: 'resend',
      messageId,
      error: { code: err.code || null, message: redactSecrets(err.message || 'Unknown error').slice(0, 300) }
    });
    return null;
  }
};

// Retrieves the latest Resend status for one sent email. Requires a key with email read access.
const retrieveResendEmailStatus = async (messageId) => {
  if (!config.email.resendApiKey) {
    throw emailError('RESEND_API_KEY is not configured.', { provider: 'resend', code: 'EMAIL_NOT_CONFIGURED' });
  }
  const baseUrl = String(config.email.resendApiUrl || '').replace(/\/+$/, '');
  const url = `${baseUrl}/${encodeURIComponent(String(messageId))}`;
  const { response, data } = await requestProvider(url, {
    method: 'GET',
    headers: { accept: 'application/json', authorization: `Bearer ${config.email.resendApiKey}` }
  }, { provider: 'resend', label: 'Resend status API', timeoutMs: 15000 });
  if (!response.ok) {
    const restricted = response.status === 401 && /restricted/i.test(String(data?.message || ''));
    throw emailError(
      describeHttpError(data, `Resend status API error (${response.status})`),
      {
        provider: 'resend',
        code: restricted ? 'EMAIL_STATUS_PERMISSION_DENIED' : 'EMAIL_STATUS_FAILED',
        retryable: response.status === 429 || response.status >= 500
      }
    );
  }
  return data;
};

// Syncs delivery status from Resend API and stores it in EmailDelivery.
const syncResendDeliveryStatus = async (messageId) => {
  const data = await retrieveResendEmailStatus(messageId);
  const lastEvent = String(data?.last_event || 'unknown');
  const status = resendStatusFromEvent(`email.${lastEvent}`);
  return applyDeliveryStatus({
    messageId,
    status: status === 'unknown' ? 'unknown' : status,
    lastEvent,
    source: 'resend_api',
    recipients: Array.isArray(data?.to) ? data.to : null
  });
};

// Called by the Resend webhook controller after signature verification and event idempotency.
const applyResendWebhookEvent = async ({ eventId = null, eventType, data = {} }) => {
  const messageId = data?.email_id || data?.id;
  if (!messageId) {
    throw emailError('Resend webhook payload is missing email_id.', { provider: 'resend', code: 'WEBHOOK_PAYLOAD_INVALID' });
  }
  const status = resendStatusFromEvent(eventType);
  const errorInfo = data?.error || null;
  return applyDeliveryStatus({
    messageId,
    status,
    lastEvent: String(eventType || 'unknown'),
    source: 'resend_webhook',
    eventId,
    recipients: Array.isArray(data?.to) ? data.to : null,
    subject: data?.subject || null,
    error: errorInfo
  });
};

// Sends mail through the SendGrid HTTPS API (port 443).
const sendViaSendGridApi = async (to, subject, html, attachments = [], text = '') => {
  const sender = parseSender('sendgrid');
  if (!sender.email) throw emailError('SENDGRID_FROM (or SMTP_FROM) is not configured.', { provider: 'sendgrid', code: 'EMAIL_NOT_CONFIGURED' });
  if (!config.email.sendgridApiKey) throw emailError('SENDGRID_API_KEY is not configured.', { provider: 'sendgrid', code: 'EMAIL_NOT_CONFIGURED' });
  const recipients = normalizeRecipients(to);
  const payload = {
    personalizations: [{ to: recipients.map((email) => ({ email })) }],
    from: { email: sender.email, ...(sender.name ? { name: sender.name } : {}) },
    subject,
    content: [
      ...(text ? [{ type: 'text/plain', value: text }] : []),
      { type: 'text/html', value: html }
    ],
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
  const { response, data } = await requestProvider(config.email.sendgridApiUrl, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${config.email.sendgridApiKey}`
    },
    body: JSON.stringify(payload)
  }, { provider: 'sendgrid', label: 'SendGrid API' });
  if (!response.ok) {
    throw emailError(describeHttpError(data, `SendGrid API error (${response.status})`), {
      provider: 'sendgrid',
      code: 'EMAIL_PROVIDER_REJECTED',
      retryable: response.status === 429 || response.status >= 500
    });
  }
  const messageId = response.headers?.get?.('x-message-id');
  if (!messageId) {
    throw emailError('SendGrid API returned success without a message id.', { provider: 'sendgrid', code: 'EMAIL_ACCEPTANCE_UNCONFIRMED' });
  }
  return messageId;
};

let cachedGmailToken = null;

const getGmailAccessToken = async (forceRefresh = false) => {
  const gmail = config.email.gmailApi;
  if (!gmail.clientId || !gmail.clientSecret || !gmail.refreshToken) {
    throw emailError('Gmail API OAuth2 credentials are not configured (GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN).', {
      provider: 'gmail_api',
      code: 'EMAIL_NOT_CONFIGURED'
    });
  }
  const credentialKey = `${gmail.tokenUrl}|${gmail.clientId}|${gmail.refreshToken}`;
  if (!forceRefresh && cachedGmailToken && cachedGmailToken.key === credentialKey && cachedGmailToken.expiresAt > Date.now() + 60000) {
    return cachedGmailToken.token;
  }
  const body = new URLSearchParams({
    client_id: gmail.clientId,
    client_secret: gmail.clientSecret,
    refresh_token: gmail.refreshToken,
    grant_type: 'refresh_token'
  });
  const { response, data } = await requestProvider(gmail.tokenUrl, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  }, { provider: 'gmail_api', label: 'Gmail OAuth token' });
  if (!response.ok || !data.access_token) {
    throw emailError(describeHttpError(data, `Gmail OAuth token error (${response.status})`), {
      provider: 'gmail_api',
      code: 'EMAIL_AUTH_FAILED',
      retryable: false
    });
  }
  const expiresIn = Math.max(60, Number(data.expires_in) || 3600);
  cachedGmailToken = { key: credentialKey, token: data.access_token, expiresAt: Date.now() + expiresIn * 1000 };
  return data.access_token;
};

// Sends mail through the Gmail API over HTTPS (port 443) with OAuth2.
// This keeps Gmail as the provider on Render Free, where SMTP ports are blocked.
const sendViaGmailApi = async (to, subject, html, attachments = [], text = '') => {
  const sender = parseSender('gmail_api');
  if (!sender.email) throw emailError('GMAIL_SENDER_EMAIL (or SMTP_FROM) is not configured.', { provider: 'gmail_api', code: 'EMAIL_NOT_CONFIGURED' });
  const recipients = normalizeRecipients(to);
  const accessToken = await getGmailAccessToken();
  const mail = new MailComposer({
    from: sender.name ? { name: sender.name, address: sender.email } : sender.email,
    to: recipients.join(', '),
    subject,
    ...(text ? { text } : {}),
    html,
    ...(attachments && attachments.length
      ? {
          attachments: attachments.map((a) => ({
            filename: a.filename,
            content: a.content,
            contentType: a.contentType
          }))
        }
      : {})
  });
  const mime = await mail.compile().build();
  const raw = mime.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const { response, data } = await requestProvider(config.email.gmailApi.apiUrl, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify({ raw })
  }, { provider: 'gmail_api', label: 'Gmail API' });
  if (!response.ok) {
    throw emailError(describeHttpError(data, `Gmail API error (${response.status})`), {
      provider: 'gmail_api',
      code: 'EMAIL_PROVIDER_REJECTED',
      retryable: response.status === 429 || response.status >= 500
    });
  }
  if (!data.id) {
    throw emailError('Gmail API returned success without a message id.', { provider: 'gmail_api', code: 'EMAIL_ACCEPTANCE_UNCONFIRMED' });
  }
  return String(data.id);
};

// Low-level send with attachments. Uses the active transport.
const sendMail = async ({ to, subject, html, text, attachments = [], idempotencyKey = null, workflow = 'email' }) => {
  const transport = getEmailTransport();
  const recipients = normalizeRecipients(to);
  if (!subject || !html) {
    throw emailError('Email subject and HTML body are required.', { code: 'EMAIL_INVALID_MESSAGE', provider: transport });
  }
  try {
    let messageId;
    if (transport === 'gmail_api') {
      messageId = await sendViaGmailApi(recipients, subject, html, attachments, text);
    } else if (transport === 'resend') {
      messageId = await sendViaResendApi(recipients, subject, html, attachments, text, { idempotencyKey });
    } else if (transport === 'sendgrid') {
      messageId = await sendViaSendGridApi(recipients, subject, html, attachments, text);
    } else if (transport === 'brevo') {
      messageId = await sendViaBrevoApi(recipients, subject, html, attachments, text);
    } else {
      if (!config.email.user || !config.email.password) {
        throw emailError('SMTP credentials are not configured (SMTP_USER, SMTP_PASSWORD).', { code: 'EMAIL_NOT_CONFIGURED', provider: 'smtp' });
      }
      const info = await transporter.sendMail({
        from: config.email.from,
        to: recipients.join(', '),
        subject,
        ...(text ? { text } : {}),
        html,
        ...(attachments && attachments.length ? { attachments } : {})
      });
      const accepted = Array.isArray(info?.accepted) ? info.accepted : [];
      const rejected = Array.isArray(info?.rejected) ? info.rejected : [];
      if (rejected.length || accepted.length === 0) {
        throw emailError('SMTP server did not accept the recipient address.', { code: 'SMTP_RECIPIENT_REJECTED', provider: 'smtp' });
      }
      if (!info?.messageId) {
        throw emailError('SMTP server did not confirm message acceptance.', { code: 'EMAIL_ACCEPTANCE_UNCONFIRMED', provider: 'smtp' });
      }
      messageId = info.messageId;
    }
    await recordEmailAccepted({ provider: transport, messageId, recipients, subject, workflow, idempotencyKey });
    return messageId;
  } catch (error) {
    if (!error.provider) error.provider = transport;
    if (!error.code) error.code = 'EMAIL_SEND_FAILED';
    if (error.retryable === undefined) error.retryable = isRetryableError(error);
    throw error;
  }
};

const sendEmail = async (to, subject, html, attachments = [], options = {}) => {
  const transport = getEmailTransport();
  const startedAt = Date.now();
  const recipientText = Array.isArray(to) ? to.join(', ') : String(to || '');
  try {
    const recipients = normalizeRecipients(to);
    const messageId = await sendMail({
      to: recipients,
      subject,
      html,
      attachments,
      idempotencyKey: options.idempotencyKey || null,
      workflow: options.workflow || 'email'
    });
    logger.info('Email accepted by provider.', {
      event: 'email_accepted',
      provider: transport,
      to: recipients.map(maskEmail).join(', '),
      recipientCount: recipients.length,
      subject: String(subject || '').slice(0, 120),
      messageId,
      durationMs: Date.now() - startedAt
    });
    // Provider acceptance is not final inbox delivery. Tracking is stored in EmailDelivery.
    return { success: true, status: 'accepted', messageId, provider: transport, recipientCount: recipients.length };
  } catch (error) {
    const meta = errorMeta(error);
    logger.error('Email delivery failed.', {
      event: 'email_failed',
      provider: transport,
      to: maskEmail(recipientText),
      subject: String(subject || '').slice(0, 120),
      durationMs: Date.now() - startedAt,
      error: meta
    });
    return {
      success: false,
      status: 'failed',
      error: meta.message,
      errorCode: meta.code,
      retryable: meta.retryable,
      provider: transport
    };
  }
};

const isTransportConfigured = (transport = getEmailTransport()) => {
  if (transport === 'smtp') return Boolean(config.email.host && config.email.user && config.email.password);
  if (transport === 'gmail_api') return isGmailApiConfigured() && Boolean(parseSender('gmail_api').email);
  if (transport === 'resend') return Boolean(config.email.resendApiKey && parseSender('resend').email);
  if (transport === 'sendgrid') return Boolean(config.email.sendgridApiKey && parseSender('sendgrid').email);
  if (transport === 'brevo') return Boolean(config.email.apiKey && parseSender('brevo').email);
  return false;
};

const verifyProviderApi = async (transport) => {
  if (transport === 'gmail_api') {
    await getGmailAccessToken(true);
    return;
  }
  const configs = {
    resend: {
      url: config.email.resendVerifyUrl,
      headers: { accept: 'application/json', authorization: `Bearer ${config.email.resendApiKey}` }
    },
    sendgrid: {
      url: config.email.sendgridVerifyUrl,
      headers: { accept: 'application/json', authorization: `Bearer ${config.email.sendgridApiKey}` }
    },
    brevo: {
      url: config.email.brevoVerifyUrl,
      headers: { accept: 'application/json', 'api-key': config.email.apiKey }
    }
  };
  const target = configs[transport];
  if (!target) throw emailError(`Unsupported email transport: ${transport}`, { code: 'EMAIL_NOT_CONFIGURED', provider: transport });
  const { response, data } = await requestProvider(target.url, {
    method: 'GET',
    headers: target.headers
  }, { provider: transport, label: `${transport} verification`, timeoutMs: 10000 });
  if (!response.ok) {
    // A Resend key restricted to sending only cannot list domains, but it can send email.
    // Delivery status is then confirmed by webhooks or a full-access key.
    if (transport === 'resend' && response.status === 401 && /restricted/i.test(String(data?.message || ''))) {
      logger.warn('Resend API key is send-only. Sending is enabled; delivery status needs webhooks or a full-access key.', {
        event: 'email_verify',
        provider: 'resend',
        permission: 'send_only'
      });
      return { permission: 'send_only' };
    }
    throw emailError(describeHttpError(data, `${transport} verification failed (${response.status})`), {
      provider: transport,
      code: 'EMAIL_VERIFY_FAILED'
    });
  }
  return { permission: 'full' };
};

// Verifies the active transport without sending an email or logging secrets.
const verifyEmailTransport = async () => {
  const transport = getEmailTransport();
  const sender = parseSender(transport).email || null;
  if (!isTransportConfigured(transport)) {
    const info = { ok: false, transport, sender, reason: 'not_configured' };
    logger.warn('Email transport is not configured.', { event: 'email_verify', ...info });
    return info;
  }
  try {
    if (transport === 'smtp') {
      const ok = await verifyEmailConnection();
      return { ok, transport, sender };
    }
    const details = await verifyProviderApi(transport);
    const info = {
      ok: true,
      transport,
      sender,
      ...(details?.permission === 'send_only'
        ? { permission: 'send_only', deliveryTracking: 'webhook_or_imap' }
        : { permission: 'full' })
    };
    logger.info('Email transport verified successfully.', { event: 'email_verify', ...info });
    return info;
  } catch (error) {
    const info = { ok: false, transport, sender, error: errorMeta(error) };
    logger.error('Email transport verification failed.', { event: 'email_verify', ...info });
    return info;
  }
};

// Safe, secret-free status for health checks and startup logs.
const getEmailStatus = () => {
  const transport = getEmailTransport();
  const isRender = Boolean(process.env.RENDER || process.env.RENDER_SERVICE_ID || process.env.RENDER_EXTERNAL_URL);
  return {
    transport,
    configured: isTransportConfigured(transport),
    smtpBlockedOnRenderFree: Boolean(isRender && transport === 'smtp'),
    senderEmailAvailable: Boolean(parseSender(transport).email)
  };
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
  return sendEmail(user.email, `Welcome to ${config.platform.name}`, html, [], {
    idempotencyKey: hashIdempotencyKey('welcome', user.email, user._id || user.name || ''),
    workflow: 'welcome'
  });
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
  return sendEmail(user.email, `Order Confirmation - ${order.orderId}`, html, [], {
    idempotencyKey: hashIdempotencyKey('order_confirmation', user.email, order.orderId),
    workflow: 'order_confirmation'
  });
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
  return sendEmail(user.email, 'Seller Account Update', html, [], {
    idempotencyKey: hashIdempotencyKey('seller_update', user.email, seller?._id || seller?.id || '', status),
    workflow: 'seller_update'
  });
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
  return sendEmail(user.email, `${plan.name} Subscription Activated`, html, [], {
    idempotencyKey: hashIdempotencyKey('subscription_purchase', user.email, plan.name, subscription.startDate),
    workflow: 'subscription_purchase'
  });
};

const sendSubscriptionExpiryEmail = async (user, subscription) => {
  const html = buildTemplate('Subscription Expiring Soon', `
    <p>Hi ${user.name},</p>
    <p>Your <strong>${subscription.planName}</strong> subscription is expiring on <strong>${new Date(subscription.endDate).toLocaleDateString()}</strong>.</p>
    <p>Renew now to avoid losing access to your features.</p>
    <a href="${config.urls.seller}/subscription" class="btn">Renew Subscription</a>
  `);
  return sendEmail(user.email, 'Subscription Expiring Soon', html, [], {
    idempotencyKey: hashIdempotencyKey('subscription_expiry', user.email, subscription.planName, subscription.endDate),
    workflow: 'subscription_expiry'
  });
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
  return sendEmail(user.email, `Password Reset Request - ${config.platform.name}`, html, [], {
    idempotencyKey: hashIdempotencyKey('password_reset', user.email, resetToken),
    workflow: 'password_reset'
  });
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
    }],
    {
      idempotencyKey: hashIdempotencyKey('subscription_invoice', recipient.email, invoice.invoiceNumber),
      workflow: 'subscription_invoice'
    }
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
  return sendEmail(email, 'Your Admin Registration OTP', html, [], {
    idempotencyKey: hashIdempotencyKey('admin_otp', email, otp),
    workflow: 'admin_registration_otp'
  });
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
  return sendEmail(email, 'Your Admin Panel Account Has Been Created Successfully.', html, [], {
    idempotencyKey: hashIdempotencyKey('admin_credentials', email, username),
    workflow: 'admin_credentials'
  });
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

  const transport = getEmailTransport();
  const startedAt = Date.now();
  try {
    const messageId = await sendMail({
      to,
      subject,
      text,
      html,
      workflow: 'order_invoice',
      attachments: [
        {
          filename: `invoice-${invoiceNumber}.pdf`,
          content: pdfBuffer,
          contentType: 'application/pdf'
        }
      ]
    });
    logger.info('Order invoice email accepted by provider.', {
      event: 'email_accepted',
      provider: transport,
      to: maskEmail(to),
      subject,
      messageId,
      durationMs: Date.now() - startedAt
    });
    return { success: true, status: 'accepted', messageId, provider: transport };
  } catch (error) {
    const meta = errorMeta(error);
    logger.error('Order invoice email delivery failed.', {
      event: 'email_failed',
      provider: transport,
      to: maskEmail(to),
      subject,
      durationMs: Date.now() - startedAt,
      error: meta
    });
    return { success: false, status: 'failed', error: meta.message, errorCode: meta.code, provider: transport };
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
  const supportEmail = escapeHtml(config?.email?.supportEmail || config?.admin?.supportEmail || 'support@email.ravi.com');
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
  return sendEmail(user.email, 'Congratulations! Your Seller KYC Has Been Approved', html, [], {
    idempotencyKey: hashIdempotencyKey('kyc_approval', user.email, seller?._id || seller?.id || '', approvalDate || ''),
    workflow: 'seller_kyc_approval'
  });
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
  const supportEmail = escapeHtml(config?.email?.supportEmail || config?.admin?.supportEmail || 'support@email.ravi.com');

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
  return sendEmail(to, subject, html, [], {
    idempotencyKey: hashIdempotencyKey('video_kyc', to, session?._id || session?.id || '', outcome),
    workflow: 'video_kyc_outcome'
  });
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
    companySettings?.email || config.email?.supportEmail || config.admin?.supportEmail || 'support@email.ravi.com'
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
    `Support: ${companySettings?.email || config.email?.supportEmail || 'support@email.ravi.com'}${companySettings?.phone ? ` | ${companySettings.phone}` : ''}`,
    `© ${new Date().getFullYear()} ${companySettings?.companyName || config.platform.name}`
  ].join('\n');

  const transport = getEmailTransport();
  const startedAt = Date.now();
  try {
    const messageId = await sendMail({ to: email, subject, html, text, workflow: isReset ? 'delivery_partner_password_reset' : 'delivery_partner_credentials' });
    // Security: never log plaintext password or credentials
    logger.info('Delivery man credentials email accepted by provider.', {
      event: 'email_accepted',
      provider: transport,
      to: maskEmail(email),
      subject,
      messageId,
      durationMs: Date.now() - startedAt
    });
    return { success: true, status: 'accepted', messageId, provider: transport };
  } catch (error) {
    const meta = errorMeta(error);
    logger.error('Delivery man credentials email delivery failed.', {
      event: 'email_failed',
      provider: transport,
      to: maskEmail(email),
      subject,
      durationMs: Date.now() - startedAt,
      error: meta
    });
    return { success: false, status: 'failed', error: meta.message, errorCode: meta.code, provider: transport };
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
  return sendEmail(user.email, `Delivery OTP for order ${orderLabel}`, html, [], {
    idempotencyKey: hashIdempotencyKey('delivery_otp', user.email, orderLabel, otp),
    workflow: 'delivery_otp'
  });
};

module.exports = {
  sendEmail,
  getEmailTransport,
  getEmailStatus,
  verifyEmailTransport,
  isTransportConfigured,
  parseSender,
  sendViaGmailApi,
  sendViaBrevoApi,
  sendViaResendApi,
  sendViaSendGridApi,
  normalizeRecipients,
  hashIdempotencyKey,
  retrieveResendEmailStatus,
  syncResendDeliveryStatus,
  applyResendWebhookEvent,
  resendStatusFromEvent,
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
    return sendEmail(email, 'Your Password Reset OTP', html, [], {
      idempotencyKey: hashIdempotencyKey('password_reset_otp', email, otp),
      workflow: 'password_reset_otp'
    });
  }
};
