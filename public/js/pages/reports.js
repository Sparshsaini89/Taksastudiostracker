// Reports: preview in the browser, download as CSV or Excel, print.
import { GET, esc, inr, n, pct, date, qs, store, dataTable, pageHead, download, daysAgo, today } from '../core.js';

const REPORTS = [
  ['product-costs', 'Product cost report', 'Original, saved and current cost per product with prices and estimated margins.'],
  ['cost-sheet', 'Product cost sheet', 'Full breakdown of one product’s cost sheet — printable.'],
  ['batches', 'Batch production report', 'Units started, failed, accepted and actual vs estimated cost.'],
  ['purchases', 'Material purchase report', 'Every purchase with supplier, quantity and cost.'],
  ['inventory', 'Inventory valuation', 'Materials and finished goods on hand and their value.'],
  ['sales', 'Sales report', 'Orders with revenue, COGS, selling costs and contribution.'],
  ['profitability', 'Product profitability', 'Actual results from recognized sales next to estimated margins.'],
  ['pnl', 'Profit & loss', 'Revenue, COGS, gross, contribution and operating profit from actual records.'],
  ['expenses', 'Expense report', 'Expenses with the portion falling in the period.'],
  ['audit', 'Audit log', 'Every recorded change with before/after values.'],
];

export async function render(el, parts, query) {
  const type = REPORTS.some(([k]) => k === parts[0]) ? parts[0] : 'product-costs';
  const [products, channels] = await Promise.all([store.products(), store.channels()]);
  const from = query.from ?? daysAgo(89), to = query.to ?? today();
  const params = { from, to, category: query.category, channel_id: query.channel, product_id: query.product || (type === 'cost-sheet' ? products[0]?.id : undefined) };
  el.innerHTML = `${pageHead('Reports', { sub: 'Preview here, then download as CSV or Excel (.xlsx), or print.' })}
  <div class="grid" style="grid-template-columns:260px minmax(0,1fr)">
    <div class="card no-print" style="padding:8px">${REPORTS.map(([k, l, d]) => `<a href="#/reports/${k}${qs({ from: query.from, to: query.to })}" class="btn-ghost" style="display:block;padding:8px 10px;border-radius:6px;${k === type ? 'background:var(--accent-soft);color:var(--accent)' : 'color:var(--ink)'}"><b>${l}</b><div class="muted small">${d}</div></a>`).join('')}</div>
    <div>
      <div class="filters card no-print" style="padding:12px 14px">
        ${type !== 'cost-sheet' ? `<label class="field">From<input type="date" data-f="from" value="${esc(from)}"></label><label class="field">To<input type="date" data-f="to" value="${esc(to)}"></label>` : ''}
        ${['product-costs', 'profitability', 'sales', 'pnl'].includes(type) ? `<label class="field">Channel<select data-f="channel"><option value="">All</option>${channels.map((c) => `<option value="${c.id}" ${String(query.channel) === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : ''}
        ${['product-costs', 'profitability', 'cost-sheet', 'batches'].includes(type) ? `<label class="field">Product<select data-f="product">${type === 'cost-sheet' ? '' : '<option value="">All</option>'}${products.map((p) => `<option value="${p.id}" ${String(params.product_id) === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>` : ''}
        ${['product-costs', 'profitability'].includes(type) ? `<label class="field">Category<select data-f="category"><option value="">All</option>${[...new Set(products.map((p) => p.category).filter(Boolean))].map((c) => `<option ${query.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>` : ''}
        <div class="actions"><button data-dl="csv">Download CSV</button><button data-dl="xlsx">Download Excel</button><button data-print>Print</button></div>
      </div>
      <div class="card"><div data-report><p class="muted">Loading…</p></div></div>
    </div>
  </div>`;
  const go = () => { const v = (k) => el.querySelector(`[data-f=${k}]`)?.value; location.hash = `#/reports/${type}${qs({ from: v('from'), to: v('to'), channel: v('channel'), product: v('product'), category: v('category') })}`; };
  el.querySelectorAll('[data-f]').forEach((x) => x.addEventListener('change', go));
  el.querySelectorAll('[data-dl]').forEach((b) => b.addEventListener('click', () => download(`/api/reports/${type}${qs({ ...params, format: b.dataset.dl })}`)));
  el.querySelector('[data-print]').addEventListener('click', () => window.print());
  const box = el.querySelector('[data-report]');
  try {
    const r = await GET(`/api/reports/${type}${qs(params)}`);
    box.innerHTML = `<div class="card-head"><h2>${esc(r.title)}</h2><span class="hint">${type === 'cost-sheet' ? '' : `${date(from)} – ${date(to)}`}</span></div>${r.notes ? `<p class="muted small">${esc(r.notes)}</p>` : ''}<div data-t></div>`;
    dataTable(box.querySelector('[data-t]'), {
      rows: r.rows, pageSize: 100, search: r.rows.length > 10,
      columns: r.columns.map((c) => ({
        key: c.key, label: c.label, type: c.type === 'money' ? 'money' : c.type === 'pct' ? 'pct' : c.type === 'num' ? 'num' : undefined,
        render: c.type === 'bool' ? (row) => (row[c.key] ? 'Yes' : '') : c.key === 'changes' ? (row) => `<span class="mono small">${esc(String(row.changes || '').slice(0, 160))}</span>` : c.type === 'money' ? (row) => inr(row[c.key]) : c.type === 'pct' ? (row) => pct(row[c.key]) : c.type === 'num' ? (row) => n(row[c.key], 4) : undefined,
      })),
    });
  } catch (e) { box.innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; }
}
