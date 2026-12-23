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
  const login = await req('POST', '/auth/login', null, { email: 'delivery@test.com', password: 'Delivery@123' });
  console.log('login:', login.status, login.body.success, login.body.message);
  const token = login.body.data && login.body.data.token;
  if (!token) return;
  const list = await req('GET', '/delivery/assigned', token);
  const orders = list.body.data || [];
  console.log('assigned count:', orders.length);
  orders.forEach(o => console.log(o._id, o.deliveryStatus, o.status, o.paymentStatus, o.parentOrder && o.parentOrder.paymentMethod, o.parentOrder && o.parentOrder.orderId));
})().catch(e => { console.error(e); process.exit(1); });
