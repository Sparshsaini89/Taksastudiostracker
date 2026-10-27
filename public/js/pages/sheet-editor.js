// Cost sheet editor: every input recalculates instantly with the shared engine.
// Saving always creates a new immutable version on the server.
import { computeCostSheet, computePricing, filamentCostPerGram, convertUnitCost, UNITS, CALC_METHODS, CLASSIFICATIONS, PERCENT_BASES, num } from '/shared/calc.js';
import { esc, inr, n, pct, store, POST, toast, showError, modal, setPath, getPath, channelToCalc, estTag, ApiError, showFieldErrors, invalidate , swatch } from '../core.js';

const clone = (o) => JSON.parse(JSON.stringify(o));

// Same channel/margin rules as the server's priceSheet().
export function priceAll(sheet, result, channels) {
  const cfg = sheet.pricing?.config || {};
  const chCfg = sheet.pricing?.channels || {};
  return channels.filter((c) => !c.archived).map((c) => {
    const ch = channelToCalc(c);
    const own = chCfg[c.id] || {};
    const config = { ...cfg };
    if (ch.targetMarginPct !== null && ch.targetMarginPct !== undefined && own.useChannelMargin !== false && cfg.targetType !== 'profit') config.marginPct = ch.targetMarginPct;
    if (own.marginPct !== undefined && own.marginPct !== null && own.marginPct !== '') config.marginPct = num(own.marginPct);
    const r = computePricing({
      costs: { mfgCostPerUnit: result.totals.directPerUnit || 0, overheadPerUnit: result.totals.overheadPerUnit || 0, sellingPerUnit: result.totals.sellingPerUnit || 0 },
      channel: ch, config, actualPrice: own.actualPrice ?? null, orderQty: sheet.pricing?.orderQty || 1,
    });
    return { channel: c, enabled: own.enabled !== false, own, marginPct: config.marginPct, result: r };
  });
}

const hoursLabel = (h) => { const v = num(h); const hh = Math.floor(v); const mm = Math.round((v - hh) * 60); return v ? `= ${hh} h ${mm} min` : ''; };

export async function mountSheetEditor(el, { product, sheet: initial, onSaved, title = 'Cost sheet' }) {
  const [materials, printers, tariffs, categories, channels] = await Promise.all([store.materials(), store.printers(), store.tariffs(), store.categories(), store.channels()]);
  const filaments = materials.filter((m) => m.kind === 'filament');
  const others = materials.filter((m) => m.kind !== 'filament');
  let sheet = clone(initial);
  const original = JSON.stringify(sheet);
  sheet.batch ||= { unitsPerJob: 1, expectedFailedUnits: 0, printHours: 0 };
  sheet.filaments ||= []; sheet.components ||= []; sheet.custom ||= [];
  sheet.electricity ||= { printerWatts: 0, ratePerKwh: 0, extra: [] };
  sheet.electricity.extra ||= [];
  sheet.machine ||= { includeDepreciation: true, includeMaintenance: true };
  sheet.pricing ||= { config: {}, channels: {} };
  sheet.pricing.config ||= {}; sheet.pricing.channels ||= {};
  let highlight = new Set();

  const inp = (path, { type = 'num', unit, step = 'any', cls = '', placeholder = '', list } = {}) => {
    const v = getPath(sheet, path);
    const hl = highlight.has(path) ? ' changed' : '';
    if (type === 'text') return `<input data-path="${path}" data-type="text" value="${esc(v ?? '')}" class="${cls}${hl}" placeholder="${esc(placeholder)}" ${list ? `list="${list}"` : ''}>`;
    if (type === 'bool') return `<input type="checkbox" data-path="${path}" data-type="bool" ${v !== false && v !== undefined && v !== null ? 'checked' : ''}>`;
    const i = `<input type="number" step="${step}" data-path="${path}" data-type="num" value="${v ?? ''}" class="${cls}${hl}">`;
    return unit ? `<div class="unit-input">${i}<span>${esc(unit)}</span></div>` : i;
  };
  const out = (key) => `<span data-out="${key}">—</span>`;
  const sel = (path, options, { blank = '—', action = '' } = {}) => {
    const v = getPath(sheet, path);
    return `<select data-path="${path}" data-type="sel" ${action ? `data-action="${action}"` : ''}>${blank !== null ? `<option value="">${esc(blank)}</option>` : ''}${options.map(([ov, ol]) => `<option value="${esc(ov)}" ${String(ov) === String(v ?? '') ? 'selected' : ''}>${esc(ol)}</option>`).join('')}</select>`;
  };
  const unitOpts = (base) => Object.entries(UNITS).filter(([k, u]) => !base || u.dim === UNITS[base]?.dim).map(([k]) => [k, k]);

  function render() {
    const b = sheet.batch, e = sheet.electricity, m = sheet.machine, pc = sheet.pricing.config;
    el.innerHTML = `
    <div class="split">
      <div class="card">
        <div class="card-head"><h2>${esc(title)}</h2><span class="hint">All figures in ₹. Inputs recalculate instantly; saving creates a new version.</span></div>

        <section class="sheet-section">
          <div class="card-head"><h3>Print job &amp; yield</h3><span class="hint">One print job = one plate. Job costs are divided by saleable units.</span></div>
          <div class="form-grid">
            <label class="field">Units per print job ${inp('batch.unitsPerJob', { step: 1, unit: 'units' })}</label>
            <label class="field">Expected failed units per job ${inp('batch.expectedFailedUnits', { step: 1, unit: 'units' })}<span class="help">Failed-print loss is absorbed by dividing by saleable units.</span></label>
            <label class="field">Printing time per job ${inp('batch.printHours', { step: '0.05', unit: 'hours' })}<span class="help" data-hours>${hoursLabel(b.printHours)}</span></label>
            <label class="field">Saleable units per job <div class="unit-input"><input readonly data-out-input="saleable"><span>units</span></div></label>
            <label class="field wide">Print settings / notes ${inp('printSettings', { type: 'text', placeholder: 'Nozzle, layer height, infill, supports…' })}</label>
          </div>
        </section>

        <section class="sheet-section">
          <div class="card-head"><h3>A. Filament</h3><span class="sec-total">${out('fil.total')} / job · ${out('fil.unit')} / unit</span></div>
          <div class="table-wrap"><table class="edit compact">
            <thead><tr><th>From catalogue</th><th>Label</th><th class="num">Spool g</th><th class="num">Spool ₹</th><th class="num">₹/g</th><th class="num">Used g / job</th><th class="num">Waste g / job</th><th class="num">Cost / job</th><th></th></tr></thead>
            <tbody>${sheet.filaments.map((f, i) => `<tr>
              <td style="min-width:170px"><div class="with-swatch">${(() => { const mt = filaments.find((x) => x.id === Number(f.materialId)); return mt ? swatch(mt.colour_hex, { family: mt.colour_family, title: mt.name }) : ''; })()}${sel(`filaments.${i}.materialId`, filaments.map((x) => [x.id, x.name]), { blank: 'Manual entry', action: 'pick-filament' })}</div></td>
              <td style="min-width:120px">${inp(`filaments.${i}.label`, { type: 'text', placeholder: 'e.g. PLA white' })}</td>
              <td style="min-width:80px">${inp(`filaments.${i}.spoolWeightG`)}</td>
              <td style="min-width:90px">${inp(`filaments.${i}.spoolPrice`, { step: '0.01' })}</td>
              <td class="num">${out(`fil.${i}.cpg`)}</td>
              <td style="min-width:80px">${inp(`filaments.${i}.usedG`)}</td>
              <td style="min-width:80px">${inp(`filaments.${i}.wasteG`)}</td>
              <td class="num">${out(`fil.${i}.cost`)}</td>
              <td><button class="icon-btn" data-action="del" data-list="filaments" data-i="${i}" title="Remove">✕</button></td></tr>`).join('') || '<tr><td colspan="9" class="muted">No filament yet.</td></tr>'}</tbody>
          </table></div>
          <div class="actions" style="margin-top:8px"><button class="btn-sm" data-action="add-filament">+ Add filament</button>
            <label class="check">${inp('filamentWasteIncluded', { type: 'bool' })} “Used g” already includes purge/supports/waste — don't add waste again</label></div>
        </section>

        <section class="sheet-section">
          <div class="card-head"><h3>B. Electricity</h3><span class="sec-total">${out('el.kwh')} kWh · ${out('el.total')} / job</span></div>
          <div class="form-grid">
            <label class="field">Tariff ${sel('electricity.tariffId', tariffs.map((t) => [t.id, `${t.name} (₹${t.rate_per_kwh}/kWh${t.verified ? '' : ', estimate'})`]), { blank: 'Manual rate', action: 'pick-tariff' })}</label>
            <label class="field">Rate per kWh ${inp('electricity.ratePerKwh', { step: '0.01', unit: '₹/kWh' })}</label>
            <label class="field">Printer power ${inp('electricity.printerWatts', { unit: 'W' })}<span class="help">Average draw while printing.</span></label>
          </div>
          <table class="edit compact" style="margin-top:8px"><thead><tr><th>Other equipment (dryer, wash/cure, lights)</th><th class="num">Watts</th><th class="num">Hours / job</th><th class="num">kWh</th><th></th></tr></thead><tbody>
            ${e.extra.map((x, i) => `<tr><td>${inp(`electricity.extra.${i}.label`, { type: 'text' })}</td><td>${inp(`electricity.extra.${i}.watts`)}</td><td>${inp(`electricity.extra.${i}.hours`)}</td><td class="num">${out(`el.x.${i}`)}</td><td><button class="icon-btn" data-action="del" data-list="electricity.extra" data-i="${i}">✕</button></td></tr>`).join('')}
          </tbody></table>
          <button class="btn-sm" data-action="add-extra" style="margin-top:6px">+ Add equipment</button>
        </section>

        <section class="sheet-section">
          <div class="card-head"><h3>Machine depreciation &amp; maintenance</h3><span class="sec-total">${out('mc.dep')} + ${out('mc.mnt')} / job</span></div>
          <div class="form-grid">
            <label class="field">Printer ${sel('machine.printerId', printers.filter((p) => !p.archived).map((p) => [p.id, p.name]), { blank: 'Manual values', action: 'pick-printer' })}</label>
            <label class="field">Purchase price ${inp('machine.purchasePrice', { step: '0.01', unit: '₹' })}</label>
            <label class="field">Residual value ${inp('machine.residualValue', { step: '0.01', unit: '₹' })}</label>
            <label class="field">Useful printing hours ${inp('machine.usefulHours', { unit: 'h' })}<span class="help">Productive printing hours, not calendar hours.</span></label>
            <label class="field">Maintenance allowance ${inp('machine.maintenancePerHour', { step: '0.01', unit: '₹/h' })}</label>
            <label class="field">Depreciation per hour <div class="unit-input"><input readonly data-out-input="dep-h"><span>₹/h</span></div></label>
            <label class="check">${inp('machine.includeDepreciation', { type: 'bool' })} Include depreciation</label>
            <label class="check">${inp('machine.includeMaintenance', { type: 'bool' })} Include maintenance</label>
          </div>
        </section>

        <section class="sheet-section">
          <div class="card-head"><h3>C. Materials &amp; components</h3><span class="sec-total">${out('cmp.total')} / unit</span></div>
          <div class="table-wrap"><table class="edit compact">
            <thead><tr><th>From catalogue</th><th>Item</th><th class="num">Qty / finished unit</th><th>Unit</th><th class="num">Cost per unit</th><th class="num">Total</th><th></th></tr></thead>
            <tbody>${sheet.components.map((c, i) => {
              const mat = others.find((x) => x.id === Number(c.materialId));
              return `<tr>
              <td style="min-width:160px">${sel(`components.${i}.materialId`, others.map((x) => [x.id, `${x.name} (${x.kind})`]), { blank: 'Manual entry', action: 'pick-component' })}</td>
              <td style="min-width:150px">${inp(`components.${i}.name`, { type: 'text' })}</td>
              <td style="min-width:80px">${inp(`components.${i}.qty`)}</td>
              <td style="min-width:70px">${sel(`components.${i}.unit`, unitOpts(mat?.unit), { blank: null, action: mat ? 'pick-unit' : '' })}</td>
              <td style="min-width:90px">${inp(`components.${i}.unitCost`, { step: '0.0001' })}</td>
              <td class="num">${out(`cmp.${i}`)}</td>
              <td><button class="icon-btn" data-action="del" data-list="components" data-i="${i}">✕</button></td></tr>`;
            }).join('') || '<tr><td colspan="7" class="muted">No components. Add lamp holders, wires, magnets, screws, packaging…</td></tr>'}</tbody>
          </table></div>
          <button class="btn-sm" data-action="add-component" style="margin-top:8px">+ Add item</button>
        </section>

        <section class="sheet-section">
          <div class="card-head"><h3>D. Other cost categories</h3><span class="hint">Labour, overhead, outsourced work… Disable a line to exclude it without losing it.</span></div>
          <div class="table-wrap"><table class="edit compact">
            <thead><tr><th>On</th><th>Name</th><th>Type</th><th>Method</th><th>Basis</th><th>Values</th><th class="num">Per unit</th><th></th></tr></thead>
            <tbody>${sheet.custom.map((l, i) => `<tr class="${l.enabled === false ? 'muted-row' : ''}">
              <td>${inp(`custom.${i}.enabled`, { type: 'bool' })}</td>
              <td style="min-width:150px">${inp(`custom.${i}.name`, { type: 'text' })}</td>
              <td style="min-width:120px">${sel(`custom.${i}.classification`, Object.entries(CLASSIFICATIONS), { blank: null, action: 'rerender' })}</td>
              <td style="min-width:130px">${sel(`custom.${i}.method`, Object.entries(CALC_METHODS), { blank: null, action: 'rerender' })}</td>
              <td style="min-width:100px">${l.method === 'percent' ? '<span class="muted small">per unit</span>' : sel(`custom.${i}.basis`, [['per_unit', 'per unit'], ['per_batch', 'per job']], { blank: null })}</td>
              <td style="min-width:200px"><div style="display:flex;gap:4px">${customInputs(l, i)}</div></td>
              <td class="num">${out(`cus.${i}`)}</td>
              <td style="white-space:nowrap"><button class="icon-btn" data-action="up" data-i="${i}" title="Move up">↑</button><button class="icon-btn" data-action="down" data-i="${i}" title="Move down">↓</button><button class="icon-btn" data-action="del" data-list="custom" data-i="${i}" title="Remove">✕</button></td></tr>`).join('') || '<tr><td colspan="8" class="muted">No extra cost lines.</td></tr>'}</tbody>
          </table></div>
          <div class="actions" style="margin-top:8px">
            <select data-add-cat style="max-width:260px"><option value="">+ Add from cost categories…</option>${categories.filter((c) => c.enabled).map((c) => `<option value="${c.id}">${esc(c.name)} (${esc(CLASSIFICATIONS[c.classification])})</option>`).join('')}</select>
            <button class="btn-sm" data-action="add-custom">+ Blank line</button>
            <a class="small" href="#/costing">Manage categories</a>
          </div>
        </section>

        <section class="sheet-section">
          <div class="card-head"><h3>Selling price</h3><span class="hint">Channel fees come from Pricing → Channels. ${estTag('Estimate')} marks fee schedules you have not verified.</span></div>
          <div class="form-grid">
            <label class="field">Recommended price method ${sel('pricing.config.method', [['channel', 'Channel pricing (solve for fees + target)'], ['margin', 'Target gross margin on cost'], ['markup', 'Markup on cost']], { blank: null })}</label>
            <label class="field">Markup ${inp('pricing.config.markupPct', { unit: '%' })}</label>
            <label class="field">Target margin ${inp('pricing.config.marginPct', { unit: '%' })}<span class="help">Channel margins override this when set.</span></label>
            <label class="field">Channel target type ${sel('pricing.config.targetType', [['margin', 'Margin % of net revenue'], ['profit', 'Fixed profit per unit']], { blank: null })}</label>
            <label class="field">Target profit per unit ${inp('pricing.config.targetProfitPerUnit', { step: '0.01', unit: '₹' })}</label>
            <label class="field">Round recommended up to ${inp('pricing.config.roundTo', { unit: '₹' })}</label>
            <label class="field">Order quantity for projection ${inp('pricing.orderQty', { step: 1, unit: 'units' })}</label>
            <label class="check">${inp('pricing.config.includeOverhead', { type: 'bool' })} Target price covers allocated overhead</label>
          </div>
          <div class="table-wrap" style="margin-top:10px"><table class="edit compact">
            <thead><tr><th>Use</th><th>Channel</th><th class="num">Actual price</th><th class="num">Margin override</th><th class="num">Min viable</th><th class="num">Break-even</th><th class="num">Target</th><th class="num">Recommended</th><th class="num">Net profit</th><th class="num">Margin</th><th class="num">Order profit</th></tr></thead>
            <tbody>${channels.filter((c) => !c.archived).map((c) => {
              sheet.pricing.channels[c.id] ||= { enabled: false, actualPrice: null };
              return `<tr>
                <td>${inp(`pricing.channels.${c.id}.enabled`, { type: 'bool' })}</td>
                <td>${esc(c.name)} ${c.verified ? '' : estTag('Est. fees')}</td>
                <td style="min-width:100px">${inp(`pricing.channels.${c.id}.actualPrice`, { step: '0.01' })}</td>
                <td style="min-width:80px">${inp(`pricing.channels.${c.id}.marginPct`)}</td>
                <td class="num">${out(`pr.${c.id}.min`)}</td><td class="num">${out(`pr.${c.id}.be`)}</td><td class="num">${out(`pr.${c.id}.target`)}</td>
                <td class="num"><b>${out(`pr.${c.id}.rec`)}</b></td><td class="num">${out(`pr.${c.id}.net`)}</td><td class="num">${out(`pr.${c.id}.margin`)}</td><td class="num">${out(`pr.${c.id}.order`)}</td></tr>`;
            }).join('') || '<tr><td colspan="11" class="muted">No sales channels — add them in Pricing.</td></tr>'}</tbody>
          </table></div>
        </section>
      </div>

      <div class="sticky stack">
        <div class="card" data-summary></div>
        <div class="card">
          <h3>Save</h3>
          <p class="muted small" data-dirty>No unsaved changes.</p>
          <label class="field">Reason for change (stored in history)<textarea data-note placeholder="e.g. PLA price increase, new lamp holder supplier"></textarea></label>
          <div class="actions" style="margin-top:10px">
            <button class="btn-primary" data-action="save">Save as new version</button>
            <button data-action="refresh" title="Copy today's catalogue, tariff and printer values into this sheet">Refresh prices</button>
            <button class="btn-ghost" data-action="reset">Discard</button>
          </div>
        </div>
      </div>
    </div>`;
    recompute();
  }

  function customInputs(l, i) {
    const p = `custom.${i}`;
    switch (l.method) {
      case 'fixed': return inp(`${p}.amount`, { step: '0.01', unit: '₹' });
      case 'qty_unit': return `${inp(`${p}.qty`, { unit: 'qty' })}${inp(`${p}.unitCost`, { step: '0.01', unit: '₹' })}`;
      case 'hourly': return `${inp(`${p}.hours`, { step: '0.01', unit: 'h' })}${inp(`${p}.rate`, { step: '0.01', unit: '₹/h' })}`;
      case 'percent': return `${inp(`${p}.pct`, { unit: '%' })}${sel(`${p}.pctBase`, Object.entries(PERCENT_BASES), { blank: null })}`;
      default: return '';
    }
  }

  function recompute() {
    const r = computeCostSheet(sheet);
    const prices = priceAll(sheet, r, channels);
    const o = {
      'fil.total': inr(r.filament.costPerJob), 'fil.unit': inr(r.filament.costPerUnit),
      'el.kwh': n(r.electricity.kwh, 3), 'el.total': inr(r.electricity.costPerJob),
      'mc.dep': inr(r.machine.depreciationPerJob), 'mc.mnt': inr(r.machine.maintenancePerJob),
      'cmp.total': inr(r.components.costPerUnit),
    };
    r.filament.lines.forEach((l, i) => { o[`fil.${i}.cpg`] = l.costPerGram === null ? '—' : `₹${n(l.costPerGram, 4)}`; o[`fil.${i}.cost`] = inr(l.cost); });
    r.electricity.lines.slice(1).forEach((l, i) => { o[`el.x.${i}`] = n(l.kwh, 3); });
    r.components.lines.forEach((l, i) => { o[`cmp.${i}`] = inr(l.total); });
    r.custom.forEach((l, i) => { o[`cus.${i}`] = l.included ? inr(l.costPerUnit) : `<s>${inr(l.costPerUnit)}</s>`; });
    for (const p of prices) {
      const a = p.result.atActual;
      Object.assign(o, {
        [`pr.${p.channel.id}.min`]: inr(p.result.minViablePrice), [`pr.${p.channel.id}.be`]: inr(p.result.breakEvenPrice),
        [`pr.${p.channel.id}.target`]: inr(p.result.targetPrice), [`pr.${p.channel.id}.rec`]: inr(p.result.recommendedPrice),
        [`pr.${p.channel.id}.net`]: a ? `<span class="${a.netProfit < 0 ? 'neg' : ''}">${inr(a.netProfit)}</span>` : '—',
        [`pr.${p.channel.id}.margin`]: a ? `${pct(a.netMarginPct)}${p.result.belowTarget ? ' <span class="tag warn">below target</span>' : ''}` : '—',
        [`pr.${p.channel.id}.order`]: a ? inr(a.orderProfit) : '—',
      });
    }
    el.querySelectorAll('[data-out]').forEach((x) => { const v = o[x.dataset.out]; x.innerHTML = v ?? '—'; });
    const sale = el.querySelector('[data-out-input="saleable"]'); if (sale) sale.value = r.batch.saleableUnits;
    const dep = el.querySelector('[data-out-input="dep-h"]'); if (dep) dep.value = n(r.machine.depreciationPerHour, 4);
    const hrs = el.querySelector('[data-hours]'); if (hrs) hrs.textContent = hoursLabel(sheet.batch.printHours);
    // summary
    const max = Math.max(1, ...r.breakdown.map((x) => x.perUnit || 0));
    const dirty = JSON.stringify(sheet) !== original;
    el.querySelector('[data-summary]').innerHTML = `
      <div class="card-head"><h3>Cost per saleable unit</h3>${estTag('Estimate')}</div>
      ${r.breakdown.filter((x) => (x.perUnit || 0) > 0).map((x) => `<div style="margin-bottom:6px"><div class="result-row"><span class="k">${esc(x.label)} ${x.classification !== 'direct' ? `<span class="tag">${x.classification}</span>` : ''}</span><span>${inr(x.perUnit)}</span></div><div class="bar ${x.classification}"><span style="width:${((x.perUnit || 0) / max) * 100}%"></span></div></div>`).join('') || '<p class="muted">Enter costs to see the breakdown.</p>'}
      <div class="result-row big"><span>Manufacturing cost</span><span>${inr(r.totals.directPerUnit)}</span></div>
      <div class="result-row"><span class="k">Allocated overhead</span><span>${inr(r.totals.overheadPerUnit)}</span></div>
      <div class="result-row"><span class="k">Selling costs on sheet</span><span>${inr(r.totals.sellingPerUnit)}</span></div>
      <div class="result-row"><span class="k"><b>Full cost (mfg + overhead)</b></span><span><b>${inr(r.totals.fullCostPerUnit)}</b></span></div>
      <div class="result-row"><span class="k">Job cost (${r.batch.saleableUnits} saleable of ${r.batch.unitsPerJob})</span><span>${inr(r.totals.jobCost)}</span></div>
      <div class="result-row"><span class="k">Filament per unit</span><span>${n(r.filament.gramsPerUnit, 1)} g</span></div>
      ${r.issues.length ? `<ul class="issues" style="margin-top:10px">${r.issues.map((i) => `<li class="${i.level}">${esc(i.message)}</li>`).join('')}</ul>` : '<div class="notice good" style="margin-top:10px">No problems found.</div>'}`;
    el.querySelector('[data-dirty]').innerHTML = dirty ? '<span class="tag warn">Unsaved changes</span> Saving keeps every earlier version.' : 'No unsaved changes.';
    el.querySelector('[data-action="save"]').disabled = !r.valid;
    window.taksaDirty = dirty;
    // field-level error highlighting
    el.querySelectorAll('[data-path].invalid').forEach((x) => x.classList.remove('invalid'));
    for (const i of r.issues.filter((x) => x.level === 'error')) el.querySelector(`[data-path="${CSS.escape(i.field)}"]`)?.classList.add('invalid');
  }

  function setFromInput(t) {
    const path = t.dataset.path;
    let v;
    if (t.dataset.type === 'num') v = t.value === '' ? null : Number(t.value);
    else if (t.dataset.type === 'bool') v = t.checked;
    else if (t.dataset.type === 'sel') v = t.value === '' ? null : (/^\d+$/.test(t.value) && /(Id|tariffId|materialId|printerId)$/.test(path) ? Number(t.value) : t.value);
    else v = t.value;
    setPath(sheet, path, v);
    return { path, v };
  }

  el.addEventListener('input', (ev) => {
    const t = ev.target;
    if (!t.dataset.path || t.dataset.type === 'sel') return;
    setFromInput(t);
    recompute();
  });
  el.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.matches('[data-add-cat]')) {
      const c = categories.find((x) => x.id === Number(t.value));
      if (c) {
        sheet.custom.push({ categoryId: c.id, name: c.name, method: c.method, classification: c.classification, basis: c.basis, pctBase: c.pct_base || 'direct_subtotal', isLossAllowance: !!c.is_loss_allowance, enabled: true, amount: c.default_amount ?? 0, qty: c.default_qty ?? 0, unitCost: c.default_unit_cost ?? 0, hours: c.default_hours ?? 0, rate: c.default_rate ?? 0, pct: c.default_pct ?? 0 });
        render();
      }
      return;
    }
    if (!t.dataset.path) return;
    if (t.dataset.type === 'bool') { setFromInput(t); if (/^custom\.\d+\.enabled$/.test(t.dataset.path)) render(); else recompute(); return; }
    if (t.dataset.type !== 'sel') return;
    const { path, v } = setFromInput(t);
    const idx = Number(path.split('.')[1]);
    switch (t.dataset.action) {
      case 'pick-filament': {
        const mt = filaments.find((x) => x.id === v);
        if (mt) Object.assign(sheet.filaments[idx], { label: mt.name, materialType: mt.material_type, brand: mt.brand, colour: mt.colour, spoolWeightG: mt.spool_weight_g, spoolPrice: mt.spool_price });
        render(); break;
      }
      case 'pick-component': {
        const mt = others.find((x) => x.id === v);
        if (mt) Object.assign(sheet.components[idx], { name: mt.name, unit: mt.unit, unitCost: mt.current_cost });
        render(); break;
      }
      case 'pick-unit': {
        const c = sheet.components[idx];
        const mt = others.find((x) => x.id === Number(c.materialId));
        if (mt) { try { c.unitCost = Math.round(convertUnitCost(mt.current_cost, mt.unit, c.unit) * 10000) / 10000; } catch (e) { toast(e.message, 'error'); } }
        render(); break;
      }
      case 'pick-tariff': {
        const tf = tariffs.find((x) => x.id === v);
        if (tf) sheet.electricity.ratePerKwh = tf.rate_per_kwh;
        render(); break;
      }
      case 'pick-printer': {
        const p = printers.find((x) => x.id === v);
        if (p) { Object.assign(sheet.machine, { printerName: p.name, purchasePrice: p.purchase_price, residualValue: p.residual_value, usefulHours: p.useful_hours, maintenancePerHour: p.maintenance_per_hour }); sheet.electricity.printerWatts = p.power_watts; }
        render(); break;
      }
      case 'rerender': render(); break;
      default: recompute();
    }
  });
  el.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-action]');
    if (!b || b.tagName === 'SELECT') return;
    const a = b.dataset.action, i = Number(b.dataset.i);
    if (a === 'add-filament') { const f = filaments[0]; sheet.filaments.push(f ? { materialId: f.id, label: f.name, materialType: f.material_type, brand: f.brand, colour: f.colour, spoolWeightG: f.spool_weight_g, spoolPrice: f.spool_price, usedG: 0, wasteG: 0 } : { label: 'Filament', spoolWeightG: 1000, spoolPrice: 0, usedG: 0, wasteG: 0 }); render(); }
    if (a === 'add-extra') { sheet.electricity.extra.push({ label: 'Filament dryer', watts: 0, hours: 0 }); render(); }
    if (a === 'add-component') { sheet.components.push({ name: '', qty: 1, unit: 'pcs', unitCost: 0 }); render(); }
    if (a === 'add-custom') { sheet.custom.push({ name: 'New cost', method: 'fixed', classification: 'direct', basis: 'per_unit', enabled: true, amount: 0 }); render(); }
    if (a === 'del') { getPath(sheet, b.dataset.list).splice(i, 1); render(); }
    if (a === 'up' && i > 0) { [sheet.custom[i - 1], sheet.custom[i]] = [sheet.custom[i], sheet.custom[i - 1]]; render(); }
    if (a === 'down' && i < sheet.custom.length - 1) { [sheet.custom[i + 1], sheet.custom[i]] = [sheet.custom[i], sheet.custom[i + 1]]; render(); }
    if (a === 'reset') { sheet = JSON.parse(original); highlight = new Set(); render(); }
    if (a === 'refresh') {
      try {
        const fresh = await POST('/api/calc/refresh', { sheet });
        const before = computeCostSheet(sheet).totals.directPerUnit;
        highlight = new Set();
        const walk = (x, y, p = '') => { if (x && typeof x === 'object') { for (const k of new Set([...Object.keys(x), ...Object.keys(y || {})])) walk(x[k], y?.[k], p ? `${p}.${k}` : k); } else if (x !== y && typeof y === 'number') highlight.add(p); };
        walk(fresh, sheet);
        sheet = fresh;
        render();
        const after = computeCostSheet(sheet).totals.directPerUnit;
        toast(highlight.size ? `Prices refreshed: ${highlight.size} value(s) changed, cost ${inr(before)} → ${inr(after)}. Highlighted fields changed. Save to keep.` : 'Already using current catalogue prices.');
      } catch (e) { showError(e); }
    }
    if (a === 'save') {
      const note = el.querySelector('[data-note]').value.trim();
      if (!note && JSON.stringify(sheet) !== original) { el.querySelector('[data-note]').classList.add('invalid'); toast('Add a short reason for the change — it is kept in the history.', 'warn'); return; }
      b.disabled = true;
      try {
        const saved = await POST(`/api/products/${product.id}/sheets`, { sheet, note: note || 'Saved without changes' });
        window.taksaDirty = false;
        invalidate('products');
        toast(`Saved version ${saved.version_no}.`);
        onSaved?.(saved);
      } catch (e) {
        if (e instanceof ApiError && e.errors.length) showFieldErrors(el, e.errors);
        showError(e);
      } finally { b.disabled = false; }
    }
  });
  render();
  return { getSheet: () => sheet };
}

export function showSheetSnapshot(s, title) {
  const r = s.result;
  modal({
    title, wide: true,
    body: `<p class="muted">Saved ${esc(s.saved_at.slice(0, 16).replace('T', ' '))} UTC · ${esc(s.note || '')}</p>
      <div class="grid g2"><div>
        <h4>Cost per saleable unit</h4>
        ${r.breakdown.map((x) => `<div class="result-row"><span class="k">${esc(x.label)} <span class="muted small">${x.classification}</span></span><span>${inr(x.perUnit)}</span></div>`).join('')}
        <div class="result-row big"><span>Manufacturing</span><span>${inr(r.totals.directPerUnit)}</span></div>
        <div class="result-row"><span class="k">Overhead</span><span>${inr(r.totals.overheadPerUnit)}</span></div>
        <div class="result-row"><span class="k">Full cost</span><span>${inr(r.totals.fullCostPerUnit)}</span></div>
      </div><div>
        <h4>Inputs</h4>
        <dl class="kv small">
          <dt>Units / job</dt><dd>${r.batch.unitsPerJob} (${r.batch.failedUnits} expected failed)</dd>
          <dt>Print time</dt><dd>${n(r.batch.printHours)} h</dd>
          ${(s.sheet.filaments || []).map((f) => `<dt>${esc(f.label)}</dt><dd>${n(f.usedG)} g + ${n(f.wasteG)} g waste @ ${inr(f.spoolPrice)}/${n(f.spoolWeightG)} g</dd>`).join('')}
          <dt>Electricity</dt><dd>${n(s.sheet.electricity?.printerWatts)} W @ ₹${n(s.sheet.electricity?.ratePerKwh)}/kWh</dd>
          <dt>Machine</dt><dd>${inr(s.sheet.machine?.purchasePrice)} − ${inr(s.sheet.machine?.residualValue)} over ${n(s.sheet.machine?.usefulHours)} h; maint ₹${n(s.sheet.machine?.maintenancePerHour)}/h</dd>
          ${(s.sheet.components || []).map((c) => `<dt>${esc(c.name)}</dt><dd>${n(c.qty)} ${esc(c.unit)} × ${inr(c.unitCost)}</dd>`).join('')}
        </dl>
      </div></div>
      <h4 style="margin-top:14px">Pricing at save time</h4>
      <div class="table-wrap"><table class="compact"><thead><tr><th>Channel</th><th class="num">Actual</th><th class="num">Recommended</th><th class="num">Target</th><th class="num">Break-even</th><th class="num">Net margin</th></tr></thead><tbody>
      ${s.pricing.map((p) => `<tr><td>${esc(p.channelName)} ${p.channel.estimated ? estTag('Est. fees') : ''}</td><td class="num">${inr(p.actualPrice)}</td><td class="num">${inr(p.result.recommendedPrice)}</td><td class="num">${inr(p.result.targetPrice)}</td><td class="num">${inr(p.result.breakEvenPrice)}</td><td class="num">${pct(p.result.atActual?.netMarginPct)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No channels enabled.</td></tr>'}</tbody></table></div>
      ${s.changes?.length ? `<h4 style="margin-top:14px">Changes from previous version</h4>${changesTable(s.changes)}` : ''}`,
  });
}

const prettyField = (f) => f.replace(/^inputs\./, '').replace(/^totals\./, 'Total: ').replace(/\[([^\]]+)\]/g, ' › $1').replace(/\./g, ' › ');
export function changesTable(changes) {
  if (!changes?.length) return '<p class="muted">No differences.</p>';
  return `<div class="table-wrap"><table class="compact"><thead><tr><th>Field</th><th class="num">Before</th><th class="num">After</th></tr></thead><tbody>${changes.slice(0, 300).map((c) => `<tr><td class="small">${esc(prettyField(c.field))}</td><td class="num diff-before">${esc(c.before ?? '—')}</td><td class="num diff-after">${esc(c.after ?? '—')}</td></tr>`).join('')}</tbody></table></div>`;
}
