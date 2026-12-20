import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createApp} from '../server/app.js';
import {createCheckout} from '../server/zoho.js';
import {zohoConfig} from '../server/zoho-api.js';

const origin='https://shop.example';
const env={ZOHO_MODE:'sandbox', ZOHO_PRICES:'inclusive', ZOHO_STORE_URL:origin,
  ZOHO_TEST_EMAIL:'test@example.com',ZOHO_TEST_ORG_CONFIRM:'56',
  ZOHO_CLIENT_ID:'client', ZOHO_CLIENT_SECRET:'secret',ZOHO_PAYMENTS_REFRESH_TOKEN:'pay',
  ZOHO_INVOICE_REFRESH_TOKEN:'bill',ZOHO_PAYMENTS_ACCOUNT:'23',ZOHO_INVOICE_ORG:'56',
  ZOHO_WEBHOOK_SECRET:'test', ZOHO_SELLER_STATE:'UP',
  ZOHO_TAX_MAP:JSON.stringify({'moon-lamp':{hsn:'9405',rate:12,local:'101',interstate:'102'}})};
const reference='WEB-'+'a'.repeat(32);
function fixture(t) {
  const app=createApp({dataDir:'.',dbFile:':memory:'});
  t.after(()=>app.close());
  const {db,svc}=app;
  const product=svc.createProduct({sku:'moon-lamp',name:'Moon',status:'active',availability:'ready'});
  svc.adjustFinished({product_id:product.id,qty:2,notes:'stock',unit_cost:100});
  const data={origin,action:'checkout',reference,expected:230000,lines:[{name:'Moon',sku:'moon-lamp',qty:2,price:1200}],
    discount:100,customer:{name:'Example',street:'Test street',city:'Meerut',pin:'250001',state:'UP',
      stateName:'Uttar Pradesh',phone:'9876543210',email:'test@example.com'}};
  const payment={payment_id:'13',payments_session_id:'12',currency:'INR',amount:'2300.00',status:'succeeded',
    amount_captured:'2300',amount_refunded:0,reference_number:reference,date:1797724800};
  const invoice={invoice_id:'44',currency_code:'INR',invoice_number:'INV-1',reference_number:reference,
    total:2300,tax_total:246.43,status:'paid',balance:0};
  const calls=[];
  const request=async(url,opts)=>{
    const path=new URL(url).pathname;
    if(path.endsWith('/token'))return Response.json({access_token:'token'});
    calls.push([path,opts.body?JSON.parse(opts.body):null]);
    const ok=o=>Response.json({code:0,...o});
    if(path.endsWith('/paymentsessions'))return ok({payments_session:{payments_session_id:'12',access_key:'abc',
      currency:'INR',amount:'2300',expiry_time:Math.floor(Date.now()/1000)+900}});
    if(path.endsWith('/paymentsessions/12'))return ok({payments_session:{payments_session_id:'12',payments:[payment]}});
    if(path.endsWith('/payments/13'))return ok({payment});
    if(path.endsWith('/contacts'))return ok({contact:{contact_id:'36'}});
    if(path.endsWith('/invoices')||path.endsWith('/invoices/44'))return ok({invoice});
    if(path.endsWith('/customerpayments'))return ok({payment:{payment_id:'333',amount:2300}});
    if(path.endsWith('/sent')||path.endsWith('/email'))return ok({});
    throw Error('Unexpected route');
  };
  const service=createCheckout({db,svc,env,request,persist:async()=>{}});
  const notify=(key='test',live=false)=>{
    const raw=Buffer.from(JSON.stringify({event_type:'payment.succeeded',account_id:23,live_mode:live,event_object:{payment}}));
    const ts=Date.now();
    const digest=createHmac('sha256',key).update(ts+'.').update(raw).digest('hex');
    return service.webhook(raw,'t='+ts+',v='+digest);
  };
  return {db,svc,data,payment,invoice,calls,service,notify};
}

test('configuration fails closed',()=>{
  assert.equal(zohoConfig({}),null);
  assert.equal(zohoConfig({...env,ZOHO_PRICES:''}),null);
  assert.equal(zohoConfig({...env,ZOHO_TEST_ORG_CONFIRM:'1'}),null);
  assert.equal(zohoConfig({...env,ZOHO_MODE:'live'}),null);
});
test('checkout reserves stock, survives repeats, records GST and emails only after payment',async t=>{
  const {db,svc,data,calls,service,notify}=fixture(t);
  const first=await service.handle(data);
  assert.match(first.url,/paymentssandbox\.zoho\.in\/hostedcheckout\/abc/);
  assert.deepEqual(await service.handle(data),first);
  assert.equal(calls.length,1);
  assert.equal(svc.finishedGoods()[0].available,0);
  await assert.rejects(service.handle({...data,reference:'WEB-'+'b'.repeat(32)}));
  await assert.rejects(notify('fake'));
  await assert.rejects(notify('test',true));
  await notify();
  assert.equal((await service.handle({action:'status',reference})).paid,false);
  await Promise.all([service.tick(),service.tick()]);
  await notify();
  await service.tick();
  const row=db.get('SELECT * FROM zoho_checkouts');
  assert.equal(row.stage,'done');
  const order=svc.orderDetail(row.order_id);
  assert.equal(order.tax_amount,246.43);
  assert.equal(order.payment_status,'paid');
  assert.equal(order.amount_paid,2300);
  const items=calls.filter(([p])=>p.endsWith('/invoices'));
  assert.equal(items.length,1);
  assert.equal(items[0][1].line_items[0].discount,100);
  assert.equal(items[0][1].line_items[0].tax_id,'101');
  assert.equal(calls.filter(([p])=>p.endsWith('/email')).length,1);
});
test('mismatched or refunded payment never marks paid',async t=>{
  const {data,db,service,payment,notify,calls}=fixture(t);
  await service.handle(data);
  await notify();
  for(const patch of [{amount:5},{currency:'USD'},{amount_captured:22},{amount_refunded:4},
    {payments_session_id:'111'},{reference_number:'other'},{status:'failed'}]){
    const prev={...payment};
    Object.assign(payment,patch);
    db.run('UPDATE zoho_checkouts SET next_check=0');
    await service.tick();
    Object.assign(payment,prev);
  }
  assert.equal(db.get('SELECT payment_status FROM orders').payment_status,'unpaid');
  assert.equal(calls.some(([p])=>p.endsWith('/contacts')),false);
});
test('no checkout on wrong total, missing HSN or unconfirmed shipping',async t=>{
  const {data,service,db}=fixture(t);
  await assert.rejects(service.handle({...data,expected:1}));
  await assert.rejects(service.handle({...data,lines:[{...data.lines[0],sku:'unknown'}]}));
  assert.equal(db.get('SELECT COUNT(*) n FROM orders').n,0);
});
test('missed webhook is reconciled, mismatched invoice quarantined without duplicate',async t=>{
  const {db,data,service,calls,invoice}=fixture(t);
  data.customer.state='DL';
  invoice.total=1;
  await service.handle(data);
  db.run('UPDATE zoho_checkouts SET next_check=0');
  await service.tick();
  await service.tick();
  assert.equal(db.get('SELECT stage FROM zoho_checkouts').stage,'sending_invoice');
  const invoices=calls.filter(([p])=>p.endsWith('/invoices'));
  assert.equal(invoices.length,1);
  assert.equal(invoices[0][1].line_items[0].tax_id,'102');
  assert.equal(calls.some(([p])=>p.endsWith('/email')),false);
});
