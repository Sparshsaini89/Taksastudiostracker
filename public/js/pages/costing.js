// Costing: overview of every product's cost, plus the configurable cost-category library.
import { CALC_METHODS, CLASSIFICATIONS, PERCENT_BASES } from '/shared/calc.js';
import { GET, POST, PUT, DEL, esc, inr, inrSigned, pct, dataTable, pageHead, openForm, confirmDialog, toast, showError, invalidate, estTag, statusTag, demoTag } from '../core.js';

export async function render(el) {
  const [products, cats] = await Promise.all([GET('/api/products'), GET('/api/e/cost_categories')]);
  el.innerHTML = `${pageHead('Costing', { sub: 'Manufacturing cost of every product, and the cost categories you can add to any cost sheet.' })}
    <div class="card"><div class="card-head"><h2>Product costs</h2>${estTag('Cost sheets')}</div><div data-products></div></div>
    <div class="card"><div class="card-head"><h2>Cost categories</h2><div class="actions"><span class="hint">Add, rename, disable or reorder — no code changes needed.</span><button class="btn-primary" data-new>+ New category</button></div></div><div data-cats></div>
      <p class="muted small" style="margin-top:8px"><b>Direct</b> costs form the manufacturing cost. <b>Overhead</b> is allocated business cost (rent, software) shown separately. <b>Selling</b> costs are added to selling expenses in pricing. Filament, electricity, machine depreciation, maintenance and components are built-in sections of every sheet.</p></div>`;
  dataTable(el.querySelector('[data-products]'), {
    rows: products.filter((p) => !p.archived), onRowClick: (p) => { location.hash = `#/products/${p.id}/costing`; },
    columns: [
      { key: 'sku', label: 'SKU', render: (r) => `<span class="mono">${esc(r.sku)}</span>` },
      { key: 'name', label: 'Product', render: (r) => `${esc(r.name)}${demoTag(r)}` },
      { key: 'status', label: 'Status', render: (r) => statusTag(r.status) },
      { key: 'cost_version', label: 'Version', type: 'num', dp: 0, render: (r) => `v${r.cost_version ?? '-'}` },
      { key: 'original_cost', label: 'Original cost', type: 'money' },
      { key: 'saved_cost', label: 'Saved mfg cost', type: 'money' },
      { key: 'full_cost', label: 'Full cost', type: 'money' },
      { key: 'live_cost', label: 'At today\'s prices', type: 'money', render: (r) => `${inr(r.live_cost)}${r.live_delta ? ` <span class="small ${r.live_delta > 0 ? 'neg' : 'pos'}">${inrSigned(r.live_delta)}</span>` : ''}` },
      { key: 'est_margin_pct', label: 'Est. margin', type: 'pct', render: (r) => pct(r.est_margin_pct) },
    ],
  });
  const methodValue = (c) => ({ fixed: inr(c.default_amount ?? 0), qty_unit: `${c.default_qty ?? 0} × ${inr(c.default_unit_cost ?? 0)}`, hourly: `${c.default_hours ?? 0} h × ${inr(c.default_rate ?? 0)}`, percent: `${c.default_pct ?? 0}% of ${PERCENT_BASES[c.pct_base || 'direct_subtotal']}` }[c.method]);
  dataTable(el.querySelector('[data-cats]'), {
    rows: cats, search: false, pageSize: 100,
    columns: [
      { key: 'sort_order', label: 'Order', sort: false, render: (c) => `<button class="icon-btn" data-up="${c.id}" title="Move up">↑</button><button class="icon-btn" data-down="${c.id}" title="Move down">↓</button>` },
      { key: 'name', label: 'Name', sort: false, render: (c) => `<b>${esc(c.name)}</b>${c.is_loss_allowance ? ' <span class="tag warn">loss allowance</span>' : ''}${c.notes ? `<div class="muted small">${esc(c.notes)}</div>` : ''}` },
      { key: 'classification', label: 'Type', sort: false, render: (c) => esc(CLASSIFICATIONS[c.classification]) },
      { key: 'method', label: 'Method', sort: false, render: (c) => `${esc(CALC_METHODS[c.method])}${c.method !== 'percent' ? ` <span class="muted small">${c.basis === 'per_batch' ? 'per job' : 'per unit'}</span>` : ''}` },
      { key: 'default', label: 'Default', sort: false, render: methodValue },
      { key: 'apply_by_default', label: 'On new sheets', sort: false, render: (c) => (c.apply_by_default ? 'Yes' : '') },
      { key: 'enabled', label: 'Status', sort: false, render: (c) => (c.enabled ? '<span class="tag good">enabled</span>' : '<span class="tag">disabled</span>') },
      { key: 'x', label: '', sort: false, render: (c) => `<button class="btn-sm" data-edit="${c.id}">Edit</button> <button class="btn-sm" data-toggle="${c.id}">${c.enabled ? 'Disable' : 'Enable'}</button> <button class="btn-sm btn-danger" data-del="${c.id}">Delete</button>` },
    ],
  });
  el.querySelector('[data-new]').addEventListener('click', () => categoryForm(null, el));
  el.querySelector('[data-cats]').addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const id = Number(t.dataset.edit || t.dataset.toggle || t.dataset.del || t.dataset.up || t.dataset.down);
    const c = cats.find((x) => x.id === id);
    try {
      if (t.dataset.edit) return categoryForm(c, el);
      if (t.dataset.toggle) { await PUT(`/api/e/cost_categories/${id}`, { enabled: !c.enabled }); toast(c.enabled ? 'Disabled — existing cost sheets keep their lines.' : 'Enabled.'); }
      if (t.dataset.del) {
        if (!(await confirmDialog({ title: `Delete “${c.name}”?`, message: 'Saved cost sheets keep their own copy of this line, so history is unaffected. You can also just disable it.', confirmLabel: 'Delete', danger: true }))) return;
        await DEL(`/api/e/cost_categories/${id}`); toast('Category deleted.');
      }
      if (t.dataset.up || t.dataset.down) {
        const ids = cats.map((x) => x.id); const i = ids.indexOf(id); const j = t.dataset.up ? i - 1 : i + 1;
        if (j < 0 || j >= ids.length) return;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        await POST('/api/categories/reorder', { ids });
      }
      invalidate('categories'); render(el);
    } catch (err) { showError(err); }
  });
}

function categoryForm(c, el) {
  const fields = [
    { key: 'name', label: 'Name', required: true },
    { key: 'classification', label: 'Type of cost', type: 'select', blank: false, options: Object.entries(CLASSIFICATIONS) },
    { key: 'method', label: 'Calculation method', type: 'select', blank: false, options: Object.entries(CALC_METHODS) },
    { key: 'basis', label: 'Applies', type: 'select', blank: false, options: [['per_unit', 'Per finished unit'], ['per_batch', 'Per print job (divided by saleable units)']], help: 'Ignored for percentage lines.' },
    { key: 'default_amount', label: 'Default amount (fixed)', type: 'money', min: 0 },
    { key: 'default_qty', label: 'Default quantity', type: 'number', min: 0 },
    { key: 'default_unit_cost', label: 'Default unit cost', type: 'money', min: 0 },
    { key: 'default_hours', label: 'Default hours', type: 'number', min: 0 },
    { key: 'default_rate', label: 'Default hourly rate', type: 'money', min: 0, help: 'Blank = labour rate from Settings.' },
    { key: 'default_pct', label: 'Default percentage', type: 'pct', min: 0 },
    { key: 'pct_base', label: 'Percentage of', type: 'select', options: Object.entries(PERCENT_BASES) },
    { key: 'apply_by_default', label: 'Add to new cost sheets automatically', type: 'checkbox' },
    { key: 'is_loss_allowance', label: 'This is a failed-print / waste allowance', type: 'checkbox', help: 'warns if failures are also recorded' },
    { key: 'enabled', label: 'Enabled', type: 'checkbox' },
    { key: 'notes', label: 'Notes', type: 'textarea', wide: true },
  ];
  openForm({
    title: c ? `Edit ${c.name}` : 'New cost category', fields, values: c || { classification: 'direct', method: 'fixed', basis: 'per_unit', enabled: true, pct_base: 'direct_subtotal' },
    intro: c ? '<p class="muted small">Changes apply to new cost sheets. Saved versions keep the values they were saved with.</p>' : '',
    async onSubmit(v, close) {
      if (c) await PUT(`/api/e/cost_categories/${c.id}`, v); else await POST('/api/e/cost_categories', v);
      invalidate('categories'); close(); toast('Category saved.'); render(el);
    },
  });
}
