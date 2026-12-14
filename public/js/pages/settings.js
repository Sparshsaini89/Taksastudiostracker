// Settings: business profile, defaults, rules, alerts, data (backup/restore/export/demo), audit log.
import { GET, POST, PUT, esc, ts, store, invalidate, toast, showError, confirmDialog, formHtml, readForm, validateForm, simpleTable, pageHead, opts, download, resizeImage, modal, showFieldErrors, ApiError } from '../core.js';

const TABS = [['shop','Orders & shipping'], ['business', 'Business'], ['defaults', 'Costing defaults'], ['rules', 'Inventory, sales & tax'], ['alerts', 'Alerts'], ['data', 'Backup & data'], ['audit', 'Audit log']];

export async function render(el, parts) {
  const tab = TABS.some(([k]) => k === parts[0]) ? parts[0] : 'shop';
  invalidate('settings');
  const s = await store.settings();
  el.innerHTML = `${pageHead('Settings', { sub: 'Defaults apply to new records only. Changing them never rewrites saved cost snapshots or past transactions.' })}
    <nav class="tabs">${TABS.map(([k, l]) => `<a href="#/settings/${k}" class="${tab === k ? 'active' : ''}">${l}</a>`).join('')}</nav><div data-body></div>`;
  const body = el.querySelector('[data-body]');
  const tabs = { shop, business, defaults, rules, alerts, data, audit };
  await tabs[tab](body, s);
}

// Shared "settings section" form: fields keyed "section.key".
function section(body, s, { title, intro = '', fields, after = '' }) {
  const values = {};
  for (const f of fields) { if (!f.html) { const [a, b] = f.key.split('.'); values[f.key] = s[a]?.[b]; } }
  body.innerHTML = `<div class="card"><div class="card-head"><h2>${title}</h2></div>${intro}<form novalidate>${formHtml(fields, values)}<div class="actions" style="margin-top:14px"><button class="btn-primary" type="submit">Save settings</button></div></form>${after}</div>`;
  body.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const v = readForm(form, fields);
    if (!validateForm(form, fields, v)) return;
    const patch = {};
    for (const [k, val] of Object.entries(v)) { const [a, b] = k.split('.'); (patch[a] ||= {})[b] = /Id$/.test(b) && val !== null ? Number(val) : val; }
    try { await PUT('/api/settings', patch); invalidate(); toast('Settings saved.'); (await import('../main.js')).rerender(); } catch (err) { if (err instanceof ApiError) showFieldErrors(form, err.errors); showError(err); }
  });
}

async function business(body, s) {
  section(body, s, {
    title: 'Business profile',
    fields: [
      { key: 'business.name', label: 'Business name', required: true },
      { key: 'business.currency', label: 'Currency', type: 'select', blank: false, options: [['INR', 'Indian Rupee (₹)']], help: 'All amounts are in INR.' },
      { key: 'business.massUnit', label: 'Preferred weight unit', type: 'select', blank: false, options: [['g', 'grams'], ['kg', 'kilograms']] },
      { key: 'business.timeUnit', label: 'Preferred time unit', type: 'select', blank: false, options: [['h', 'hours'], ['min', 'minutes']] },
      { html: `<div class="wide"><label class="field">Logo<input type="file" accept="image/*" data-logo></label><div style="margin-top:6px">${s.business.logo ? `<img src="${esc(s.business.logo)}" class="thumb" style="width:56px;height:56px"> <button type="button" class="btn-sm" data-clear-logo>Remove logo</button>` : '<span class="muted small">No logo</span>'}</div></div>` },
    ],
  });
  body.querySelector('[data-logo]').addEventListener('change', async (e) => {
    try { const logo = await resizeImage(e.target.files[0], 320, 0.9, 'image/png'); // PNG keeps a transparent background await PUT('/api/settings', { business: { logo } }); invalidate(); toast('Logo saved.'); (await import('../main.js')).rerender(); } catch (err) { showError(err); }
  });
  body.querySelector('[data-clear-logo]')?.addEventListener('click', async () => { await PUT('/api/settings', { business: { logo: null } }); invalidate(); (await import('../main.js')).rerender(); });
}

async function defaults(body, s) {
  const [printers, tariffs] = await Promise.all([store.printers(), store.tariffs()]);
  section(body, s, {
    title: 'Defaults for new cost sheets',
    intro: '<p class="muted small">Printers, tariffs, filament prices and channels are managed in <a href="#/machines">Machines</a>, <a href="#/inventory">Inventory</a> and <a href="#/pricing">Pricing</a>. Values marked placeholder are generic starting points, not your business values — replace them.</p>',
    fields: [
      { key: 'defaults.printerId', label: 'Default printer', type: 'select', options: opts(printers.filter((p) => !p.archived)) },
      { key: 'defaults.tariffId', label: 'Default electricity tariff', type: 'select', options: opts(tariffs, (t) => `${t.name} (₹${t.rate_per_kwh}/kWh)`) },
      { key: 'defaults.electricityRatePerKwh', label: 'Fallback electricity rate', type: 'number', unit: '₹/kWh', min: 0, step: '0.01', help: 'Used when no tariff is selected.' },
      { key: 'defaults.electricityRateIsPlaceholder', label: 'Fallback rate is a placeholder (show reminder)', type: 'checkbox' },
      { key: 'defaults.labourRatePerHour', label: 'Default labour rate', type: 'number', unit: '₹/h', min: 0, step: '0.01' },
      { key: 'defaults.labourRateIsPlaceholder', label: 'Labour rate is a placeholder', type: 'checkbox' },
      { key: 'defaults.pricingMethod', label: 'Default pricing method', type: 'select', blank: false, options: [['channel', 'Channel pricing'], ['margin', 'Target gross margin'], ['markup', 'Markup on cost']] },
      { key: 'defaults.markupPct', label: 'Default markup', type: 'pct', min: 0 },
      { key: 'defaults.targetMarginPct', label: 'Default target margin', type: 'pct', min: 0, max: 99.99 },
      { key: 'defaults.targetMarginIsPlaceholder', label: 'Target margin is a placeholder', type: 'checkbox' },
      { key: 'defaults.roundTo', label: 'Round recommended prices up to', type: 'number', unit: '₹', min: 0, help: '1 = whole rupees; 0 = no rounding.' },
      { key: 'defaults.includeOverheadInTarget', label: 'Target prices cover allocated overhead', type: 'checkbox' },
      { key: 'discounts.maxDiscountPct', label: 'Discount policy: maximum discount', type: 'pct', min: 0, max: 99.99, help: 'Optional reference value.' },
    ],
  });
}

async function rules(body, s) {
  section(body, s, {
    title: 'Inventory, revenue & tax rules',
    fields: [
      { key: 'inventory.costingMethod', label: 'Inventory valuation', type: 'select', blank: false, options: [['wac', 'Weighted-average cost'], ['fifo', 'FIFO (first in, first out)']], help: 'Weighted average: each issue is valued at the running average cost. FIFO: oldest purchase lots are used first.' },
      { key: 'inventory.costingPriceSource', label: 'Prices used for live product costing', type: 'select', blank: false, options: [['latest', 'Latest purchase price (replacement cost)'], ['wac', 'Average cost of stock on hand']] },
      { key: 'inventory.allowNegativeStock', label: 'Allow stock to go negative', type: 'checkbox', help: 'Off = consumption beyond stock is refused.' },
      { key: 'revenue.recognition', label: 'Count an order as revenue when', type: 'select', blank: false, options: [['delivered', 'it is delivered'], ['dispatched', 'it is dispatched'], ['paid', 'it is fully paid']] },
      { key: 'revenue.paymentTermsDays', label: 'Default payment terms', type: 'number', unit: 'days', min: 0, step: 1 },
      { key: 'utilization.availableHoursPerDay', label: 'Printer hours available per day', type: 'number', unit: 'h', min: 1, max: 24, help: 'For utilisation %.' },
      { key: 'tax.gstRegistered', label: 'Business is GST-registered', type: 'checkbox' },
      { key: 'tax.defaultGstPct', label: 'Default GST rate (reference)', type: 'pct', min: 0, max: 99.99, help: 'Not assumed anywhere — set per channel in Pricing.' },
      { key: 'tax.notes', label: 'Tax notes', type: 'textarea', wide: true },
    ],
  });
}

async function alerts(body, s) {
  section(body, s, {
    title: 'Alerts',
    fields: [
      { key: 'alerts.lowStock', label: 'Materials below minimum stock', type: 'checkbox' },
      { key: 'alerts.belowTarget', label: 'Products priced below target profitability', type: 'checkbox' },
      { key: 'alerts.highCost', label: 'Unusually high production cost', type: 'checkbox' },
      { key: 'alerts.highCostPct', label: '… when actual exceeds estimate by', type: 'pct', min: 0 },
      { key: 'alerts.repeatedFailures', label: 'Repeated print failures', type: 'checkbox' },
      { key: 'alerts.failureRatePct', label: '… failure rate above', type: 'pct', min: 0, max: 100 },
      { key: 'alerts.failureLookbackBatches', label: '… over the last N batches', type: 'number', min: 2, step: 1 },
      { key: 'alerts.overduePayments', label: 'Overdue customer payments', type: 'checkbox' },
      { key: 'alerts.maintenance', label: 'Upcoming machine maintenance', type: 'checkbox' },
      { key: 'alerts.maintenanceWarnHours', label: '… warn this many printing hours ahead', type: 'number', min: 0 },
      { key: 'alerts.incompleteRecords', label: 'Missing purchase costs / incomplete products', type: 'checkbox' },
    ],
  });
}

async function data(body) {
  const [backups, integrity, demo] = await Promise.all([GET('/api/backups'), GET('/api/integrity'), GET('/api/demo')]);
  const tables = ['products', 'cost_sheets', 'product_revisions', 'materials', 'material_prices', 'inventory_txns', 'production_batches', 'batch_items', 'batch_materials', 'finished_txns', 'orders', 'order_items', 'expenses', 'suppliers', 'printers', 'machine_events', 'tariffs', 'cost_categories', 'sales_channels', 'scenarios', 'audit_log'];
  body.innerHTML = `
  <div class="grid g2">
    <div class="card"><div class="card-head"><h2>Backup</h2></div>
      <p class="muted small">A backup is one JSON file containing every record, with row counts and a SHA-256 checksum used to verify it on restore.</p>
      <div class="actions"><button class="btn-primary" data-dl-backup>Download backup</button><button data-srv-backup>Save backup on this computer</button></div>
      <p class="small muted" style="margin-top:8px">Server backups folder: <span class="mono">${esc(backups.dir)}</span></p>
      <p class="small">Last backup: <b>${integrity.lastBackup ? ts(integrity.lastBackup) : 'never'}</b></p></div>
    <div class="card"><div class="card-head"><h2>Restore</h2></div>
      <p class="muted small">Restoring replaces <b>all</b> current data with the backup. A safety backup of the current data is saved first.</p>
      <label class="field">Backup file (.json)<input type="file" accept="application/json,.json" data-restore-file></label>
      ${backups.files.length ? `<label class="field" style="margin-top:8px">or a backup saved on this computer<select data-srv-file><option value="">Choose…</option>${backups.files.map((f) => `<option value="${esc(f.file)}">${esc(f.file)} (${Math.round(f.size / 1024)} KB)</option>`).join('')}</select></label>` : ''}</div>
  </div>
  <div class="card"><div class="card-head"><h2>Data integrity</h2><span class="tag ${integrity.ok ? 'good' : 'bad'}">${integrity.ok ? 'All checks passed' : 'Problems found'}</span></div>
    ${simpleTable([{ label: 'Check', render: (c) => esc(c.name) }, { label: 'Result', render: (c) => (c.ok ? '<span class="tag good">OK</span>' : '<span class="tag bad">Problem</span>') }, { label: 'Detail', render: (c) => esc(c.detail || '') }], integrity.checks, { cls: 'compact' })}
    <p class="muted small" style="margin-top:6px">Checked ${ts(integrity.checkedAt)}</p></div>
  <div class="card"><div class="card-head"><h2>Export</h2></div>
    <div class="actions"><button class="btn-primary" data-xlsx-all>Everything as one Excel workbook</button></div>
    <p class="muted small" style="margin-top:10px">Single tables as CSV (opens in Excel):</p>
    <div class="chip-row">${tables.map((t) => `<button class="btn-sm" data-csv="${t}">${t.replace(/_/g, ' ')}</button>`).join('')}</div>
    <p class="muted small" style="margin-top:8px">Formatted reports (product cost sheets, production, inventory, sales, profitability) are in <a href="#/reports">Reports</a>.</p></div>
  <div class="card"><div class="card-head"><h2>Demonstration data</h2>${demo.present ? '<span class="tag demo">loaded</span>' : ''}</div>
    <p class="muted small">Sample products, materials, printers, batches, orders and expenses — every record is named “DEMO …” and flagged so it can be removed in one step before real use.</p>
    ${demo.present ? `<p class="small">${Object.entries(demo.counts).filter(([, v]) => v).map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`).join(' · ')}</p><button class="btn-danger" data-demo-remove>Remove demo data</button>` : '<button data-demo-seed>Load demo data</button>'}</div>
  <div class="card"><div class="card-head"><h2>Backup history</h2></div>${simpleTable([{ label: 'When', render: (b) => ts(b.ts) }, { label: 'Type', render: (b) => esc(b.kind) }, { label: 'File', render: (b) => `<span class="mono small">${esc(b.file || '')}</span>` }, { label: 'Note', render: (b) => esc(b.note || '') }], backups.log, { cls: 'compact', empty: 'No backups yet.' })}</div>`;
  const rerender = async () => (await import('../main.js')).rerender();
  body.querySelector('[data-dl-backup]').addEventListener('click', () => { download('/api/backup/download'); setTimeout(rerender, 1500); });
  body.querySelector('[data-srv-backup]').addEventListener('click', async () => { try { const r = await POST('/api/backups', {}); toast(`Saved ${r.file}`); rerender(); } catch (e) { showError(e); } });
  body.querySelector('[data-xlsx-all]').addEventListener('click', () => download('/api/export/all'));
  body.querySelectorAll('[data-csv]').forEach((b) => b.addEventListener('click', () => download(`/api/export/${b.dataset.csv}`)));
  const restoreFlow = async (backup, file) => {
    try {
      const v = backup ? await POST('/api/backup/verify', { backup }) : null;
      if (v?.problems.length) { modal({ title: 'Backup cannot be restored', body: `<ul class="issues">${v.problems.map((p) => `<li class="error">${esc(p)}</li>`).join('')}</ul><p class="muted small">Nothing was changed.</p>` }); return; }
      const counts = v?.counts || {};
      const ok = await confirmDialog({ title: 'Restore this backup?', message: `${v ? `Backup created <b>${esc(ts(v.createdAt))}</b> — ${counts.products ?? 0} products, ${counts.cost_sheets ?? 0} cost sheet versions, ${counts.orders ?? 0} orders. Checksum verified.<br><br>` : `Server file <b>${esc(file)}</b>.<br><br>`}All current data will be replaced. A safety backup of the current data is saved first.`, confirmLabel: 'Restore', danger: true, typeToConfirm: 'RESTORE' });
      if (!ok) return;
      const r = await POST('/api/restore', backup ? { backup, confirm: 'RESTORE' } : { file, confirm: 'RESTORE' });
      invalidate(); toast(`Restored. Safety copy saved as ${r.safetyBackup}.`); rerender();
    } catch (e) { showError(e); }
  };
  body.querySelector('[data-restore-file]').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { restoreFlow(JSON.parse(await f.text())); } catch { toast('That file is not a valid JSON backup.', 'error'); }
  });
  body.querySelector('[data-srv-file]')?.addEventListener('change', (e) => { if (e.target.value) restoreFlow(null, e.target.value); });
  body.querySelector('[data-demo-seed]')?.addEventListener('click', async () => { try { await POST('/api/demo/seed'); invalidate(); toast('Demo data loaded.'); location.hash = '#/dashboard'; } catch (e) { showError(e); } });
  body.querySelector('[data-demo-remove]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Remove all demo data?', message: 'Deletes every record flagged as demonstration data. Your own records are kept.', confirmLabel: 'Remove demo data', danger: true, typeToConfirm: 'REMOVE' });
    if (!ok) return;
    try { await POST('/api/demo/remove', { confirm: 'REMOVE' }); invalidate(); toast('Demo data removed.'); rerender(); } catch (e) { showError(e); }
  });
}

async function audit(body) {
  const rows = await GET('/api/audit');
  body.innerHTML = `<div class="card"><div class="card-head"><h2>Audit log</h2><span class="hint">Latest 500 changes · full log in Reports → Audit log</span></div>
    ${simpleTable([{ label: 'When', render: (a) => ts(a.ts) }, { label: 'Record', render: (a) => `${esc(a.entity.replace(/_/g, ' '))} ${a.entity_id ? `#${a.entity_id}` : ''}` }, { label: 'Action', render: (a) => esc(a.action) }, { label: 'Note', render: (a) => esc(a.note || '') }, { label: 'Changes', render: (a) => { const c = a.changes ? JSON.parse(a.changes) : null; return Array.isArray(c) ? c.slice(0, 4).map((x) => `<div class="small"><span class="muted">${esc(x.field)}:</span> <span class="diff-before">${esc(x.before ?? '—')}</span> → <span class="diff-after">${esc(x.after ?? '—')}</span></div>`).join('') + (c.length > 4 ? `<div class="muted small">+${c.length - 4} more</div>` : '') : ''; } }], rows, { cls: 'compact' })}</div>`;
}

function shop(body,s){
  section(body,s,{title:'Orders & shipping',intro:'<p>Separate choices with commas. Shipping applies to new website requests.</p>',fields:[
    {key:'shop.shipping',label:'Standard shipping',type:'money',min:0,required:true},
    {key:'shop.freeOver',label:'Free shipping from',type:'money',min:0,required:true},
    ...Object.entries({methods:'Payment methods',couriers:'Couriers',categories:'Product categories',colours:'Colours'}).map(([key,label])=>({key:'shop.'+key,label})),
    {html:'<h3 class="wide">Order status labels</h3>'},
    ...Object.entries({pending:'Pending',confirmed:'Confirmed',processing:'Preparing',shipped:'Dispatched',delivered:'Delivered',cancelled:'Cancelled',returned:'Returned'}).map(([key,label])=>({key:'shop.label_'+key,label,placeholder:label}))
  ]});
}
