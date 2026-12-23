const fs = require('fs');
const http = require('http');
function req(m,p,t,b){return new Promise((res,rej)=>{const d=b?JSON.stringify(b):null;const o={hostname:'localhost',port:5000,path:'/api/v1'+p,method:m,headers:{'Content-Type':'application/json'}};if(t)o.headers.Authorization='Bearer '+t;if(d)o.headers['Content-Length']=Buffer.byteLength(d);const r=http.request(o,rs=>{let x='';rs.on('data',c=>x+=c);rs.on('end',()=>{try{res({status:rs.statusCode,body:JSON.parse(x)})}catch{res({status:rs.statusCode,body:x})}})});r.on('error',rej);if(d)r.write(d);r.end();});}

async function main() {
  const adminToken = fs.readFileSync('C:/Users/HP/AppData/Local/Temp/admintoken.txt','utf8').trim();
  const sellerLogin = await req('POST','/auth/login',null,{email:'ravi@gmail.com',password:'Ravi@123'});
  const sellerToken = sellerLogin.body.data.token;
  const dmLogin = await req('POST','/auth/login',null,{email:'delivery@test.com',password:'Delivery@123'});
  const dmToken = dmLogin.body.data.token;

  const ordersRes = await req('GET','/orders/seller/my-orders?limit=50',sellerToken);
  const cod = ordersRes.body.data.find(o=>o.parentOrder&&o.parentOrder.paymentMethod==='cod' && o.status!=='delivered' && o.status!=='cancelled');
  if (!cod) { console.log('No eligible COD order'); return; }
  console.log('Using COD suborder:', cod._id);

  await req('POST','/delivery/assign/'+cod._id,adminToken,{deliveryManId:'6b2993d00233312e71ff7b7a'});
  await req('POST','/delivery/'+cod._id+'/accept',dmToken);
  await req('POST','/delivery/'+cod._id+'/pickup',dmToken);
  await req('POST','/delivery/'+cod._id+'/status',dmToken,{status:'out_for_delivery'});
  const arr = await req('POST','/delivery/'+cod._id+'/status',dmToken,{status:'arrived'});
  const otp = arr.body.data && arr.body.data.otp;
  const ver = await req('POST','/delivery/'+cod._id+'/verify-otp',dmToken,{otp});
  console.log('verify:', ver.status, ver.body.success, ver.body.message);

  // fetch suborder to check cod fields
  // use seller orders again
  const or2 = await req('GET','/orders/seller/my-orders?limit=50',sellerToken);
  const updated = or2.body.data.find(o=>o._id===cod._id);
  console.log('codQrId:', updated && updated.codQrId);
  console.log('codPaymentStatus:', updated && updated.codPaymentStatus);
  console.log('codQrImageUrl:', updated && updated.codQrImageUrl);
}
main().catch(e=>{console.error(e);process.exit(1);});