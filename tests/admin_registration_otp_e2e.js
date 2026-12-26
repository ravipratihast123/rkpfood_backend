/**
 * @file admin_registration_otp_e2e.js
 * @description Real E2E test for Admin Registration Send OTP -> Verify OTP -> Complete -> Login.
 * Uses real Express app, real MongoDB Atlas, and real Gmail SMTP.
 */
const http = require('http');
const mongoose = require('mongoose');
const config = require('../src/config');
const app = require('../src/app');
const { transporter } = require('../src/config/email');
const { User, AdminOtp, RefreshSession } = require('../src/models');

const localPart = (config.email.user || 'ravipratihast71@gmail.com').split('@')[0];
const domain = (config.email.user || 'ravipratihast71@gmail.com').split('@')[1];

function request(baseUrl, method, path, body = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
    const payload = body !== null ? JSON.stringify(body) : null;
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);
    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = JSON.parse(raw); } catch (_) { data = { raw }; }
        resolve({ status: res.statusCode, data, raw });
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
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const ts = Date.now();
  const testEmail = `${localPart}+adm_otp_${ts}@${domain}`.toLowerCase();
  const testPassword = `AdmOtp${String(ts).slice(-4)}!`;

  const origSendMail = transporter.sendMail.bind(transporter);
  let lastMail = null;
  transporter.sendMail = async (opts) => {
    lastMail = opts;
    return origSendMail(opts);
  };

  try {
    const sendRes = await request(baseUrl, 'POST', '/api/v1/auth/admin/register/send-otp', {
      email: testEmail
    });
    const html = String(lastMail?.html || '');
    const otpMatch = html.match(/\b(\d{6})\b/);
    const otp = otpMatch ? otpMatch[1] : null;
    record(
      'OTP-01',
      'Send OTP delivers real email via SMTP and returns 200',
      sendRes.status === 200 && Boolean(otp),
      `HTTP ${sendRes.status}, to=${lastMail?.to}, otpFound=${Boolean(otp)}`
    );

    const wrongRes = await request(baseUrl, 'POST', '/api/v1/auth/admin/register/verify-otp', {
      email: testEmail,
      otp: otp === '000000' ? '111111' : '000000'
    });
    record(
      'OTP-02',
      'Invalid OTP rejected with 400',
      wrongRes.status === 400,
      `HTTP ${wrongRes.status}: ${wrongRes.data?.message}`
    );

    const verifyRes = await request(baseUrl, 'POST', '/api/v1/auth/admin/register/verify-otp', {
      email: testEmail,
      otp
    });
    const regToken = verifyRes.data?.data?.registrationToken;
    record(
      'OTP-03',
      'Valid OTP verified and returns Email verified successfully + registrationToken',
      verifyRes.status === 200 &&
        verifyRes.data?.data?.message === 'Email verified successfully' &&
        Boolean(regToken),
      `HTTP ${verifyRes.status}, msg="${verifyRes.data?.data?.message}", hasToken=${Boolean(regToken)}`
    );

    const completeRes = await request(baseUrl, 'POST', '/api/v1/auth/admin/register/complete', {
      email: testEmail,
      registrationToken: regToken,
      password: testPassword
    });
    const createdUser = await User.findOne({ email: testEmail }).lean();
    record(
      'OTP-04',
      'Complete registration saves verified admin account in MongoDB',
      completeRes.status === 200 &&
        createdUser?.role === 'admin' &&
        createdUser?.isEmailVerified === true,
      `HTTP ${completeRes.status}, role=${createdUser?.role}, verified=${createdUser?.isEmailVerified}`
    );

    const loginRes = await request(baseUrl, 'POST', '/api/v1/auth/login', {
      email: testEmail,
      password: testPassword
    });
    record(
      'OTP-05',
      'Newly verified admin can log in via /api/v1/auth/login',
      loginRes.status === 200 && Boolean(loginRes.data?.data?.token),
      `HTTP ${loginRes.status}`
    );

    const passed = results.filter((r) => r.pass).length;
    console.log(`\nSUMMARY: ${passed}/${results.length} admin OTP E2E checks passed`);
    if (passed !== results.length) process.exitCode = 1;
  } finally {
    transporter.sendMail = origSendMail;
    const u = await User.findOne({ email: testEmail }).select('_id').lean();
    if (u?._id) {
      await RefreshSession.deleteMany({ user: u._id }).catch(() => {});
      await User.deleteOne({ _id: u._id }).catch(() => {});
    }
    await AdminOtp.deleteMany({ email: testEmail }).catch(() => {});
    server.close();
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error('E2E FATAL:', err);
  process.exit(1);
});
