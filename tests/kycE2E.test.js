const request = require('supertest');
const fs = require('fs');
const path = require('path');
const BASE = 'http://127.0.0.1:5000';
const TEST_FILE = path.join(__dirname, 'test-doc.png');
// minimal 1x1 png
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Zx2kAAAAASUVORK5CYII=', 'base64');
// This live test resets and rewrites the KYC data of an existing seller.
// Run it only on a test database: RUN_LIVE_KYC_E2E=1 npx jest tests/kycE2E.test.js
const describeLive = process.env.RUN_LIVE_KYC_E2E === '1' ? describe : describe.skip;

beforeAll(async () => {
  if (process.env.RUN_LIVE_KYC_E2E !== '1') return;
  fs.writeFileSync(TEST_FILE, PNG);
  const mongoose = require('mongoose');
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/ecommerce_platform');
  }
  const User = require('../src/models/user.model');
  const Seller = require('../src/models/seller.model');
  const u = await User.findOne({ email: 'ravi@gmail.com' });
  if (u) {
    const s = await Seller.findOne({ userId: u._id });
    if (s) await Seller.updateOne({ _id: s._id }, { $set: { kycStatus: 'not_submitted', kycSubmittedAt: null, documents: [] }, $unset: { kycVerifiedAt: 1, kycVerifiedBy: 1 } });
  }
});
afterAll(() => { try { fs.unlinkSync(TEST_FILE); } catch (e) {} });

describeLive('KYC E2E', () => {
  let sellerToken, adminToken, sellerUserId, sellerId;

  test('seller login', async () => {
    const res = await request(BASE).post('/api/v1/auth/login').send({ email: 'ravi@gmail.com', password: 'Ravi@123' });
    expect(res.status).toBe(200);
    sellerToken = res.body.data.token;
    sellerUserId = res.body.data.user._id;
  });

  test('admin login', async () => {
    const res = await request(BASE).post('/api/v1/auth/login').send({ email: 'admin@ecommerce.com', password: 'Admin@123456' });
    expect(res.status).toBe(200);
    adminToken = res.body.data.token;
  });

  test('save kyc draft', async () => {
    const res = await request(BASE).put('/api/v1/seller/kyc/draft').set('Authorization', `Bearer ${sellerToken}`).send({
      businessLegalName: 'Test Business',
      sellerLegalName: 'Ravi Test',
      district: 'Test District'
    });
    expect([200, 201]).toContain(res.status);
  });

  test('upload kyc document', async () => {
    const res = await request(BASE).post('/api/v1/seller/document').set('Authorization', `Bearer ${sellerToken}`).field('documentType', 'pan_card').attach('document', TEST_FILE);
    expect([200, 201]).toContain(res.status);
  });

  test('submit kyc', async () => {
    const res = await request(BASE).post('/api/v1/seller/kyc/submit').set('Authorization', `Bearer ${sellerToken}`).send({});
    expect([200, 201]).toContain(res.status);
  });

  test('admin finds seller', async () => {
    const res = await request(BASE).get('/api/v1/seller').set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const list = res.body.data || [];
    const found = list.find((s) => String(s.userId?._id || s.userId) === String(sellerUserId));
    expect(found).toBeTruthy();
    sellerId = found._id;
  });

  test('admin verifies document', async () => {
    const res = await request(BASE).get(`/api/v1/seller/${sellerId}`).set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const seller = res.body.data;
    const docId = (seller.documents && seller.documents[0] && seller.documents[0]._id) || (seller.documents && seller.documents[0] && seller.documents[0].id);
    if (docId) {
      const r2 = await request(BASE).post(`/api/v1/seller/${sellerId}/kyc/documents/${docId}/review`).set('Authorization', `Bearer ${adminToken}`).send({ status: 'verified' });
      expect([200, 201]).toContain(r2.status);
    }
  });

  test('admin approves kyc', async () => {
    const res = await request(BASE).post(`/api/v1/seller/${sellerId}/kyc/verify`).set('Authorization', `Bearer ${adminToken}`).send({ note: 'Approved in E2E' });
    expect(res.status).toBe(200);
  });

  test('admin rejects kyc', async () => {
    const res = await request(BASE).post(`/api/v1/seller/${sellerId}/kyc/reject`).set('Authorization', `Bearer ${adminToken}`).send({ reason: 'Rejected in E2E' });
    expect(res.status).toBe(200);
  });

  test('admin requests correction', async () => {
    const res = await request(BASE).post(`/api/v1/seller/${sellerId}/kyc/request-resubmission`).set('Authorization', `Bearer ${adminToken}`).send({ fields: ['businessLegalName'], note: 'Fix business name' });
    expect(res.status).toBe(200);
  });
});
