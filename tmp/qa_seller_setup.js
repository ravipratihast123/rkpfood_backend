// Temporary QA script (deleted after verification).
require('dotenv').config();
const mongoose = require('mongoose');
const { Seller, Invoice, User } = require('../src/models');

const BASE = 'http://localhost:5000/api/v1';
const EMAIL = 'qa.seller@example.com';
const PASSWORD = 'QaSeller@12345';

const run = async () => {
  await mongoose.connect(process.env.MONGO_URI);

  let res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD })
  });
  let body = await res.json();
  console.log('login', res.status, body.success);

  if (!res.ok) {
    res = await fetch(`${BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'QA Seller',
        email: EMAIL,
        password: PASSWORD,
        phone: '9876543210',
        role: 'seller',
        sellerData: {
          businessName: 'QA Seller Store',
          businessEmail: EMAIL,
          businessPhone: '9876543210',
          address: {
            street: '12 QA Street',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          }
        }
      })
    });
    body = await res.json();
    console.log('register', res.status, body.message || body.success);
  }

  const user = await User.findOne({ email: EMAIL });
  if (!user) throw new Error('QA seller user missing');

  const seller = await Seller.findOneAndUpdate(
    { userId: user._id },
    { approvalStatus: 'approved', approvedAt: new Date() },
    { new: true }
  );
  console.log('seller', String(seller._id), seller.businessName, seller.approvalStatus);

  const now = new Date();
  const end = new Date(now.getTime() + 30 * 24 * 3600 * 1000);
  let invoice = await Invoice.findOne({ invoiceNumber: /^QA-PDF-/ });
  if (!invoice) {
    invoice = await Invoice.create({ invoiceNumber: `QA-PDF-${Date.now().toString().slice(-6)}` });
  }
  Object.assign(invoice, {
    type: 'subscription',
    seller: seller._id,
    businessName: seller.businessName,
    gstNumber: '27AABCU9603R1ZM',
    address: seller.address,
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
  await invoice.save();
  console.log('invoice', String(invoice._id), invoice.invoiceNumber);

  await mongoose.disconnect();
};

run().catch(async (e) => {
  console.error('ERR', e.message);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
