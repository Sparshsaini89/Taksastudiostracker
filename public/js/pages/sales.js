// Sales: the orders that count as sales under the rule in Settings (default: delivered).
// They are read from the orders themselves, so a sale can never be recorded twice.
import { GET, esc, inr, n, qs, store, pageHead, dataTable, kpi, paymentTag, orderTag, PAYMENT_STATUS, rangeFilter, bindRange, demoTag, estTag, monthStart, today, download } from '../core.js';

export async function render(el, parts, query) {
  const f = { from: query.from ?? monthStart(), to: query.to ?? today(), product_id: query.product || '', payment_status: query.payment || '', channel_id: query.channel || '' };
  const [rows, products, channels, settings] = await Promise.all([GET(`/api/sales${qs(f)}`), store.products(), store.channels(), store.settings()]);
  const tot = (k) => rows.reduce((a, s) => a + s.financials[k], 0);
  const estimated = rows.filter((s) => s.items.some((i) => i.cost_source === 'estimate')).length;
  el.innerHTML = `${pageHead('Sales', { sub: `Orders count as sales when they are <b>${esc(settings.revenue.recognition)}</b>. Pending, cancelled or unpaid-but-undelivered orders are not sales.`, actions: '<a class="btn btn-primary" href="#/orders/new?direct=1">+ Record direct sale</a><button data-export>Export CSV</button>' })}
    <div class="filters">${rangeFilter(f)}
      <label class="field">Product<select data-f="product"><option value="">All products</option>${products.map((p) => `<option value="${p.id}" ${String(f.product_id) === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      <label class="field">Payment<select data-f="payment"><option value="">Any</option>${Object.entries(PAYMENT_STATUS).map(([k, l]) => `<option value="${k}" ${f.payment_status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field">Channel<select data-f="channel"><option value="">All channels</option>${channels.map((c) => `<option value="${c.id}" ${String(f.channel_id) === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    </div>
    <div class="kpis" style="margin-bottom:16px">
      ${kpi('Net sales', inr(tot('netRevenue')), `${rows.length} sale${rows.length === 1 ? '' : 's'} · after discounts &amp; refunds, excl. tax`, 'hero')}
      ${kpi('Discounts', inr(tot('discounts')))}
      ${kpi('Refunds', inr(tot('refunds')))}
      ${kpi('Cost of goods', inr(tot('cogs')), estimated ? `${estTag('Partly estimated')} ${estimated} sale${estimated === 1 ? '' : 's'} use costing estimates` : 'From stock')}
      ${kpi('Gross profit', `<span class="${tot('grossProfit') < 0 ? 'neg' : 'pos'}">${inr(tot('grossProfit'))}</span>`)}
      ${kpi('Still to collect', inr(tot('amountDue')))}
    </div><div data-t></div>`;
  const read = (k) => el.querySelector(`[data-f=${k}]`).value;
  const go = (r = {}) => { location.hash = `#/sales${qs({ from: r.from ?? read('from'), to: r.to ?? read('to'), product: read('product'), payment: read('payment'), channel: read('channel') }) || '?from=&to='}`; };
  el.querySelectorAll('[data-f]').forEach((x) => x.addEventListener('change', () => go()));
  bindRange(el, go);
  el.querySelector('[data-export]').addEventListener('click', () => download(`/api/reports/sales${qs({ from: f.from, to: f.to, product_id: f.product_id, payment_status: f.payment_status, channel_id: f.channel_id, format: 'csv' })}`));
  dataTable(el.querySelector('[data-t]'), {
    rows, onRowClick: (s) => { location.hash = `#/orders/${s.id}`; }, empty: 'No sales in this period.',
    columns: [
      { key: 'order_no', label: 'Order', render: (s) => `<b class="mono">${esc(s.order_no)}</b>${demoTag(s)}` },
      { key: 'sale_date', label: 'Sale date', type: 'date' },
      { key: 'customer_ref', label: 'Customer' },
      { key: 'items', label: 'Products', sortValue: (s) => s.items.length, render: (s) => s.items.map((i) => `${esc(i.product_name)} <span class="muted">× ${i.qty}${i.returned_qty ? ` (−${i.returned_qty} returned)` : ''} @ ${inr(i.unit_price)}</span>`).join('<br>') },
      { key: 'qty', label: 'Qty', type: 'num', dp: 0, sortValue: (s) => s.items.reduce((a, i) => a + i.qty - i.returned_qty, 0), render: (s) => n(s.items.reduce((a, i) => a + i.qty - i.returned_qty, 0), 0) },
      { key: 'disc', label: 'Discounts', type: 'money', sortValue: (s) => s.financials.discounts, render: (s) => inr(s.financials.discounts) },
      { key: 'total', label: 'Sale total', type: 'money', sortValue: (s) => s.financials.customerTotal, render: (s) => `${inr(s.financials.customerTotal)}${s.financials.refunds ? `<div class="small neg">−${inr(s.financials.refunds)} refunded</div>` : ''}` },
      { key: 'payment_status', label: 'Payment', render: (s) => paymentTag(s.payment_status) },
      { key: 'cogs', label: 'COGS', type: 'money', sortValue: (s) => s.financials.cogs, render: (s) => `${inr(s.financials.cogs)}${s.items.some((i) => i.cost_source === 'estimate') ? ` ${estTag('est.')}` : ''}` },
      { key: 'profit', label: 'Profit', type: 'money', sortValue: (s) => s.financials.grossProfit, render: (s) => `<span class="${s.financials.grossProfit < 0 ? 'neg' : 'pos'}">${inr(s.financials.grossProfit)}</span>` },
      { key: 'status', label: 'Order', render: (s) => orderTag(s.status) },
    ],
  });
}
