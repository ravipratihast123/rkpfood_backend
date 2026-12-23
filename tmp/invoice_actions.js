// Temporary QA script (deleted after verification).
require('dotenv').config();
const mongoose = require('mongoose');
const { Invoice } = require('../src/models');

const BASE = 'http://localhost:5000/api/v1';

const run = async () => {
  await mongoose.connect(process.env.MONGO_URI);

  const login = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'qa.seller@example.com', password: 'QaSeller@12345' })
  });
  const loginBody = await login.json();
  const token =
    loginBody?.data?.accessToken ||
    loginBody?.data?.tokens?.accessToken ||
    loginBody?.data?.token;
  console.log('LOGIN', login.status, token ? 'token-ok' : JSON.stringify(loginBody).slice(0, 200));
  if (!token) throw new Error('no token');

  const auth = { Authorization: `Bearer ${token}` };
  const invoice = await Invoice.findOne({ invoiceNumber: /^QA-PDF-/ }).lean();

  const list = await fetch(`${BASE}/invoices/seller`, { headers: auth });
  const listJson = await list.json();
  console.log('LIST', list.status, (listJson.data || []).length);

  const pdf = await fetch(`${BASE}/invoices/${invoice._id}/download`, { headers: auth });
  const buf = Buffer.from(await pdf.arrayBuffer());
  console.log('PDF', pdf.status, pdf.headers.get('content-type'), 'bytes=', buf.length, 'magic=', buf.subarray(0, 5).toString());

  const email = await fetch(`${BASE}/invoices/${invoice._id}/email`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' }
  });
  const emailBody = await email.json();
  console.log('EMAIL', email.status, emailBody.message || emailBody.error || JSON.stringify(emailBody).slice(0, 200));

  const missing = await fetch(`${BASE}/invoices/6b171510d982dcfd6431a5a7/download`, { headers: auth });
  console.log('CROSS_SELLER', missing.status);

  await mongoose.disconnect();
};

run().catch(async (e) => {
  console.error('ERR', e.message);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
