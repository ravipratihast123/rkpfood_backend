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
  const productsRes = await request('GET', '/api/v1/products?limit=20');
  const productList = productsRes.data?.data?.products || productsRes.data?.data || [];
  const product = productList.find((p) => Array.isArray(p.variants) && p.variants.some((g) => Array.isArray(g.options) && g.options.length));
  if (!product) {
    console.log('FAIL: no product with variants found');
    process.exit(1);
  }
  const productId = product._id || product.id;
  const variant = product.variants.flatMap((g) => g.options || [])[0];
  const variantId = variant?._id || variant?.id;

  const chatRes = await request('POST', '/api/v1/chatbot/message', {
    message: 'Is this product available?',
    language: 'en',
    productId,
    variantId
  });

  const reply = chatRes.data?.data?.reply || '';
  const ok =
    chatRes.status === 200 &&
    chatRes.data?.success === true &&
    typeof reply === 'string' &&
    chatRes.data.data.conversationId &&
    Array.isArray(chatRes.data.data.products) &&
    chatRes.data.data.products.some((p) => String(p._id || p.id) === String(productId)) &&
    chatRes.data.data.products.some((p) => p.selectedVariant && p.selectedVariant.sku === variant.sku) &&
    reply.includes(variant.sku) &&
    reply.includes(String(variant.stock));

  console.log('Product-aware chat E2E:', ok ? 'PASS' : 'FAIL');
  if (!ok) {
    console.log(JSON.stringify(chatRes.data, null, 2));
    process.exit(1);
  }
  process.exit(0);
})();
