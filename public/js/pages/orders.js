// Orders: from creation to completion. Status drives stock (confirmed / processing reserve it,
// shipped deducts it once, cancelled releases or returns it); payment is tracked separately.
// An order counts as a sale when it meets the recognition rule in Settings (default: delivered).
import { computeOrder } from '/shared/calc.js';
import {
  GET, POST, PUT, esc, inr, n, date, today, store, invalidate, toast, showError, confirmDialog, modal, dataTable, pageHead, demoTag,
  ApiError, showFieldErrors, actualTag, estTag, qs, orderTag, paymentTag, ORDER_STATUS, PAYMENT_STATUS, rangeFilter, bindRange,
} from '../core.js';

const STATUS_HELP = {
  pending: 'Waiting for you to confirm with the customer. No stock is held.',
  confirmed: 'Reserve available stock and queue any made-to-order shortage.',
  processing: 'Being made or packed. Reserved stock stays held.',
  shipped: 'Dispatched. Stock is deducted once.',
  delivered: 'Received by the customer.',
  cancelled: 'Reserved stock is released.',
  returned: 'Record which items came back and whether they are sellable.',
};

export async function render(el, parts, query) {
  if (parts[0] === 'new') return editor(el, null, query);
  if (parts[0]) return editor(el, await GET(`/api/orders/${parts[0]}`), query);
  const status = query.status || '';
  const tests=query.tests==='1';
  const all=await GET('/api/orders'+qs({from:query.from,to:query.to,tests:tests?'1':''}));
  const rows=status?all.filter(o=>o.status===status):all;
  const filters=[['','All'],...Object.entries(ORDER_STATUS).filter(([k])=>all.some(o=>o.status===k)||status===k)];
  el.innerHTML=pageHead(tests?'Test orders':'Orders',{actions:`<a class="btn" href="#/production">To make</a><a class="btn btn-primary" href="#/orders/new">+ New order</a>`})+
    `<div class="quick-actions">${filters.map(([k,label])=>`<a class="btn ${status===k?'btn-primary':''}" href="#/orders${qs({...query,status:k})}">${esc(label)} · ${k?all.filter(o=>o.status===k).length:all.length}</a>`).join('')}
    <a href="${tests?'#/orders':'#/orders?tests=1'}">${tests?'Back to orders':'Test orders'}</a></div>
    <details class="more" ${query.from||query.to?'open':''}><summary>Dates &amp; more</summary><div class="filters">${rangeFilter(query)}<a href="#/orders/new?direct=1">Walk-in sale</a></div></details><div data-t></div>`;
  const go = (r) => {location.hash='#/orders'+qs({...query,from:r.from??el.querySelector('[data-f=from]').value,to:r.to??el.querySelector('[data-f=to]').value});};
  el.querySelectorAll('[data-f]').forEach((x) => x.addEventListener('change', () => go({})));
  bindRange(el, go);
  dataTable(el.querySelector('[data-t]'), {
    rows, onRowClick: (o) => { location.hash = `#/orders/${o.id}`; }, empty: 'No orders here yet.',
    columns: [
      { key: 'order_no', label: 'Order', render: (o) => `<a class="mono" href="#/orders/${o.id}" title="${esc(o.order_no)}">${esc(o.order_no.startsWith('WEB-')?o.order_no.slice(0,12):o.order_no)}</a>${demoTag(o)}` },
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'customer_ref', label: 'Customer', render: (o) => `${esc(o.customer_ref || '—')}${o.customer_contact ? `<div class="muted small">${esc(o.customer_contact)}</div>` : ''}` },
      { key: 'items', label: 'Products', sortValue: (o) => o.items.length, render: (o) => esc(o.items.map((i) => `${i.qty}× ${i.product_name}`).join(', ')) },
      { key: 'status', label: 'Status', render: (o) => orderTag(o.status) },
      { key: 'payment_status', label: 'Payment', render: (o) => paymentTag(o.payment_status) },
      { key: 'total', label: 'Total', type: 'money', sortValue: (o) => o.financials.customerTotal, render: (o) => inr(o.financials.customerTotal) },
      { key: 'sale', label: 'Sale', sortValue: (o) => (o.recognized ? 1 : 0), render: (o) => (o.recognized ? actualTag('Counted') : '<span class="muted small">Not yet</span>') },
    ],
  });
}

const newNo = () => `ORD-${today().replace(/-/g, '').slice(2)}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`;

async function editor(view, existing, query = {}) {
  const el = document.createElement('div');
  view.replaceChildren(el);
  const [products, channels, settings] = await Promise.all([GET('/api/products'), store.channels(), store.settings()]);
  const byId = (id) => products.find((p) => p.id === Number(id));
  const direct = !existing && query.direct === '1';
  const locked = !!existing && (existing.stock_deducted || ['shipped','delivered','returned'].includes(existing.status));
  const isWebsiteRequest = !!existing?.order_no.startsWith('WEB-');
  const defaultChannel = channels.find((c) => c.kind === 'direct') || channels[0];
  const first = query.product ? byId(query.product) : null;
  const o = existing ? { ...existing, items: existing.items.map((i) => ({ ...i })) } : {
    order_no: newNo(), date: today(), customer_ref: direct ? 'Walk-in customer' : '', customer_contact: '', channel_id: defaultChannel?.id || null, order_type: 'retail',
    prices_include_tax: settings.tax.gstRegistered ? 1 : 0, order_discount: 0, shipping_charged: direct?0:settings.shop.shipping, tax_amount: 0, commission: 0, payment_fee: 0, shipping_expense: 0, packaging_expense: 0, other_expense: 0,
    status: direct ? 'delivered' : 'pending', payment_status: direct ? 'paid' : 'unpaid', amount_paid: 0, payment_due_date: null, cancel_reason: '', refund_amount: 0, refund_tax: 0, refund_date: null, notes: '',
    items: [{ product_id: first?.id || '', qty: 1, unit_price: first?.price ?? 0, discount: 0, returned_qty: 0, restocked: 0 }],
  };
  const calc = () => computeOrder({
    items: o.items.map((i) => ({ qty: Number(i.qty) || 0, unitPrice: Number(i.unit_price) || 0, discount: Number(i.discount) || 0, unitCost: i.unit_cost ?? (byId(i.product_id)?.saved_cost || 0), returnedQty: Number(i.returned_qty) || 0, restocked: !!i.restocked })),
    orderDiscount: o.order_discount, shippingCharged: o.shipping_charged, pricesIncludeTax: !!Number(o.prices_include_tax), taxAmount: o.tax_amount, commission: o.commission, paymentFee: o.payment_fee,
    shippingExpense: o.shipping_expense, packagingExpense: o.packaging_expense, otherExpense: o.other_expense, refundAmount: o.refund_amount, refundTax: o.refund_tax, amountPaid: o.amount_paid, cancelled: o.status === 'cancelled',
  });
  const money = (k, label, help = '') => `<label class="field">${label}<div class="unit-input"><input type="number" step="0.01" min="0" data-k="${k}" name="${k}" ${locked && k === 'order_discount' ? 'disabled' : ''} value="${o[k] ?? 0}"><span>₹</span></div>${help ? `<span class="help">${help}</span>` : ''}<span class="err" data-err="${k}"></span></label>`;
  const select = (k, label, options) => `<label class="field">${label}<select data-k="${k}" name="${k}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(o[k]) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select><span class="err" data-err="${k}"></span></label>`;
  const statusOptions = Object.entries(ORDER_STATUS).filter(([k]) => !locked || !['pending', 'confirmed', 'processing'].includes(k) || k === o.status);

  const choices=(id,value)=>`<datalist id="${id}">${String(value||'').split(',').map(v=>`<option value="${esc(v.trim())}"></option>`).join('')}</datalist>`;
  const contact=(k,label,list='')=>`<label class="field">${label}<input data-k="${k}" value="${esc(o[k])}" ${list?'list="'+k+'"':''}></label>${list?choices(k,list):''}`;
  const steps={pending:['confirmed','Confirm order'],confirmed:['processing','Start preparing'],processing:['shipped','Dispatch'],shipped:['delivered','Mark delivered']};
  function draw() {
    const next=steps[o.status];
    const digits=String(o.phone||o.customer_contact||'').replace(/[^0-9]/g,'');
    const chat=/^[0-9]{10,15}$/.test(digits)?`<a class="btn" target="_blank" rel="noopener noreferrer" href="https://wa.me/${digits.length===10?'91':''}${digits}">WhatsApp</a>`:'';
    const actions=existing&&!existing.voided&&!o.is_test?`<div class="quick-actions">
      ${next?`<button class="btn-primary" data-step="${next[0]}">${next[1]}</button>`:''}
      ${o.status==='confirmed'?'<button data-step="shipped">Dispatch</button>':''}
      ${!locked&&!o.cancelled?'<button data-step="cancelled">Cancel order</button>':''}
      ${chat}<button data-save>Save changes</button></div>`:'';

    const title = existing ? `Order <span class="mono">${esc(o.order_no)}</span>${demoTag(o)}` : direct ? 'Record direct sale' : 'Create order';
    el.innerHTML = `${pageHead(title, {
      crumbs: '<a href="#/orders">Orders</a>',
      sub: existing ? `${orderTag(existing.status)} ${paymentTag(existing.payment_status)}` : direct ? 'Record an order placed in person.' : '',
      actions: existing && !existing.voided ? `${['shipped', 'delivered', 'returned'].includes(existing.status) ? '<button data-return>Return / refund</button>' : ''}<button class="btn-danger" data-void>Void order</button>` : '',
    })}
    ${actions}
    ${o.is_test?'<div class="notice">Test order · Excluded from stock and sales</div>':''}
    ${existing?.voided ? `<div class="notice bad">Voided: ${esc(existing.void_reason)}</div>` : ''}
    ${isWebsiteRequest && existing.status === 'pending' ? `<div class="notice">Website order · Match this reference with the customer’s WhatsApp message. Confirmation reserves available units and queues made-to-order shortages.</div>` : ''}
    ${locked ? '<div class="notice">This order has shipped, so its products, quantities and prices are locked. Use “Record return / refund” for returned items.</div>' : ''}
    <div class="split"><div class="stack">
      <div class="card"><h3>Customer</h3><div class="form-grid" style="margin-top:12px">
        <label class="field">Customer name<input data-k="customer_ref" value="${esc(o.customer_ref || '')}"></label>
        <label class="field">Contact (optional)<input data-k="customer_contact" value="${esc(o.customer_contact || '')}" placeholder="Phone, email or address"></label>
        ${contact('phone','WhatsApp phone')}${contact('address','Delivery address')}${contact('pincode','Pincode')}
        <label class="field wide">Customer instructions<textarea data-k="instructions">${esc(o.instructions||'')}</textarea></label>
        </div><details class="more"><summary>Order reference, channel &amp; dates</summary><div class="form-grid">
        <label class="field">Order number *<input data-k="order_no" name="order_no" ${existing?.order_no.startsWith('WEB-') ? 'readonly' : ''} value="${esc(o.order_no)}"><span class="err" data-err="order_no"></span></label>
        <label class="field">Order date *<input type="date" data-k="date" name="date" value="${esc(o.date)}"></label>
        ${[['shipped_date','Shipped'],['delivered_date','Delivered'],['paid_date','Paid']].map(([k,label]) => `<label class="field">${label} date<input type="date" data-k="${k}" value="${esc(o[k] || '')}" ${k === 'shipped_date' && existing?.stock_deducted ? 'disabled' : ''}></label>`).join('')}
        ${select('channel_id' , 'Sales channel', channels.map((c) => [c.id, c.name]))}
      </div></details></div>
      <div class="card"><div class="card-head"><h3>Products</h3><span class="hint">Choose from the catalogue. Stock shown is what's available now.</span></div>
        <div class="table-wrap"><table class="edit compact"><thead><tr><th>Product</th><th class="num">Qty</th><th class="num">Price / unit</th><th class="num">Discount</th><th class="num">Line total</th>${existing ? '<th class="num">Returned</th>' : ''}<th></th></tr></thead><tbody>
        ${o.items.map((it, i) => {
          const p = byId(it.product_id);
          const line = (Number(it.qty) || 0) * (Number(it.unit_price) || 0) - (Number(it.discount) || 0);
          return `<tr><td style="min-width:220px"><select data-i="${i}" data-ik="product_id" name="items.${i}.product_id" ${locked ? 'disabled' : ''}><option value="">Choose a product…</option>${products.filter((x) => !x.archived || x.id === Number(it.product_id)).map((x) => `<option value="${x.id}" ${x.id === Number(it.product_id) ? 'selected' : ''}>${esc(x.name)} · ${esc(x.sku)}</option>`).join('')}</select>
            <div class="line-options">${[['colour','Colour',p?.colours||settings.shop.colours],['variant','Variant',p?.variants]].map(([k,l,v])=>`<input aria-label="${l}" placeholder="${l}" list="${k}${i}" data-i="${i}" data-ik="${k}" value="${esc(it[k])}" ${locked?'disabled':''}>${choices(k+i,v)}`).join('')}</div>
            ${p ? `<div class="muted small">${n(p.available, 0)} available${p.reserved ? ` · ${n(p.reserved, 0)} reserved` : ''}${!locked && o.status==='pending' && p.available<Number(it.qty)?(p.availability==='made'?' · Queue for production':' · Check stock'):''}</div>` : ''}</td>
            <td style="min-width:70px"><input type="number" step="1" min="1" data-i="${i}" data-ik="qty" name="items.${i}.qty" value="${it.qty}" ${locked ? 'disabled' : ''}></td>
            <td style="min-width:100px"><input type="number" step="0.01" min="0" data-i="${i}" data-ik="unit_price" name="items.${i}.unit_price" value="${it.unit_price}" ${locked ? 'disabled' : ''}></td>
            <td style="min-width:90px"><input type="number" step="0.01" min="0" data-i="${i}" data-ik="discount" ${locked ? 'disabled' : ''} value="${it.discount || 0}"></td>
            <td class="num">${inr(line)}</td>
            ${existing ? `<td class="num">${it.returned_qty ? `${it.returned_qty}${it.restocked ? ' <span class="muted small">restocked</span>' : ''}` : '—'}</td>` : ''}
            <td>${locked || o.items.length === 1 ? '' : `<button class="icon-btn" data-del="${i}" aria-label="Remove line">✕</button>`}</td></tr>`;
        }).join('')}
        </tbody></table></div>${locked ? '' : '<div class="actions" style="margin-top:10px"><button class="btn-sm" data-add>+ Add product</button></div>'}</div>
      <div class="card"><h3>${isWebsiteRequest ? 'Next step' : 'Status &amp; payment'}</h3><div class="form-grid" style="margin-top:12px">
        ${existing?orderTag(o.status):`<label class="field">Initial status<select data-k="status">${statusOptions.filter(([k])=>!['returned','cancelled'].includes(k)).map(([k,l])=>`<option value="${k}" ${o.status===k?'selected':''}>${esc(l)}</option>`).join('')}</select></label>`}
        ${select('payment_status','Payment',Object.entries(PAYMENT_STATUS))}
        ${money('amount_paid','Amount received',o.payment_status==='paid'?'Blank means paid in full':'')}
        ${contact('payment_method','Payment method',settings.shop.methods)}
        ${contact('courier','Courier',settings.shop.couriers)}${contact('tracking','Tracking ID')}
        <label class="field wide">Internal notes<textarea data-k="notes">${esc(o.notes||'')}</textarea></label>
        ${o.status==='pending'?`<label class="check"><input type="checkbox" data-k="is_test" ${o.is_test?'checked':''}> Test order</label>`:''}
      </div>
      <details class="more"><summary>${isWebsiteRequest ? 'More order details' : 'More: order discount, shipping, tax and fees'}</summary><div class="form-grid" style="margin-top:12px">
        ${money('order_discount', 'Order discount')}${money('shipping_charged', 'Shipping charged to customer')}
        ${select('prices_include_tax', 'Prices', [[1, 'include tax (GST inside price)'], [0, 'exclude tax (added on top)']])}${money('tax_amount', 'Tax (GST) amount')}
        ${money('commission', 'Marketplace commission')}${money('payment_fee', 'Payment fees')}${money('shipping_expense', 'Shipping paid by you')}${money('packaging_expense', 'Packaging cost')}${money('other_expense', 'Other selling cost')}
        <label class="field">Payment due<input type="date" data-k="payment_due_date" value="${esc(o.payment_due_date || '')}"><span class="help">Blank = order date + ${settings.revenue.paymentTermsDays} days</span></label>
      </div><div class="actions" style="margin-top:8px"><button class="btn-sm" data-fees>Estimate fees from channel settings</button></div></details></div>
    </div>
    <div class="sticky stack"><div class="card" data-sum></div>
      <div class="card"><button class="btn-primary" data-save ${existing?.voided ? 'disabled' : ''}>${isWebsiteRequest ? 'Save changes' : existing ? 'Save changes' : direct ? 'Record order' : 'Create order'}</button>
        <p class="muted small" style="margin-top:10px">${isWebsiteRequest ? 'Made-to-order shortages appear in Production.' : 'Stock is deducted at dispatch.'}</p></div></div></div>`;
    sum();
  }
  function sum() {
    if(!existing&&!direct&&!el.dataset.shippingEdited){
      const subtotal=o.items.reduce((v,i)=>v+i.qty*i.unit_price-(i.discount||0),0)-o.order_discount;
      o.shipping_charged=subtotal>=settings.shop.freeOver?0:settings.shop.shipping;
      el.querySelector('[data-k=shipping_charged]').value=o.shipping_charged;
    }
    const c = calc();
    el.querySelector('[data-sum]').innerHTML = `<div class="card-head"><h3>Totals</h3></div>
      ${[['Products', c.itemsGross], ['Discounts', c.discounts ? -c.discounts : 0], ['Shipping charged', Number(o.shipping_charged) || 0]].map(([k, v]) => `<div class="result-row"><span class="k">${k}</span><span>${inr(v)}</span></div>`).join('')}
      <div class="result-row big"><span>Order total</span><span>${inr(c.customerTotal)}</span></div>
      ${c.refunds ? `<div class="result-row"><span class="k">Refunded</span><span>${inr(-c.refunds)}</span></div>` : ''}
      <div class="result-row"><span class="k">Still to collect</span><span>${inr(c.amountDue)}</span></div>
      <div class="result-row"><span class="k">Cost of goods ${o.items.every((i) => i.cost_source === 'actual') ? actualTag('stock') : estTag('costing')}</span><span>${inr(c.cogs)}</span></div>
      <div class="result-row"><span class="k">Gross profit</span><span>${inr(c.grossProfit)}</span></div>
      ${c.issues.length ? `<ul class="issues">${c.issues.map((i) => `<li class="${i.level}">${esc(i.message)}</li>`).join('')}</ul>` : ''}`;
  }
  const val = (t) => (t.type === 'checkbox' ? (t.checked ? 1 : 0) : t.type === 'number' ? (t.value === '' ? 0 : Number(t.value)) : t.value === '' ? null : t.value);
  el.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.k === 'status' || t.dataset.k === 'payment_status') { o[t.dataset.k] = t.value; draw(); }
    if (t.dataset.ik === 'product_id') {
      const it = o.items[t.dataset.i], p = byId(t.value);
      it.product_id = Number(t.value);
      if (!(existing?.order_no.startsWith('WEB-') && it.unit_price > 0) && p?.price !== null && p?.price !== undefined) it.unit_price = p.price;
      delete it.unit_cost; delete it.cost_source;
      draw();
    }
  });
  el.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.k && !['status', 'payment_status'].includes(t.dataset.k)) o[t.dataset.k] = ['channel_id', 'prices_include_tax'].includes(t.dataset.k) ? Number(t.value) : val(t);
    if(t.dataset.k==='shipping_charged')el.dataset.shippingEdited='1';
    if(t.dataset.k==='is_test'){draw();return;}
    if (t.dataset.ik && t.dataset.ik !== 'product_id') {
      o.items[t.dataset.i][t.dataset.ik] = val(t);
      if (t.dataset.ik === 'qty' && !locked) { delete o.items[t.dataset.i].unit_cost; delete o.items[t.dataset.i].cost_source; }
      const tr = t.closest('tr');
      const it = o.items[t.dataset.i];
      tr.querySelector('td:nth-child(5)').textContent = inr((Number(it.qty) || 0) * (Number(it.unit_price) || 0) - (Number(it.discount) || 0));
    }
    sum();
  });
  el.addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if(t.dataset.step){
      const status=t.dataset.step;
      const cancel=status==='cancelled';
      const ok=await confirmDialog({title:t.textContent+'?',message:esc(STATUS_HELP[status])+' Any edits on this page will also be saved.',confirmLabel:t.textContent,reason:cancel,danger:cancel});
      if(ok) await save(t,{status,...(cancel?{cancel_reason:ok}:{})});
      return;
    }
    if (t.matches('[data-add]')) { o.items.push({ product_id: '', qty: 1, unit_price: 0, discount: 0 }); draw(); }
    if (t.dataset.del !== undefined) { o.items.splice(Number(t.dataset.del), 1); draw(); }
    if (t.matches('[data-fees]')) {
      const ch = channels.find((c) => c.id === Number(o.channel_id));
      if (!ch) return;
      const c = calc();
      const base = c.itemsGross - c.discounts + (ch.fee_base === 'net' ? -o.tax_amount : 0);
      const r2 = (v) => Math.round(v * 100) / 100, feeTax = 1 + ch.fee_tax_pct / 100;
      o.commission = r2((base * ch.commission_pct) / 100 * feeTax + ch.fixed_fee_per_order);
      o.payment_fee = r2((base * ch.payment_fee_pct) / 100 * feeTax);
      o.shipping_expense = ch.shipping_per_order;
      o.packaging_expense = r2(ch.packaging_per_unit * o.items.reduce((a, i) => a + (Number(i.qty) || 0), 0));
      toast(`Filled from “${ch.name}” settings${ch.verified ? '' : ' (unverified estimate)'}. Replace with the actual amounts when you know them.`, ch.verified ? '' : 'warn');
      draw(); el.querySelector('[data-fees]').closest('details').open = true;
    }
    if (t.matches('[data-return]')) returnDialog();
    if (t.matches('[data-void]')) {
      const reason = await confirmDialog({ title: 'Void this order?', message: 'A voided order is removed from every total and any stock it moved is put back. The record stays in the audit trail.', confirmLabel: 'Void order', danger: true, reason: true });
      if (!reason) return;
      try { await POST(`/api/orders/${existing.id}/void`, { reason }); invalidate('products'); toast('Order voided.'); (await import('../main.js')).rerender(); } catch (err) { showError(err); }
    }
    if (t.matches('[data-save]')) save(t);
  });

  async function save(btn, extra = {}) {
    if(el.dataset.saving)return false;
    el.dataset.saving='1';
    if (btn) btn.disabled = true;
    try {
      const body = { ...o, ...extra, expected_status:existing?.status, items: (extra.items || o.items).map((i) => ({ product_id: i.product_id, colour:i.colour, variant:i.variant, qty: i.qty, unit_price: i.unit_price, discount: i.discount, returned_qty: i.returned_qty || 0, restocked: !!i.restocked })) };
      delete body.financials; delete body.recognized; delete body.sale_date;
      if (body.payment_status === 'paid' && !Number(body.amount_paid)) body.amount_paid = calc().customerTotal;
      const r = existing ? await PUT(`/api/orders/${existing.id}`, body) : await POST('/api/orders', body);
      invalidate('products');
      r.warnings?.forEach((w) => toast(w, 'warn'));
      toast(existing ? 'Order saved.' : direct ? 'Sale recorded.' : 'Order created.');
      if (existing) (await import('../main.js')).rerender(); else location.hash = `#/orders/${r.id}`;
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.errors.length) showFieldErrors(el, err.errors);
      showError(err);
      return false;
    } finally { delete el.dataset.saving; if (btn) btn.disabled = false; }
  }

  function returnDialog() {
    const items = o.items.map((i) => ({ ...i }));
    const m = modal({
      title: `Return / refund — ${o.order_no}`, wide: true,
      body: `<p class="muted small">Enter how many units came back. Ticking “Back in stock” adds them to finished stock (once). The refund reduces this sale's value.</p>
        <div class="table-wrap"><table class="edit compact"><thead><tr><th>Product</th><th class="num">Sold</th><th class="num">Returned</th><th>Back in stock</th></tr></thead><tbody>
        ${items.map((it, i) => `<tr><td>${esc(it.product_name || byId(it.product_id)?.name || '')}</td><td class="num">${it.qty}</td>
          <td style="max-width:110px"><input type="number" min="${it.returned_qty || 0}" max="${it.qty}" step="1" data-rq="${i}" value="${it.returned_qty || 0}"></td>
          <td><input type="checkbox" data-rs="${i}" ${it.restocked ? 'checked disabled' : 'checked'}></td></tr>`).join('')}
        </tbody></table></div>
        <div class="form-grid" style="margin-top:14px">
          <label class="field">Refund paid to customer<div class="unit-input"><input type="number" min="0" step="0.01" data-refund value="${o.refund_amount || 0}"><span>₹</span></div></label>
          <label class="field">Refund date<input type="date" data-refund-date value="${esc(o.refund_date || today())}"></label>
          <label class="check"><input type="checkbox" data-mark-returned ${o.status === 'returned' ? 'checked' : ''}> Mark the order as Returned</label>
        </div>`,
      foot: '<button data-close>Cancel</button><button class="btn-primary" data-ok>Save return</button>',
      onMount(box, close) {
        const all = () => items.every((it, i) => Number(box.querySelector(`[data-rq="${i}"]`).value) >= it.qty);
        box.addEventListener('input', () => { if (all()) box.querySelector('[data-mark-returned]').checked = true; });
        box.querySelector('[data-ok]').addEventListener('click', async () => {
          items.forEach((it, i) => { it.returned_qty = Number(box.querySelector(`[data-rq="${i}"]`).value) || 0; it.restocked = box.querySelector(`[data-rs="${i}"]`).checked && it.returned_qty > 0 ? 1 : 0; });
          const refund = Number(box.querySelector('[data-refund]').value) || 0;
          const extra = { items, refund_amount: refund, refund_date: box.querySelector('[data-refund-date]').value || today() };
          if (box.querySelector('[data-mark-returned]').checked) extra.status = 'returned';
          if (refund > 0 && refund >= (Number(o.amount_paid) || 0) - 0.005) extra.payment_status = 'refunded';
          if (await save(null, extra)) close();
        });
      },
    });
    void m;
  }
  draw();
}
