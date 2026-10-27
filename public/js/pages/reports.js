// Reports: a business summary for the period, then the chosen report with a simple chart,
// table and CSV / Excel export. Every figure comes from saved records.
import { GET, esc, inr, n, pct, date, qs, store, dataTable, pageHead, download, monthStart, today, barChart, rangeFilter, bindRange } from '../core.js';

const MAIN = [
  ['sales', 'Sales', 'Orders counted as sales, with discounts, refunds and profit.'],
  ['orders', 'Orders', 'Every order placed in the period, by status.'],
  ['expenses', 'Expenses', 'Expenses by category for the period.'],
  ['stock', 'Inventory', 'Current product and material stock, reserved and low-stock items.'],
  ['product-sales', 'Product-wise sales', 'Units and net sales per product.'],
  ['profitability', 'Product profitability', 'Actual profit per product next to costing estimates.'],
  ['monthly', 'Monthly summary', 'Sales, costs and profit month by month.'],
];
const MORE = [
  ['pnl', 'Profit & loss'], ['product-costs', 'Product cost estimates'], ['cost-sheet', 'Product cost sheet'], ['batches', 'Production batches'],
  ['purchases', 'Material purchases'], ['inventory', 'Inventory valuation'], ['audit', 'Audit log'],
];
const BASIS = { revenue: ['actual', 'Recorded'], actual: ['actual', 'Recorded'], estimate: ['est', 'Partly estimated'], incomplete: ['warn', 'Incomplete'], cash: ['info', 'Cash'], info: ['', 'For reference'] };

export async function render(el, parts, query) {
  const all = [...MAIN, ...MORE];
  const type = all.some(([k]) => k === parts[0]) ? parts[0] : 'sales';
  const products = await store.products();
  const from = query.from ?? monthStart(), to = query.to ?? today();
  const params = { from, to, product_id: query.product || (type === 'cost-sheet' ? products[0]?.id : undefined) };
  el.innerHTML = `${pageHead('Reports', { sub: 'Figures come only from saved orders, expenses, stock and production records.' })}
    <div class="filters no-print">${rangeFilter({ from, to })}</div>
    <div data-summary></div>
    <div class="chip-row status-chips no-print" style="margin:18px 0 6px">${MAIN.map(([k, l]) => `<a class="chip${k === type ? ' on' : ''}" href="#/reports/${k}${qs({ from: query.from, to: query.to })}" title="${esc(all.find((x) => x[0] === k)[2])}">${l}</a>`).join('')}
      <details class="more-reports"><summary class="chip${MORE.some(([k]) => k === type) ? ' on' : ''}">More reports</summary><div class="more-list">${MORE.map(([k, l]) => `<a href="#/reports/${k}${qs({ from: query.from, to: query.to })}">${l}</a>`).join('')}</div></details></div>
    <div class="card"><div data-report><p class="muted">Loading…</p></div></div>`;
  const go = (r = {}) => { const v = (k) => el.querySelector(`[data-f=${k}]`)?.value; location.hash = `#/reports/${type}${qs({ from: r.from ?? v('from'), to: r.to ?? v('to'), product: v('product') }) || '?from=&to='}`; };
  el.querySelectorAll('.filters [data-f]').forEach((x) => x.addEventListener('change', () => go()));
  bindRange(el, go);

  // Business summary for the period
  try {
    const s = await GET(`/api/reports/summary${qs({ from, to })}`);
    el.querySelector('[data-summary]').innerHTML = `<div class="card"><div class="card-head"><h3>Business summary</h3><span class="hint">${from || to ? `${from ? date(from) : 'start'} – ${to ? date(to) : 'today'}` : 'All time'}</span></div>
      ${s.incomplete.length ? `<div class="notice warn"><b>Some costs are missing, so profit is incomplete.</b> ${s.incomplete.map(esc).join(' ')}</div>` : ''}
      <div class="summary-grid">${s.rows.map((r) => { const [cls, label] = BASIS[r.kind] || ['', '']; return `<div class="sum-cell"><div class="muted small">${esc(r.line)}</div><div class="sum-value ${r.value < 0 ? 'neg' : ''}">${inr(r.value)}</div>${label ? `<span class="tag ${cls}">${label}</span>` : ''}</div>`; }).join('')}
        <div class="sum-cell"><div class="muted small">Finished units in stock</div><div class="sum-value">${n(s.stock.finished_units, 0)}</div><span class="tag">${n(s.stock.reserved_units, 0)} reserved</span></div>
        <div class="sum-cell"><div class="muted small">Low-stock items</div><div class="sum-value ${s.stock.low_count ? 'neg' : ''}">${n(s.stock.low_count, 0)}</div><a class="small" href="#/inventory">Inventory →</a></div>
      </div><p class="muted small" style="margin-top:10px">${esc(s.notes)}</p></div>`;
  } catch (e) { el.querySelector('[data-summary]').innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; }

  const box = el.querySelector('[data-report]');
  try {
    const r = await GET(`/api/reports/${type}${qs(params)}`);
    const productPick = ['cost-sheet', 'batches', 'product-costs', 'profitability', 'sales', 'product-sales'].includes(type)
      ? `<label class="field">Product<select data-f="product">${type === 'cost-sheet' ? '' : '<option value="">All</option>'}${products.map((p) => `<option value="${p.id}" ${String(params.product_id) === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>` : '';
    box.innerHTML = `<div class="card-head"><h2>${esc(r.title)}</h2><div class="actions no-print">${productPick}<button data-dl="csv">Export CSV</button><button data-dl="xlsx">Export Excel</button><button data-print>Print</button></div></div>
      ${r.notes ? `<p class="muted small">${esc(r.notes)}</p>` : ''}
      ${r.chart ? `<div class="report-chart"><h4>${esc(r.chart.label)}</h4>${barChart(r.chart.data, { money: r.chart.money, legend: r.chart.legend })}</div>` : ''}
      ${totalsRow(r, type)}<div data-t></div>`;
    box.querySelector('[data-f=product]')?.addEventListener('change', () => go());
    box.querySelectorAll('[data-dl]').forEach((b) => b.addEventListener('click', () => download(`/api/reports/${type}${qs({ ...params, format: b.dataset.dl })}`)));
    box.querySelector('[data-print]').addEventListener('click', () => window.print());
    dataTable(box.querySelector('[data-t]'), {
      rows: r.rows, pageSize: 100, search: r.rows.length > 10, empty: 'Nothing recorded for this period.',
      columns: r.columns.map((c) => ({
        key: c.key, label: c.label, type: ['money', 'pct', 'num', 'date'].includes(c.type) ? c.type : undefined,
        render: c.type === 'bool' ? (row) => (row[c.key] ? 'Yes' : '') : c.key === 'changes' ? (row) => `<span class="mono small">${esc(String(row.changes || '').slice(0, 160))}</span>` : c.type === 'money' ? (row) => inr(row[c.key]) : c.type === 'pct' ? (row) => pct(row[c.key]) : c.type === 'num' ? (row) => n(row[c.key], 2) : c.type === 'date' ? (row) => date(row[c.key]) : undefined,
      })),
    });
  } catch (e) { box.innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; }
}

// Sum of the money columns, shown above the table.
function totalsRow(r, type) {
  const cols = r.columns.filter((c) => c.type === 'money' && !['unit_cost', 'avg_cost', 'rate', 'cost_per_unit', 'estimated', 'actual_price', 'target_price', 'saved_cost', 'cost', 'original_cost', 'change_vs_original', 'value'].includes(c.key));
  if (!r.rows.length || !cols.length || ['pnl', 'cost-sheet', 'audit'].includes(type)) return '';
  return `<div class="chip-row totals-row">${cols.map((c) => `<span><span class="muted small">${esc(c.label)}</span> <b>${inr(r.rows.reduce((a, x) => a + (Number(x[c.key]) || 0), 0))}</b></span>`).join('')}</div>`;
}
