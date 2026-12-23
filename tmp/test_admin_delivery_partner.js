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
  const login = await req('POST', '/auth/login', null, { email: 'admin@ecommerce.com', password: 'Admin@123456' });
  const adminToken = login.body.data.token;
  console.log('admin login:', login.status, !!adminToken);

  const create = await req('POST', '/admin/delivery-partners', adminToken, {
    name: 'Admin Created Partner',
    phone: '8888888888',
    vehicleType: 'bike',
    vehicleNumber: 'DL99XY1234'
  });
  console.log('create:', create.status, create.body.success, create.body.message);
  const creds = create.body.data && create.body.data.credentials;
  console.log('generated email:', creds && creds.email);
  console.log('generated password length:', creds && creds.password ? creds.password.length : 0);
  console.log('partner id:', create.body.data && create.body.data.deliveryMan && create.body.data.deliveryMan._id);

  if (creds) {
    const dmLogin = await req('POST', '/auth/login', null, { email: creds.email, password: creds.password });
    console.log('delivery login:', dmLogin.status, dmLogin.body.success, dmLogin.body.data && dmLogin.body.data.user && dmLogin.body.data.user.role);
  }

  const list = await req('GET', '/admin/delivery-partners', adminToken);
  console.log('list:', list.status, list.body.success, 'count:', list.body.data && list.body.data.length);

  const id = create.body.data && create.body.data.deliveryMan && create.body.data.deliveryMan._id;
  if (id) {
    const reset = await req('POST', '/admin/delivery-partners/' + id + '/reset-password', adminToken);
    console.log('reset:', reset.status, reset.body.success, 'new password length:', reset.body.data && reset.body.data.credentials && reset.body.data.credentials.password.length);
    const st = await req('PUT', '/admin/delivery-partners/' + id + '/status', adminToken, { isActive: false });
    console.log('deactivate:', st.status, st.body.success, st.body.data && st.body.data.isActive);
    const st2 = await req('PUT', '/admin/delivery-partners/' + id + '/status', adminToken, { isActive: true });
    console.log('activate:', st2.status, st2.body.success, st2.body.data && st2.body.data.isActive);
  }
})().catch(e => { console.error(e); process.exit(1); });
