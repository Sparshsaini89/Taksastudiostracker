// Dashboard: actual results and estimates in clearly separated sections.
import { GET, esc, inr, inrSigned, n, pct, date, qs, store, simpleTable, pageHead, estTag, actualTag, daysAgo, today, signCls } from '../core.js';

export async function render(el, parts, query) {
  const from = query.from ?? daysAgo(89), to = query.to ?? today();
  const [d, channels, products] = await Promise.all([
    GET(`/api/dashboard${qs({ from, to, category: query.category, channel_id: query.channel, product_id: query.product })}`),
    store.channels(), store.products(),
  ]);
  const a = d.actual, e = d.estimated, pr = d.production;
  const kpi = (label, value, foot = '', est = false) => `<div class="kpi ${est ? 'est' : ''}"><div class="label">${label}</div><div class="value">${value}</div>${foot ? `<div class="foot">${foot}</div>` : ''}</div>`;
  el.innerHTML = `${pageHead('Dashboard', { sub: `${date(from)} – ${date(to)}` })}
  <div class="filters card" style="padding:12px 14px">
    <label class="field">From<input type="date" data-f="from" value="${esc(from)}"></label>
    <label class="field">To<input type="date" data-f="to" value="${esc(to)}"></label>
    <label class="field">Category<select data-f="category"><option value="">All</option>${d.products.categories.map((c) => `<option ${query.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
    <label class="field">Sales channel<select data-f="channel"><option value="">All</option>${channels.map((c) => `<option value="${c.id}" ${String(query.channel) === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label class="field">Product<select data-f="product"><option value="">All</option>${products.map((p) => `<option value="${p.id}" ${String(query.product) === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
    <div class="actions"><button class="btn-sm" data-range="30">30 days</button><button class="btn-sm" data-range="90">90 days</button><button class="btn-sm" data-range="365">12 months</button></div>
  </div>

  ${d.alerts.count ? `<div class="card"><div class="card-head"><h3>Alerts</h3><span class="hint">${d.alerts.count} total · configure in Settings</span></div><ul class="issues">${d.alerts.top.map((x) => `<li class="${x.severity === 'warning' ? 'warning' : ''}" style="${x.severity === 'info' ? 'background:var(--info-soft);color:var(--info)' : ''}"><a href="${esc(x.link)}" style="color:inherit">${esc(x.message)}</a></li>`).join('')}</ul></div>` : ''}

  <div class="section-label"><h2>Actual results</h2>${actualTag('From recorded transactions')}</div>
  <p class="muted small">${esc(a.note)} Revenue is counted when an order is <b>${esc(a.recognition_rule)}</b>${a.expenses_excluded_by_channel_filter ? '. Operating expenses are not shown when filtering by channel' : ''}.${a.cogs_estimated_lines ? ` <span class="tag warn">${a.cogs_estimated_lines} sold line(s) use cost-sheet estimates for COGS — record their production batches</span>` : ''}</p>
  ${a.recognizedOrders || a.operatingExpenses ? `<div class="kpis">
    ${kpi('Sales revenue', inr(a.revenue), `${a.recognizedOrders} recognized order${a.recognizedOrders === 1 ? '' : 's'}`)}
    ${kpi('Cost of goods sold', inr(a.cogs))}
    ${kpi('Gross profit', `<span class="${signCls(a.grossProfit)}">${inr(a.grossProfit)}</span>`, `Gross margin ${pct(a.grossMarginPct)}`)}
    ${kpi('Contribution profit', `<span class="${signCls(a.contribution)}">${inr(a.contribution)}</span>`, `After ${inr(a.variableSelling)} selling costs`)}
    ${kpi('Operating expenses', inr(a.operatingExpenses), a.excludedAsInCosting ? `${inr(a.excludedAsInCosting)} excluded (in costing)` : '')}
    ${kpi('Operating profit', `<span class="${signCls(a.operatingProfit)}">${inr(a.operatingProfit)}</span>`, `Margin ${pct(a.operatingMarginPct)}`)}
    ${kpi('Outstanding payments', inr(a.outstandingPayments), 'All open orders')}
    ${kpi('Pending revenue', inr(a.pendingRevenue), 'Orders not yet recognized')}
  </div>` : '<div class="card empty">No recognized sales or expenses in this period yet. Record orders in <a href="#/orders">Orders</a> — profit is never inferred from list prices.</div>'}
  <div class="grid g2" style="margin-top:16px">
    <div class="card"><div class="card-head"><h3>Best-selling products</h3>${actualTag()}</div>${simpleTable([{ label: 'Product', render: (r) => esc(r.name) }, { label: 'Units', type: 'num', render: (r) => n(r.qty, 0) }, { label: 'Revenue', render: (r) => inr(r.revenue) }], a.best_selling, { empty: 'No sales yet.', cls: 'compact' })}</div>
    <div class="card"><div class="card-head"><h3>Most profitable products</h3>${actualTag()}</div>${simpleTable([{ label: 'Product', render: (r) => esc(r.name) }, { label: 'Contribution', render: (r) => `<span class="${signCls(r.contribution)}">${inr(r.contribution)}</span>` }, { label: 'Margin', render: (r) => pct(r.margin_pct) }], a.most_profitable, { empty: 'No sales yet.', cls: 'compact' })}</div>
  </div>

  <div class="section-label"><h2>Production &amp; inventory</h2>${actualTag()}</div>
  <div class="kpis">
    ${kpi('Total products', d.products.total, `${d.products.active} active · ${d.products.archived} archived`)}
    ${kpi('Inventory value', d.inventory.has_data ? inr(d.inventory.materials_value + d.inventory.finished_value) : '—', d.inventory.has_data ? `Materials ${inr(d.inventory.materials_value)} · finished ${inr(d.inventory.finished_value)}` : 'No stock recorded')}
    ${kpi('Production cost', inr(pr.total_cost), `${pr.batches} completed batch${pr.batches === 1 ? '' : 'es'} · ${n(pr.printing_hours)} print h`)}
    ${kpi('Units accepted', n(pr.units_accepted, 0), `${n(pr.units_started, 0)} started · ${n(pr.units_failed, 0)} failed`)}
    ${kpi('Failed-print rate', pct(pr.failure_rate_pct), `Yield ${pct(pr.yield_pct)}`)}
    ${kpi('Material consumed', inr(pr.material_consumed_cost), `Wastage write-offs ${inr(pr.material_wasted_cost)}`)}
    ${kpi('Lost in failed/rejected units', inr(pr.loss_in_failed_and_rejected), 'Already inside production cost')}
    ${kpi('Low-stock materials', d.inventory.low_stock)}
  </div>
  <div class="grid g2" style="margin-top:16px">
    <div class="card"><div class="card-head"><h3>Material consumption &amp; wastage</h3></div>${simpleTable([{ label: 'Material', render: (r) => esc(r.name) }, { label: 'Consumed', render: (r) => `${n(r.consumed_qty)} ${esc(r.unit)}` }, { label: 'Cost', render: (r) => inr(r.consumed_cost) }, { label: 'Wasted (adjusted)', render: (r) => (r.wasted_qty ? `${n(r.wasted_qty)} ${esc(r.unit)} · ${inr(r.wasted_cost)}` : '—') }], pr.material_flows, { empty: 'No consumption recorded in this period.', cls: 'compact' })}
      ${pr.recorded_waste.length ? `<p class="small muted" style="margin-top:8px">Recorded process waste inside batches: ${pr.recorded_waste.map((w) => `${esc(w.name)} ${n(w.qty)} ${esc(w.unit)} (${inr(w.cost)})`).join(', ')}</p>` : ''}</div>
    <div class="card"><div class="card-head"><h3>Printers</h3><a class="small" href="#/machines">Machines →</a></div>${simpleTable([{ label: 'Printer', render: (r) => esc(r.name) }, { label: 'Print h (period)', render: (r) => n(r.period_hours, 1) }, { label: 'Utilisation', render: (r) => pct(r.utilization_pct) }, { label: 'Failure rate', render: (r) => pct(r.failure_rate_pct) }, { label: 'Maint. spend', render: (r) => inr(r.maintenance_cost) }, { label: 'Next service', render: (r) => (r.maintenance_due_in === null ? '—' : r.maintenance_due_in <= 0 ? '<span class="tag bad">overdue</span>' : `${n(r.maintenance_due_in, 0)} h`) }], d.printers.filter((p) => !p.archived), { empty: 'No printers registered.', cls: 'compact' })}
      <p class="small muted" style="margin-top:6px">Utilisation = productive printing hours ÷ available hours in the period.</p></div>
  </div>

  <div class="section-label"><h2>Estimated profitability</h2>${estTag('From cost sheets — not actual profit')}</div>
  <p class="muted small">${esc(e.note)}</p>
  <div class="grid g2">
    <div class="card"><div class="card-head"><h3>Highest estimated margins</h3>${estTag()}</div>${marginTable(e.highest_margin)}</div>
    <div class="card"><div class="card-head"><h3>Lowest estimated margins</h3>${estTag()}</div>${marginTable(e.lowest_margin)}</div>
    <div class="card"><div class="card-head"><h3>Priced below target</h3>${estTag()}</div>${simpleTable([{ label: 'Product', render: (r) => `<a href="#/products/${r.id}/pricing">${esc(r.name)}</a>` }, { label: 'Channel', render: (r) => esc(r.channel || '') }, { label: 'Price', render: (r) => inr(r.actual_price) }, { label: 'Target', render: (r) => inr(r.target_price) }, { label: 'Margin', render: (r) => `${pct(r.margin_pct)}${r.below_break_even ? ' <span class="tag bad">below break-even</span>' : ''}` }], e.below_target, { empty: 'All priced products meet their targets.', cls: 'compact' })}</div>
    <div class="card"><div class="card-head"><h3>Costs that have increased</h3>${estTag()}</div>
      ${simpleTable([{ label: 'Product', render: (r) => `<a href="#/products/${r.id}/history">${esc(r.name)}</a>` }, { label: 'Original', render: (r) => inr(r.original_cost) }, { label: 'Saved', render: (r) => inr(r.saved_cost) }, { label: 'At today\'s prices', render: (r) => `${inr(r.cost)}${r.live_delta > 0.004 ? ` <span class="neg small">${inrSigned(r.live_delta)}</span>` : ''}` }],
        dedupe([...e.cost_increased_since_save, ...e.cost_increased_since_original]), { empty: 'No cost increases recorded.', cls: 'compact' })}</div>
  </div>
  ${e.declining.length ? `<div class="card"><div class="card-head"><h3>Declining margins / rising costs between saved versions</h3>${estTag()}</div>${simpleTable([{ label: 'Product', render: (r) => `<a href="#/products/${r.id}/history">${esc(r.name)}</a>` }, { label: 'Versions', render: (r) => `v${r.from_version} → v${r.to_version}` }, { label: 'Cost', render: (r) => `${inr(r.cost_before)} → ${inr(r.cost_after)}` }, { label: 'Margin', render: (r) => `${pct(r.margin_before)} → ${pct(r.margin_after)}` }], e.declining, { cls: 'compact' })}</div>` : ''}`;

  const go = (over = {}) => {
    const v = (k) => el.querySelector(`[data-f=${k}]`).value;
    location.hash = `#/dashboard${qs({ from: v('from'), to: v('to'), category: v('category'), channel: v('channel'), product: v('product'), ...over })}`;
  };
  el.querySelectorAll('[data-f]').forEach((x) => x.addEventListener('change', () => go()));
  el.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => go({ from: daysAgo(Number(b.dataset.range) - 1), to: today() })));
}

function dedupe(rows) { const s = new Set(); return rows.filter((r) => (s.has(r.id) ? false : s.add(r.id))); }
function marginTable(rows) {
  return simpleTable([
    { label: 'Product', render: (r) => `<a href="#/products/${r.id}/pricing">${esc(r.name)}</a>` },
    { label: 'Channel', render: (r) => `${esc(r.channel || '')}${r.estimated_fees ? ' <span class="tag est">est. fees</span>' : ''}` },
    { label: 'Price', render: (r) => inr(r.actual_price) }, { label: 'Cost', render: (r) => inr(r.cost) },
    { label: 'Margin', render: (r) => `<span class="${signCls(r.margin_pct)}">${pct(r.margin_pct)}</span>` },
  ], rows, { empty: 'Set actual prices on products to see margins.', cls: 'compact' });
}
