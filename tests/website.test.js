import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

function fixture(t, options={}) {
  const dataDir = mkdtempSync(join(tmpdir(),'taksa-orders-'));
  const app = createApp({dataDir,...options});
  t.after(()=>{app.close();rmSync(dataDir,{force:true,recursive:true});});
  const {svc} = app;
  const {id} = svc.createProduct({sku:'moon-lamp', name:'Moon lamp',status:'active'});
  const line = {product_id:id,qty:2,unit_price:500};
  const add = qty=>svc.adjustFinished({product_id:id,qty,notes:'count',unit_cost:100});
  const stock = ()=>svc.finishedGoods().find(p=>p.id===id);
  const order = {date:'2026-12-01',order_no:'test',items:[line]};
  return {...app,line,add,stock,order};
}

test('signed intake survives lost cloud acknowledgement, duplicates and subsequent confirmation',async t=>{
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  let saved=false;
  const {server,svc,db,stock,add}=fixture(t,{password:'private',signingKey:publicKey,persistWebsite:async()=>saved});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const endpoint='http://127.0.0.1:'+server.address().port+'/api/website';
  const send=async(data,valid=true)=>{
    const payload=JSON.stringify({...data,sent:Date.now()});
    const signature=sign(null,Buffer.from(payload),privateKey).toString('base64');
    return (await fetch(endpoint,{method:'POST',body:JSON.stringify({payload,signature:valid?signature:'bad'})})).status;
  };
  const data={reference:'WEB-'+'a'.repeat(32),lines:[{name:'Moon',sku:'moon-lamp',qty:2,price:500,colour:'Red'}]};
  assert.equal(await send(data,false),401);
  assert.equal(await send(data),409);
  add(3);
  assert.equal(await send(data),503);
  saved=true;
  assert.equal(await send(data),200);
  assert.equal(stock().reserved,0);
  const id=db.get('SELECT id FROM orders').id;
  assert.equal(svc.orderDetail(id).status,'pending');
  svc.saveOrder({status:'confirmed'},id);
  assert.equal(await send(data),200);
  assert.equal(stock().reserved,2);
  assert.equal(db.get('SELECT count(*) n FROM orders').n,1);
  assert.equal(await send({...data,reference:'WEB-'+'b'.repeat(32),custom:true,lines:[{name:'Custom',sku:'custom',qty:1,price:0}]}),200);
  assert.throws(()=>svc.saveOrder({status:'confirmed'},db.get('SELECT max(id) id FROM orders').id),/select a stocked/i);
  const star=svc.createProduct({sku:'STAR-LAMP-IRG',name:'Star Lamp',status:'active',availability:'made'});
  const lines=[{sku:'arc',name:'Star Lamp',price:1499,qty:1},{sku:'cassette',name:'Cassette Card Holder',price:899,qty:1}];
  assert.equal(await send({reference:'WEB-'+'c'.repeat(32),lines}),200);
  const last=svc.orderDetail(db.get('SELECT max(id) id FROM orders').id);
  assert.equal(last.items[0].product_id,star.id);
  assert.equal(last.items[1].sku,'cassette');
  assert.equal(svc.finishedGoods().find(p=>p.sku==='cassette').on_hand,0);
});

test('aggregate lines, competing orders, stock adjustments, discounts and damaged returns',t=>{
  const {svc,order,line,stock,add}=fixture(t);
  add(3);
  for(const status of ['confirmed','shipped','delivered'])
    assert.throws(()=>svc.saveOrder({...order,status,items:[line,line]}),/4 needed/);
  const {id}=svc.saveOrder({...order,status:'confirmed'});
  assert.throws(()=>svc.saveOrder({...order,order_no:'other',status:'shipped'}),/1 available/);
  assert.throws(()=>add(-2),/unreserved/);
  svc.saveOrder({status:'shipped'},id);
  assert.throws(()=>svc.saveOrder({items:[{...line,discount:1}]},id),/dispatched/);
  assert.throws(()=>svc.saveOrder({order_discount:1},id),/locked/);
  svc.saveOrder({status:'returned',items:[{...line,returned_qty:1,restocked:false}]},id);
  svc.saveOrder({status:'cancelled',cancel_reason:'closed'},id);
  assert.equal(stock().on_hand,2);
});

test('legacy undeducted shipments allow returns and reconcile once on replenishment',t=>{
  const {svc,db,order,line,stock,add}=fixture(t);
  const {id}=svc.saveOrder(order);
  db.update('orders',id,{status:'delivered',delivery_status:'delivered',dispatch_status:'dispatched'});
  assert.throws(()=>svc.saveOrder({items:[{...line,qty:3}]},id),/dispatched/);
  svc.saveOrder({status:'returned',items:[{...line,returned_qty:1,restocked:true}]},id);
  assert.equal(stock().on_hand,0);
  add(2);
  assert.equal(stock().on_hand,1);
  add(1);
  assert.equal(stock().on_hand,2);
  assert.equal(svc.orderDetail(id).stock_deducted,1);
});
