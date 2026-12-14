import { verify } from 'node:crypto';
import { HttpError } from './services.js';
import { today } from './db.js';

// Only the production storefront holds the paired signing key.
export const websiteKey = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAZoIWs1LTUKd//Xi8TATY3X6FV1QIc8ao2K0xXJiWrBg=
-----END PUBLIC KEY-----
`;

export function acceptWebsite(db, svc, envelope, key) {
  const { payload, signature } = envelope || {};
  if (typeof payload !== 'string' || typeof signature !== 'string' ||
      !verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64'))) {
    throw new HttpError(401, 'Invalid website signature.');
  }
  const data = JSON.parse(payload);
  if (data.probe === true && Number.isSafeInteger(data.sent) && Math.abs(Date.now()-data.sent) < 300000) {
    return { connected:true, sent:data.sent };
  }
  if (!Number.isSafeInteger(data.sent) || Math.abs(Date.now() - data.sent) > 300000 ||
      !/^WEB-[a-f0-9]{32}$/.test(data.reference) || !Array.isArray(data.lines) || !data.lines.length) {
    throw new HttpError(400, 'Invalid website request.');
  }
  return db.tx(() => {
    const order_no = data.reference;
    if (db.get('SELECT id FROM orders WHERE order_no=?', order_no)) return { reference: order_no };
    const notes = ['taksastudios.in • Awaiting WhatsApp confirmation'];
    const items = data.lines.map(({sku, name, colour, qty, price}) => {
      // Never guess between variants or silently add inventory to a new product.
      const match = db.all('SELECT id FROM products WHERE sku=? COLLATE NOCASE AND archived=0 AND is_demo=0', sku);
      let id = match.length === 1 && !data.custom ? match[0].id : null;
      if (!id) {
        id = db.get("SELECT id FROM products WHERE sku='WEB-UNMAPPED'")?.id ??
          svc.createProduct({sku:'WEB-UNMAPPED', name:'Website request – select product before confirming'}).id;
      }
      notes.push(`${qty} × ${name} [${sku}] ${colour || ''}`);
      return { product_id:id, qty, unit_price:price };
    });
    svc.saveOrder({order_no, date:today(), status:'pending', order_type:data.custom ? 'custom' : 'retail',
      channel_id:db.get("SELECT id FROM sales_channels WHERE kind='website' ORDER BY id LIMIT 1")?.id,
      customer_ref:data.name || 'Website enquiry', customer_contact:data.contact || null,
      notes:[...notes, data.notes].join('\n'), order_discount:data.discount || 0, items});
    return { reference: order_no };
  });
}
