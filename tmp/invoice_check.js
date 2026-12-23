// Temporary QA script (deleted after verification).
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const config = require('../src/config');
const { Seller, Invoice } = require('../src/models');

const BASE = 'http://localhost:5000/api/v1';

const run = async () => {
  await mongoose.connect(process.env.MONGO_URI);

  const seller = await Seller.findOne({}).populate('userId', 'name email role').lean();
  if (!seller || !seller.userId) throw new Error('no seller found');

  const token = jwt.sign(
    { userId: seller.userId._id, role: 'seller', email: seller.userId.email },
    config.jwt.secret,
    { expiresIn: '1h' }
  );

  let invoice = await Invoice.findOne({ invoiceNumber: /^QA-PDF-/ });
  if (!invoice) {
    const now = new Date();
    const end = new Date(now.getTime() + 30 * 24 * 3600 * 1000);
    invoice = await Invoice.create({
      invoiceNumber: `QA-PDF-${Date.now().toString().slice(-6)}`,
      type: 'subscription',
      seller: seller._id,
      businessName: seller.businessName || 'QA Seller',
      gstNumber: seller.gstNumber || null,
      address: seller.address || {},
      planName: 'QA Growth Plan',
      billingCycle: 'monthly',
      amount: 99900,
      taxRate: 18,
      tax: 17982,
      total: 117882,
      currency: 'INR',
      paidAt: now,
      periodStart: now,
      periodEnd: end,
      razorpayPaymentId: 'pay_QA_PDF_TEST',
      razorpayOrderId: 'order_QA_PDF_TEST',
      status: 'paid'
    });
  }

  const auth = { Authorization: `Bearer ${token}` };

  const list = await fetch(`${BASE}/invoices/seller`, { headers: auth });
  const listJson = await list.json();
  console.log('LIST', list.status, 'count=', (listJson.data || []).length);

  const detail = await fetch(`${BASE}/invoices/${invoice._id}`, { headers: auth });
  const detailJson = await detail.json();
  console.log('DETAIL', detail.status, detailJson.data && detailJson.data.invoiceNumber);

  const pdf = await fetch(`${BASE}/invoices/${invoice._id}/download`, { headers: auth });
  const buffer = Buffer.from(await pdf.arrayBuffer());
  console.log('PDF', pdf.status, pdf.headers.get('content-type'), pdf.headers.get('content-disposition'), 'bytes=', buffer.length, 'magic=', buffer.subarray(0, 5).toString());
  fs.writeFileSync(path.join(__dirname, 'qa_invoice.pdf'), buffer);

  const inline = await fetch(`${BASE}/invoices/${invoice._id}/download?inline=true`, { headers: auth });
  console.log('INLINE', inline.status, inline.headers.get('content-disposition'));

  const noAuth = await fetch(`${BASE}/invoices/${invoice._id}/download`);
  console.log('NOAUTH', noAuth.status);

  console.log('SELLER_EMAIL', seller.userId.email);
  console.log('INVOICE_ID', String(invoice._id));
  console.log('TOKEN', token);

  await mongoose.disconnect();
};

run().catch(async (e) => {
  console.error('ERR', e.message);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
