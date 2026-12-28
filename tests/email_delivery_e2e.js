/**
 * @file email_delivery_e2e.js
 * @description Sends every existing email workflow through the active email transport
 * and verifies real receipt in the destination inbox.
 *
 * Resend mode requires:
 *   EMAIL_TEST_RECIPIENT       destination inbox (required when testing Resend)
 *   EMAIL_TEST_IMAP_USER       inbox IMAP login for independent receipt verification
 *   EMAIL_TEST_IMAP_PASSWORD   inbox IMAP password / App Password
 *   EMAIL_TEST_IMAP_HOST       optional, default imap.gmail.com for Gmail addresses
 * Or a full-access Resend API key, so GET /emails/:id can confirm last_event=delivered.
 *
 * SMTP mode uses SMTP_USER/SMTP_PASSWORD for IMAP verification as before.
 * Set EMAIL_TEST_SKIP_IMAP=1 only for provider-acceptance-only checks.
 *
 * Run with: node tests/email_delivery_e2e.js
 */
const assert = require('assert');
const tls = require('tls');
const config = require('../src/config');
const emailService = require('../src/services/email.service');

const results = [];
const record = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);
};

const imapQuote = (value) => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const connectImap = (host) => new Promise((resolve, reject) => {
  let socket;
  let buffer = '';
  let untagged = [];
  let connected = false;
  const waiters = [];
  const failAll = (error) => {
    while (waiters.length) {
      const waiter = waiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  };
  const api = {
    command: (tag, text, timeoutMs = 20000) => new Promise((cmdResolve, cmdReject) => {
      const timer = setTimeout(() => cmdReject(new Error(`IMAP timeout for ${tag}`)), timeoutMs);
      waiters.push({ resolve: cmdResolve, reject: cmdReject, timer });
      socket.write(`${tag} ${text}\r\n`);
    }),
    takeUntagged: () => {
      const copy = untagged;
      untagged = [];
      return copy;
    },
    close: () => {
      try { socket.write('z9 LOGOUT\r\n'); } catch (_) {}
      socket.end();
    }
  };
  const processLines = () => {
    const lines = buffer.split('\r\n');
    buffer = lines.pop();
    for (const line of lines) {
      const tagMatch = line.match(/^(\S+) (OK|NO|BAD)\b(.*)$/);
      if (tagMatch && waiters.length) {
        const waiter = waiters.shift();
        clearTimeout(waiter.timer);
        if (tagMatch[2] === 'OK') waiter.resolve({ line, rest: tagMatch[3] });
        else waiter.reject(new Error(`IMAP command failed: ${line}`));
      } else {
        untagged.push(line);
      }
    }
  };
  socket = tls.connect({
    host,
    port: 993,
    servername: host,
    timeout: 20000
  });
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buffer += chunk;
    processLines();
    if (!connected && untagged.some((line) => line.startsWith('* OK'))) {
      connected = true;
      resolve(api);
    }
  });
  socket.on('error', (error) => {
    failAll(error);
    if (!connected) reject(error);
  });
  socket.on('timeout', () => {
    const error = new Error('IMAP socket timeout');
    failAll(error);
    socket.destroy();
    if (!connected) reject(error);
  });
});

const parseSearchUids = (lines) => {
  const searchLine = [...lines].reverse().find((line) => line.startsWith('* SEARCH'));
  return searchLine ? searchLine.replace('* SEARCH', '').trim().split(/\s+/).filter(Boolean) : [];
};

const connectInbox = async (imapUser, imapPass, imapHost, log = true) => {
  const imap = await connectImap(imapHost);
  const greeting = imap.takeUntagged();
  if (log) {
    record('IMAP connection greeting', greeting.some((line) => line.startsWith('* OK')), greeting[0] || 'no greeting');
  }
  await imap.command('a1', `LOGIN ${imapQuote(imapUser)} ${imapQuote(imapPass)}`);
  if (log) {
    record('IMAP login', true, `inbox=${imapUser.replace(/(^.).*(@.*$)/, '$1***$2')}`);
  }
  await imap.command('a2', 'SELECT INBOX');
  return imap;
};

const fetchHeaderSubject = async (imap, uid, tag) => {
  imap.takeUntagged();
  await imap.command(tag, `UID FETCH ${uid} (BODY.PEEK[HEADER.FIELDS (SUBJECT FROM MESSAGE-ID)])`);
  const lines = imap.takeUntagged();
  let subject = '';
  let collecting = false;
  for (const line of lines) {
    if (/^Subject:/i.test(line)) {
      subject = line.replace(/^Subject:\s*/i, '');
      collecting = true;
      continue;
    }
    if (collecting) {
      if (/^\s+/.test(line)) subject += ' ' + line.trim();
      else collecting = false;
    }
  }
  return subject.trim();
};

const fetchRawMessage = async (imap, uid, tag) => {
  imap.takeUntagged();
  await imap.command(tag, `UID FETCH ${uid} (BODY.PEEK[])`);
  return imap.takeUntagged().join('\n');
};

const verifyResendInbox = async (items, imapUser, imapPass, imapHost, baselineMax) => {
  const imap = await connectInbox(imapUser, imapPass, imapHost, false);
  try {
    // Wait for all new messages to arrive. Gmail can accept Resend mail in batches.
    const deadline = Date.now() + 300000;
    let newUids = [];
    while (Date.now() < deadline) {
      imap.takeUntagged();
      await imap.command('b2', 'UID SEARCH ALL');
      newUids = parseSearchUids(imap.takeUntagged()).filter((uid) => Number(uid) > baselineMax);
      if (newUids.length >= items.length) break;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    record('IMAP new messages found', newUids.length >= items.length, `new_uids=${newUids.length}, baseline_max=${baselineMax}`);

    const newMail = [];
    for (const uid of newUids) {
      const subject = await fetchHeaderSubject(imap, uid, `h_${uid}`);
      newMail.push({ uid, subject });
    }

    const usedUids = new Set();
    for (const item of items) {
      const wanted = String(item.subject || '').trim().toLowerCase();
      const match = newMail.find((mail) =>
        !usedUids.has(mail.uid) && wanted && mail.subject.trim().toLowerCase() === wanted
      );
      if (!match) {
        record(`Inbox receipt: ${item.name}`, false, `subject not found in INBOX: ${item.subject}`);
        continue;
      }
      usedUids.add(match.uid);
      let attachmentOk = true;
      let attachmentDetail = '';
      if (item.attachments && item.attachments.length) {
        const raw = (await fetchRawMessage(imap, match.uid, `r_${match.uid}`)).toLowerCase();
        for (const filename of item.attachments) {
          const hasType = raw.includes('application/pdf');
          const hasName = raw.includes(String(filename).toLowerCase());
          if (!hasType || !hasName) {
            attachmentOk = false;
            attachmentDetail += ` missing attachment ${filename} (type=${hasType}, name=${hasName});`;
          }
        }
        if (attachmentOk) attachmentDetail = ` PDF attachment verified: ${item.attachments.join(', ')}`;
      }
      record(
        `Inbox receipt: ${item.name}`,
        attachmentOk,
        attachmentOk
          ? `subject matched UID ${match.uid}${attachmentDetail}`
          : `subject matched UID ${match.uid} but${attachmentDetail}`
      );
    }
  } finally {
    imap.close();
  }
};

const verifyMessageIdsInbox = async (items, imapUser, imapPass, imapHost) => {
  const imap = await connectInbox(imapUser, imapPass, imapHost);
  try {
    const pending = new Map(items.map((item) => [item.messageId, item]));
    const usedUids = new Set();
    const deadline = Date.now() + 60000;
    let round = 0;
    while (pending.size && Date.now() < deadline) {
      round += 1;
      for (const [messageId, item] of Array.from(pending.entries())) {
        imap.takeUntagged();
        const tag = `s${round}_${item.index}`;
        await imap.command(tag, `UID SEARCH HEADER "Message-ID" ${imapQuote(messageId)}`);
        const uids = parseSearchUids(imap.takeUntagged());
        for (const uid of uids) {
          if (usedUids.has(uid)) continue;
          imap.takeUntagged();
          await imap.command(`f${round}_${item.index}_${uid}`, `UID FETCH ${uid} (BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])`);
          const headerLines = imap.takeUntagged().join('\n').toLowerCase();
          if (headerLines.includes(String(messageId).toLowerCase())) {
            usedUids.add(uid);
            record(`Inbox receipt: ${item.name}`, true, `Message-ID ${messageId} UID ${uid} header verified`);
            pending.delete(messageId);
            break;
          }
        }
      }
      if (pending.size) await new Promise((resolve) => setTimeout(resolve, 4000));
    }
    for (const item of pending.values()) {
      record(`Inbox receipt: ${item.name}`, false, `not found in INBOX: Message-ID ${item.messageId}`);
    }
  } finally {
    imap.close();
  }
};

const verifyResendStatusApi = async (items) => {
  const pending = new Map(items.map((item) => [item.messageId, item]));
  const deadline = Date.now() + 60000;
  while (pending.size && Date.now() < deadline) {
    for (const [messageId, item] of Array.from(pending.entries())) {
      try {
        const data = await emailService.retrieveResendEmailStatus(messageId);
        if (String(data?.last_event || '').toLowerCase() === 'delivered') {
          record(`Delivery status: ${item.name}`, true, `Resend last_event=delivered id=${messageId}`);
          pending.delete(messageId);
        }
      } catch (error) {
        if (error.code === 'EMAIL_STATUS_PERMISSION_DENIED') {
          record(
            'Independent inbox verification',
            false,
            'Resend key is send-only. Set EMAIL_TEST_IMAP_USER and EMAIL_TEST_IMAP_PASSWORD, or use a full-access Resend key.'
          );
          return;
        }
      }
    }
    if (pending.size) await new Promise((resolve) => setTimeout(resolve, 4000));
  }
  for (const item of pending.values()) {
    record(`Delivery status: ${item.name}`, false, `not delivered via Resend status API: ${item.messageId}`);
  }
};

const main = async () => {
  const activeTransport = emailService.getEmailTransport();
  const status = emailService.getEmailStatus();
  console.log(`Active email transport: ${activeTransport}, configured: ${status.configured}, sender: ${emailService.parseSender(activeTransport).email}`);
  const verification = await emailService.verifyEmailTransport();
  record(
    'Email transport verification',
    verification.ok === true,
    JSON.stringify({
      transport: verification.transport,
      sender: verification.sender,
      permission: verification.permission || null,
      reason: verification.reason || null,
      error: verification.error?.message || null
    })
  );

  const resend = activeTransport === 'resend';
  const senderEmail = emailService.parseSender(activeTransport).email || '';
  const recipient = process.env.EMAIL_TEST_RECIPIENT
    || config.email.user
    || config.email.gmailApi.senderEmail
    || (resend && senderEmail && !/@resend\.dev$/i.test(senderEmail) ? senderEmail : '');
  if (!recipient) {
    throw new Error('EMAIL_TEST_RECIPIENT is required for this email transport test.');
  }
  console.log(`Test recipient: ${recipient.replace(/(^.).*(@.*$)/, '$1***$2')}`);

  const imapUser = process.env.EMAIL_TEST_IMAP_USER || config.email.user;
  const imapPass = process.env.EMAIL_TEST_IMAP_PASSWORD || config.email.password;
  const imapHost = process.env.EMAIL_TEST_IMAP_HOST
    || (imapUser && /gmail\.com$/i.test(imapUser) ? 'imap.gmail.com' : '');
  const imapAvailable = Boolean(imapUser && imapPass && imapHost);

  const verifyOnlyTag = process.env.EMAIL_TEST_VERIFY_ONLY_TAG;
  const tag = verifyOnlyTag || Date.now().toString(36).toUpperCase();
  const otp = String(Date.now()).slice(-6);
  const now = new Date();
  const pdf = Buffer.from('%PDF-1.4\n% RKP Food email test PDF\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  const items = [];

  // Re-verify an already delivered batch without sending any email again.
  if (verifyOnlyTag) {
    if (!resend || !imapAvailable) {
      throw new Error('EMAIL_TEST_VERIFY_ONLY_TAG needs Resend transport and IMAP credentials.');
    }
    const baselineMax = Number(process.env.EMAIL_TEST_BASELINE_UID || 0);
    const expectedNames = [
      ['Generic sendEmail', `[RKP-EmailTest ${tag}] Generic`],
      ['Welcome email', 'Welcome to E-Commerce Platform'],
      ['Order confirmation email', `Order Confirmation - ORD-${tag}`],
      ['Seller approval email', 'Seller Account Update'],
      ['Subscription purchase email', 'Gold Plan Subscription Activated'],
      ['Subscription expiry email', 'Subscription Expiring Soon'],
      ['Refund processed email', 'Refund Processed'],
      ['Password reset link email', 'Password Reset Request - E-Commerce Platform'],
      ['Password reset OTP email', 'Your Password Reset OTP'],
      ['Subscription invoice PDF email', `Invoice SUB-${tag} - E-Commerce Platform`],
      ['Admin registration OTP email', 'Your Admin Registration OTP'],
      ['Admin credentials email', 'Your Admin Panel Account Has Been Created Successfully.'],
      ['Back-in-stock email', 'Test Product is back in stock'],
      ['Order invoice PDF email', `Your Order Invoice - INV-${tag}`],
      ['Seller KYC approval email', 'Congratulations! Your Seller KYC Has Been Approved'],
      ['Video KYC outcome email', 'Video KYC Completed Successfully'],
      ['Delivery partner credentials email', 'Your Delivery Man Account Has Been Created'],
      ['Delivery OTP email', `Delivery OTP for order ORD-${tag}`]
    ];
    const expectedItems = expectedNames.map(([name, subject], index) => ({
      name,
      subject,
      messageId: `verify-only-${index + 1}`,
      attachments: name.includes('invoice PDF')
        ? [name.startsWith('Subscription') ? `invoice-SUB-${tag}.pdf` : `invoice-INV-${tag}.pdf`]
        : [],
      index: index + 1
    }));
    await verifyResendInbox(expectedItems, imapUser, imapPass, imapHost, baselineMax);
    const verifyPassed = results.filter((r) => r.pass).length;
    console.log(`\nSUMMARY: ${verifyPassed}/${results.length} email workflow checks passed`);
    if (verifyPassed !== results.length) {
      console.log('Failures:', results.filter((r) => !r.pass).map((r) => `${r.name}: ${r.detail}`).join('; '));
      process.exit(1);
    }
    return;
  }

  // Spy on Resend POST requests to capture exact subject and attachment filenames sent.
  const originalFetch = global.fetch;
  const resendPayloads = [];
  if (resend) {
    global.fetch = async (url, options) => {
      if (String(url).replace(/\/+$/, '') === String(config.email.resendApiUrl).replace(/\/+$/, '') && String(options?.method || '').toUpperCase() === 'POST') {
        try { resendPayloads.push(JSON.parse(options.body)); } catch (_) {}
      }
      return originalFetch(url, options);
    };
  }

  // Capture the inbox baseline BEFORE sending so sent messages get higher UIDs.
  let resendBaselineMax = 0;
  if (resend && imapAvailable && process.env.EMAIL_TEST_SKIP_IMAP !== '1') {
    const baseImap = await connectInbox(imapUser, imapPass, imapHost);
    try {
      baseImap.takeUntagged();
      await baseImap.command('base1', 'UID SEARCH ALL');
      const baselineUids = parseSearchUids(baseImap.takeUntagged()).map((value) => Number(value) || 0);
      resendBaselineMax = Math.max(0, ...baselineUids);
      record('IMAP baseline captured', true, `max_uid=${resendBaselineMax}`);
    } finally {
      baseImap.close();
    }
  }

  const runWorkflow = async (name, fn) => {
    const before = resendPayloads.length;
    const result = await fn();
    const payload = resendPayloads[before] || null;
    const pass = result?.success === true && result?.status === 'accepted' && Boolean(result?.messageId);
    record(
      name,
      pass,
      pass
        ? `messageId=${result.messageId} provider=${result.provider}${payload ? ` subject="${payload.subject}"` : ''}`
        : `error=${result?.error || 'unknown'} code=${result?.errorCode || 'none'}`
    );
    if (pass) {
      items.push({
        name,
        messageId: result.messageId,
        subject: payload?.subject || null,
        attachments: (payload?.attachments || []).map((a) => a.filename).filter(Boolean),
        index: items.length + 1
      });
    }
  };

  try {
    await runWorkflow('Generic sendEmail', () => emailService.sendEmail(
      recipient, `[RKP-EmailTest ${tag}] Generic`, '<p>Generic workflow test</p>'
    ));

    await runWorkflow('Welcome email', () => emailService.sendWelcomeEmail({
      name: 'Test User', email: recipient, _id: `welcome-${tag}`
    }));

    await runWorkflow('Order confirmation email', () => emailService.sendOrderConfirmationEmail(
      { name: 'Test User', email: recipient },
      {
        orderId: `ORD-${tag}`,
        items: [{ name: 'Test Item', quantity: 2, total: 20000 }],
        subtotal: 20000, shippingCost: 0, tax: 0, total: 20000, paymentMethod: 'cod'
      }
    ));

    await runWorkflow('Seller approval email', () => emailService.sendSellerApprovalEmail(
      { name: 'Test Seller', email: recipient },
      { _id: `seller-approval-${tag}`, approvalNote: 'Test approval' },
      'approved'
    ));

    await runWorkflow('Subscription purchase email', () => emailService.sendSubscriptionPurchaseEmail(
      { name: 'Test Seller', email: recipient },
      { amount: 49900, billingCycle: 'monthly', startDate: now, endDate: new Date(now.getTime() + 30 * 864e5) },
      { name: 'Gold Plan' }
    ));

    await runWorkflow('Subscription expiry email', () => emailService.sendSubscriptionExpiryEmail(
      { name: 'Test Seller', email: recipient },
      { planName: 'Gold Plan', endDate: new Date(now.getTime() + 3 * 864e5) }
    ));

    await runWorkflow('Refund processed email', () => emailService.sendRefundEmail(
      { name: 'Test User', email: recipient }, { amount: 15000, reason: 'Test refund' }
    ));

    await runWorkflow('Password reset link email', () => emailService.sendPasswordResetEmail(
      { name: 'Test User', email: recipient }, `https://example.com/reset-password?token=test-${tag}`, `654321-${tag}`
    ));

    await runWorkflow('Password reset OTP email', () => emailService.sendPasswordResetOtpEmail(recipient, otp));

    await runWorkflow('Subscription invoice PDF email', () => emailService.sendInvoiceEmail(
      { name: 'Test Seller', email: recipient },
      { invoiceNumber: `SUB-${tag}`, planName: 'Gold Plan', billingCycle: 'monthly', total: 49900, currency: 'INR' },
      pdf
    ));

    await runWorkflow('Admin registration OTP email', () => emailService.sendAdminOtpEmail(recipient, otp));

    await runWorkflow('Admin credentials email', () => emailService.sendAdminCredentialsEmail(
      recipient, `admin_${tag}`, 'TestPass@123', 'https://example.com/admin'
    ));

    await runWorkflow('Back-in-stock email', () => emailService.sendBackInStockEmail(
      { name: 'Test User', email: recipient }, { name: 'Test Product' }
    ));

    await runWorkflow('Order invoice PDF email', () => emailService.sendOrderInvoiceEmail({
      to: recipient,
      customerName: 'Test User',
      orderNumber: `ORD-${tag}`,
      invoiceNumber: `INV-${tag}`,
      grandTotalPaise: 25000,
      currency: 'INR',
      pdfBuffer: pdf
    }));

    await runWorkflow('Seller KYC approval email', () => emailService.sendKycApprovalEmail(
      { name: 'Test Seller', email: recipient },
      { _id: `seller-kyc-${tag}`, businessName: 'Test Business', sellerLegalName: 'Test Seller' },
      now
    ));

    await runWorkflow('Video KYC outcome email', () => emailService.sendVideoKycOutcomeEmail(
      { name: 'Test Seller', email: recipient },
      { businessName: 'Test Business' },
      { _id: `session-${tag}`, completedAt: now, notes: 'Approved in test' },
      'verified'
    ));

    await runWorkflow('Delivery partner credentials email', () => emailService.sendDeliveryManCredentialsEmail({
      name: 'Test Partner',
      email: recipient,
      password: 'TempPass123',
      loginUrl: 'https://example.com/delivery',
      companySettings: { companyName: 'R.K.P Food', email: recipient },
      isResend: false,
      isReset: false
    }));

    await runWorkflow('Delivery OTP email', () => emailService.sendDeliveryOtpEmail(
      { name: 'Test Customer', email: recipient }, otp, `ORD-${tag}`
    ));
  } finally {
    if (resend) global.fetch = originalFetch;
  }

  const sentCount = items.length;
  record('All workflows accepted by provider', sentCount === 18, `${sentCount}/18 workflows accepted`);

  if (process.env.EMAIL_TEST_SKIP_IMAP === '1') {
    record('Independent inbox verification', true, 'skipped by EMAIL_TEST_SKIP_IMAP=1');
  } else if (resend) {
    if (imapAvailable) {
      await verifyResendInbox(items, imapUser, imapPass, imapHost, resendBaselineMax);
    } else {
      await verifyResendStatusApi(items);
    }
  } else if (imapAvailable) {
    await verifyMessageIdsInbox(items, imapUser, imapPass, imapHost);
  } else {
    record('Independent inbox verification', false, 'IMAP credentials are not configured');
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nSUMMARY: ${passed}/${results.length} email workflow checks passed`);
  if (passed !== results.length) {
    console.log('Failures:', results.filter((r) => !r.pass).map((r) => `${r.name}: ${r.detail}`).join('; '));
    process.exit(1);
  }
};

main().catch((error) => {
  console.error('EMAIL E2E FATAL:', error.message);
  process.exit(1);
});
