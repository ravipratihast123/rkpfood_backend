/**
 * @file email_service_unit.js
 * @description Unit checks for email failure handling, provider acceptance checks,
 * Gmail API HTTPS/OAuth2 transport, secret redaction and transport selection.
 * No real email is sent and no network call is made (fetch and SMTP are stubbed).
 *
 * Run with: node tests/email_service_unit.js
 */
const assert = require('assert');
const config = require('../src/config');
const { transporter } = require('../src/config/email');
const emailService = require('../src/services/email.service');

const snapshot = JSON.parse(JSON.stringify(config.email));
const originalSendMail = transporter.sendMail.bind(transporter);
const originalFetch = global.fetch;

const restore = () => {
  Object.assign(config.email, JSON.parse(JSON.stringify(snapshot)));
  transporter.sendMail = originalSendMail;
  global.fetch = originalFetch;
};

const results = [];
const test = async (name, fn) => {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log(`PASS | ${name}`);
  } catch (error) {
    results.push({ name, pass: false, error: error.message });
    console.log(`FAIL | ${name} | ${error.message}`);
  } finally {
    restore();
  }
};

const fakeResponse = ({ ok = true, status = 200, body = {}, headers = {} } = {}) => ({
  ok,
  status,
  headers: { get: (key) => headers[String(key).toLowerCase()] || null },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
});

const run = async () => {
  await test('SMTP auth failure returns failed status, code and no secret', async () => {
    config.email.provider = 'smtp';
    config.email.user = 'unit@example.com';
    config.email.password = 'super-secret-app-password';
    transporter.sendMail = async () => {
      const error = new Error(`535 auth failed for secret ${config.email.password}`);
      error.code = 'EAUTH';
      error.command = 'AUTH PLAIN';
      throw error;
    };
    const result = await emailService.sendEmail('someone@example.com', 'Failure test', '<p>x</p>');
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.status, 'failed');
    assert.strictEqual(result.errorCode, 'EAUTH');
    assert.strictEqual(result.provider, 'smtp');
    assert.ok(!String(result.error).includes('super-secret-app-password'));
    assert.ok(!String(result.error).includes('delivered'));
  });

  await test('SMTP rejected recipient is a failure', async () => {
    config.email.provider = 'smtp';
    config.email.user = 'unit@example.com';
    config.email.password = 'unit-app-password';
    transporter.sendMail = async () => ({ accepted: [], rejected: ['someone@example.com'], messageId: '<m@test>' });
    const result = await emailService.sendEmail('someone@example.com', 'Reject test', '<p>x</p>');
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, 'SMTP_RECIPIENT_REJECTED');
  });

  await test('SMTP response without messageId is not reported as success', async () => {
    config.email.provider = 'smtp';
    config.email.user = 'unit@example.com';
    config.email.password = 'unit-app-password';
    transporter.sendMail = async () => ({ accepted: ['someone@example.com'], rejected: [], messageId: undefined });
    const result = await emailService.sendEmail('someone@example.com', 'No id test', '<p>x</p>');
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, 'EMAIL_ACCEPTANCE_UNCONFIRMED');
  });

  await test('SMTP accepted message returns accepted status and messageId', async () => {
    config.email.provider = 'smtp';
    config.email.user = 'unit@example.com';
    config.email.password = 'unit-app-password';
    transporter.sendMail = async () => ({ accepted: ['someone@example.com'], rejected: [], messageId: '<unit@test>' });
    const result = await emailService.sendEmail('someone@example.com', 'Success test', '<p>x</p>');
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.status, 'accepted');
    assert.strictEqual(result.messageId, '<unit@test>');
    assert.strictEqual(result.provider, 'smtp');
  });

  await test('Invalid recipient is rejected before sending', async () => {
    config.email.provider = 'smtp';
    let called = false;
    transporter.sendMail = async () => { called = true; return {}; };
    const result = await emailService.sendEmail('not-an-email', 'Bad recipient', '<p>x</p>');
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, 'EMAIL_INVALID_RECIPIENT');
    assert.strictEqual(called, false);
  });

  await test('Resend/Brevo/SendGrid HTTP 200 without provider id fails', async () => {
    config.email.resendApiKey = 're_test_key';
    config.email.resendFrom = 'sender@example.com';
    config.email.apiKey = 'brevo_test_key';
    config.email.brevoSenderEmail = 'sender@example.com';
    config.email.sendgridApiKey = 'sg_test_key';
    config.email.sendgridFrom = 'sender@example.com';
    global.fetch = async () => fakeResponse({ ok: true, status: 200, body: {} });

    for (const [provider, fn] of [
      ['resend', emailService.sendViaResendApi],
      ['brevo', emailService.sendViaBrevoApi],
      ['sendgrid', emailService.sendViaSendGridApi]
    ]) {
      await assert.rejects(
        () => fn('someone@example.com', 'Missing id', '<p>x</p>', [], 'text'),
        (error) => error.code === 'EMAIL_ACCEPTANCE_UNCONFIRMED' && error.provider === provider
      );
    }
  });

  await test('Resend supports multiple recipients and sends Idempotency-Key', async () => {
    config.email.resendApiKey = 're_unit_key';
    config.email.resendFrom = 'R.K.P Food <noreply@email.ravi.com>';
    let captured = null;
    global.fetch = async (url, options) => {
      captured = { url: String(url), options };
      return fakeResponse({ ok: true, status: 200, body: { id: 'resend-unit-1' } });
    };
    const id = await emailService.sendViaResendApi(
      ['a@example.com', 'b@example.com'],
      'Multi recipient',
      '<p>x</p>',
      [],
      'text',
      { idempotencyKey: 'unit-idem-key' }
    );
    assert.strictEqual(id, 'resend-unit-1');
    const payload = JSON.parse(captured.options.body);
    assert.deepStrictEqual(payload.to, ['a@example.com', 'b@example.com']);
    assert.strictEqual(captured.options.headers['idempotency-key'], 'unit-idem-key');
    assert.ok(captured.options.headers.authorization === 'Bearer re_unit_key');
  });

  await test('Resend API rejection is returned as failure without false success', async () => {
    config.email.provider = 'resend';
    config.email.resendApiKey = 're_unit_key';
    config.email.resendFrom = 'sender@example.com';
    global.fetch = async () => fakeResponse({
      ok: false,
      status: 422,
      body: { statusCode: 422, message: 'The gmail.com domain is not verified.', name: 'validation_error' }
    });
    const result = await emailService.sendEmail('someone@example.com', 'Rejected sender', '<p>x</p>');
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.status, 'failed');
    assert.strictEqual(result.errorCode, 'EMAIL_PROVIDER_REJECTED');
    assert.ok(result.error.includes('not verified'));
  });

  await test('Recipient normalization supports arrays, commas and rejects invalid addresses', async () => {
    assert.deepStrictEqual(
      emailService.normalizeRecipients(['A@example.com', 'b@example.com, a@example.com']),
      ['a@example.com', 'b@example.com']
    );
    assert.throws(() => emailService.normalizeRecipients(['ok@example.com', 'bad-email']), /Invalid recipient/);
  });

  await test('Resend webhook Svix signature verification and status mapping', async () => {
    const crypto = require('crypto');
    const { verifyResendWebhookSignature } = require('../src/controllers/webhook.controller');
    const rawSecret = crypto.randomBytes(24).toString('base64');
    const secret = `whsec_${rawSecret}`;
    const id = 'msg_unit_resend';
    const timestamp = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({ type: 'email.delivered', data: { email_id: 'email-unit-1' } });
    const signature = crypto.createHmac('sha256', Buffer.from(rawSecret, 'base64'))
      .update(`${id}.${timestamp}.${body}`)
      .digest('base64');
    const req = {
      headers: { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` },
      rawBody: Buffer.from(body, 'utf8')
    };
    assert.strictEqual(verifyResendWebhookSignature(req, secret), true);
    assert.strictEqual(verifyResendWebhookSignature({ ...req, headers: { ...req.headers, 'svix-signature': 'v1,invalid' } }, secret), false);
    assert.strictEqual(verifyResendWebhookSignature(req, ''), false);
    assert.strictEqual(emailService.resendStatusFromEvent('email.delivered'), 'delivered');
    assert.strictEqual(emailService.resendStatusFromEvent('email.bounced'), 'bounced');
    assert.strictEqual(emailService.resendStatusFromEvent('email.failed'), 'failed');
    assert.strictEqual(emailService.resendStatusFromEvent('email.unknown_event'), 'unknown');
  });

  await test('Gmail API HTTPS OAuth2 sends MIME with PDF attachment and requires id', async () => {
    config.email.gmailApi.clientId = 'unit-client-id';
    config.email.gmailApi.clientSecret = 'unit-client-secret';
    config.email.gmailApi.refreshToken = 'unit-refresh-token';
    config.email.gmailApi.senderEmail = 'sender@gmail.com';
    const calls = [];
    global.fetch = async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).includes('oauth2.googleapis.com')) {
        return fakeResponse({ ok: true, status: 200, body: { access_token: 'unit-access-token', expires_in: 3600 } });
      }
      return fakeResponse({ ok: true, status: 200, body: { id: 'gmail-unit-msg-1', threadId: 'thread-1' } });
    };

    const messageId = await emailService.sendViaGmailApi(
      'someone@example.com',
      'Gmail API unit test',
      '<p>Hello from Gmail API</p>',
      [{ filename: 'invoice-test.pdf', content: Buffer.from('%PDF-1.4 unit test'), contentType: 'application/pdf' }],
      'Plain text body'
    );
    assert.strictEqual(messageId, 'gmail-unit-msg-1');
    assert.strictEqual(calls.length, 2);
    assert.ok(calls[0].options.body.includes('grant_type=refresh_token'));
    assert.ok(calls[1].options.headers.authorization === 'Bearer unit-access-token');
    const payload = JSON.parse(calls[1].options.body);
    const decoded = Buffer.from(payload.raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    assert.ok(decoded.includes('To: someone@example.com'));
    assert.ok(decoded.includes('Subject: Gmail API unit test'));
    assert.ok(decoded.includes('invoice-test.pdf'));
    assert.ok(decoded.includes('application/pdf'));

    // Empty HTTP 200 body without id must fail.
    config.email.gmailApi.clientId = 'unit-client-id-2';
    calls.length = 0;
    global.fetch = async (url) => {
      calls.push({ url: String(url) });
      if (String(url).includes('oauth2.googleapis.com')) {
        return fakeResponse({ ok: true, status: 200, body: { access_token: 'token-2', expires_in: 3600 } });
      }
      return fakeResponse({ ok: true, status: 200, body: {} });
    };
    await assert.rejects(
      () => emailService.sendViaGmailApi('someone@example.com', 'No id', '<p>x</p>'),
      (error) => error.code === 'EMAIL_ACCEPTANCE_UNCONFIRMED' && error.provider === 'gmail_api'
    );
  });

  await test('Gmail token error redacts client secret', async () => {
    config.email.gmailApi.clientId = 'unit-client-id-3';
    config.email.gmailApi.clientSecret = 'very-secret-client-secret';
    config.email.gmailApi.refreshToken = 'unit-refresh-token-3';
    config.email.gmailApi.senderEmail = 'sender@gmail.com';
    global.fetch = async () => fakeResponse({
      ok: false,
      status: 400,
      body: { error: 'invalid_grant', error_description: 'Bad token for very-secret-client-secret' }
    });
    await assert.rejects(
      () => emailService.sendViaGmailApi('someone@example.com', 'Token error', '<p>x</p>'),
      (error) => error.code === 'EMAIL_AUTH_FAILED' && !error.message.includes('very-secret-client-secret')
    );
  });

  await test('Transport selection prefers Gmail API HTTPS when configured', async () => {
    config.email.provider = '';
    config.email.gmailApi.clientId = '';
    config.email.gmailApi.clientSecret = '';
    config.email.gmailApi.refreshToken = '';
    config.email.resendApiKey = '';
    config.email.sendgridApiKey = '';
    config.email.apiKey = '';
    assert.strictEqual(emailService.getEmailTransport(), 'smtp');

    config.email.gmailApi.clientId = 'id';
    config.email.gmailApi.clientSecret = 'secret';
    config.email.gmailApi.refreshToken = 'refresh';
    assert.strictEqual(emailService.getEmailTransport(), 'gmail_api');

    config.email.provider = 'smtp';
    assert.strictEqual(emailService.getEmailTransport(), 'smtp');
    config.email.provider = 'gmail_api';
    assert.strictEqual(emailService.getEmailTransport(), 'gmail_api');
  });

  await test('Email status exposes no secrets', async () => {
    config.email.password = 'never-print-this-password';
    config.email.resendApiKey = 'never-print-this-key';
    const status = JSON.stringify(emailService.getEmailStatus());
    assert.ok(!status.includes('never-print-this-password'));
    assert.ok(!status.includes('never-print-this-key'));
  });

  const passed = results.filter((item) => item.pass).length;
  console.log(`\nSUMMARY: ${passed}/${results.length} email unit checks passed`);
  if (passed !== results.length) process.exit(1);
};

run().catch((error) => {
  console.error('EMAIL UNIT TEST FATAL:', error.message);
  restore();
  process.exit(1);
});
