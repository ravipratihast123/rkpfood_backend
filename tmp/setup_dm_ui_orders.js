const http = require('http');
function req(m, p, t, b) {
  return new Promise((res, rej) => {
    const d = b ? JSON.stringify(b) : null;
    const o = { hostname: 'localhost', port: 5000, path: '/api/v1' + p, method: m, headers: { 'Content-Type': 'application/json' } };
    if (t) o.headers.Authorization = 'Bearer ' + t;
    if (d) o.headers['Content-Length'] = Buffer.byteLength(d);
    const r = http.request(o, rs => {
      let x = '';
      rs.on('data', c => x += c);
      rs.on('end', () => { try { res({ status: rs.statusCode, body: JSON.parse(x) }); } catch { res({ status: rs.statusCode, body: x }); } });
    });
    r.on('error', rej);
    if (d) r.write(d);
    r.end();
  });
}
(async () => {
  const admin = await req('POST', '/auth/login', null, { email: 'admin@ecommerce.com', password: 'Admin@123456' });
  const adminToken = admin.body.data.token;
  const seller = await req('POST', '/auth/login', null, { email: 'ravi@gmail.com', password: 'Ravi@123' });
  const sellerToken = seller.body.data.token;
  const dm = await req('POST', '/auth/login', null, { email: 'delivery@test.com', password: 'Delivery@123' });
  const dmToken = dm.body.data.token;
  const profile = await req('GET', '/delivery/profile', dmToken);
  const dmId = profile.body.data._id;
  console.log('deliveryManId:', dmId);

  const ordersRes = await req('GET', '/orders/seller/my-orders?limit=50', sellerToken);
  const eligible = (ordersRes.body.data || []).filter(o =>
    o.status !== 'delivered' && o.status !== 'cancelled' && o.deliveryStatus !== 'delivered' && o.deliveryStatus !== 'failed'
  );
  console.log('eligible:', eligible.length);
  const picked = eligible.slice(0, 3);
  for (const o of picked) {
    const assign = await req('POST', '/delivery/assign/' + o._id, adminToken, { deliveryManId: dmId });
    console.log('assigned', o._id, assign.status, assign.body.success, o.parentOrder && o.parentOrder.orderId);
  }
})().catch(e => { console.error(e); process.exit(1); });
