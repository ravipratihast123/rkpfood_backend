# Email delivery setup (Render + Gmail)

## Why Gmail SMTP fails on Render Free

Render Free blocks outbound SMTP ports 25, 465 and 587. Gmail SMTP uses 587 or 465, so it cannot connect from a Render Free web service. Changing the SMTP port, DNS, TLS settings or Gmail password will not fix this network block.

The backend keeps all existing email templates, PDF attachments, OTP flows, KYC mails, delivery OTP mails, invoices and APIs. Only the email transport setup is hardened.

## Option A: Gmail API over HTTPS (works on Render Free)

Gmail API uses HTTPS port 443 with OAuth2. It sends from the same Gmail account and does not use SMTP ports.

1. Create a Google Cloud project and enable **Gmail API**.
2. Create an OAuth client (Desktop app) and note `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET`.
3. Create a refresh token for the sender Gmail account with scope `https://www.googleapis.com/auth/gmail.send`. One way is the Google OAuth 2.0 Playground with your own OAuth client ID and secret; exchange the authorization code for refresh token.
4. Set these Render environment variables (Render Dashboard -> your service -> Environment):

```env
NODE_ENV=production
EMAIL_PROVIDER=gmail_api
GMAIL_CLIENT_ID=...
GMAIL_CLIENT_SECRET=...
GMAIL_REFRESH_TOKEN=...
GMAIL_SENDER_EMAIL=your-email@gmail.com
SMTP_FROM="R.K.P Food <your-email@gmail.com>"
```

5. Redeploy the backend. Check `GET https://rkpfood-backend-5.onrender.com/api/v1/health`:
   - `emailTransport` must be `gmail_api`
   - `emailConfigured` must be `true`
   - `smtpBlockedOnRenderFree` must be `false`

Do not put these values in Flutter apps, frontend code, GitHub or logs.

## Option B: Keep Gmail SMTP (requires Render paid compute)

If Gmail SMTP must stay mandatory, the backend must run on a Render paid instance. Render paid instances allow outbound SMTP ports 465/587. Render Free is not supported for Gmail SMTP.

Set these Render environment variables:

```env
NODE_ENV=production
EMAIL_PROVIDER=smtp
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your-email@gmail.com
SMTP_PASSWORD=your-16-character-gmail-app-password
SMTP_FROM="R.K.P Food <your-email@gmail.com>"
```

Use a Gmail App Password with 2-Step Verification enabled. Do not use the normal Gmail account password.

## Option C: Brevo over HTTPS (optional fallback when email.ravi.com is not verified)

Brevo uses HTTPS port 443, so it works on Render Free. You do not need to verify `email.ravi.com` to send email with Brevo. You only need to verify one sender email address.

1. Create or log in to Brevo.
2. Open **Senders, Domains & Dedicated IPs** -> **Senders**.
3. Add sender name `R.K.P Food` and a sender email address you can access.
4. Open the verification email from Brevo and click the verification link.
5. Open **SMTP & API** -> **API Keys** and create a v3 API key.
6. Set these Render environment variables:

```env
NODE_ENV=production
EMAIL_PROVIDER=brevo
BREVO_API_KEY=xkeysib-...
BREVO_SENDER_EMAIL=your-verified-sender@gmail.com
BREVO_SENDER_NAME=R.K.P Food
SUPPORT_EMAIL=support@email.ravi.com
```

7. Redeploy the backend. Check `GET https://rkpfood-backend-5.onrender.com/api/v1/health`:
   - `emailTransport` must be `brevo`
   - `emailConfigured` must be `true`
   - `smtpBlockedOnRenderFree` must be `false`
8. Send a forgot-password OTP to a test customer email and confirm it arrives.

With `EMAIL_PROVIDER=brevo`, OTP, order, invoice and KYC emails all use Brevo. `RESEND_FROM` and `EMAIL_FROM` are ignored while the provider is Brevo.

## Option D: Resend (current provider) and SendGrid

The current provider is Resend. It uses HTTPS port 443, so it works on Render Free. Set `EMAIL_PROVIDER=resend` and the matching API key and verified sender variables. SendGrid is also supported.

For Resend:

```env
EMAIL_PROVIDER=resend
RESEND_API_KEY=...
RESEND_FROM="R.K.P Food <noreply@email.ravi.com>"
# EMAIL_FROM is accepted as an alias for RESEND_FROM.
EMAIL_FROM="R.K.P Food <noreply@email.ravi.com>"
SUPPORT_EMAIL=support@email.ravi.com
```

Verify the `email.ravi.com` domain in Resend and add the DNS records shown in the Resend dashboard. Then `noreply@email.ravi.com` can send OTP, order, invoice and KYC emails to all customers. `support@email.ravi.com` is the public support address used in email templates, PDFs and app screens.

### Resend delivery status tracking

The backend stores provider acceptance in the `EmailDelivery` collection and updates it from Resend webhooks. It does not change existing business schemas.

Set this Render environment variable from the Resend webhook signing secret (it starts with `whsec_`):

```env
RESEND_WEBHOOK_SECRET=whsec_...
```

Create the webhook in the Resend dashboard with this URL:

```text
https://rkpfood-backend-5.onrender.com/api/v1/webhooks/resend
```

Subscribe it to these events:

```text
email.sent
email.delivered
email.delivery_delayed
email.bounced
email.complained
email.failed
email.suppressed
email.canceled
email.opened
email.clicked
```

The webhook endpoint verifies the Svix signature with `RESEND_WEBHOOK_SECRET`, checks timestamp tolerance, and uses `WebhookEvent` for event-level idempotency. Duplicate deliveries return HTTP 200 and do not update status twice. Each update appends to `EmailDelivery.statusHistory` and sets `status`, `lastEvent`, `deliveredAt`, `failedAt` or `sentAt` as applicable.

The supplied Resend API key is send-only. Sending works, but delivery status cannot be read through `GET /emails/:id` with that key. Use the webhook for production tracking. A full-access key can use `syncResendDeliveryStatus` for manual checks.

Update these Render environment variables when you deploy the domain change:

```env
EMAIL_PROVIDER=resend
RESEND_FROM="R.K.P Food <noreply@email.ravi.com>"
EMAIL_FROM="R.K.P Food <noreply@email.ravi.com>"
SUPPORT_EMAIL=support@email.ravi.com
RESEND_WEBHOOK_SECRET=whsec_...
```

### Resend tests

```bash
# Failure handling, provider acceptance checks, Resend webhook signature/status mapping
node tests/email_service_unit.js

# Sends all 18 existing email workflows and verifies Gmail inbox receipt over IMAP
node tests/email_delivery_e2e.js

# Live Resend acceptance plus signed webhook delivery/bounce tracking
node tests/resend_delivery_tracking_e2e.js
```

`tests/resend_delivery_tracking_e2e.js` needs `EMAIL_TEST_RECIPIENT` set to the Resend account owner email. It sends one real test email, checks the `EmailDelivery` record, posts signed webhook events, checks duplicate idempotency and cleans up its test records.

## Security fix: leaked example credentials

`backend/.env.example` previously contained real credentials, including the Gmail App Password. It has been replaced with placeholders. Because the old file exists in Git history:

- Revoke the old Gmail App Password in Google Account -> Security -> App passwords.
- Create a new App Password (for SMTP) or new OAuth refresh token (for Gmail API) and update only Render/local `.env`.
- Rotate any other credentials that were present in the old `.env.example` (Firebase private key, Cloudinary keys, Razorpay secret, JWT secrets).
- Keep `backend/.env` untracked. Never commit real environment values.

## Error logging and acceptance behavior

- Startup logs show the selected transport, sender, and whether it is configured. No passwords or tokens are logged.
- Connection verification runs at startup and is logged with structured fields.
- `sendEmail` returns `success: false` with an error code for SMTP auth errors, rejected recipients, missing provider message IDs and network/timeouts.
- `success: true` means the provider accepted the message and returned a message ID. It does not mean the recipient's inbox received it. Check provider bounce/spam reports and the destination inbox for final receipt.
- `GET /api/v1/health` shows `emailTransport`, `emailConfigured` and `smtpBlockedOnRenderFree`.

## Tests

Run from `backend/`:

```bash
# Failure handling, provider acceptance checks, Gmail API HTTPS transport (no network)
node tests/email_service_unit.js

# Sends all 18 existing email workflows and verifies Gmail inbox receipt over IMAP
node tests/email_delivery_e2e.js
```

The end-to-end test uses the active transport. With Gmail SMTP it also logs into `imap.gmail.com:993` with `SMTP_USER`/`SMTP_PASSWORD` and checks each `Message-ID` in `INBOX`. It sends the test messages to `SMTP_USER` itself. Set `EMAIL_TEST_SKIP_IMAP=1` only if IMAP verification is not possible.

Existing focused scripts remain available:

```bash
node tests/admin_registration_otp_e2e.js
node tests/delivery_man_onboarding_e2e.js
node tests/delivery_otp_email_flow.js
node tests/order_invoice_e2e.js
```
