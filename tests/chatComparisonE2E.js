const http = require('http');
const BASE = 'http://127.0.0.1:5000';

function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE);
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          let parsed = null;
          try { parsed = JSON.parse(raw); } catch (e) { parsed = raw; }
          resolve({ status: res.statusCode, data: parsed });
        });
      }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

(async () => {
  const productsRes = await request('GET', '/api/v1/products?limit=2');
  const productList = productsRes.data?.data?.products || productsRes.data?.data || [];
  if (productList.length < 2) {
    console.log('FAIL: need at least 2 products');
    process.exit(1);
  }
  const ids = productList.slice(0, 2).map((p) => p._id || p.id);

  const chatRes = await request('POST', '/api/v1/chatbot/message', {
    message: 'Compare these products',
    language: 'en',
    compareProductIds: ids
  });

  const ok =
    chatRes.status === 200 &&
    chatRes.data?.success === true &&
    Array.isArray(chatRes.data?.data?.comparison?.products) &&
    chatRes.data.data.comparison.products.length === 2 &&
    Array.isArray(chatRes.data.data.products) &&
    chatRes.data.data.products.length === 2;

  console.log('Chat comparison E2E:', ok ? 'PASS' : 'FAIL');
  if (!ok) {
    console.log(JSON.stringify(chatRes.data, null, 2));
    process.exit(1);
  }
  process.exit(0);
})();
