const fs = require('fs');
const http = require('http');
function req(m,p,t,b){return new Promise((res,rej)=>{const d=b?JSON.stringify(b):null;const o={hostname:'localhost',port:5000,path:'/api/v1'+p,method:m,headers:{'Content-Type':'application/json'}};if(t)o.headers.Authorization='Bearer '+t;if(d)o.headers['Content-Length']=Buffer.byteLength(d);const r=http.request(o,rs=>{let x='';rs.on('data',c=>x+=c);rs.on('end',()=>{try{res({status:rs.statusCode,body:JSON.parse(x)})}catch{res({status:rs.statusCode,body:x})}})});r.on('error',rej);if(d)r.write(d);r.end();});}

async function main() {
  const adminToken = fs.readFileSync('C:/Users/HP/AppData/Local/Temp/admintoken.txt','utf8').trim();
  const sellerLogin = await req('POST','/auth/login',null,{email:'ravi@gmail.com',password:'Ravi@123'});
  const sellerToken = sellerLogin.body.data.token;
  const dmLogin = await req('POST','/auth/login',null,{email:'delivery@test.com',password:'Delivery@123'});
  const dmToken = dmLogin.body.data.token;

  // profile get/update
  const prof = await req('GET','/delivery/profile',dmToken);
  console.log('profile get:', prof.status, prof.body.success);
  const up = await req('PUT','/delivery/profile',dmToken,{vehicleType:'bike',vehicleNumber:'DL01AB1234',isAvailable:true});
  console.log('profile update:', up.status, up.body.success, up.body.data && up.body.data.vehicleNumber);
  const avail = await req('PUT','/delivery/availability',dmToken,{isAvailable:false});
  console.log('availability:', avail.status, avail.body.success, avail.body.data && avail.body.data.isAvailable);

  // get a COD suborder not delivered
  const ordersRes = await req('GET','/orders/seller/my-orders?limit=50',sellerToken);
  const cod = ordersRes.body.data.find(o=>o.parentOrder&&o.parentOrder.paymentMethod==='cod' && o.status!=='delivered' && o.status!=='cancelled');
  if (!cod) { console.log('No eligible COD order'); return; }
  console.log('Using COD suborder:', cod._id, cod.status);

  // assign
  const assignRes = await req('POST','/delivery/assign/'+cod._id,adminToken,{deliveryManId:'6b2993d00233312e71ff7b7a'});
  console.log('assign:', assignRes.status, assignRes.body.success, assignRes.body.message);

  // accept, pickup, OFD, arrived
  await req('POST','/delivery/'+cod._id+'/accept',dmToken);
  await req('POST','/delivery/'+cod._id+'/pickup',dmToken);
  await req('POST','/delivery/'+cod._id+'/status',dmToken,{status:'out_for_delivery'});
  const arr = await req('POST','/delivery/'+cod._id+'/status',dmToken,{status:'arrived'});
  const otp = arr.body.data && arr.body.data.otp;
  console.log('arrived otp:', otp);

  // fail delivery instead of verifying
  const fail = await req('POST','/delivery/'+cod._id+'/fail',dmToken,{reason:'Customer not available at address'});
  console.log('fail delivery:', fail.status, fail.body.success, fail.body.message);

  // reset availability
  await req('PUT','/delivery/availability',dmToken,{isAvailable:true});
}
main().catch(e=>{console.error(e);process.exit(1);});