/**
 * @file delivery_man_onboarding_e2e.js
 * @description Real End-to-End Test for Admin Create Delivery Man Account + Automatic Email Credentials,
 * Forced First-Login Password Change, Role Restrictions, Duplicate/Invalid/Inactive Handling,
 * Email Failure + Resend Invitation, and Password Security Verification.
 *
 * Uses the real Express app, real MongoDB (configured via .env), and real Nodemailer SMTP.
 * A pass-through wrapper around transporter.sendMail captures the outgoing message copy
 * ONLY to assert email contents and extract the real temporary password for login verification,
 * while still forwarding the email to real SMTP.
 */

const http = require('http');
const mongoose = require('mongoose');
const config = require('../src/config');
const app = require('../src/app');
const { transporter, verifyEmailConnection } = require('../src/config/email');
const { User, DeliveryMan, RefreshSession, AuditLog } = require('../src/models');
const deliveryService = require('../src/services/delivery.service');

const TEST_EMAIL_RECIPIENT_LOCAL = (config.email.user || 'ravipratihast71@gmail.com').split('@')[0];
const TEST_EMAIL_RECIPIENT_DOMAIN = (config.email.user || 'ravipratihast71@gmail.com').split('@')[1];

function request(baseUrl, method, path, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const headers = { Accept: 'application/json' };
    if (body !== null) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;

    const payload = body !== null ? JSON.stringify(body) : null;
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);

    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try {
          data = JSON.parse(raw);
        } catch (_) {
          data = { raw };
        }
        resolve({ status: res.statusCode, headers: res.headers, data, raw });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  const results = [];
  const record = (id, title, pass, detail) => {
    results.push({ id, title, pass, detail });
    console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${title}: ${detail}`);
  };

  await mongoose.connect(config.mongo.uri, { serverSelectionTimeoutMS: 10000 });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const ts = Date.now();
  const realDeliveryEmail = `${TEST_EMAIL_RECIPIENT_LOCAL}+dm_e2e_${ts}@${TEST_EMAIL_RECIPIENT_DOMAIN}`.toLowerCase();
  const failDeliveryEmail = `dm_fail_${ts}@example.invalid`;
  const createdUserIds = [];
  const createdDmIds = [];
  let createdTempAdminId = null;

  const originalSendMail = transporter.sendMail.bind(transporter);
  let lastMailOptions = null;
  let forceMailFailure = false;

  // Pass-through spy: forwards to REAL SMTP unless forceMailFailure=true for the failure test case
  transporter.sendMail = async (mailOptions) => {
    lastMailOptions = mailOptions;
    if (forceMailFailure) {
      throw new Error('Simulated SMTP outage for failure-handling verification');
    }
    return originalSendMail(mailOptions);
  };

  try {
    // 0. Real SMTP connectivity verification
    const smtpOk = await verifyEmailConnection();
    record('DM-01', 'SMTP server connectivity verified', smtpOk, `host=${config.email.host}, port=${config.email.port}, user=${config.email.user}`);

    // 1. Password generator security checks
    const samples = Array.from({ length: 20 }, () =>
      deliveryService.generateSecureTemporaryPassword(['Ravi Kumar', realDeliveryEmail, '9876543210'], 8)
    );
    const uniqueCount = new Set(samples).size;
    const allStrong = samples.every(
      (p) => p.length === 8 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /[0-9]/.test(p)
    );
    record(
      'DM-02',
      'Secure temp password generator produces unique 8-char upper+lower+digit strings',
      uniqueCount === samples.length && allStrong,
      `unique=${uniqueCount}/${samples.length}, allStrong=${allStrong}`
    );

    // 2. Admin login (try existing configured admin or temporary super_admin cleaned up in finally)
    let adminToken = null;
    const adminLogin = await request(baseUrl, 'POST', '/api/v1/auth/login', {
      email: process.env.ADMIN_EMAIL || 'admin@ecommerce.com',
      password: process.env.ADMIN_PASSWORD || 'Admin@123456'
    });
    if (adminLogin.status === 200 && adminLogin.data?.data?.token) {
      adminToken = adminLogin.data.data.token;
      record('DM-03', 'Admin logs in via /api/v1/auth/login', true, `HTTP ${adminLogin.status}`);
    } else {
      const tempAdminEmail = `temp_admin_dm_${ts}@test.local`;
      const tempAdminPass = `Adm${ts.toString().slice(-6)}!`;
      const tempAdmin = await User.create({
        name: 'Temp E2E Admin',
        email: tempAdminEmail,
        password: tempAdminPass,
        role: 'super_admin',
        isActive: true,
        isEmailVerified: true
      });
      createdTempAdminId = tempAdmin._id;
      const retryLogin = await request(baseUrl, 'POST', '/api/v1/auth/login', {
        email: tempAdminEmail,
        password: tempAdminPass
      });
      adminToken = retryLogin.data?.data?.token;
      record('DM-03', 'Admin logs in via /api/v1/auth/login (temp super_admin)', Boolean(adminToken), `HTTP ${retryLogin.status}`);
    }

    // 3. Invalid email rejected
    const invalidEmailRes = await request(
      baseUrl,
      'POST',
      '/api/v1/admin/delivery-partners',
      { name: 'Invalid Partner', email: 'not-an-email', phone: '9876543210' },
      adminToken
    );
    record(
      'DM-04',
      'Invalid email format rejected with 400',
      invalidEmailRes.status === 400,
      `HTTP ${invalidEmailRes.status}: ${invalidEmailRes.data?.message}`
    );

    // 4. Create real delivery man account + REAL SMTP email send
    lastMailOptions = null;
    const createRes = await request(
      baseUrl,
      'POST',
      '/api/v1/admin/delivery-partners',
      {
        name: 'E2E Delivery Partner',
        email: realDeliveryEmail.toUpperCase(), // test normalization!
        username: 'should_be_ignored_manual_username',
        phone: '9876543210',
        vehicleType: 'scooter',
        vehicleNumber: 'DL01AB1234',
        isActive: true
      },
      adminToken
    );

    const dmDoc = createRes.data?.data?.deliveryMan;
    const invitation = createRes.data?.data?.invitation;
    if (dmDoc?._id) createdDmIds.push(dmDoc._id);
    const linkedUserId = dmDoc?.user?._id || dmDoc?.user;
    if (linkedUserId) createdUserIds.push(linkedUserId);

    const mailText = String(lastMailOptions?.text || '');
    const mailHtml = String(lastMailOptions?.html || '');
    const pwMatch = mailText.match(/Temporary Password:\s*(\S+)/);
    const sentTempPassword = pwMatch ? pwMatch[1] : null;
    const noPasswordLeakInApi = sentTempPassword ? !createRes.raw.includes(sentTempPassword) : false;

    record(
      'DM-05',
      'Admin creates delivery man (201) without exposing plaintext password in API response',
      createRes.status === 201 &&
        Boolean(dmDoc?._id) &&
        !createRes.raw.includes('"password"') &&
        !createRes.raw.includes('"credentials"') &&
        noPasswordLeakInApi,
      `HTTP ${createRes.status}, body=${createRes.status !== 201 ? createRes.raw : 'ok'}, inviteSent=${invitation?.sent}, noLeak=${noPasswordLeakInApi}`
    );

    record(
      'DM-06',
      'Real credential email delivered with exact subject, username & 8-char temp password',
      invitation?.sent === true &&
        lastMailOptions?.to === realDeliveryEmail &&
        lastMailOptions?.subject === 'Your Delivery Man Account Has Been Created' &&
        mailHtml.includes(realDeliveryEmail) &&
        Boolean(sentTempPassword) &&
        sentTempPassword.length === 8 &&
        /[A-Z]/.test(sentTempPassword) &&
        /[a-z]/.test(sentTempPassword) &&
        /[0-9]/.test(sentTempPassword),
      `to=${lastMailOptions?.to}, subject="${lastMailOptions?.subject}", tempPwLen=${sentTempPassword?.length}`
    );

    // 5. Verify MongoDB persistence (exact count, username===email, bcrypt hash, mustChangePassword===true)
    const dbUsers = await User.find({ email: realDeliveryEmail }).select('+password').lean();
    const dbDm = await DeliveryMan.findById(dmDoc._id).lean();
    record(
      'DM-07',
      'MongoDB stores single user with normalized email username, bcrypt hash & mustChangePassword=true',
      dbUsers.length === 1 &&
        dbUsers[0].role === 'delivery_man' &&
        dbUsers[0].username === realDeliveryEmail &&
        dbUsers[0].mustChangePassword === true &&
        typeof dbUsers[0].password === 'string' &&
        dbUsers[0].password.startsWith('$2') &&
        dbUsers[0].password !== sentTempPassword &&
        dbDm?.invitationStatus === 'sent',
      `userCount=${dbUsers.length}, role=${dbUsers[0]?.role}, username=${dbUsers[0]?.username}, hashed=${dbUsers[0]?.password?.startsWith('$2')}, inviteStatus=${dbDm?.invitationStatus}`
    );

    // 6. Duplicate email rejected with 409
    const dupRes = await request(
      baseUrl,
      'POST',
      '/api/v1/admin/delivery-partners',
      { name: 'Duplicate Partner', email: realDeliveryEmail, phone: '9876543211' },
      adminToken
    );
    record(
      'DM-08',
      'Duplicate email / username rejected with 409',
      dupRes.status === 409,
      `HTTP ${dupRes.status}: ${dupRes.data?.message}`
    );

    // 7. First login via /api/v1/auth/login with temp password
    const dmLogin1 = await request(baseUrl, 'POST', '/api/v1/auth/login', {
      email: realDeliveryEmail,
      password: sentTempPassword
    });
    const tempToken = dmLogin1.data?.data?.token;
    record(
      'DM-09',
      'Delivery man logs in with emailed credentials and receives mustChangePassword=true',
      dmLogin1.status === 200 &&
        dmLogin1.data?.data?.user?.role === 'delivery_man' &&
        dmLogin1.data?.data?.user?.mustChangePassword === true &&
        Boolean(tempToken),
      `HTTP ${dmLogin1.status}, mustChangePassword=${dmLogin1.data?.data?.user?.mustChangePassword}`
    );

    // 8. Forced password change blocks delivery dashboard until updated
    const blockedDash = await request(baseUrl, 'GET', '/api/v1/delivery/assigned', null, tempToken);
    record(
      'DM-10',
      'Delivery endpoints return 403 PASSWORD_CHANGE_REQUIRED before password change',
      blockedDash.status === 403 && blockedDash.data?.code === 'PASSWORD_CHANGE_REQUIRED',
      `HTTP ${blockedDash.status}, code=${blockedDash.data?.code}`
    );

    // 9. Role restriction: delivery man cannot access Admin dashboard
    const adminForbidden = await request(baseUrl, 'GET', '/api/v1/admin/dashboard', null, tempToken);
    record(
      'DM-11',
      'Role restriction blocks delivery_man from admin routes (403)',
      adminForbidden.status === 403,
      `HTTP ${adminForbidden.status}`
    );

    // 10. Weak password rejected during forced change
    const weakChange = await request(
      baseUrl,
      'POST',
      '/api/v1/auth/change-password',
      { currentPassword: sentTempPassword, newPassword: 'weak' },
      tempToken
    );
    record(
      'DM-12',
      'Weak new password rejected during forced change',
      weakChange.status === 400 || weakChange.status === 422,
      `HTTP ${weakChange.status}: ${weakChange.data?.message}`
    );

    // 11. Valid strong password change succeeds, clears mustChangePassword, revokes temp token
    const newStrongPass = `NewPass${String(ts).slice(-4)}`;
    const changeRes = await request(
      baseUrl,
      'POST',
      '/api/v1/auth/change-password',
      { currentPassword: sentTempPassword, newPassword: newStrongPass },
      tempToken
    );
    const freshToken = changeRes.data?.data?.token;
    const oldTokenCheck = await request(baseUrl, 'GET', '/api/v1/delivery/assigned', null, tempToken);
    const newTokenDash = await request(baseUrl, 'GET', '/api/v1/delivery/assigned', null, freshToken);
    const dbUserAfter = await User.findById(linkedUserId).lean();
    record(
      'DM-13',
      'Forced password change sets mustChangePassword=false, revokes temp session & unlocks delivery dashboard',
      changeRes.status === 200 &&
        dbUserAfter?.mustChangePassword === false &&
        oldTokenCheck.status === 401 &&
        newTokenDash.status === 200,
      `change=${changeRes.status}, mustChange=${dbUserAfter?.mustChangePassword}, oldToken=${oldTokenCheck.status}, newDash=${newTokenDash.status}`
    );

    // 12. Deactivated account cannot log in
    await request(baseUrl, 'PUT', `/api/v1/admin/delivery-partners/${dmDoc._id}/status`, { isActive: false }, adminToken);
    const inactiveLogin = await request(baseUrl, 'POST', '/api/v1/auth/login', {
      email: realDeliveryEmail,
      password: newStrongPass
    });
    record(
      'DM-14',
      'Inactive delivery partner account rejected at login (403)',
      inactiveLogin.status === 403,
      `HTTP ${inactiveLogin.status}: ${inactiveLogin.data?.message}`
    );

    // 13. Email failure handling + Resend Invitation without creating duplicate account
    forceMailFailure = true;
    const failCreate = await request(
      baseUrl,
      'POST',
      '/api/v1/admin/delivery-partners',
      { name: 'SMTP Fail Test', email: failDeliveryEmail, phone: '9876500000' },
      adminToken
    );
    const failDm = failCreate.data?.data?.deliveryMan;
    if (failDm?._id) createdDmIds.push(failDm._id);
    if (failDm?.user?._id || failDm?.user) createdUserIds.push(failDm.user?._id || failDm.user);
    const failRecorded =
      failCreate.status === 201 &&
      failCreate.data?.data?.invitation?.sent === false &&
      failCreate.data?.data?.invitation?.status === 'failed';

    // Re-enable real SMTP and resend to the REAL recipient after updating email? Keep failDeliveryEmail to real test via spy forwarding only to realDeliveryEmail to avoid bouncing invalid domain
    forceMailFailure = false;
    transporter.sendMail = async (mailOptions) => {
      lastMailOptions = mailOptions;
      return originalSendMail({ ...mailOptions, to: realDeliveryEmail });
    };
    const resendRes = await request(
      baseUrl,
      'POST',
      `/api/v1/admin/delivery-partners/${failDm._id}/resend-invitation`,
      {},
      adminToken
    );
    const countAfterResend = await User.countDocuments({ email: failDeliveryEmail });
    record(
      'DM-15',
      'Email failure accurately tracked (status=failed) & resend updates invite without duplicate account',
      failRecorded &&
        resendRes.status === 200 &&
        resendRes.data?.data?.invitation?.sent === true &&
        resendRes.data?.data?.deliveryMan?.invitationAttempts === 2 &&
        countAfterResend === 1 &&
        !resendRes.raw.includes('"password"'),
      `failStatus=${failCreate.data?.data?.invitation?.status}, resendSent=${resendRes.data?.data?.invitation?.sent}, attempts=${resendRes.data?.data?.deliveryMan?.invitationAttempts}, userCount=${countAfterResend}`
    );

    const passed = results.filter((r) => r.pass).length;
    console.log(`\nSUMMARY: ${passed}/${results.length} delivery onboarding E2E checks passed`);
    if (passed !== results.length) process.exitCode = 1;
  } finally {
    transporter.sendMail = originalSendMail;
    if (createdDmIds.length) {
      await AuditLog.deleteMany({ entity: 'DeliveryMan', entityId: { $in: createdDmIds.map(String) } }).catch(() => {});
      await DeliveryMan.deleteMany({ _id: { $in: createdDmIds } }).catch(() => {});
    }
    if (createdUserIds.length) {
      await RefreshSession.deleteMany({ user: { $in: createdUserIds } }).catch(() => {});
      await User.deleteMany({ _id: { $in: createdUserIds } }).catch(() => {});
    }
    if (createdTempAdminId) {
      await RefreshSession.deleteMany({ user: createdTempAdminId }).catch(() => {});
      await User.deleteOne({ _id: createdTempAdminId }).catch(() => {});
    }
    server.close();
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error('E2E FATAL:', err);
  process.exit(1);
});
