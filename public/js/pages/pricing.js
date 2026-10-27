// Pricing: sales channels & fee structures, price matrix, what-if scenarios.
import { TAX_MODES } from '/shared/calc.js';
import { GET, POST, PUT, esc, inr, inrSigned, n, pct, ts, store, invalidate, toast, showError, openForm, confirmDialog, dataTable, simpleTable, pageHead, demoTag, estTag, signCls, qs } from '../core.js';

const TABS = [['channels', 'Sales channels'], ['matrix', 'Price matrix'], ['scenarios', 'Scenarios']];

export async function render(el, parts, query) {
  const tab = TABS.some(([k]) => k === parts[0]) ? parts[0] : 'channels';
  el.innerHTML = `${pageHead('Pricing', { sub: 'Marketplace fees, GST and discounts are never assumed — enter your own and mark them verified.' })}
    <nav class="tabs">${TABS.map(([k, l]) => `<a href="#/pricing/${k}" class="${tab === k ? 'active' : ''}">${l}</a>`).join('')}</nav><div data-body></div>`;
  const body = el.querySelector('[data-body]');
  if (tab === 'matrix') return matrix(body);
  if (tab === 'scenarios') return scenarios(body, query);
  return channelsTab(body);
}

const CH_FIELDS = [
  { key: 'name', label: 'Channel name', required: true },
  { key: 'kind', label: 'Type', type: 'select', blank: false, options: [['direct', 'Direct sale'], ['instagram', 'Instagram'], ['website', 'Website'], ['marketplace', 'Marketplace'], ['wholesale', 'Wholesale'], ['bulk', 'Bulk / corporate'], ['custom', 'Custom orders']] },
  { key: 'commission_pct', label: 'Commission', type: 'pct', min: 0, max: 99.99, help: '% of selling price' },
  { key: 'payment_fee_pct', label: 'Payment processing fee', type: 'pct', min: 0, max: 99.99 },
  { key: 'fee_tax_pct', label: 'Tax charged on those fees', type: 'pct', min: 0, max: 99.99, help: 'If the platform adds GST on its fees.' },
  { key: 'fee_base', label: 'Fees are charged on', type: 'select', blank: false, options: [['gross', 'Amount the customer pays (incl. tax)'], ['net', 'Price excluding tax']] },
  { key: 'fixed_fee_per_order', label: 'Fixed fee per order', type: 'money', min: 0, help: 'Closing / fixed fee.' },
  { key: 'shipping_per_order', label: 'Shipping you pay per order', type: 'money', min: 0 },
  { key: 'units_per_order', label: 'Average units per order', type: 'number', min: 1, help: 'Per-order costs are split across these units.' },
  { key: 'packaging_per_unit', label: 'Extra packaging per unit', type: 'money', min: 0, help: 'Only if NOT already in the cost sheet.' },
  { key: 'promo_per_unit', label: 'Promotion / ad cost per unit', type: 'money', min: 0 },
  { key: 'discount_pct', label: 'Typical discount', type: 'pct', min: 0, max: 99.99 },
  { key: 'tax_mode', label: 'Tax treatment', type: 'select', blank: false, options: Object.entries(TAX_MODES) },
  { key: 'gst_pct', label: 'GST rate', type: 'pct', min: 0, max: 99.99, help: 'Confirm the rate for your product with your accountant.' },
  { key: 'target_margin_pct', label: 'Target net margin for this channel', type: 'pct', min: 0, max: 99.99, help: 'Blank = product/settings target.' },
  { key: 'verified', label: 'These fees are verified against the current fee schedule', type: 'checkbox' },
  { key: 'notes', label: 'Notes / source of fee values', type: 'textarea', wide: true },
];

async function channelsTab(body) {
  const rows = await GET('/api/e/sales_channels?archived=1');
  invalidate('channels');
  body.innerHTML = `<div class="actions" style="margin-bottom:10px"><button class="btn-primary" data-new>+ New channel</button></div><div data-t></div>
    <p class="muted small" style="margin-top:8px">Percentage fees are applied to the selling price, so prices are solved as: price = (cost + fixed selling costs) ÷ (1 − fee% − target margin%). See docs/CALCULATIONS.md.</p>`;
  const form = (c) => openForm({ title: c ? `Edit ${c.name}` : 'New sales channel', fields: CH_FIELDS, values: c || { kind: 'direct', fee_base: 'gross', tax_mode: 'none', units_per_order: 1 }, wide: true, intro: c ? '<p class="muted small">Live pricing updates immediately. Saved cost-sheet versions keep the fees they were saved with.</p>' : '', async onSubmit(v, close) { if (c) await PUT(`/api/e/sales_channels/${c.id}`, v); else await POST('/api/e/sales_channels', v); invalidate('channels', 'products'); close(); toast('Channel saved.'); channelsTab(body); } });
  dataTable(body.querySelector('[data-t]'), {
    rows, onRowClick: (c) => form(c), rowClass: (c) => (c.archived ? 'muted-row' : ''), search: false,
    columns: [
      { key: 'name', label: 'Channel', render: (c) => `<b>${esc(c.name)}</b>${demoTag(c)}${c.archived ? ' <span class="tag">archived</span>' : ''}` },
      { key: 'verified', label: 'Fees', render: (c) => (c.verified ? '<span class="tag good">verified</span>' : estTag('estimate / not set')) },
      { key: 'commission_pct', label: 'Commission', type: 'pct' }, { key: 'payment_fee_pct', label: 'Payment', type: 'pct' },
      { key: 'fixed_fee_per_order', label: 'Fixed / order', type: 'money' }, { key: 'shipping_per_order', label: 'Shipping / order', type: 'money' },
      { key: 'discount_pct', label: 'Discount', type: 'pct' },
      { key: 'tax_mode', label: 'Tax', render: (c) => (c.tax_mode === 'none' ? '<span class="muted">none</span>' : `${pct(c.gst_pct)} ${c.tax_mode}`) },
      { key: 'target_margin_pct', label: 'Target margin', type: 'pct' },
      { key: 'x', label: '', sort: false, render: (c) => `<button class="btn-sm" data-arch="${c.id}" data-a="${c.archived ? 0 : 1}">${c.archived ? 'Restore' : 'Archive'}</button>` },
    ],
  });
  body.querySelector('[data-new]').addEventListener('click', () => form(null));
  body.querySelector('[data-t]').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-arch]'); if (!b) return;
    try { await POST(`/api/e/sales_channels/${b.dataset.arch}/archive`, { archived: b.dataset.a === '1' }); invalidate('channels'); channelsTab(body); } catch (err) { showError(err); }
  });
}

async function matrix(body) {
  const [products, channels] = await Promise.all([GET('/api/products'), store.channels()]);
  const active = products.filter((p) => !p.archived);
  const details = await Promise.all(active.map((p) => GET(`/api/products/${p.id}/live`)));
  body.innerHTML = `<div class="notice est">Estimated from current cost sheets at today's catalogue prices and channel fees. Each cell: actual price · net margin (target price below).</div>
    <div class="table-wrap"><table class="compact"><thead><tr><th>Product</th><th class="num">Mfg cost</th>${channels.map((c) => `<th class="num">${esc(c.name)}${c.verified ? '' : ' *'}</th>`).join('')}</tr></thead><tbody>
    ${active.map((p, i) => { const live = details[i]; return `<tr><td><a href="#/products/${p.id}/pricing">${esc(p.name)}</a>${demoTag(p)}</td><td class="num">${inr(live?.liveDirect)}</td>${channels.map((c) => {
      const x = live?.pricing.find((q) => q.channelId === c.id);
      if (!x) return '<td class="num muted">—</td>';
      const r = x.result;
      return `<td class="num">${x.actualPrice ? `<b>${inr(x.actualPrice)}</b> · <span class="${r.belowTarget ? 'neg' : 'pos'}">${pct(r.atActual?.netMarginPct)}</span>` : '<span class="muted">no price</span>'}<div class="muted small">target ${inr(r.targetPrice)}</div></td>`;
    }).join('')}</tr>`; }).join('') || `<tr><td colspan="${channels.length + 2}" class="empty">No active products.</td></tr>`}
    </tbody></table></div><p class="muted small" style="margin-top:6px">* fees not verified.</p>`;
}

async function scenarios(body, query) {
  const [products, channels, saved] = await Promise.all([store.products(), store.channels(), GET('/api/scenarios')]);
  const st = { product_id: Number(query.product) || products.find((p) => !p.archived)?.id, channel_id: channels.find((c) => !c.archived)?.id, overrides: {} };
  body.innerHTML = `<div class="notice">Scenarios never change saved costs. Use “Save as new cost version” only when you want to adopt a scenario.</div>
  <div class="split wide-side"><div class="card">
    <div class="form-grid">
      <label class="field">Product<select data-s="product_id">${products.filter((p) => !p.archived).map((p) => `<option value="${p.id}" ${p.id === st.product_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      <label class="field">Channel<select data-s="channel_id">${channels.filter((c) => !c.archived).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
    </div>
    <h4 style="margin:16px 0 8px">What if…</h4>
    <div class="form-grid">
      ${[['filamentPriceChangePct', 'Filament price change', '%'], ['ratePerKwh', 'Electricity tariff', '₹/kWh'], ['printHours', 'Printing time per job', 'h'], ['usefulHours', 'Printer useful life', 'h'], ['residualValue', 'Printer residual value', '₹'], ['maintenancePerHour', 'Maintenance allowance', '₹/h']].map(([k, l, u]) => `<label class="field">${l}<div class="unit-input"><input type="number" step="any" data-o="${k}"><span>${u}</span></div></label>`).join('')}
      ${[['commissionPct', 'Commission', '%'], ['paymentFeePct', 'Payment fee', '%'], ['fixedFeePerOrder', 'Fixed fee per order', '₹'], ['shippingPerOrder', 'Shipping per order', '₹']].map(([k, l, u]) => `<label class="field">${l}<div class="unit-input"><input type="number" step="any" data-oc="${k}"><span>${u}</span></div></label>`).join('')}
      ${[['discountPct', 'Discount', '%'], ['sellingPrice', 'Selling price', '₹'], ['marginPct', 'Target margin', '%'], ['orderQty', 'Order quantity (bulk)', 'units']].map(([k, l, u]) => `<label class="field">${l}<div class="unit-input"><input type="number" step="any" data-o="${k}"><span>${u}</span></div></label>`).join('')}
    </div>
    <p class="muted small" style="margin-top:8px">Leave a field blank to keep the current value. For wholesale, pick the wholesale channel, set the bulk quantity and the wholesale margin or price.</p>
  </div>
  <div class="sticky stack"><div class="card" data-result><p class="muted">Calculating…</p></div>
    <div class="card"><label class="field">Scenario name<input data-name placeholder="e.g. PLA +15% and ₹1,899"></label><div class="actions" style="margin-top:8px"><button data-save>Save scenario</button></div></div></div></div>
  <div class="card"><div class="card-head"><h3>Saved scenarios</h3></div><div data-saved></div></div>`;
  const read = () => {
    const ov = {}, ch = {};
    body.querySelectorAll('[data-o]').forEach((i) => { if (i.value !== '') ov[i.dataset.o] = Number(i.value); });
    body.querySelectorAll('[data-oc]').forEach((i) => { if (i.value !== '') ch[i.dataset.oc] = Number(i.value); });
    if (Object.keys(ch).length) ov.channel = ch;
    st.overrides = ov;
    st.product_id = Number(body.querySelector('[data-s=product_id]').value);
    st.channel_id = Number(body.querySelector('[data-s=channel_id]').value);
  };
  let timer;
  const run = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      read();
      const box = body.querySelector('[data-result]');
      if (!st.product_id) { box.innerHTML = '<p class="muted">Add a product first.</p>'; return; }
      try {
        const r = await POST('/api/scenarios/preview', st);
        const at = (x) => x.pricing.atActual || x.pricing.atRecommended;
        const c = at(r.current), p = at(r.proposed);
        const row = (label, a, b, fmt = inr, higherIsGood = true) => { const d = (b ?? 0) - (a ?? 0); return `<tr><td>${label}</td><td class="num">${fmt(a)}</td><td class="num"><b>${fmt(b)}</b></td><td class="num ${Math.abs(d) < 0.005 ? 'muted' : (d > 0) === higherIsGood ? 'pos' : 'neg'}">${fmt === pct ? `${d > 0 ? '+' : ''}${n(d, 1)} pts` : inrSigned(d)}</td></tr>`; };
        box.innerHTML = `<div class="card-head"><h3>Current vs proposed</h3>${estTag('Simulation')}</div>
          <div class="table-wrap"><table class="compact"><thead><tr><th></th><th class="num">Current</th><th class="num">Proposed</th><th class="num">Change</th></tr></thead><tbody>
          ${row('Manufacturing cost / unit', r.current.cost.totals.directPerUnit, r.proposed.cost.totals.directPerUnit, inr, false)}
          ${row('Full cost / unit', r.current.cost.totals.fullCostPerUnit, r.proposed.cost.totals.fullCostPerUnit, inr, false)}
          ${row('Recommended price', r.current.pricing.recommendedPrice, r.proposed.pricing.recommendedPrice)}
          ${row('Break-even price', r.current.pricing.breakEvenPrice, r.proposed.pricing.breakEvenPrice, inr, false)}
          ${row('Selling price used', c?.listedPrice, p?.listedPrice)}
          ${row('Net profit / unit', c?.netProfit, p?.netProfit)}
          ${row('Net margin', c?.netMarginPct, p?.netMarginPct, pct)}
          ${row(`Order profit (${p?.orderQty ?? 1} units)`, c?.orderProfit, p?.orderProfit)}
          </tbody></table></div>
          ${!r.current.pricing.actualPrice ? '<p class="muted small">No actual price on this channel — recommended price is used.</p>' : ''}
          ${[...r.proposed.cost.issues, ...r.proposed.pricing.issues].map((i) => `<div class="notice ${i.level === 'error' ? 'bad' : 'warn'}">${esc(i.message)}</div>`).join('')}`;
      } catch (e) { box.innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; }
    }, 250);
  };
  body.querySelectorAll('input, select').forEach((i) => i.addEventListener('input', run));
  body.querySelector('[data-save]').addEventListener('click', async () => {
    read();
    const name = body.querySelector('[data-name]').value.trim();
    if (!name) { body.querySelector('[data-name]').classList.add('invalid'); return; }
    try { await POST('/api/scenarios', { ...st, name }); toast('Scenario saved. Saved costs are unchanged.'); scenarios(body, query); } catch (e) { showError(e); }
  });
  body.querySelector('[data-saved]').innerHTML = simpleTable([
    { label: 'Scenario', render: (s) => `<b>${esc(s.name)}</b>${demoTag(s)}<div class="muted small">${ts(s.created_at)}</div>` }, { label: 'Product', render: (s) => esc(s.product_name) }, { label: 'Channel', render: (s) => esc(s.channel_name || '') },
    { label: 'Cost', render: (s) => `${inr(s.summary.current?.cost)} → ${inr(s.summary.proposed?.cost)}` },
    { label: 'Price', render: (s) => `${inr(s.summary.current?.price)} → ${inr(s.summary.proposed?.price)}` },
    { label: 'Profit / unit', render: (s) => `${inr(s.summary.current?.profit)} → <span class="${signCls(s.summary.proposed?.profit)}">${inr(s.summary.proposed?.profit)}</span>` },
    { label: 'Margin', render: (s) => `${pct(s.summary.current?.margin)} → ${pct(s.summary.proposed?.margin)}` },
    { label: '', render: (s) => (s.applied_sheet_id ? '<span class="tag good">applied</span>' : `<button class="btn-sm" data-apply="${s.id}">Save as new cost version</button>`) },
  ], saved, { empty: 'No saved scenarios.' });
  body.querySelector('[data-saved]').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-apply]'); if (!b) return;
    const s = saved.find((x) => x.id === Number(b.dataset.apply));
    const ok = await confirmDialog({ title: `Adopt “${s.name}”?`, message: 'This saves a new cost-sheet version for the product using the scenario’s values (re-calculated with today’s catalogue prices). Earlier versions remain in History.', confirmLabel: 'Save new version' });
    if (!ok) return;
    try { const v = await POST(`/api/scenarios/${s.id}/apply`, {}); invalidate('products'); toast(`Saved as cost version ${v.version_no}.`); location.hash = `#/products/${s.product_id}/history`; } catch (err) { showError(err); }
  });
  run();
  void qs;
}
