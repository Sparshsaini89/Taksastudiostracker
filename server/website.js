import { verify } from 'node:crypto';
import { HttpError } from './services.js';
import { today } from './db.js';

// Only the production storefront holds the paired signing key.
export const websiteKey = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAZoIWs1LTUKd//Xi8TATY3X6FV1QIc8ao2K0xXJiWrBg=
-----END PUBLIC KEY-----
`;

// Existing catalogue codes verified in the studio tracker. Keep the storefront
// identifier stable even when the public product name or price changes.
const catalogueCodes = new Map([
  ['fern-lamp', 'FERN-LAMP-4IA'], ['retro-lamp', 'RETRO-LAMP-BRT'],
  ['arc', 'STAR-LAMP-IRG'], ['flute-lamp', 'FLUTE-LAMP-WQH'],
  ['calendar', 'PERPETUAL-CALENDER-FKY'],
]);

function resolveProduct(db, svc, sku, name, price) {
  const linked=db.get('SELECT id,archived FROM products WHERE website_id=? COLLATE NOCASE AND is_demo=0',sku);
  if (linked) {
    if (linked.archived) throw new HttpError(409,'Product unavailable.');
    return linked.id;
  }
  const code = catalogueCodes.get(sku) || sku;
  const matches = db.all('SELECT id, archived, is_demo FROM products WHERE sku=? COLLATE NOCASE', code);
  if (matches.length) {
    const [p] = matches;
    if(matches.length===1 && p.archived)throw new HttpError(409,'Product unavailable.');
    return matches.length === 1 && !p.archived && !p.is_demo ? p.id : null;
  }
  // A changed tracker SKU, ambiguous name or archived match needs manual review.
  if (catalogueCodes.has(sku) || !/^[a-z0-9_-]{1,64}$/i.test(sku) ||
      db.get('SELECT id FROM products WHERE name=? COLLATE NOCASE', name)) return null;
  // Names and prices here come from the signed server-side catalogue only.
  return svc.createProduct({sku:code, name, website_id:sku,availability:'made', status:'active', selling_price:price}).id;
}

export function signedRequest(envelope, key) {
  const { payload, signature } = envelope || {};
  if (typeof payload !== 'string' || typeof signature !== 'string' ||
      !verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64'))) {
    throw new HttpError(401, 'Invalid website signature.');
  }
  const data = JSON.parse(payload);
  if (!Number.isSafeInteger(data.sent) || Math.abs(Date.now()-data.sent)>=300000) throw new HttpError(400,'Expired request.');
  return data;
}

export function acceptWebsite(db, svc, envelope, key) {
  const data = signedRequest(envelope,key);
  if (Array.isArray(data.catalogue) && Number.isSafeInteger(data.sent) && Math.abs(Date.now()-data.sent)<300000) {
    const stock=svc.finishedGoods();
    const catalogue=data.catalogue.map(sku=>{
      const code=catalogueCodes.get(sku)||sku;
      const p=db.get('SELECT id,archived,availability,lead_days FROM products WHERE is_demo=0 AND (website_id=? COLLATE NOCASE OR (website_id IS NULL AND sku=? COLLATE NOCASE)) ORDER BY website_id IS NULL LIMIT 1',sku,code);
      const available=stock.find(x=>x.id===p?.id)?.available||0;
      return {sku,mode:p?.archived?'off':p?.availability||'made',inStock:available>0,days:p?.lead_days};
    });
    const {freeOver,shipping}=svc.getSettings().shop;
    return {catalogue,freeOver,shipping};
  }
  if (data.probe === true && Number.isSafeInteger(data.sent) && Math.abs(Date.now()-data.sent) < 300000) {
    return { connected:true, sent:data.sent };
  }
  if (!Number.isSafeInteger(data.sent) || Math.abs(Date.now() - data.sent) > 300000 ||
      !/^WEB-[a-f0-9]{32}$/.test(data.reference) || !Array.isArray(data.lines) || !data.lines.length) {
    throw new HttpError(400, 'Invalid website request.');
  }
  return saveWebsiteOrder(db,svc,data);
}

export function saveWebsiteOrder(db,svc,data,online=false) {
  return db.tx(() => {
    const order_no = data.reference;
    if (db.get('SELECT id FROM orders WHERE order_no=?', order_no)) return { reference: order_no };
    const notes = [online ? 'Zoho checkout • Awaiting payment' : 'taksastudios.in • Awaiting WhatsApp confirmation'];
    const items = data.lines.map(({sku, name, colour, qty, price}) => {
      let id = data.custom ? null : resolveProduct(db, svc, sku, name, price);
      if (!id && online) throw new HttpError(409,'Product requires studio confirmation.');
      if (!id) {
        id = db.get("SELECT id FROM products WHERE sku='WEB-UNMAPPED'")?.id ??
          svc.createProduct({sku:'WEB-UNMAPPED', name:'Website request – select product before confirming'}).id;
      }
      notes.push(`${qty} × ${name} [${sku}] ${colour || ''}`);
      return { product_id:id, qty, colour, unit_price:price };
    });
    const stock=svc.finishedGoods(), totals=new Map();
    for (const i of items) totals.set(i.product_id,(totals.get(i.product_id)||0)+i.qty);
    for (const [id,qty] of totals) {
      const p=stock.find(x=>x.id===id);
      if (!p || p.availability==='off' || (p.sku!=='WEB-UNMAPPED' && p.availability==='ready' && p.available<qty)) throw new HttpError(409,'Insufficient stock.');
    }
    const shop=svc.getSettings().shop;
    const total=items.reduce((v,i)=>v+i.qty*i.unit_price,0)-(data.discount||0);
    svc.saveOrder({order_no, instructions:data.notes, shipping_charged:data.custom || (shop.freeOver!=null && total>=shop.freeOver)?0:shop.shipping||0, date:today(), status:'pending', order_type:data.custom ? 'custom' : 'retail',
      channel_id:db.get("SELECT id FROM sales_channels WHERE kind='website' ORDER BY id LIMIT 1")?.id,
      customer_ref:data.name || 'Website enquiry', customer_contact:data.contact || null,
      notes:[...notes, data.notes].join('\n'), order_discount:data.discount || 0, items});
    return { reference: order_no };
  });
}
