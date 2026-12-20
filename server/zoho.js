import { zohoAPI, zohoConfig, paise, validID, verifyEvent } from './zoho-api.js';
import { saveWebsiteOrder } from './website.js';
import { HttpError } from './services.js';

const conflict=()=>new HttpError(409,'Check availability, shipping and GST details with the studio.');
function invoiceLines(order,shipping,config) {
  const {customer,lines,discount}=order;
  const goods=lines.reduce((sum,l)=>sum+paise(l.price)*l.qty,0);
  if(!Number.isSafeInteger(goods) || goods<=paise(discount)) throw conflict();
  // Allocate coupon paise cumulatively to avoid a rounding remainder or discounting freight.
  let gross=0,allocated=0;
  const items=shipping?[...lines,{sku:'shipping',name:'Shipping',qty:1,price:shipping}]:lines;
  return items.map(({sku,name,colour,price,qty})=>{
    const tax=config.taxes[sku];
    if(!tax)throw conflict();
    const isShipping=sku==='shipping';
    if(!isShipping)gross+=paise(price)*qty;
    const off=Math.round(gross*paise(discount)/goods)-allocated;
    allocated+=off;
    return {name,description:colour?'Colour: '+colour:name,quantity:qty,rate:price,
      discount:off/100,product_type:isShipping?'service':'goods',hsn_or_sac:tax.hsn,
      tax_id:customer.state===config.state?tax.local:tax.interstate};
  });
}

export function createCheckout({db,svc,env=process.env,request,persist}) {
  const config=zohoConfig(env);
  if(!config)return null;
  const api=zohoAPI(env,config,request);
  const get=ref=>db.get('SELECT * FROM zoho_checkouts WHERE reference=?',ref);
  const running=new Set();
  function patch(ref,values) {
    const keys=Object.keys(values);
    db.run('UPDATE zoho_checkouts SET '+keys.map(k=>k+'=?').join(',')+' WHERE reference=?',...Object.values(values),ref);
  }
  function state(ref) {
    const row=get(ref);
    if(!row)throw new HttpError(404,'Unknown order.');
    const paid=!!row.payment_id && row.stage!=='verify' &&
      db.get('SELECT payment_status FROM orders WHERE id=?',row.order_id).payment_status==='paid';
    return {reference:ref,paid,emailed:paid&&row.stage==='done',expired:!paid&&row.expires<Date.now()};
  }

  function reserve(data) {
    return db.tx(()=>{
      const {reference,customer:c}=data;
      if(!config.live && c.email!==env.ZOHO_TEST_EMAIL)throw conflict();
      if(db.get('SELECT id FROM orders WHERE order_no=?',reference))throw conflict();
      const shop=svc.getSettings().shop;
      const subtotal=data.lines.reduce((n,l)=>n+paise(l.price)*l.qty,0)-paise(data.discount);
      const shipping=shop.freeOver!=null&&subtotal>=paise(shop.freeOver)?0:shop.shipping||0;
      const total=subtotal+paise(shipping);
      if(!Number.isSafeInteger(total)||total<=0||total!==data.expected)throw conflict();
      const items=invoiceLines(data,shipping,config);
      saveWebsiteOrder(db,svc,{...data,name:c.name,contact:c.email},true);
      const order=db.get('SELECT id FROM orders WHERE order_no=?',reference);
      svc.saveOrder({address:[c.street,c.city,c.stateName].join(', '),phone:c.phone,pincode:c.pin},order.id);
      const rates=data.lines.map(l=>config.taxes[l.sku].rate);
      if(shipping)rates.push(config.taxes.shipping.rate);
      const taxPaise=items.reduce((sum,l,k)=>sum+Math.round((paise(l.rate)*l.quantity-paise(l.discount))*rates[k]/(100+rates[k])),0);
      const snapshot={reference,customer:c,total,items,taxPaise,org:config.org,account:config.account,live:config.live};
      db.insert('zoho_checkouts',{reference,snapshot,order_id:order.id,expires:Date.now()+930000,next_check:Date.now()+900000});
      return snapshot;
    });
  }

  async function handle(data) {
    if(data.action==='options')return {enabled:true,site:config.site,skus:Object.keys(config.taxes)};
    const ref=data.reference;
    if(!/^WEB-[a-f0-9]{32}$/.test(ref))throw new HttpError(400,'Invalid checkout.');
    if(data.action==='status')return state(ref);
    if(data.action!=='checkout'||data.origin!==config.site)throw new HttpError(403,'Invalid checkout.');
    const existing=get(ref);
    if(existing){
      const old=JSON.parse(existing.snapshot);
      if(existing.stage!=='pending'||existing.expires<=Date.now()||!existing.checkout_url||
        old.account!==config.account||old.live!==config.live||old.org!==config.org)throw conflict();
      await persist();
      return {reference:ref,url:existing.checkout_url};
    }
    const snapshot=reserve(data);
    try {
      const session=await api.start(snapshot);
      patch(ref,{...session,next_check:session.expires+10000});
      await persist();
      return {reference:ref,url:session.checkout_url};
    } catch {
      if(!get(ref).session_id) {
        patch(ref,{stage:'failed',expires:0});
        await persist();
      }
      throw new HttpError(503,'Checkout unavailable.');
    }
  }

  async function webhook(raw,signature) {
    const p=verifyEvent(raw,signature,env.ZOHO_WEBHOOK_SECRET,config);
    if(!p)return;
    const row=db.get('SELECT * FROM zoho_checkouts WHERE session_id=?',p.payments_session_id);
    if(!row)return; // Another application on the same Zoho account.
    if(row.payment_id && row.payment_id!==p.payment_id)throw conflict();
    if(['pending','expired'].includes(row.stage)) {
      patch(row.reference,{payment_id:p.payment_id,stage:'verify',next_check:0});
    }
    await persist();
  }

  // Only an authenticated payment lookup can move an order to paid.
  async function verify(row,snapshot) {
    const ref=row.reference;
    if(!row.payment_id) {
      const session=await api.session(row.session_id);
      if(session?.payments_session_id!==row.session_id)throw conflict();
      const success=session.payments?.find(p=>p.status==='succeeded');
      if(!validID(success?.payment_id)) {
        if(session.status==='expired' || (Date.now()>row.expires+86400000 && session.status!=='succeeded')){
          patch(ref,{stage:'expired',checkout_url:null});
          await persist();
          return false;
        }
        throw Error('Awaiting payment');
      }
      patch(ref,{payment_id:success.payment_id,stage:'verify'});
      row=get(ref);
    }
    const p=await api.payment(row.payment_id);
    if(p?.payment_id!==row.payment_id || p.status!=='succeeded' || p.currency!=='INR' ||
      p.payments_session_id!==row.session_id || p.reference_number!==ref ||
      paise(p.amount)!==snapshot.total || paise(p.amount_captured)!==snapshot.total ||
      paise(p.amount_refunded??0)!==0 || !Number.isSafeInteger(Number(p.date)) || !Number(p.date))throw conflict();
    const date=new Date(Number(p.date)*1000).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
    db.tx(()=>{
      const order=svc.orderDetail(row.order_id);
      if(order.status!=='pending'||order.payment_status!=='unpaid'||order.order_no!==ref ||
         order.items.length!==snapshot.items.filter(i=>i.product_type==='goods').length ||
         order.items.some((i,k)=>i.qty!==snapshot.items[k].quantity||paise(i.unit_price)!==paise(snapshot.items[k].rate))||
         paise(order.items.reduce((sum,i)=>sum+i.qty*i.unit_price-i.discount,0)
           +order.shipping_charged-order.order_discount)!==snapshot.total)throw conflict();
      svc.saveOrder({payment_status:'paid',payment_method:'Zoho Payments',paid_date:date,
        amount_paid:snapshot.total/100,status:'confirmed',payment_fee:Number(p.total_fee_amount||0),
        notes:'Zoho payment '+p.payment_id+' • GST invoice pending\n'+(order.instructions||'')},row.order_id);
      patch(ref,{stage:'paid',checkout_url:null,expires:0});
    });
    await persist();
    return true;
  }

  async function bill(ref,snapshot) {
    const c=snapshot.customer;
    const address={attention:c.name,address:c.street,city:c.city,state:c.stateName,state_code:c.state,
      zip:c.pin,country:'India',phone:c.phone};
    const gst={gst_treatment:c.gstin?'business_gst':'consumer',...(c.gstin?{gst_no:c.gstin}:{})};
    const date=svc.orderDetail(get(ref).order_id).paid_date;
    // Checkpoint before each external write. If Zoho accepts a write but loses the
    // response, quarantine that step for reconciliation instead of blindly repeating it.
    async function step(from,to,work) {
      const row=get(ref);
      if(row.stage!==from)return;
      patch(ref,{stage:'sending_'+to});
      await persist();
      const changes=await work(row);
      patch(ref,{...changes,stage:to});
      await persist();
    }
    await step('paid','contact',async()=>{
      const {contact}=await api.invoice('contacts',{contact_name:c.name+' '+ref,contact_type:'customer',
        ...(c.gstin?{company_name:c.name}:{}),place_of_contact:c.state,...gst,
        billing_address:address,shipping_address:address,
        contact_persons:[{first_name:c.name,email:c.email,phone:c.phone,is_primary_contact:true}]});
      if(!validID(contact?.contact_id))throw conflict();
      return {contact_id:contact.contact_id};
    });
    await step('contact','invoice',async row=>{
      const {invoice:i}=await api.invoice('invoices',{customer_id:row.contact_id,reference_number:ref,
        date,due_date:date,place_of_supply:c.state,...gst,is_inclusive_tax:true,
        discount_type:'item_level',is_discount_before_tax:true,line_items:snapshot.items});
      if(!validID(i?.invoice_id)||!i.invoice_number||i.currency_code!=='INR'||paise(i.total)!==snapshot.total||
         !(Number(i.tax_total)>0)||i.reference_number!==ref||
         Math.abs(paise(i.tax_total)-snapshot.taxPaise)>2*snapshot.items.length)throw conflict();
      svc.saveOrder({tax_amount:Number(i.tax_total)},row.order_id);
      return {invoice_id:i.invoice_id,invoice_number:i.invoice_number};
    });
    await step('invoice','issued',async row=>{
      await api.invoice('invoices/'+row.invoice_id+'/status/sent',{});
    });
    await step('issued','recorded',async row=>{
      const {payment}=await api.invoice('customerpayments',{customer_id:row.contact_id,payment_mode:'others',
        amount:snapshot.total/100,date,reference_number:row.payment_id,
        invoices:[{invoice_id:row.invoice_id,amount_applied:snapshot.total/100}]});
      if(!validID(payment?.payment_id)||paise(payment.amount)!==snapshot.total)throw conflict();
    });
    await step('recorded','done',async row=>{
      const {invoice}=await api.invoice('invoices/'+row.invoice_id);
      if(invoice?.status!=='paid'||paise(invoice.balance)!==0||paise(invoice.total)!==snapshot.total)throw conflict();
      await api.invoice('invoices/'+row.invoice_id+'/email?send_attachment=true',{to_mail_ids:[c.email]});
      const order=svc.orderDetail(row.order_id);
      svc.saveOrder({notes:order.notes.replace('GST invoice pending','GST invoice '+row.invoice_number+' emailed')},row.order_id);
    });
  }

  async function tick() {
    const rows=db.all("SELECT * FROM zoho_checkouts WHERE session_id IS NOT NULL AND stage IN ('pending','verify','paid','contact','invoice','issued','recorded') AND next_check<=? ORDER BY next_check LIMIT 5",Date.now());
    for(const row of rows) {
      const ref=row.reference;
      if(running.has(ref)||get(ref)?.stage!==row.stage)continue;
      running.add(ref);
      try {
        const snapshot=JSON.parse(row.snapshot);
        if(snapshot.org!==config.org||snapshot.live!==config.live||snapshot.account!==config.account)throw conflict();
        if(['pending','verify'].includes(row.stage)&&!await verify(row,snapshot))continue;
        await bill(ref,snapshot);
      } catch {
        const current=get(ref);
        if(current?.stage.startsWith('sending_')) {
          console.error('Zoho needs reconciliation',ref,current.stage);
        } else if(current) {
          patch(ref,{next_check:Date.now()+Math.min(3600000,15000*2**current.attempts),attempts:current.attempts+1});
          if(current.attempts===3)console.error('Zoho verification delayed',ref);
        }
        await persist();
      } finally { running.delete(ref); }
    }
  }
  return {handle,webhook,tick};
}
