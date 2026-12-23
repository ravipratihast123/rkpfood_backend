const request = require('supertest');

const BASE = 'http://127.0.0.1:5000';

describe('Seller customer and admin seller E2E', () => {
  let sellerToken;
  let adminToken;
  let firstCustomerId;

  test('seller login', async () => {
    const res = await request(BASE).post('/api/v1/auth/login').send({
      email: 'ravi@gmail.com',
      password: 'Ravi@123',
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    sellerToken = res.body.data.token;
  });

  test('admin login', async () => {
    const res = await request(BASE).post('/api/v1/auth/login').send({
      email: 'admin@ecommerce.com',
      password: 'Admin@123456',
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    adminToken = res.body.data.token;
  });

  test('seller customer stats returns real data', async () => {
    const res = await request(BASE)
      .get('/api/v1/seller/customers/stats')
      .set('Authorization', `Bearer ${sellerToken}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveProperty('totalCustomers');
    expect(res.body.data).toHaveProperty('totalPurchaseValue');
  });

  test('seller customer list is paginated', async () => {
    const res = await request(BASE)
      .get('/api/v1/seller/customers?page=1&limit=5')
      .set('Authorization', `Bearer ${sellerToken}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.pagination).toHaveProperty('page', 1);
    if (res.body.data.length > 0) {
      firstCustomerId = res.body.data[0].customerId;
    }
  });

  test('seller customer detail returns ownership-scoped data', async () => {
    if (!firstCustomerId) return;
    const res = await request(BASE)
      .get(`/api/v1/seller/customers/${firstCustomerId}`)
      .set('Authorization', `Bearer ${sellerToken}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveProperty('stats');
    expect(res.body.data).toHaveProperty('purchasedProducts');
  });

  test('admin cannot access seller customer endpoint', async () => {
    const res = await request(BASE)
      .get('/api/v1/seller/customers')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(403);
  });

  test('admin seller stats returns real data', async () => {
    const res = await request(BASE)
      .get('/api/v1/seller/stats')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveProperty('totalSellers');
    expect(res.body.data).toHaveProperty('totalSellerRevenue');
  });

  test('seller cannot access admin seller stats', async () => {
    const res = await request(BASE)
      .get('/api/v1/seller/stats')
      .set('Authorization', `Bearer ${sellerToken}`);
    expect(res.status).toBe(403);
  });

  test('admin seller list is paginated and supports filters', async () => {
    const res = await request(BASE)
      .get('/api/v1/seller?approvalStatus=approved&page=1&limit=5')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.pagination).toHaveProperty('page', 1);
  });
});
