// Filament: spools bought (price, weight, colour) and the colour library they are picked from.
// Each library colour becomes one filament material in Inventory, so purchases, costing and
// production all use the same stock and cost per gram.
import { GET, POST, PUT, DEL, esc, inr, n, date, today, store, invalidate, toast, showError, openForm, confirmDialog, modal, dataTable, pageHead, kpi, swatch, colourSourceTag, qs, ApiError, showFieldErrors } from '../core.js';

const TABS = [['spools', 'My filament'], ['library', 'Colour library']];
const FAMILIES = ['black', 'white', 'grey', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'brown', 'beige', 'transparent', 'metallic', 'multicolour', 'specialty'];
const FINISHES = ['standard', 'matte', 'silk', 'glossy', 'metallic', 'translucent', 'glow', 'marble', 'multicolour', 'specialty'];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const colourLabel = (c) => `${c.brand} · ${c.material} · ${c.name}`;

export async function render(el, parts, query) {
  const tab = TABS.some(([k]) => k === parts[0]) ? parts[0] : 'spools';
  el.innerHTML = `${pageHead('Filament', { sub: 'Record each spool you buy. The colour library keeps brand, material and colour exact, and the same entries appear in Inventory and product costing.', actions: '<button data-add-colour>+ Add colour</button><button class="btn-primary" data-buy>+ Record filament purchase</button>' })}
    <nav class="tabs">${TABS.map(([k, l]) => `<a href="#/filament/${k}" class="${tab === k ? 'active' : ''}">${l}</a>`).join('')}</nav><div data-body></div>`;
  const body = el.querySelector('[data-body]');
  const reload = () => (tab === 'spools' ? spoolsTab(body) : libraryTab(body, query));
  el.querySelector('[data-buy]').addEventListener('click', () => purchaseForm({}, reload));
  el.querySelector('[data-add-colour]').addEventListener('click', () => colourForm(null, reload));
  await reload();
}

// ---------------------------------------------------------------- my filament
async function spoolsTab(body) {
  const d = await GET('/api/filament');
  const grams = d.materials.reduce((a, m) => a + Math.max(0, m.on_hand), 0);
  const value = d.materials.reduce((a, m) => a + m.stock_value, 0);
  const spent = d.purchases.filter((p) => !p.voided).reduce((a, p) => a + (p.total_cost || 0), 0);
  body.innerHTML = `<div class="kpis" style="margin-bottom:16px">
      ${kpi('Filament on hand', `${n(grams / 1000, 2)} kg`, `${d.materials.length} colour${d.materials.length === 1 ? '' : 's'}`)}
      ${kpi('Stock value', inr(value), 'At average purchase cost')}
      ${kpi('Spent on filament', inr(spent), `${d.purchases.filter((p) => !p.voided).length} purchase${d.purchases.length === 1 ? '' : 's'} recorded`)}
    </div>
    <div class="card"><div class="card-head"><h3>Filament in stock</h3><span class="hint">Using filament in a production batch deducts it here.</span></div><div data-mats></div></div>
    <div class="card"><div class="card-head"><h3>Purchase history</h3></div><div data-buys></div></div>`;
  dataTable(body.querySelector('[data-mats]'), {
    rows: d.materials, onRowClick: (m) => { location.hash = `#/inventory/material/${m.id}`; },
    empty: 'No filament recorded yet. Click “Record filament purchase”.',
    columns: [
      { key: 'name', label: 'Filament', render: (m) => `<span class="with-swatch">${swatch(m.colour_hex, { family: m.colour_family, title: m.colour || m.name })}<span><b>${esc(m.colour || m.name)}</b><div class="muted small">${esc([m.brand, m.material_type].filter(Boolean).join(' · '))}</div></span></span>` },
      { key: 'on_hand', label: 'On hand', type: 'num', render: (m) => `<b>${n(m.on_hand, 0)} g</b>${m.spool_weight_g ? `<div class="muted small">≈ ${n(m.on_hand / m.spool_weight_g, 1)} spools</div>` : ''}${m.low_stock ? ' <span class="tag warn">low</span>' : ''}` },
      { key: 'spool_price', label: 'Last spool', type: 'money', render: (m) => (m.spool_price ? `${inr(m.spool_price)}<div class="muted small">${n(m.spool_weight_g, 0)} g</div>` : '—') },
      { key: 'current_cost', label: 'Cost / kg', type: 'money', render: (m) => inr(m.current_cost * 1000) },
      { key: 'avg_cost', label: 'Avg cost / kg', type: 'money', render: (m) => inr(m.avg_cost * 1000) },
      { key: 'stock_value', label: 'Value', type: 'money' },
      { key: 'x', label: '', sort: false, render: (m) => `<button class="btn-sm" data-again="${m.id}">Buy again</button>` },
    ],
  });
  body.querySelector('[data-mats]').addEventListener('click', (e) => {
    const b = e.target.closest('[data-again]'); if (!b) return;
    const m = d.materials.find((x) => x.id === Number(b.dataset.again));
    purchaseForm({ colour_id: m.colour_id, weight_g: m.spool_weight_g, price_per_spool: m.spool_price, supplier_id: m.supplier_id }, () => spoolsTab(body));
  });
  dataTable(body.querySelector('[data-buys]'), {
    rows: d.purchases, empty: 'No purchases yet.', rowClass: (p) => (p.voided ? 'muted-row' : ''),
    onRowClick: (p) => { location.hash = `#/inventory/material/${p.material_id}`; },
    columns: [
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'name', label: 'Filament', render: (p) => `<span class="with-swatch">${swatch(p.hex, { title: p.c_name || p.name })}${esc(p.c_name ? `${p.c_brand} ${p.c_material} ${p.c_name}` : p.name)}</span>${p.voided ? ' <span class="tag bad">void</span>' : ''}` },
      { key: 'reference', label: 'Spools' },
      { key: 'qty', label: 'Weight', type: 'num', render: (p) => `${n(p.qty, 0)} g` },
      { key: 'total_cost', label: 'Paid', type: 'money' },
      { key: 'unit_cost', label: 'Cost / kg', type: 'money', render: (p) => inr(p.unit_cost * 1000) },
      { key: 'supplier_name', label: 'Supplier' },
    ],
  });
}

// Colour picker with search; returns the chosen colour id via the hidden input.
function colourPicker(colours, selected) {
  const cur = colours.find((c) => c.id === Number(selected));
  return `<div class="wide colour-pick" data-picker>
    <label class="field">Filament colour *<input type="search" data-pick-q placeholder="Search brand, material or colour…" value="">
      <input type="hidden" name="colour_id" value="${esc(selected || '')}"><span class="err" data-err="colour_id"></span></label>
    <div class="pick-current" data-pick-current>${cur ? `${swatch(cur.hex, { family: cur.family })} <b>${esc(colourLabel(cur))}</b>` : '<span class="muted small">Nothing chosen yet</span>'}</div>
    <div class="pick-list" data-pick-list></div>
    <div class="muted small">Not in the list? <a href="#" data-pick-new>Add it to the library</a>.</div></div>`;
}
function bindPicker(root, colours, onNew) {
  const list = root.querySelector('[data-pick-list]'), q = root.querySelector('[data-pick-q]'), hidden = root.querySelector('[name=colour_id]');
  const draw = () => {
    const t = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const rows = colours.filter((c) => !c.archived && t.every((w) => colourLabel(c).toLowerCase().includes(w) || (c.family || '').includes(w))).slice(0, 60);
    list.innerHTML = rows.map((c) => `<button type="button" class="pick-row${String(c.id) === hidden.value ? ' sel' : ''}" data-id="${c.id}">${swatch(c.hex, { family: c.family })}<span class="pick-brand">${esc(c.brand)}</span><span>${esc(c.name)}</span><span class="muted">${esc(c.material)}</span></button>`).join('') || '<div class="muted small" style="padding:8px">No matches.</div>';
  };
  q.addEventListener('input', draw);
  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    hidden.value = b.dataset.id;
    const c = colours.find((x) => x.id === Number(b.dataset.id));
    root.querySelector('[data-pick-current]').innerHTML = `${swatch(c.hex, { family: c.family })} <b>${esc(colourLabel(c))}</b>`;
    draw();
  });
  root.querySelector('[data-pick-new]').addEventListener('click', (e) => { e.preventDefault(); onNew(); });
  draw();
}

export async function purchaseForm(values, done) {
  const [colours, suppliers] = await Promise.all([GET('/api/e/filament_colours'), store.suppliers()]);
  const fields = [
    { html: colourPicker(colours, values.colour_id) },
    { key: 'weight_g', label: 'Weight per spool', type: 'number', unit: 'g', min: 1, required: true, help: 'Net filament weight, e.g. 1000 g' },
    { key: 'spools', label: 'Number of spools', type: 'number', step: 1, min: 1, required: true },
    { key: 'price_per_spool', label: 'Price per spool', type: 'money', min: 0, required: true },
    { key: 'date', label: 'Purchase date', type: 'date', required: true },
    { key: 'supplier_id', label: 'Supplier', type: 'select', options: suppliers.map((s) => [s.id, s.name]) },
    { key: 'notes', label: 'Notes', wide: true },
  ];
  const m = openForm({
    title: 'Record filament purchase', fields, wide: true, submitLabel: 'Save purchase',
    values: { weight_g: 1000, spools: 1, date: today(), ...values },
    async onSubmit(v, close, el) {
      v.colour_id = Number(el.querySelector('[name=colour_id]').value) || null;
      if (!v.colour_id) throw new ApiError(400, { error: 'Choose the filament colour.', errors: [{ field: 'colour_id', message: 'Choose a colour from the list.' }] });
      await POST('/api/filament/purchases', v);
      invalidate('materials');
      close();
      toast(`Purchase saved: ${n(v.spools * v.weight_g, 0)} g added to stock.`);
      done?.();
    },
  });
  bindPicker(m.el, colours, () => colourForm(null, async (c) => {
    if (!c) return;
    colours.push(c);
    m.el.querySelector('[name=colour_id]').value = c.id;
    m.el.querySelector('[data-pick-q]').value = c.name;
    m.el.querySelector('[data-pick-q]').dispatchEvent(new Event('input'));
    m.el.querySelector('[data-pick-current]').innerHTML = `${swatch(c.hex, { family: c.family })} <b>${esc(colourLabel(c))}</b>`;
  }));
  // Price per kg as you type.
  const hint = document.createElement('div');
  hint.className = 'muted small';
  m.el.querySelector('form').append(hint);
  const upd = () => { const w = Number(m.el.querySelector('[name=weight_g]').value), p = Number(m.el.querySelector('[name=price_per_spool]').value), k = Number(m.el.querySelector('[name=spools]').value) || 1; hint.textContent = w > 0 && p > 0 ? `${inr((p / w) * 1000)} per kg · total ${inr(p * k)} for ${n(w * k, 0)} g` : ''; };
  m.el.addEventListener('input', upd); upd();
}

// ---------------------------------------------------------------- colour library
async function libraryTab(body, query) {
  const rows = await GET('/api/e/filament_colours?archived=1');
  const brands = [...new Set(rows.map((r) => r.brand))].sort((a, b) => a.localeCompare(b));
  const materials = [...new Set(rows.map((r) => r.material))].sort((a, b) => a.localeCompare(b));
  const f = { brand: query.brand || '', material: query.material || '', family: query.family || '', finish: query.finish || '', source: query.source || '', archived: query.archived === '1' };
  const sel = (k, label, list, fmt = (x) => x) => `<label class="field">${label}<select data-f="${k}"><option value="">All</option>${list.map((x) => `<option value="${esc(x)}" ${f[k] === x ? 'selected' : ''}>${esc(fmt(x))}</option>`).join('')}</select></label>`;
  body.innerHTML = `<div class="filters">${sel('brand', 'Brand', brands)}${sel('material', 'Material', materials)}${sel('family', 'Colour family', FAMILIES, cap)}${sel('finish', 'Finish', FINISHES, cap)}
      <label class="field">Source<select data-f="source"><option value="">All</option>${[['verified', 'Verified'], ['approximate', 'Approximate'], ['custom', 'Custom']].map(([k, l]) => `<option value="${k}" ${f.source === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="check" style="margin-bottom:10px"><input type="checkbox" data-f="archived" ${f.archived ? 'checked' : ''}> Show hidden</label></div>
    <p class="muted small">${swatch('#FFFFFF')} Swatches are screen colours. <b>Verified</b> entries use the manufacturer's published colour reference; <b>Approximate</b> ones are starting points, so check them against your spool.</p>
    <div data-t></div>`;
  const kind = (c) => (c.verified ? 'verified' : /starter|approximate/i.test(c.source || '') ? 'approximate' : 'custom');
  const list = rows.filter((c) => (f.archived || !c.archived) && (!f.brand || c.brand === f.brand) && (!f.material || c.material === f.material) && (!f.family || c.family === f.family) && (!f.finish || c.finish === f.finish) && (!f.source || kind(c) === f.source));
  dataTable(body.querySelector('[data-t]'), {
    rows: list, pageSize: 50, empty: 'No colours match.', rowClass: (c) => `compact-row${c.archived ? ' muted-row' : ''}`,
    onRowClick: (c) => colourForm(c, () => libraryTab(body, query)),
    columns: [
      { key: 'name', label: 'Colour', render: (c) => `<span class="with-swatch">${swatch(c.hex, { family: c.family, title: c.hex })}<b>${esc(c.name)}</b></span>` },
      { key: 'brand', label: 'Brand' },
      { key: 'material', label: 'Material' },
      { key: 'hex', label: 'HEX', render: (c) => `<span class="mono small">${esc(c.hex || '—')}</span>` },
      { key: 'family', label: 'Family', render: (c) => cap(c.family) },
      { key: 'finish', label: 'Finish', render: (c) => cap(c.finish) },
      { key: 'verified', label: 'Source', sortValue: kind, render: (c) => `${colourSourceTag(c)}${c.archived ? ' <span class="tag">hidden</span>' : ''}` },
    ],
  });
  body.querySelectorAll('[data-f]').forEach((x) => x.addEventListener('change', () => {
    const v = (k) => { const i = body.querySelector(`[data-f=${k}]`); return i.type === 'checkbox' ? (i.checked ? '1' : '') : i.value; };
    location.hash = `#/filament/library${qs({ brand: v('brand'), material: v('material'), family: v('family'), finish: v('finish'), source: v('source'), archived: v('archived') })}`;
  }));
}

export function colourForm(c, done) {
  const fields = [
    { key: 'brand', label: 'Brand', required: true, placeholder: 'Bambu Lab, eSUN, SUNLU…' },
    { key: 'material', label: 'Material', required: true, placeholder: 'PLA, PLA+, PETG, Silk PLA…' },
    { key: 'name', label: 'Colour name', required: true, help: 'Exactly as the brand writes it.' },
    { key: 'hex', label: 'HEX colour', placeholder: '#1A2B3C', html: null },
    { key: 'family', label: 'Colour family', type: 'select', blank: false, options: FAMILIES.map((x) => [x, cap(x)]) },
    { key: 'finish', label: 'Finish', type: 'select', blank: false, options: FINISHES.map((x) => [x, cap(x)]) },
    { key: 'verified', label: 'Verified against the manufacturer’s published colour', type: 'checkbox', wide: true },
    { key: 'source', label: 'Source', wide: true, placeholder: 'Where the HEX came from (website, spool label…)' },
    { key: 'notes', label: 'Notes', wide: true },
  ];
  const m = openForm({
    title: c ? `${c.brand} ${c.material} ${c.name}` : 'Add filament colour', fields,
    values: c || { family: 'specialty', finish: 'standard', verified: false, source: 'Added by me' },
    submitLabel: c ? 'Save colour' : 'Add colour',
    extraFoot: c ? `${c.archived ? '<button data-unhide>Show again</button>' : '<button data-hide>Hide</button>'}<button class="btn-danger" data-remove>Delete</button>` : '',
    async onSubmit(v, close) {
      if (v.hex && !v.hex.startsWith('#')) v.hex = `#${v.hex}`;
      const r = c ? await PUT(`/api/e/filament_colours/${c.id}`, v) : await POST('/api/e/filament_colours', v);
      invalidate('materials'); close(); toast(c ? 'Colour saved.' : 'Colour added to the library.'); done?.(r);
    },
  });
  // Live swatch + native colour picker next to the HEX field.
  const hex = m.el.querySelector('[name=hex]');
  const pick = document.createElement('input');
  pick.type = 'color'; pick.className = 'hex-pick'; pick.value = /^#[0-9a-f]{6}$/i.test(c?.hex || '') ? c.hex : '#888888'; pick.title = 'Pick a colour';
  hex.after(pick);
  pick.addEventListener('input', () => { hex.value = pick.value.toUpperCase(); });
  hex.addEventListener('input', () => { if (/^#?[0-9a-f]{6}$/i.test(hex.value)) pick.value = hex.value.startsWith('#') ? hex.value : `#${hex.value}`; });
  m.el.querySelector('[data-hide], [data-unhide]')?.addEventListener('click', async (e) => {
    const hide = e.target.matches('[data-hide]');
    try { await POST(`/api/e/filament_colours/${c.id}/archive`, { archived: hide }); m.close(); toast(hide ? 'Colour hidden from pickers.' : 'Colour shown again.'); done?.(); } catch (err) { showError(err); }
  });
  m.el.querySelector('[data-remove]')?.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: 'Delete this colour?', message: 'It is removed from the library. Colours already used by filament stock cannot be deleted; hide them instead.', confirmLabel: 'Delete', danger: true }))) return;
    try { await DEL(`/api/e/filament_colours/${c.id}`); m.close(); toast('Colour deleted.'); done?.(); } catch (err) { showError(err); }
  });
  void modal; void date; void showFieldErrors;
}
