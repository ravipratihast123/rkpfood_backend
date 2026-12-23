const fs = require('fs');
const http = require('http');

function request(method, path, token, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: 'localhost', port: 5000, path: '/api/v1' + path, method,
      headers: { 'Content-Type': 'application/json' }
    };
    if (token) opts.headers.Authorization = 'Bearer ' + token;
    if (data) opts.headers['Content-Length'] = Buffer.byteLength(data);
    const req = http.request(opts, (res) => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(d) }); }
        catch { resolve({ status: res.statusCode, body: d }); }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function main() {
  const adminToken = fs.readFileSync('C:/Users/HP/AppData/Local/Temp/admintoken.txt', 'utf8').trim();
  // seller login
  const sellerLogin = await request('POST', '/auth/login', null, { email: 'ravi@gmail.com', password: 'Ravi@123' });
  const sellerToken = sellerLogin.body.data.token;
  // get seller orders
  const ordersRes = await request('GET', '/orders/seller/my-orders?limit=50', sellerToken);
  const cod = ordersRes.body.data.find(o => o.parentOrder && o.parentOrder.paymentMethod === 'cod');
  if (!cod) { console.log('No COD order found'); return; }
  const subId = cod._id;
  console.log('Using suborder:', subId);

  const dmId = '6b2993d00233312e71ff7b7a';
  // assign
  const assignRes = await request('POST', '/delivery/assign/' + subId, adminToken, { deliveryManId: dmId });
  console.log('assign:', assignRes.status, assignRes.body.success, assignRes.body.message);

  // delivery man login
  const dmLogin = await request('POST', '/auth/login', null, { email: 'delivery@test.com', password: 'Delivery@123' });
  const dmToken = dmLogin.body.data.token;
  console.log('dm login:', dmLogin.status, !!dmToken);

  // accept
  const acc = await request('POST', '/delivery/' + subId + '/accept', dmToken);
  console.log('accept:', acc.status, acc.body.success, acc.body.message);

  // pickup
  const pick = await request('POST', '/delivery/' + subId + '/pickup', dmToken);
  console.log('pickup:', pick.status, pick.body.success, pick.body.message);

  // out_for_delivery
  const ofd = await request('POST', '/delivery/' + subId + '/status', dmToken, { status: 'out_for_delivery' });
  console.log('out_for_delivery:', ofd.status, ofd.body.success, ofd.body.message);

  // arrived (generates OTP)
  const arr = await request('POST', '/delivery/' + subId + '/status', dmToken, { status: 'arrived' });
  console.log('arrived:', arr.status, arr.body.success, arr.body.message, 'otp:', arr.body.data && arr.body.data.otp);

  // verify OTP with wrong code
  const wrong = await request('POST', '/delivery/' + subId + '/verify-otp', dmToken, { otp: '000000' });
  console.log('wrong otp:', wrong.status, wrong.body.success, wrong.body.message);

  // We need the actual OTP. In non-production it's returned above.
  const otp = arr.body.data && arr.body.data.otp;
  if (otp) {
    const ok = await request('POST', '/delivery/' + subId + '/verify-otp', dmToken, { otp });
    console.log('correct otp:', ok.status, ok.body.success, ok.body.message);
  } else {
    console.log('OTP not returned (production mode) - skipping verify');
  }

  // fail delivery test on another order? skip
  // assigned list
  const list = await request('GET', '/delivery/assigned', dmToken);
  console.log('assigned list count:', list.body.data && list.body.data.length);
}

main().catch(e => { console.error(e); process.exit(1); });