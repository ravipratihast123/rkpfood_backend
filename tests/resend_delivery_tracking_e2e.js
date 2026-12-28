/**
 * @file resend_delivery_tracking_e2e.js
 * @description Live Resend acceptance tracking + signed Resend webhook status updates.
 * Sends one real test email through Resend, verifies the EmailDelivery record,
 * posts signed webhook events to /api/v1/webhooks/resend, checks duplicate
 * idempotency and cleans up the test records.
 *
 * Required env: RESEND_API_KEY, RESEND_FROM (or EMAIL_FROM), EMAIL_TEST_RECIPIENT.
 * Run with: node tests/resend_delivery_tracking_e2e.js
 */
const crypto = require('crypto');
const http = require('http');
const mongoose = require('mongoose');
const config = require('../src/config');
const app = require('../src/app');
const emailService = require('../src/services/email.service');
const EmailDelivery = require('../src/models/emailDelivery.model');
const WebhookEvent = require('../src/models/webhookEvent.model');

const results = [];
const record = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name} | ${detail}`);
};

const request = (baseUrl, method, path, body, headers = {}) => new Promise((resolve, reject) => {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  const url = new URL(path, baseUrl);
  const req = http.request(url, {
    method,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
      ...headers
    }
  }, (res) => {
    const chunks = [];
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let data = null;
      try { data = JSON.parse(raw); } catch (_) { data = { raw }; }
      resolve({ status: res.statusCode, data });
    });
  });
  req.on('error', reject);
  req.write(payload);
  req.end();
});

const signSvix = (id, timestamp, rawBody, secret) => {
  const key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
  return crypto.createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest('base64');
};

async function run() {
  const recipient = process.env.EMAIL_TEST_RECIPIENT;
  if (!recipient) throw new Error('EMAIL_TEST_RECIPIENT is required.');
  if (config.email.provider !== 'resend') throw new Error('EMAIL_PROVIDER must be resend for this test.');

  const ts = Date.now();
  const testWorkflow = 'tracking_e2e';
  const subject = `[RKPFood tracking test] ${ts}`;
  const bounceId = `resend_test_bounce_${ts}`;
  const secret = `whsec_${Buffer.from('rkpfood-resend-webhook-test-secret').toString('base64')}`;
  const originalSecret = config.email.resendWebhookSecret;
  const eventIds = [];
  let messageId = null;

  await mongoose.connect(config.mongo.uri, { serverSelectionTimeoutMS: 10000 });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    config.email.resendWebhookSecret = secret;

    // 1. Live send through Resend and accepted delivery tracking.
    const sendResult = await emailService.sendEmail(
      recipient,
      subject,
      '<p>Resend delivery tracking test.</p>',
      [],
      { workflow: testWorkflow, idempotencyKey: `tracking-${ts}` }
    );
    messageId = sendResult.messageId || null;
    record(
      'Resend accepts test email',
      sendResult.success === true && Boolean(messageId),
      `provider=${sendResult.provider}, messageId=${messageId || 'none'}`
    );
    if (!messageId) throw new Error(`Resend send failed: ${sendResult.error || 'no message id'}`);

    const accepted = await EmailDelivery.findOne({ providerMessageId: messageId }).lean();
    record(
      'Accepted delivery is stored in EmailDelivery',
      Boolean(accepted) &&
        accepted.status === 'accepted' &&
        accepted.workflow === testWorkflow &&
        Array.isArray(accepted.recipients) &&
        accepted.recipients.includes(recipient) &&
        Array.isArray(accepted.statusHistory) &&
        accepted.statusHistory.some((h) => h.status === 'accepted'),
      `status=${accepted?.status}, workflow=${accepted?.workflow}, history=${accepted?.statusHistory?.length || 0}`
    );

    // 2. Signed email.delivered webhook updates the record.
    const deliveredBody = JSON.stringify({
      type: 'email.delivered',
      created_at: new Date().toISOString(),
      data: { email_id: messageId, to: [recipient], subject }
    });
    const deliveredEventId = `msg_test_delivered_${ts}`;
    eventIds.push(deliveredEventId);
    const deliveredTs = Math.floor(Date.now() / 1000);
    const deliveredHeaders = {
      'svix-id': deliveredEventId,
      'svix-timestamp': String(deliveredTs),
      'svix-signature': `v1,${signSvix(deliveredEventId, deliveredTs, deliveredBody, secret)}`
    };
    const deliveredRes = await request(baseUrl, 'POST', '/api/v1/webhooks/resend', deliveredBody, deliveredHeaders);
    const afterDelivered = await EmailDelivery.findOne({ providerMessageId: messageId }).lean();
    record(
      'Signed Resend webhook marks email delivered',
      deliveredRes.status === 200 &&
        afterDelivered?.status === 'delivered' &&
        afterDelivered?.lastEvent === 'email.delivered' &&
        Boolean(afterDelivered?.deliveredAt) &&
        afterDelivered?.statusHistory?.some((h) => h.status === 'delivered' && h.eventId === deliveredEventId),
      `HTTP ${deliveredRes.status}, status=${afterDelivered?.status}, lastEvent=${afterDelivered?.lastEvent}`
    );

    // 3. Duplicate svix-id is ignored, history does not grow.
    const historyBeforeDuplicate = afterDelivered?.statusHistory?.length || 0;
    const duplicateRes = await request(baseUrl, 'POST', '/api/v1/webhooks/resend', deliveredBody, deliveredHeaders);
    const afterDuplicate = await EmailDelivery.findOne({ providerMessageId: messageId }).lean();
    record(
      'Duplicate Resend webhook is idempotent',
      duplicateRes.status === 200 &&
        duplicateRes.data?.duplicate === true &&
        afterDuplicate?.statusHistory?.length === historyBeforeDuplicate,
      `HTTP ${duplicateRes.status}, duplicate=${duplicateRes.data?.duplicate}, history=${afterDuplicate?.statusHistory?.length}`
    );

    // 4. Invalid signature is rejected without changing delivery status.
    const invalidBody = JSON.stringify({
      type: 'email.bounced',
      created_at: new Date().toISOString(),
      data: { email_id: messageId }
    });
    const invalidEventId = `msg_test_invalid_${ts}`;
    const invalidTs = Math.floor(Date.now() / 1000);
    const invalidRes = await request(baseUrl, 'POST', '/api/v1/webhooks/resend', invalidBody, {
      'svix-id': invalidEventId,
      'svix-timestamp': String(invalidTs),
      'svix-signature': 'v1,invalid-signature'
    });
    const afterInvalid = await EmailDelivery.findOne({ providerMessageId: messageId }).lean();
    record(
      'Invalid Resend webhook signature is rejected',
      invalidRes.status === 400 && afterInvalid?.status === 'delivered',
      `HTTP ${invalidRes.status}, status=${afterInvalid?.status}`
    );

    // 5. Unknown email.bounced event creates/updates a bounced record with error details.
    const bouncedEventId = `msg_test_bounced_${ts}`;
    eventIds.push(bouncedEventId);
    const bouncedBody = JSON.stringify({
      type: 'email.bounced',
      created_at: new Date().toISOString(),
      data: {
        email_id: bounceId,
        to: [recipient],
        subject: 'Bounce tracking test',
        error: { code: 'mailbox_unavailable', message: 'Test mailbox unavailable' }
      }
    });
    const bouncedTs = Math.floor(Date.now() / 1000);
    const bouncedRes = await request(baseUrl, 'POST', '/api/v1/webhooks/resend', bouncedBody, {
      'svix-id': bouncedEventId,
      'svix-timestamp': String(bouncedTs),
      'svix-signature': `v1,${signSvix(bouncedEventId, bouncedTs, bouncedBody, secret)}`
    });
    const bouncedDoc = await EmailDelivery.findOne({ providerMessageId: bounceId }).lean();
    record(
      'Resend bounced webhook updates status and error',
      bouncedRes.status === 200 &&
        bouncedDoc?.status === 'bounced' &&
        Boolean(bouncedDoc?.failedAt) &&
        bouncedDoc?.error?.code === 'mailbox_unavailable',
      `HTTP ${bouncedRes.status}, status=${bouncedDoc?.status}, errorCode=${bouncedDoc?.error?.code}`
    );

    // 6. Missing webhook secret returns 503.
    config.email.resendWebhookSecret = '';
    const notConfiguredRes = await request(baseUrl, 'POST', '/api/v1/webhooks/resend', deliveredBody, deliveredHeaders);
    record(
      'Resend webhook without configured secret returns 503',
      notConfiguredRes.status === 503,
      `HTTP ${notConfiguredRes.status}, code=${notConfiguredRes.data?.code}`
    );

    const passed = results.filter((r) => r.pass).length;
    console.log(`\nSUMMARY: ${passed}/${results.length} Resend delivery tracking checks passed`);
    if (passed !== results.length) process.exitCode = 1;
  } finally {
    config.email.resendWebhookSecret = originalSecret;
    if (messageId) await EmailDelivery.deleteMany({ providerMessageId: { $in: [messageId, bounceId] } }).catch(() => {});
    await EmailDelivery.deleteMany({ providerMessageId: bounceId }).catch(() => {});
    const cleanupEventIds = [...eventIds, `msg_test_invalid_${ts}`, `msg_test_delivered_${ts}`];
    await WebhookEvent.deleteMany({ eventId: { $in: cleanupEventIds } }).catch(() => {});
    server.close();
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error('RESEND TRACKING E2E FATAL:', err.message);
  process.exit(1);
});
