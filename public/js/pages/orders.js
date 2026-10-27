// Orders, sales, returns. Revenue counts only once an order meets the recognition rule.
import { computeOrder } from '/shared/calc.js';
import { GET, POST, PUT, esc, inr, today, store, invalidate, toast, showError, confirmDialog, dataTable, pageHead, demoTag, ApiError, showFieldErrors, actualTag, estTag, qs, signCls } from '../core.js';

const statusLabel = (o) => (o.voided ? '<span class="tag bad">void</span>' : o.cancelled ? '<span class="tag bad">cancelled</span>' : o.delivery_status === 'returned' ? '<span class="tag warn">returned</span>' : o.delivery_status === 'delivered' ? '<span class="tag actual">delivered</span>' : o.dispatch_status === 'dispatched' ? '<span class="tag info">dispatched</span>' : '<span class="tag">open</span>');

export async function render(el, parts, query) {
  if (parts[0] === 'new') return editor(el, null);
  if (parts[0]) return editor(el, await GET(`/api/orders/${parts[0]}`));
  const [rows, channels] = await Promise.all([GET(`/api/orders${qs({ from: query.from, to: query.to, channel_id: query.channel, status: query.status })}`), store.channels()]);
  const rec = rows.filter((o) => o.recognized);
  const sum = (k) => rec.reduce((a, o) => a + o.financials[k], 0);
  el.innerHTML = `${pageHead('Orders', { sub: 'Revenue is recognized only when an order meets the rule in Settings — creating an order does not count as a sale.', actions: '<a class="btn btn-primary" href="#/orders/new">+ New order</a>' })}
  <div class="filters"><label class="field">From<input type="date" data-f="from" value="${esc(query.from || '')}"></label><label class="field">To<input type="date" data-f="to" value="${esc(query.to || '')}"></label>
    <label class="field">Channel<select data-f="channel"><option value="">All</option>${channels.map((c) => `<option value="${c.id}" ${String(query.channel) === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label class="field">Show<select data-f="status"><option value="">All orders</option>${[['open', 'Open (not delivered)'], ['unpaid', 'Awaiting payment'], ['cancelled', 'Cancelled'], ['voided', 'Voided']].map(([k, v]) => `<option value="${k}" ${query.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
  <div class="kpis" style="margin-bottom:14px">
    <div class="kpi"><div class="label">Recognized revenue ${actualTag()}</div><div class="value">${inr(sum('netRevenue'))}</div><div class="foot">${rec.length} of ${rows.length} orders shown</div></div>
    <div class="kpi"><div class="label">Contribution</div><div class="value">${inr(sum('contribution'))}</div></div>
    <div class="kpi"><div class="label">Awaiting payment</div><div class="value">${inr(rows.reduce((a, o) => a + o.financials.amountDue, 0))}</div></div>
  </div><div data-t></div>`;
  el.querySelectorAll('[data-f]').forEach((x) => x.addEventListener('change', () => { const v = (k) => el.querySelector(`[data-f=${k}]`).value; location.hash = `#/orders${qs({ from: v('from'), to: v('to'), channel: v('channel'), status: v('status') })}`; }));
  dataTable(el.querySelector('[data-t]'), {
    rows, onRowClick: (o) => { location.hash = `#/orders/${o.id}`; }, empty: 'No orders recorded.',
    columns: [
      { key: 'order_no', label: 'Order', render: (o) => `<b class="mono">${esc(o.order_no)}</b>${demoTag(o)}` }, { key: 'date', label: 'Date', type: 'date' },
      { key: 'channel_name', label: 'Channel' }, { key: 'customer_ref', label: 'Customer' },
      { key: 'items', label: 'Items', sortValue: (o) => o.items.length, render: (o) => esc(o.items.map((i) => `${i.qty}× ${i.product_name}`).join(', ')) },
      { key: 'status', label: 'Status', sortValue: (o) => o.delivery_status, render: statusLabel },
      { key: 'payment_status', label: 'Payment' },
      { key: 'total', label: 'Charged', type: 'money', sortValue: (o) => o.financials.customerTotal, render: (o) => inr(o.financials.customerTotal) },
      { key: 'rev', label: 'Revenue', type: 'money', sortValue: (o) => o.financials.netRevenue, render: (o) => (o.recognized ? inr(o.financials.netRevenue) : '<span class="muted small">not yet</span>') },
      { key: 'contrib', label: 'Contribution', type: 'money', sortValue: (o) => o.financials.contribution, render: (o) => `<span class="${signCls(o.financials.contribution)}">${inr(o.financials.contribution)}</span>` },
    ],
  });
}

async function editor(view, existing) {
  const el = document.createElement('div');
  view.replaceChildren(el);
  const [products, channels, settings] = await Promise.all([store.products(), store.channels(), store.settings()]);
  const locked = !!existing?.stock_deducted;
  const o = existing ? { ...existing, items: existing.items.map((i) => ({ ...i })) } : {
    order_no: `ORD-${today().replace(/-/g, '').slice(2)}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`, date: today(), customer_ref: '', channel_id: channels[0]?.id || null, order_type: 'retail',
    prices_include_tax: settings.tax.gstRegistered ? 1 : 0, order_discount: 0, shipping_charged: 0, tax_amount: 0, commission: 0, payment_fee: 0, shipping_expense: 0, packaging_expense: 0, other_expense: 0,
    payment_status: 'unpaid', amount_paid: 0, payment_due_date: null, dispatch_status: 'pending', delivery_status: 'pending', cancelled: 0, cancel_reason: '', refund_amount: 0, refund_tax: 0, refund_date: null, notes: '',
    items: [{ product_id: '', qty: 1, unit_price: 0, discount: 0, returned_qty: 0, restocked: 0 }],
  };
  const money = (k, label, help = '') => `<label class="field">${label}<div class="unit-input"><input type="number" step="0.01" min="0" data-k="${k}" name="${k}" value="${o[k] ?? 0}"><span>₹</span></div>${help ? `<span class="help">${help}</span>` : ''}<span class="err" data-err="${k}"></span></label>`;
  const select = (k, label, options) => `<label class="field">${label}<select data-k="${k}" name="${k}">${options.map(([v, l]) => `<option value="${v}" ${String(o[k]) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
  function calc() {
    return computeOrder({
      items: o.items.map((i) => ({ qty: Number(i.qty) || 0, unitPrice: Number(i.unit_price) || 0, discount: Number(i.discount) || 0, unitCost: i.unit_cost ?? (products.find((p) => p.id === Number(i.product_id))?.saved_cost || 0), returnedQty: Number(i.returned_qty) || 0, restocked: !!i.restocked })),
      orderDiscount: o.order_discount, shippingCharged: o.shipping_charged, pricesIncludeTax: !!Number(o.prices_include_tax), taxAmount: o.tax_amount, commission: o.commission, paymentFee: o.payment_fee,
      shippingExpense: o.shipping_expense, packagingExpense: o.packaging_expense, otherExpense: o.other_expense, refundAmount: o.refund_amount, refundTax: o.refund_tax, amountPaid: o.amount_paid, cancelled: !!Number(o.cancelled),
    });
  }
  function draw() {
    el.innerHTML = `${pageHead(existing ? `Order <span class="mono">${esc(o.order_no)}</span>${demoTag(o)}` : 'New order', { crumbs: '<a href="#/orders">Orders</a>', sub: existing ? `${statusLabel(existing)} ${existing.recognized ? actualTag('Revenue recognized') : '<span class="tag">Not yet revenue</span>'}` : '', actions: existing && !existing.voided ? '<button class="btn-danger" data-void>Void order</button>' : '' })}
    ${existing?.voided ? `<div class="notice bad">Voided: ${esc(existing.void_reason)}</div>` : ''}
    ${locked ? '<div class="notice">Stock has been deducted for this order, so products, quantities and prices are locked. Record returns below; cancel to put stock back.</div>' : ''}
    <div class="split"><div class="stack">
      <div class="card"><h3>Order</h3><div class="form-grid" style="margin-top:10px">
        <label class="field">Order number *<input data-k="order_no" name="order_no" value="${esc(o.order_no)}"><span class="err" data-err="order_no"></span></label>
        <label class="field">Order date *<input type="date" data-k="date" name="date" value="${esc(o.date)}"></label>
        <label class="field">Customer reference<input data-k="customer_ref" value="${esc(o.customer_ref || '')}" placeholder="Name, @handle, invoice no."></label>
        ${select('channel_id', 'Sales channel', channels.map((c) => [c.id, esc(c.name)]))}
        ${select('order_type', 'Order type', [['retail', 'Retail'], ['wholesale', 'Wholesale'], ['bulk', 'Bulk'], ['custom', 'Custom order']])}
        ${select('prices_include_tax', 'Prices', [[1, 'include tax (GST inside price)'], [0, 'exclude tax (tax added on top)']])}
      </div></div>
      <div class="card"><div class="card-head"><h3>Items</h3><span class="hint">Cost of goods is fixed when the order is dispatched (from finished-goods stock), otherwise the cost-sheet estimate is used.</span></div>
        <div class="table-wrap"><table class="edit compact"><thead><tr><th>Product</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Line discount</th><th class="num">Unit cost</th>${existing ? '<th class="num">Returned</th><th>Restocked</th>' : ''}<th></th></tr></thead><tbody>
        ${o.items.map((it, i) => `<tr><td style="min-width:200px"><select data-i="${i}" data-ik="product_id" name="items.${i}.product_id" ${locked ? 'disabled' : ''}><option value="">Choose…</option>${products.filter((p) => !p.archived || p.id === Number(it.product_id)).map((p) => `<option value="${p.id}" ${p.id === Number(it.product_id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>${it.revision ? `<div class="muted small">design ${esc(it.revision)} · cost v${it.cost_version ?? '-'}</div>` : ''}</td>
          <td style="min-width:70px"><input type="number" step="1" min="1" data-i="${i}" data-ik="qty" name="items.${i}.qty" value="${it.qty}" ${locked ? 'disabled' : ''}></td>
          <td style="min-width:100px"><input type="number" step="0.01" min="0" data-i="${i}" data-ik="unit_price" name="items.${i}.unit_price" value="${it.unit_price}" ${locked ? 'disabled' : ''}></td>
          <td style="min-width:90px"><input type="number" step="0.01" min="0" data-i="${i}" data-ik="discount" value="${it.discount || 0}"></td>
          <td class="num small">${it.unit_cost !== undefined ? `${inr(it.unit_cost)} ${it.cost_source === 'actual' ? actualTag('stock') : estTag('sheet')}` : `${inr(products.find((p) => p.id === Number(it.product_id))?.saved_cost)} ${estTag('sheet')}`}</td>
          ${existing ? `<td style="min-width:70px"><input type="number" step="1" min="0" max="${it.qty}" data-i="${i}" data-ik="returned_qty" name="items.${i}.returned_qty" value="${it.returned_qty || 0}"></td><td><input type="checkbox" data-i="${i}" data-ik="restocked" ${it.restocked ? 'checked' : ''} title="Returned units go back into finished stock"></td>` : ''}
          <td>${locked ? '' : `<button class="icon-btn" data-del="${i}">✕</button>`}</td></tr>`).join('')}
        </tbody></table></div>${locked ? '' : '<div class="actions" style="margin-top:8px"><button class="btn-sm" data-add>+ Add item</button><button class="btn-sm" data-prices>Use prices from cost sheets</button></div>'}</div>
      <div class="card"><div class="card-head"><h3>Amounts</h3><button class="btn-sm" data-fees>Estimate fees from channel</button></div><div class="form-grid">
        ${money('order_discount', 'Order discount')}${money('shipping_charged', 'Shipping charged to customer')}${money('tax_amount', 'Tax (GST) amount', 'Enter the tax on your invoice.')}
        ${money('commission', 'Marketplace commission (actual)')}${money('payment_fee', 'Payment fees (actual)')}${money('shipping_expense', 'Shipping paid by you')}
        ${money('packaging_expense', 'Packaging expense')}${money('other_expense', 'Other selling expense')}
      </div><p class="muted small" style="margin-top:6px">Enter actual amounts from the marketplace settlement or payment gateway. “Estimate fees” fills them from channel settings as a starting point.</p></div>
      <div class="card"><h3>Status &amp; payment</h3><div class="form-grid" style="margin-top:10px">
        ${select('payment_status', 'Payment', [['unpaid', 'Unpaid'], ['partial', 'Partly paid'], ['paid', 'Paid'], ['refunded', 'Refunded']])}
        ${money('amount_paid', 'Amount received')}
        <label class="field">Payment due<input type="date" data-k="payment_due_date" value="${esc(o.payment_due_date || '')}"><span class="help">Blank = order date + ${settings.revenue.paymentTermsDays} days</span></label>
        ${select('dispatch_status', 'Dispatch', [['pending', 'Not dispatched'], ['dispatched', 'Dispatched']])}
        ${select('delivery_status', 'Delivery', [['pending', 'Not delivered'], ['delivered', 'Delivered'], ['returned', 'Returned']])}
        <label class="check"><input type="checkbox" data-k="cancelled" ${Number(o.cancelled) ? 'checked' : ''}> Cancelled</label>
        <label class="field wide">Cancellation reason<input data-k="cancel_reason" name="cancel_reason" value="${esc(o.cancel_reason || '')}"><span class="err" data-err="cancel_reason"></span></label>
        ${existing ? `${money('refund_amount', 'Refund paid to customer')}${money('refund_tax', 'Tax portion of refund')}<label class="field">Refund date<input type="date" data-k="refund_date" value="${esc(o.refund_date || '')}"></label>` : ''}
        <label class="field wide">Notes<textarea data-k="notes">${esc(o.notes || '')}</textarea></label>
      </div></div>
    </div>
    <div class="sticky stack"><div class="card" data-sum></div>
      <div class="card"><button class="btn-primary" data-save ${existing?.voided ? 'disabled' : ''}>${existing ? 'Save changes' : 'Create order'}</button><p class="muted small" style="margin-top:8px">Marking an order dispatched deducts finished-goods stock. Revenue is recognized when it is <b>${esc(settings.revenue.recognition)}</b>.</p></div></div></div>`;
    sum();
  }
  function sum() {
    const c = calc();
    el.querySelector('[data-sum]').innerHTML = `<div class="card-head"><h3>Order totals</h3></div>
      ${[['Items', c.itemsGross], ['Discounts', c.discounts ? -c.discounts : 0], ['Customer pays', c.customerTotal], ['Tax collected', c.taxCollected], ['Refunds', c.refunds]].map(([k, v]) => `<div class="result-row"><span class="k">${k}</span><span>${inr(v)}</span></div>`).join('')}
      <div class="result-row big"><span>Net revenue</span><span>${inr(c.netRevenue)}</span></div>
      <div class="result-row"><span class="k">Cost of goods</span><span>${inr(c.cogs)}</span></div>
      <div class="result-row"><span class="k">Gross profit</span><span class="${signCls(c.grossProfit)}">${inr(c.grossProfit)}</span></div>
      <div class="result-row"><span class="k">Selling expenses</span><span>${inr(c.variableSelling)}</span></div>
      <div class="result-row"><span class="k"><b>Contribution</b></span><span class="${signCls(c.contribution)}"><b>${inr(c.contribution)}</b></span></div>
      <div class="result-row"><span class="k">Still due from customer</span><span>${inr(c.amountDue)}</span></div>
      ${c.issues.length ? `<ul class="issues">${c.issues.map((i) => `<li class="${i.level}">${esc(i.message)}</li>`).join('')}</ul>` : ''}`;
  }
  const val = (t) => (t.type === 'checkbox' ? (t.checked ? 1 : 0) : t.type === 'number' ? (t.value === '' ? 0 : Number(t.value)) : t.value === '' ? null : t.value);
  el.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.k) o[t.dataset.k] = t.dataset.k === 'channel_id' || t.dataset.k === 'prices_include_tax' ? Number(t.value) : val(t);
    if (t.dataset.ik) {
      const it = o.items[t.dataset.i];
      it[t.dataset.ik] = t.dataset.ik === 'product_id' ? Number(t.value) : val(t);
      if (t.dataset.ik === 'product_id' || t.dataset.ik === 'qty') { if (!locked) { delete it.unit_cost; delete it.cost_source; } draw(); return; }
    }
    sum();
  });
  el.addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.matches('[data-add]')) { o.items.push({ product_id: '', qty: 1, unit_price: 0, discount: 0 }); draw(); }
    if (t.dataset.del !== undefined) { o.items.splice(Number(t.dataset.del), 1); draw(); }
    if (t.matches('[data-prices]')) {
      for (const it of o.items) {
        if (!it.product_id) continue;
        const p = await GET(`/api/products/${it.product_id}`);
        const pr = p.current?.pricing.find((x) => x.channelId === Number(o.channel_id));
        if (pr?.actualPrice) it.unit_price = pr.actualPrice; else if (pr?.result.recommendedPrice) it.unit_price = pr.result.recommendedPrice;
      }
      draw();
    }
    if (t.matches('[data-fees]')) {
      const ch = channels.find((c) => c.id === Number(o.channel_id));
      if (!ch) return;
      const c = calc();
      const base = c.itemsGross - c.discounts + (ch.fee_base === 'net' ? -o.tax_amount : 0);
      const r2 = (v) => Math.round(v * 100) / 100, feeTax = 1 + ch.fee_tax_pct / 100;
      o.commission = r2((base * ch.commission_pct) / 100 * feeTax + ch.fixed_fee_per_order);
      o.payment_fee = r2((base * ch.payment_fee_pct) / 100 * feeTax);
      o.shipping_expense = ch.shipping_per_order;
      const units = o.items.reduce((a, i) => a + (Number(i.qty) || 0), 0);
      o.packaging_expense = Math.round(ch.packaging_per_unit * units * 100) / 100;
      toast(`Filled from “${ch.name}” settings${ch.verified ? '' : ' (unverified estimate)'} — replace with actual amounts when known.`, ch.verified ? '' : 'warn');
      draw();
    }
    if (t.matches('[data-void]')) {
      const reason = await confirmDialog({ title: 'Void this order?', message: 'Voided orders are excluded from all figures and any stock movement is reversed. The record stays in the audit trail.', confirmLabel: 'Void order', danger: true, reason: true });
      if (!reason) return;
      try { await POST(`/api/orders/${existing.id}/void`, { reason }); toast('Order voided.'); (await import('../main.js')).rerender(); } catch (err) { showError(err); }
    }
    if (t.matches('[data-save]')) {
      t.disabled = true;
      try {
        const body = { ...o, items: o.items.map((i) => ({ product_id: i.product_id, qty: i.qty, unit_price: i.unit_price, discount: i.discount, returned_qty: i.returned_qty || 0, restocked: !!i.restocked })) };
        const r = existing ? await PUT(`/api/orders/${existing.id}`, body) : await POST('/api/orders', body);
        invalidate('products');
        r.warnings?.forEach((w) => toast(w, 'warn'));
        toast(existing ? 'Order saved.' : 'Order created.');
        if (existing) (await import('../main.js')).rerender(); else location.hash = `#/orders/${r.id}`;
      } catch (err) { if (err instanceof ApiError && err.errors.length) showFieldErrors(el, err.errors); showError(err); } finally { t.disabled = false; }
    }
  });
  draw();
}
