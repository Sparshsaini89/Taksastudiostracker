// Home: counts, period sales / expenses / profit, low stock and recent activity — all from saved records.
import { GET, esc, inr, n, date, qs, pageHead, kpi, orderTag, paymentTag, demoTag, rangeFilter, bindRange, monthStart, today, simpleTable } from '../core.js';

export async function render(el, parts, query) {
  const range = { from: query.from ?? monthStart(), to: query.to ?? today() };
  const d = await GET(`/api/home${qs(range)}`);
  const period = range.from || range.to ? `${range.from ? date(range.from) : 'start'} – ${range.to ? date(range.to) : 'today'}` : 'All time';
  const profitFoot = d.profit.missing.length ? `<span class="tag warn">Incomplete</span> ${esc(d.profit.missing.join('; '))}` : 'Sales − cost of goods − selling costs − expenses';
  el.innerHTML = `${pageHead('Stock & orders', { sub: period, actions: `
      <a class="btn btn-primary" href="#/products/new">+ Add product</a><a class="btn" href="#/orders/new">+ Create order</a>
      <a class="btn" href="#/inventory/materials?add=purchase">+ Add inventory</a><a class="btn" href="#/expenses?add=1">+ Record expense</a><a class="btn" href="#/reports">View reports</a>` })}
    <div class="filters">${rangeFilter(range)}</div>

    <div class="quick-actions"><a class="btn-primary" href="#/orders?status=pending">Review pending orders · ${n(d.orders.pending, 0)}</a><a class="btn" href="#/inventory">Update stock</a></div>
    <div class="kpis">
      ${kpi('Sales', inr(d.sales.net), `${d.sales.count} order${d.sales.count === 1 ? '' : 's'} counted as sales · after discounts &amp; refunds, excl. tax`, 'hero')}
      ${kpi('Expenses', inr(d.expenses.total), d.expenses.in_costing ? `${inr(d.expenses.in_costing)} already inside product costs` : 'Recorded in this period')}
      ${kpi('Profit', `<span class="${d.profit.operating < 0 ? 'neg' : 'pos'}">${inr(d.profit.operating)}</span>`, profitFoot)}
    </div>
    <div class="kpis" style="margin-top:14px">
      ${kpi('Products', n(d.products, 0), '<a href="#/products">Catalogue →</a>')}
      ${kpi('Total orders', n(d.orders.total, 0), '<a href="#/orders">All orders →</a>')}
      ${kpi('Pending orders', n(d.orders.pending, 0), 'Pending, confirmed, processing or shipped')}
      ${kpi('Completed orders', n(d.orders.completed, 0), `Delivered${d.orders.cancelled ? ` · ${d.orders.cancelled} cancelled` : ''}${d.orders.returned ? ` · ${d.orders.returned} returned` : ''}`)}
    </div>

    <div class="grid g2" style="margin-top:18px">
      <div class="card"><div class="card-head"><h3>Low stock</h3><a href="#/inventory" class="small">Inventory →</a></div>
        ${d.low_stock.length ? `<ul class="issues">${d.low_stock.map((x) => `<li class="${x.status === 'out' ? 'error' : 'warning'}"><a href="${x.kind === 'product' ? `#/products/${x.id}` : `#/inventory/material/${x.id}`}" style="color:inherit"><b>${esc(x.name)}</b> — ${n(x.available)} ${esc(x.unit)} available (level ${n(x.min)})</a></li>`).join('')}</ul>`
          : '<div class="empty">Nothing is below its low-stock level. Set levels on products and materials to get alerts here.</div>'}</div>
      <div class="card"><div class="card-head"><h3>Recent orders</h3><a href="#/orders" class="small">All orders →</a></div>
        ${simpleTable([
          { key: 'order_no', label: 'Order', render: (o) => `<a href="#/orders/${o.id}" class="mono">${esc(o.order_no)}</a>${demoTag(o)}` },
          { key: 'customer', label: 'Customer', render: (o) => `${esc(o.customer || '—')}<div class="muted small">${esc(o.items)}</div>` },
          { key: 'status', label: 'Status', render: (o) => orderTag(o.status) },
          { key: 'total', label: 'Total', type: 'money' },
        ], d.recent_orders, { empty: 'No orders yet.', cls: 'compact' })}</div>
      <div class="card"><div class="card-head"><h3>Recent sales</h3><a href="#/sales" class="small">All sales →</a></div>
        ${simpleTable([
          { key: 'sale_date', label: 'Date', type: 'date' },
          { key: 'order_no', label: 'Order', render: (o) => `<a href="#/orders/${o.id}" class="mono">${esc(o.order_no)}</a>` },
          { key: 'customer', label: 'Customer' },
          { key: 'payment_status', label: 'Payment', render: (o) => paymentTag(o.payment_status) },
          { key: 'net', label: 'Net', type: 'money' },
        ], d.recent_sales, { empty: `No sales in this period. Orders count as sales once ${esc(d.recognition_rule)}.`, cls: 'compact' })}</div>
      <div class="card"><div class="card-head"><h3>Recent expenses</h3><a href="#/expenses" class="small">All expenses →</a></div>
        ${simpleTable([
          { key: 'date', label: 'Date', type: 'date' },
          { key: 'title', label: 'Expense', render: (e) => `${esc(e.title || e.category)}${demoTag(e)}<div class="muted small">${esc(e.title ? e.category : e.supplier || '')}</div>` },
          { key: 'amount', label: 'Amount', type: 'money' },
        ], d.recent_expenses, { empty: 'No expenses recorded.', cls: 'compact' })}</div>
    </div>`;
  const go = (r) => { location.hash = `#/dashboard${qs({ from: r.from ?? el.querySelector('[data-f=from]').value, to: r.to ?? el.querySelector('[data-f=to]').value }) || '?from=&to='}`; };
  el.querySelectorAll('[data-f]').forEach((x) => x.addEventListener('change', () => go({})));
  bindRange(el, go);
}
