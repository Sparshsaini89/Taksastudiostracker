import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError } from './services.js';

export const validID = value => typeof value === 'string' && /^\d{1,30}$/.test(value);
export const paise = amount => /^\d+(\.\d{1,2}0*)?$/.test(String(amount)) ? Math.round(Number(amount)*100) : NaN;

export function zohoConfig(env) {
  const live = env.ZOHO_MODE === 'live';
  if ((!live && env.ZOHO_MODE !== 'sandbox') || env.ZOHO_PRICES !== 'inclusive') return null;
  if(!live && (!env.ZOHO_TEST_EMAIL || env.ZOHO_TEST_ORG_CONFIRM!==env.ZOHO_INVOICE_ORG))return null;
  if (!['CLIENT_ID','CLIENT_SECRET','PAYMENTS_REFRESH_TOKEN','INVOICE_REFRESH_TOKEN',
        'WEBHOOK_SECRET','PAYMENTS_ACCOUNT','INVOICE_ORG','TAX_MAP','SELLER_STATE','STORE_URL']
        .every(key=>env['ZOHO_'+key]?.trim())) return null;
  try {
    const taxes=JSON.parse(env.ZOHO_TAX_MAP);
    const site = new URL(env.ZOHO_STORE_URL);
    if (site.protocol!=='https:' || site.origin!==env.ZOHO_STORE_URL ||
        !validID(env.ZOHO_PAYMENTS_ACCOUNT) || !validID(env.ZOHO_INVOICE_ORG) ||
        !/^[A-Z]{2}$/.test(env.ZOHO_SELLER_STATE) || !Object.keys(taxes).length) return null;
    if (live && !['https://www.taksastudios.in','https://taksastudios.in'].includes(site.origin)) return null;
    for (const tax of Object.values(taxes)) {
      if (!/^\d{4}(\d{2}){0,2}$/.test(tax.hsn) || !validID(tax.local) || !validID(tax.interstate) ||
          tax.local===tax.interstate || !(Number.isFinite(tax.rate) && tax.rate>0 && tax.rate<=100)) return null;
    }
    return {live, taxes, site:site.origin, state:env.ZOHO_SELLER_STATE,
      account:env.ZOHO_PAYMENTS_ACCOUNT, org:env.ZOHO_INVOICE_ORG,
      host:live?'https://payments.zoho.in':'https://paymentssandbox.zoho.in'};
  } catch { return null; }
}

export function verifyEvent(raw, header, secret, config) {
  const parts=Object.fromEntries(String(header).split(',').map(s=>s.trim().split('=')));
  const digest=createHmac('sha256',secret).update(parts.t+'.').update(raw).digest();
  if (!/^\d{13}$/.test(parts.t) || !/^[a-f0-9]{64}$/i.test(parts.v) ||
      !timingSafeEqual(digest,Buffer.from(parts.v,'hex'))) throw new HttpError(401,'Invalid signature');
  // Zoho can redeliver old events. Session and payment IDs are unique in SQLite.
  const e=JSON.parse(raw);
  if (String(e.account_id)!==config.account || e.live_mode!==config.live) throw new HttpError(403,'Wrong account');
  if (e.event_type!=='payment.succeeded') return null;
  const p=e.event_object?.payment;
  if (!validID(p?.payment_id) || !validID(p.payments_session_id)) throw new HttpError(400,'Invalid event');
  return p;
}

export function zohoAPI(env,config,request=fetch) {
  const tokens=new Map();
  async function access(service) {
    const cached=tokens.get(service);
    if(cached?.until>Date.now()) return cached.token;
    const body=new URLSearchParams({grant_type:'refresh_token',client_id:env.ZOHO_CLIENT_ID,
      client_secret:env.ZOHO_CLIENT_SECRET, refresh_token:env['ZOHO_'+service+'_REFRESH_TOKEN']});
    const res=await request('https://accounts.zoho.in/oauth/v2/token',
      {method:'POST',body,redirect:'error',signal:AbortSignal.timeout(6500)});
    const {access_token,expires_in}=await res.json();
    if(!res.ok || !access_token) throw Error('Zoho authorization failed');
    tokens.set(service,{token:access_token,until:Date.now()+1000*((Number(expires_in)||3600)-90)});
    return access_token;
  }
  async function call(service,path,body) {
    const invoice=service==='INVOICE';
    const url=invoice?'https://www.zohoapis.in/invoice/v3/'+path:
      config.host+'/api/v1/'+path+'?account_id='+config.account;
    const headers={'Content-Type':'application/json',Authorization:'Zoho-oauthtoken '+await access(service)};
    if(invoice)headers['X-com-zoho-invoice-organizationid']=config.org;
    const res=await request(url,{headers,method:body?'POST':'GET',body:JSON.stringify(body),
      redirect:'error',signal:AbortSignal.timeout(8500)});
    if(res.status===401)tokens.delete(service);
    // Zoho sometimes returns numeric IDs beyond JavaScript's exact integer range.
    const data=JSON.parse(await res.text(),(k,v,ctx)=>typeof v==='number' && k.endsWith('_id')?
      (ctx?.source ?? (Number.isSafeInteger(v)?String(v):null)):v);
    if(!res.ok || data.code!==0) throw Error('Zoho API declined request');
    return data;
  }
  return {
    async start(order) {
      const {reference,customer,total}=order;
      const description='Taksa Studios '+reference;
      const redirect=config.site+'/api/zoho-return';
      const {payments_session:s}=await call('PAYMENTS','paymentsessions',{
        amount:total/100,currency:'INR',description,reference_number:reference,expires_in:900,
        configurations:{allowed_payment_methods:['upi','card','net_banking'],hosted_checkout_parameters:{
          name:customer.name,email:customer.email,phone:customer.phone,description,udf1:reference,
          success_url:redirect,failure_url:redirect}}
      });
      if(!validID(s?.payments_session_id) || !s.access_key || s.currency!=='INR' ||
         paise(s.amount)!==total || !(s.expiry_time*1000>Date.now())) throw Error('Invalid payment session');
      return {session_id:s.payments_session_id,expires:s.expiry_time*1000,
        checkout_url:config.host+'/hostedcheckout/'+encodeURIComponent(s.access_key)};
    },
    payment:async id=>(await call('PAYMENTS','payments/'+id)).payment,
    session:async id=>(await call('PAYMENTS','paymentsessions/'+id)).payments_session,
    invoice:(path,body)=>call('INVOICE',path,body)
  };
}
