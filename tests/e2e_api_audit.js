/**
 * End-to-End API Integration Audit & Verification Script
 * Tests all live endpoints against http://127.0.0.1:5000
 */
const http = require('http');

const BASE_URL = 'http://127.0.0.1:5000';

function request(method, path, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const payload = body ? JSON.stringify(body) : null;
    if (payload) {
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(data);
        } catch (_) {
          json = { raw: data };
        }
        resolve({ status: res.statusCode, data: json });
      });
    });

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runAudit() {
  const results = [];
  console.log('====================================================');
  console.log('   STARTING COMPLETE BACKEND & API AUDIT');
  console.log('====================================================\n');

  // 1. Health Checks
  try {
    const r1 = await request('GET', '/health');
    results.push({ name: 'GET /health', status: r1.status, pass: r1.status === 200 && r1.data.data?.database === 'connected', details: r1.data });
  } catch (e) {
    results.push({ name: 'GET /health', status: 0, pass: false, error: e.message });
  }

  try {
    const r2 = await request('GET', '/api/v1/health');
    results.push({ name: 'GET /api/v1/health', status: r2.status, pass: r2.status === 200, details: r2.data });
  } catch (e) {
    results.push({ name: 'GET /api/v1/health', status: 0, pass: false, error: e.message });
  }

  // 2. Public Catalog APIs
  try {
    const rCat = await request('GET', '/api/v1/categories');
    results.push({ name: 'GET /api/v1/categories', status: rCat.status, pass: rCat.status === 200 && rCat.data.success === true });
  } catch (e) {
    results.push({ name: 'GET /api/v1/categories', status: 0, pass: false, error: e.message });
  }

  try {
    const rSub = await request('GET', '/api/v1/subcategories');
    results.push({ name: 'GET /api/v1/subcategories', status: rSub.status, pass: rSub.status === 200 });
  } catch (e) {
    results.push({ name: 'GET /api/v1/subcategories', status: 0, pass: false, error: e.message });
  }

  try {
    const rBrand = await request('GET', '/api/v1/brands');
    results.push({ name: 'GET /api/v1/brands', status: rBrand.status, pass: rBrand.status === 200 });
  } catch (e) {
    results.push({ name: 'GET /api/v1/brands', status: 0, pass: false, error: e.message });
  }

  try {
    const rProd = await request('GET', '/api/v1/products');
    results.push({ name: 'GET /api/v1/products', status: rProd.status, pass: rProd.status === 200 && rProd.data.success === true });
  } catch (e) {
    results.push({ name: 'GET /api/v1/products', status: 0, pass: false, error: e.message });
  }

  try {
    const rFeat = await request('GET', '/api/v1/products/featured');
    results.push({ name: 'GET /api/v1/products/featured', status: rFeat.status, pass: rFeat.status === 200 });
  } catch (e) {
    results.push({ name: 'GET /api/v1/products/featured', status: 0, pass: false, error: e.message });
  }

  try {
    const rSearch = await request('GET', '/api/v1/products/search?q=test');
    results.push({ name: 'GET /api/v1/products/search', status: rSearch.status, pass: rSearch.status === 200 });
  } catch (e) {
    results.push({ name: 'GET /api/v1/products/search', status: 0, pass: false, error: e.message });
  }

  // 3. Auth Registration & Login
  const testEmail = `test_audit_${Date.now()}@example.com`;
  const testPassword = 'Password@123';
  let authToken = null;
  let refreshToken = null;

  try {
    const rReg = await request('POST', '/api/v1/auth/register', {
      name: 'Audit Customer',
      email: testEmail,
      password: testPassword,
      role: 'customer'
    });
    results.push({ name: 'POST /api/v1/auth/register', status: rReg.status, pass: rReg.status === 201 && rReg.data.success === true });
    if (rReg.data?.data?.token) {
      authToken = rReg.data.data.token;
      refreshToken = rReg.data.data.refreshToken;
    }
  } catch (e) {
    results.push({ name: 'POST /api/v1/auth/register', status: 0, pass: false, error: e.message });
  }

  try {
    const rLogin = await request('POST', '/api/v1/auth/login', {
      email: testEmail,
      password: testPassword
    });
    results.push({ name: 'POST /api/v1/auth/login', status: rLogin.status, pass: rLogin.status === 200 && rLogin.data.success === true });
    if (!authToken && rLogin.data?.data?.token) {
      authToken = rLogin.data.data.token;
      refreshToken = rLogin.data.data.refreshToken;
    }
  } catch (e) {
    results.push({ name: 'POST /api/v1/auth/login', status: 0, pass: false, error: e.message });
  }

  // 4. Authenticated Endpoints
  if (authToken) {
    try {
      const rProf = await request('GET', '/api/v1/auth/profile', null, authToken);
      results.push({ name: 'GET /api/v1/auth/profile', status: rProf.status, pass: rProf.status === 200 && rProf.data.success === true });
    } catch (e) {
      results.push({ name: 'GET /api/v1/auth/profile', status: 0, pass: false, error: e.message });
    }

    try {
      const rUpProf = await request('PUT', '/api/v1/auth/profile', { name: 'Audit Customer Updated' }, authToken);
      results.push({ name: 'PUT /api/v1/auth/profile', status: rUpProf.status, pass: rUpProf.status === 200 });
    } catch (e) {
      results.push({ name: 'PUT /api/v1/auth/profile', status: 0, pass: false, error: e.message });
    }

    try {
      const rCart = await request('GET', '/api/v1/cart', null, authToken);
      results.push({ name: 'GET /api/v1/cart', status: rCart.status, pass: rCart.status === 200 });
    } catch (e) {
      results.push({ name: 'GET /api/v1/cart', status: 0, pass: false, error: e.message });
    }

    try {
      const rWish = await request('GET', '/api/v1/wishlist', null, authToken);
      results.push({ name: 'GET /api/v1/wishlist', status: rWish.status, pass: rWish.status === 200 });
    } catch (e) {
      results.push({ name: 'GET /api/v1/wishlist', status: 0, pass: false, error: e.message });
    }

    try {
      const rAddr = await request('GET', '/api/v1/addresses', null, authToken);
      results.push({ name: 'GET /api/v1/addresses', status: rAddr.status, pass: rAddr.status === 200 });
    } catch (e) {
      results.push({ name: 'GET /api/v1/addresses', status: 0, pass: false, error: e.message });
    }

    try {
      const rOrders = await request('GET', '/api/v1/orders', null, authToken);
      results.push({ name: 'GET /api/v1/orders', status: rOrders.status, pass: rOrders.status === 200 });
    } catch (e) {
      results.push({ name: 'GET /api/v1/orders', status: 0, pass: false, error: e.message });
    }

    try {
      const rNotif = await request('GET', '/api/v1/notifications', null, authToken);
      results.push({ name: 'GET /api/v1/notifications', status: rNotif.status, pass: rNotif.status === 200 });
    } catch (e) {
      results.push({ name: 'GET /api/v1/notifications', status: 0, pass: false, error: e.message });
    }

    // Test unauthorized protected access
    try {
      const rUnauth = await request('GET', '/api/v1/auth/profile', null, null);
      results.push({ name: 'UNAUTH GET /api/v1/auth/profile (401 check)', status: rUnauth.status, pass: rUnauth.status === 401 });
    } catch (e) {
      results.push({ name: 'UNAUTH GET /api/v1/auth/profile', status: 0, pass: false, error: e.message });
    }

    // Test invalid token
    try {
      const rBadToken = await request('GET', '/api/v1/auth/profile', null, 'invalid_token_123');
      results.push({ name: 'INVALID TOKEN GET /api/v1/auth/profile (401 check)', status: rBadToken.status, pass: rBadToken.status === 401 });
    } catch (e) {
      results.push({ name: 'INVALID TOKEN GET /api/v1/auth/profile', status: 0, pass: false, error: e.message });
    }

    if (refreshToken) {
      try {
        const rRef = await request('POST', '/api/v1/auth/refresh-token', { refreshToken });
        results.push({ name: 'POST /api/v1/auth/refresh-token', status: rRef.status, pass: rRef.status === 200 });
      } catch (e) {
        results.push({ name: 'POST /api/v1/auth/refresh-token', status: 0, pass: false, error: e.message });
      }
    }

    // Logout
    try {
      const rLogout = await request('POST', '/api/v1/auth/logout', {}, authToken);
      results.push({ name: 'POST /api/v1/auth/logout', status: rLogout.status, pass: rLogout.status === 200 });
    } catch (e) {
      results.push({ name: 'POST /api/v1/auth/logout', status: 0, pass: false, error: e.message });
    }
  }

  console.log('RESULTS TABLE:');
  console.log('----------------------------------------------------');
  let passCount = 0;
  for (const r of results) {
    const symbol = r.pass ? '✓ PASS' : '✗ FAIL';
    console.log(`${symbol.padEnd(8)} [${r.status}] ${r.name}`);
    if (!r.pass && r.error) console.log(`         Error: ${r.error}`);
    if (r.pass) passCount++;
  }
  console.log('----------------------------------------------------');
  console.log(`TOTAL: ${passCount}/${results.length} ENDPOINTS PASSED.`);
}

runAudit();
