// Production batches: plan (draft), record actuals, complete (posts stock), void.
import { UNITS } from '/shared/calc.js';
import { GET, POST, PUT, esc, inr, n, pct, date, today, store, invalidate, toast, showError, confirmDialog, dataTable, simpleTable, pageHead, demoTag, debounce, ApiError, showFieldErrors, actualTag, estTag, qs } from '../core.js';

const ALLOC = { accepted_units: 'By accepted units', started_units: 'By units started', weight: 'By weight (g of filament)', equal: 'Equally per product line' };
const SHARED_LABEL = { electricity: 'Electricity', depreciation: 'Depreciation', maintenance: 'Maintenance', labour: 'Labour', postProcessing: 'Post-processing', other: 'Other costs', materials: 'Shared materials' };
const statusTag = (s) => `<span class="tag ${s === 'completed' ? 'actual' : s === 'voided' ? 'bad' : 'warn'}">${esc(s)}</span>`;

export async function render(el, parts, query) {
  if (parts[0] === 'new') return editor(el, null, query);
  if (parts[0]) {
    const b = await GET(`/api/batches/${parts[0]}`);
    return b.status === 'draft' ? editor(el, b, query) : detail(el, b);
  }
  const queue=await GET('/api/production-queue');
  const rows = await GET(`/api/batches${qs({ from: query.from, to: query.to, status: query.status })}`);
  el.innerHTML = `${pageHead('Production', { sub: 'Record what was actually printed. Completing a batch deducts materials and adds finished goods in one step.', actions: '<a class="btn btn-primary" href="#/production/new">+ New batch</a>' })}
    <div class="card"><h3>To make · ${queue.reduce((sum,x)=>sum+x.needed,0)} units</h3>
    ${queue.map(q=>`<div class="stock-row"><strong>${q.needed} × ${esc(q.name)} ${esc([q.colour,q.variant].filter(Boolean).join(' · '))}</strong><a href="#/orders/${q.oid}">${esc(q.order_no)} ${q.lead_days?' · '+q.lead_days+' days':''}</a><a class="btn" href="#/production/new?product=${q.product_id}&qty=${q.needed}">Record batch</a></div>`).join('')||'All confirmed orders have stock.'}</div>
    <div class="filters"><label class="field">From<input type="date" data-f="from" value="${esc(query.from || '')}"></label><label class="field">To<input type="date" data-f="to" value="${esc(query.to || '')}"></label>
    <label class="field">Status<select data-f="status"><option value="">All</option>${['draft', 'completed', 'voided'].map((s) => `<option ${query.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div><div data-t></div>`;
  el.querySelectorAll('[data-f]').forEach((x) => x.addEventListener('change', () => { const v = (k) => el.querySelector(`[data-f=${k}]`).value; location.hash = `#/production${qs({ from: v('from'), to: v('to'), status: v('status') })}`; }));
  dataTable(el.querySelector('[data-t]'), {
    rows, onRowClick: (b) => { location.hash = `#/production/${b.id}`; }, empty: 'No production batches yet.',
    columns: [
      { key: 'batch_code', label: 'Batch', render: (b) => `<b class="mono">${esc(b.batch_code)}</b>${demoTag(b)}` }, { key: 'date', label: 'Date', type: 'date' },
      { key: 'status', label: 'Status', render: (b) => statusTag(b.status) }, { key: 'products', label: 'Products' }, { key: 'printer_name', label: 'Printer' },
      { key: 'actual_hours', label: 'Print h', type: 'num' }, { key: 'units_started', label: 'Started', type: 'num', dp: 0 }, { key: 'units_failed', label: 'Failed', type: 'num', dp: 0 },
      { key: 'units_accepted', label: 'Accepted', type: 'num', dp: 0 }, { key: 'total_cost', label: 'Actual cost', type: 'money' },
    ],
  });
}

async function editor(view, existing, query) {
  // own container so listeners die with the page (the view element persists)
  const el = document.createElement('div');
  view.replaceChildren(el);
  const [products, materials, printers, settings, tariffs] = await Promise.all([store.products(), store.materials(), store.printers(), store.settings(), store.tariffs()]);
  const defTariff = tariffs.find((t) => t.id === settings.defaults.tariffId);
  const b = existing ? {
    ...existing,
    items: existing.items.map((i) => ({ product_id: i.product_id, units_started: i.units_started, units_failed: i.units_failed, units_reworked: i.units_reworked, units_accepted: i.units_accepted, rework_cost: i.rework_cost, alloc_weight: i.alloc_weight })),
    materials: existing.materials.map((m) => ({ material_id: m.material_id, qty: m.qty, unit: m.unit, waste_qty: m.waste_qty, item_line: m.item_line, estimated_qty: m.estimated_qty, notes: m.notes })),
  } : {
    batch_code: `B-${today().replace(/-/g, '')}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`, date: today(), printer_id: settings.defaults.printerId || printers[0]?.id || null,
    planned_hours: 0, actual_hours: 0, rate_per_kwh: defTariff?.rate_per_kwh ?? settings.defaults.electricityRatePerKwh, extra_kwh: 0,
    labour_hours: 0, labour_rate: settings.defaults.labourRatePerHour, post_hours: 0, post_rate: settings.defaults.labourRatePerHour, other_costs: 0,
    allocation_method: 'accepted_units', qc_notes: '',
    items: [{ product_id: query.product ? Number(query.product) : '', units_started: Math.max(1,parseInt(query.qty)||1), units_failed: 0, units_reworked: 0, units_accepted: Math.max(1,parseInt(query.qty)||1), rework_cost: 0, alloc_weight: 0 }],
    materials: [],
  };
  const num = (k, v, extra = '') => `<input type="number" step="any" data-k="${k}" value="${v ?? ''}" ${extra}>`;
  function draw() {
    el.innerHTML = `${pageHead(existing ? `Batch ${esc(b.batch_code)}` : 'New production batch', { crumbs: '<a href="#/production">Production</a>', sub: 'Draft — stock is not touched until you complete the batch.' })}
    <div class="split"><div class="stack">
      <div class="card"><h3>Batch</h3><div class="form-grid" style="margin-top:10px">
        <label class="field">Batch ID *<input data-k="batch_code" value="${esc(b.batch_code)}" name="batch_code"><span class="err" data-err="batch_code"></span></label>
        <label class="field">Production date *<input type="date" data-k="date" value="${esc(b.date)}" name="date"></label>
        <label class="field">Printer<select data-k="printer_id"><option value="">—</option>${printers.filter((p) => !p.archived).map((p) => `<option value="${p.id}" ${p.id === Number(b.printer_id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
        <label class="field">Planned printing time<div class="unit-input">${num('planned_hours', b.planned_hours)}<span>h</span></div></label>
        <label class="field">Actual printing time<div class="unit-input">${num('actual_hours', b.actual_hours)}<span>h</span></div><span class="help">Productive hours — drives electricity, depreciation and maintenance.</span></label>
        <label class="field">Electricity rate<div class="unit-input">${num('rate_per_kwh', b.rate_per_kwh)}<span>₹/kWh</span></div></label>
        <label class="field">Other equipment energy<div class="unit-input">${num('extra_kwh', b.extra_kwh)}<span>kWh</span></div></label>
        <label class="field">Labour time<div class="unit-input">${num('labour_hours', b.labour_hours)}<span>h</span></div></label>
        <label class="field">Labour rate<div class="unit-input">${num('labour_rate', b.labour_rate)}<span>₹/h</span></div></label>
        <label class="field">Post-processing time<div class="unit-input">${num('post_hours', b.post_hours)}<span>h</span></div></label>
        <label class="field">Post-processing rate<div class="unit-input">${num('post_rate', b.post_rate)}<span>₹/h</span></div></label>
        <label class="field">Other batch costs<div class="unit-input">${num('other_costs', b.other_costs)}<span>₹</span></div></label>
        <label class="field">Allocate shared costs<select data-k="allocation_method">${Object.entries(ALLOC).map(([k, v]) => `<option value="${k}" ${b.allocation_method === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label class="field wide">Quality-control notes<textarea data-k="qc_notes">${esc(b.qc_notes || '')}</textarea></label>
      </div></div>
      <div class="card"><div class="card-head"><h3>Products in this batch</h3><span class="hint">Started = completed + failed. Accepted ≤ completed.</span></div>
        <div class="table-wrap"><table class="edit compact"><thead><tr><th>#</th><th>Product</th><th class="num">Started</th><th class="num">Failed</th><th class="num">Reworked</th><th class="num">Accepted</th><th class="num">Rework ₹</th><th class="num">Weight g</th><th></th></tr></thead><tbody>
        ${b.items.map((it, i) => `<tr><td>${i + 1}</td><td style="min-width:180px"><select data-i="${i}" data-ik="product_id" name="items.${i}.product_id"><option value="">Choose…</option>${products.filter((p) => !p.archived).map((p) => `<option value="${p.id}" ${p.id === Number(it.product_id) ? 'selected' : ''}>${esc(p.name)} (${esc(p.revision || '')})</option>`).join('')}</select></td>
          ${['units_started', 'units_failed', 'units_reworked', 'units_accepted'].map((k) => `<td style="min-width:70px"><input type="number" step="1" min="0" data-i="${i}" data-ik="${k}" value="${it[k] ?? 0}" name="items.${i}.${k}"></td>`).join('')}
          <td style="min-width:80px"><input type="number" step="0.01" min="0" data-i="${i}" data-ik="rework_cost" value="${it.rework_cost ?? 0}"></td>
          <td style="min-width:80px"><input type="number" step="any" min="0" data-i="${i}" data-ik="alloc_weight" value="${it.alloc_weight ?? 0}" ${b.allocation_method === 'weight' ? '' : 'disabled'}></td>
          <td><button class="icon-btn" data-del-item="${i}">✕</button></td></tr>`).join('')}
        </tbody></table></div><button class="btn-sm" data-add-item style="margin-top:8px">+ Add product</button></div>
      <div class="card"><div class="card-head"><h3>Materials actually consumed</h3><button class="btn-sm" data-estimate>Fill estimates from cost sheets</button></div>
        <p class="muted small">Enter what was really used (weigh spools / count parts). Estimates from cost sheets are shown for comparison and are never posted to stock on their own. Include failed prints in the filament used — losses are absorbed by dividing by accepted units.</p>
        <div class="table-wrap"><table class="edit compact"><thead><tr><th>Material</th><th class="num">Estimated</th><th class="num">Actual qty</th><th>Unit</th><th class="num">of which waste</th><th>Charge to</th><th class="num">On hand</th><th></th></tr></thead><tbody>
        ${b.materials.map((m, i) => { const mt = materials.find((x) => x.id === Number(m.material_id)); return `<tr>
          <td style="min-width:180px"><select data-m="${i}" data-mk="material_id" name="materials.${i}.material_id"><option value="">Choose…</option>${materials.map((x) => `<option value="${x.id}" ${x.id === Number(m.material_id) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></td>
          <td class="num muted">${m.estimated_qty !== null && m.estimated_qty !== undefined ? `${n(m.estimated_qty)} ${esc(mt?.unit || '')}` : '—'}</td>
          <td style="min-width:80px"><input type="number" step="any" min="0" data-m="${i}" data-mk="qty" value="${m.qty ?? ''}" name="materials.${i}.qty"></td>
          <td style="min-width:70px"><select data-m="${i}" data-mk="unit">${Object.entries(UNITS).filter(([, u]) => !mt || u.dim === UNITS[mt.unit].dim).map(([k]) => `<option ${k === (m.unit || mt?.unit) ? 'selected' : ''}>${k}</option>`).join('')}</select></td>
          <td style="min-width:80px"><input type="number" step="any" min="0" data-m="${i}" data-mk="waste_qty" value="${m.waste_qty ?? 0}" name="materials.${i}.waste_qty"></td>
          <td style="min-width:120px"><select data-m="${i}" data-mk="item_line"><option value="">Shared (allocated)</option>${b.items.map((_, k) => `<option value="${k + 1}" ${Number(m.item_line) === k + 1 ? 'selected' : ''}>Line ${k + 1} only</option>`).join('')}</select></td>
          <td class="num small ${mt && mt.on_hand < (m.qty || 0) ? 'neg' : 'muted'}">${mt ? `${n(mt.on_hand)} ${esc(mt.unit)}` : ''}</td>
          <td><button class="icon-btn" data-del-mat="${i}">✕</button></td></tr>`; }).join('') || '<tr><td colspan="8" class="muted">No materials yet.</td></tr>'}
        </tbody></table></div><button class="btn-sm" data-add-mat style="margin-top:8px">+ Add material</button></div>
    </div>
    <div class="sticky stack"><div class="card" data-preview><p class="muted">Calculating…</p></div>
      <div class="card"><h3>Save</h3><div class="actions" style="margin-top:10px"><button data-save>Save draft</button><button class="btn-primary" data-complete>Complete batch</button></div>
      <p class="muted small" style="margin-top:8px">Completing deducts the actual materials from stock, adds accepted units to finished goods and locks the batch. It can be voided later (stock is reversed).</p></div></div></div>`;
    preview();
  }
  const preview = debounce(async () => {
    const box = el.querySelector('[data-preview]');
    if (!box) return;
    try {
      const r = await POST('/api/batches/preview', b);
      box.innerHTML = `<div class="card-head"><h3>Batch cost</h3>${actualTag('From entered actuals')}</div>
        ${Object.entries({ Electricity: r.shared.electricity, Depreciation: r.shared.depreciation, Maintenance: r.shared.maintenance, Labour: r.shared.labour, 'Post-processing': r.shared.postProcessing, 'Other costs': r.shared.other, 'Shared materials': r.shared.materials }).map(([k, v]) => `<div class="result-row"><span class="k">${k}</span><span>${inr(v)}</span></div>`).join('')}
        <div class="result-row big"><span>Total batch cost</span><span>${inr(r.totalCost)}</span></div>
        <div class="result-row"><span class="k">Accepted units</span><span>${r.units.accepted} of ${r.units.started} (${pct(r.failureRatePct)} failed)</span></div>
        <div class="result-row"><span class="k">Cost per accepted unit</span><span><b>${inr(r.costPerAcceptedUnit)}</b></span></div>
        ${r.items.length > 1 ? `<h4 style="margin-top:10px">Per product line</h4>${r.items.map((x, i) => `<div class="result-row"><span class="k">Line ${i + 1}: ${esc(products.find((p) => p.id === Number(b.items[i]?.product_id))?.name || '')}</span><span>${inr(x.costPerAcceptedUnit)} / unit</span></div>`).join('')}` : ''}
        ${b.items.map((it, i) => { const p = products.find((x) => x.id === Number(it.product_id)); const a = r.items[i]?.costPerAcceptedUnit; return p && p.saved_cost && a ? `<div class="result-row small"><span class="k">${esc(p.name)} estimate ${estTag()}</span><span>${inr(p.saved_cost)} <span class="${a > p.saved_cost ? 'neg' : 'pos'}">(${a > p.saved_cost ? '+' : ''}${pct((a / p.saved_cost - 1) * 100)})</span></span></div>` : ''; }).join('')}
        ${r.issues.length ? `<ul class="issues" style="margin-top:8px">${r.issues.map((i) => `<li class="${i.level}">${esc(i.message)}</li>`).join('')}</ul>` : ''}`;
    } catch (e) { box.innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; }
  }, 300);
  const toNum = (v) => (v === '' ? null : Number(v));
  el.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.k) b[t.dataset.k] = t.type === 'number' ? toNum(t.value) : t.value;
    if (t.dataset.ik) b.items[t.dataset.i][t.dataset.ik] = toNum(t.value);
    if (t.dataset.mk) b.materials[t.dataset.m][t.dataset.mk] = t.dataset.mk === 'unit' ? t.value : t.dataset.mk === 'item_line' ? (t.value === '' ? null : Number(t.value)) : toNum(t.value);
    if (t.tagName === 'SELECT' && (t.dataset.mk === 'material_id' || t.dataset.k === 'allocation_method' || t.dataset.ik === 'product_id')) {
      if (t.dataset.mk === 'material_id') b.materials[t.dataset.m].unit = materials.find((x) => x.id === Number(t.value))?.unit;
      if (t.dataset.k === 'printer_id') b.printer_id = toNum(t.value);
      draw(); return;
    }
    if (t.dataset.k === 'printer_id') b.printer_id = toNum(t.value);
    preview();
  });
  el.addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.matches('[data-add-item]')) { b.items.push({ product_id: '', units_started: 1, units_failed: 0, units_reworked: 0, units_accepted: 1, rework_cost: 0, alloc_weight: 0 }); draw(); }
    if (t.dataset.delItem !== undefined) { b.items.splice(Number(t.dataset.delItem), 1); draw(); }
    if (t.matches('[data-add-mat]')) { b.materials.push({ material_id: '', qty: 0, waste_qty: 0, item_line: null }); draw(); }
    if (t.dataset.delMat !== undefined) { b.materials.splice(Number(t.dataset.delMat), 1); draw(); }
    if (t.matches('[data-estimate]')) await estimate();
    if (t.matches('[data-save]') || t.matches('[data-complete]')) {
      const completing = t.matches('[data-complete]');
      if (completing && !(await confirmDialog({ title: 'Complete this batch?', message: 'Materials listed will be deducted from stock and accepted units added to finished goods. The batch becomes read-only.', confirmLabel: 'Complete batch' }))) return;
      t.disabled = true;
      try {
        const saved = existing ? await PUT(`/api/batches/${existing.id}`, b) : await POST('/api/batches', b);
        if (completing) { const done = await POST(`/api/batches/${saved.id}/complete`); if (done.warnings?.length) toast(done.warnings.map((w) => w.message).join(' '), 'warn'); }
        invalidate('materials', 'products');
        toast(completing ? 'Batch completed — stock updated.' : 'Draft saved.');
        location.hash = `#/production/${saved.id}`;
        if (existing) (await import('../main.js')).rerender();
      } catch (err) { if (err instanceof ApiError && err.errors.length) showFieldErrors(el, err.errors); showError(err); } finally { t.disabled = false; }
    }
  });
  async function estimate() {
    const lines = [];
    for (const [i, it] of b.items.entries()) {
      if (!it.product_id) continue;
      const p = await GET(`/api/products/${it.product_id}`);
      const s = p.current?.sheet; if (!s) continue;
      const jobs = (Number(it.units_started) || 0) / Math.max(1, Number(s.batch?.unitsPerJob) || 1);
      const good = (Number(it.units_started) || 0) - (Number(it.units_failed) || 0);
      for (const f of s.filaments || []) if (f.materialId) lines.push({ material_id: f.materialId, estimated_qty: Math.round(((Number(f.usedG) || 0) + (s.filamentWasteIncluded ? 0 : Number(f.wasteG) || 0)) * jobs * 100) / 100, waste: (s.filamentWasteIncluded ? 0 : Number(f.wasteG) || 0) * jobs, item_line: b.items.length > 1 ? i + 1 : null });
      for (const c of s.components || []) if (c.materialId) { const mt = materials.find((x) => x.id === c.materialId); let q = (Number(c.qty) || 0) * good; try { if (mt && c.unit && c.unit !== mt.unit) q = (q * UNITS[c.unit].f) / UNITS[mt.unit].f; } catch { /* keep */ } lines.push({ material_id: c.materialId, estimated_qty: Math.round(q * 1000) / 1000, waste: 0, item_line: i + 1 }); }
      if (b.allocation_method === 'weight') it.alloc_weight = Math.round((s.filaments || []).reduce((a, f) => a + (Number(f.usedG) || 0), 0) * jobs);
    }
    if (!lines.length) { toast('No catalogue-linked materials found on these products’ cost sheets.', 'warn'); return; }
    for (const l of lines) {
      const ex = b.materials.find((m) => Number(m.material_id) === l.material_id && (m.item_line ?? null) === l.item_line);
      if (ex) { ex.estimated_qty = l.estimated_qty; if (!ex.qty) ex.qty = l.estimated_qty; }
      else b.materials.push({ material_id: l.material_id, estimated_qty: l.estimated_qty, qty: l.estimated_qty, unit: materials.find((x) => x.id === l.material_id)?.unit, waste_qty: Math.round(l.waste * 100) / 100, item_line: l.item_line });
    }
    toast('Estimated quantities filled in. Replace them with what was actually used.');
    draw();
  }
  draw();
}

function detail(el, b) {
  const r = b.result || {};
  el.innerHTML = `${pageHead(`Batch <span class="mono">${esc(b.batch_code)}</span>${demoTag(b)}`, { crumbs: '<a href="#/production">Production</a>', sub: `${statusTag(b.status)} ${date(b.date)} · ${esc(b.printer_name || 'no printer')}${b.void_reason ? ` · voided: ${esc(b.void_reason)}` : ''}`, actions: b.status === 'completed' ? '<button class="btn-danger" data-void>Void batch</button>' : '' })}
  ${b.status === 'completed' ? `<div class="kpis">
    <div class="kpi"><div class="label">Total actual cost</div><div class="value">${inr(b.total_cost)}</div></div>
    <div class="kpi"><div class="label">Cost per accepted unit</div><div class="value">${inr(r.costPerAcceptedUnit)}</div></div>
    <div class="kpi"><div class="label">Accepted</div><div class="value">${r.units?.accepted ?? 0} / ${r.units?.started ?? 0}</div><div class="foot">${r.units?.failed ?? 0} failed · ${r.units?.reworked ?? 0} reworked · ${r.units?.rejected ?? 0} rejected</div></div>
    <div class="kpi"><div class="label">Print time</div><div class="value">${n(b.actual_hours)} h</div><div class="foot">planned ${n(b.planned_hours)} h</div></div>
  </div>` : ''}
  <div class="grid g2" style="margin-top:16px">
    <div class="card"><h3>Products</h3>${simpleTable([{ label: '#', render: (i) => i.line_no }, { label: 'Product', render: (i) => `<a href="#/products/${i.product_id}">${esc(i.product_name)}</a> <span class="muted small">${esc(i.revision || '')}</span>` }, { label: 'Started', type: 'num', render: (i) => i.units_started }, { label: 'Failed', type: 'num', render: (i) => i.units_failed }, { label: 'Accepted', type: 'num', render: (i) => i.units_accepted }, { label: 'Actual / unit', render: (i) => inr(i.cost_per_unit) }, { label: 'Estimate / unit', render: (i) => inr(i.estimated_unit_cost) }], b.items, { cls: 'compact' })}</div>
    <div class="card"><h3>Shared costs</h3>${r.shared ? Object.entries(r.shared).map(([k, v]) => `<div class="result-row"><span class="k">${esc(SHARED_LABEL[k] || k)}</span><span>${inr(v)}</span></div>`).join('') : '<p class="muted">Not completed.</p>'}<p class="muted small">Allocation: ${esc(ALLOC[b.allocation_method])}</p></div>
  </div>
  <div class="card"><h3>Materials consumed</h3>${simpleTable([{ label: 'Material', render: (m) => esc(m.material_name) }, { label: 'Estimated', render: (m) => (m.estimated_qty !== null ? `${n(m.estimated_qty)} ${esc(m.unit)}` : '—') }, { label: 'Actual', render: (m) => `${n(m.qty)} ${esc(m.unit)}` }, { label: 'Waste', render: (m) => `${n(m.waste_qty)} ${esc(m.unit)}` }, { label: 'Unit cost', render: (m) => (m.unit_cost !== null ? `₹${n(m.unit_cost, 4)}` : '—') }, { label: 'Cost', render: (m) => inr(m.unit_cost !== null ? m.qty * m.unit_cost : null) }, { label: 'Charged to', render: (m) => (m.item_line ? `Line ${m.item_line}` : 'Shared') }], b.materials, { cls: 'compact' })}</div>
  ${b.qc_notes ? `<div class="card"><h3>Quality control</h3><p>${esc(b.qc_notes)}</p></div>` : ''}`;
  el.querySelector('[data-void]')?.addEventListener('click', async () => {
    const reason = await confirmDialog({ title: 'Void this batch?', message: 'Material consumption and finished goods from this batch are reversed. The batch stays on record as voided. Not possible if its units were already sold.', confirmLabel: 'Void batch', danger: true, reason: true });
    if (!reason) return;
    try { await POST(`/api/batches/${b.id}/void`, { reason }); invalidate('materials', 'products'); toast('Batch voided.'); (await import('../main.js')).rerender(); } catch (e) { showError(e); }
  });
}
