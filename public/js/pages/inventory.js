// Inventory: materials catalogue, stock ledger, suppliers, finished goods.
import { UNITS, BASE_UNIT } from '/shared/calc.js';
import { GET, POST, PUT, esc, inr, n, date, today, store, invalidate, toast, showError, openForm, confirmDialog, dataTable, simpleTable, pageHead, demoTag, opts, lineChart, actualTag, qs, productThumb, stockTag, swatch } from '../core.js';

const TABS = [['finished', 'Finished products'], ['materials', 'Materials'], ['ledger', 'Material movements'], ['suppliers', 'Suppliers']];
const KIND = { filament: 'Filament', component: 'Component', packaging: 'Packaging', other: 'Other' };
const TXN = { opening: 'Opening stock', purchase: 'Purchase', consumption: 'Consumption', wastage: 'Wastage / write-off', adjustment: 'Stock adjustment (±)' };

export async function render(el, parts, query) {
  if (parts[0] === 'material' && parts[1]) return materialDetail(el, Number(parts[1]));
  const tab = TABS.some(([k]) => k === parts[0]) ? parts[0] : 'finished';
  const finished=tab==='finished';
  el.innerHTML = pageHead('Inventory',{actions:finished?
    '<a class="btn" href="/api/stock.xlsx">Export Excel</a><a class="btn" href="#/production">Production queue</a><a class="btn btn-primary" href="#/products/new">+ Product</a>':
    '<a class="btn" href="#/filament">Filament</a><button data-txn>Purchase / use</button><button data-new-mat>+ Material</button>'})+
    `<nav class="tabs">${TABS.map(([k,l])=>`<a href="#/inventory/${k}" class="${tab===k?'active':''}">${l}</a>`).join('')}</nav><div data-body></div>`;
  el.querySelector('[data-new-mat]')?.addEventListener('click',()=>materialForm(null));
  el.querySelector('[data-txn]')?.addEventListener('click',()=>txnForm({}));
  const body=el.querySelector('[data-body]');
  if (query.add === 'purchase') txnForm({ type: 'purchase', date: today() });
  if (tab === 'materials') return materialsTab(body);
  if (tab === 'ledger') return ledgerTab(body, query);
  if (tab === 'finished') return finishedTab(body);
  return suppliersTab(body);
}

async function materialsTab(body) {
  const rows = await GET('/api/materials');
  invalidate('materials');
  body.innerHTML = '<div data-t></div>';
  dataTable(body.querySelector('[data-t]'), {
    rows, onRowClick: (m) => { location.hash = `#/inventory/material/${m.id}`; },
    empty: 'No materials yet. Add filaments, components and packaging so cost sheets can reuse their prices.',
    columns: [
      { key: 'sku', label: 'SKU', render: (m) => `<span class="mono">${esc(m.sku)}</span>` },
      { key: 'name', label: 'Material', render: (m) => `<span class="with-swatch">${m.kind === 'filament' ? swatch(m.colour_hex, { family: m.colour_family }) : ''}<span><b>${esc(m.name)}</b>${demoTag(m)}<div class="muted small">${esc([m.material_type, m.brand, m.colour].filter(Boolean).join(' · ') || KIND[m.kind])}</div></span></span>` },
      { key: 'kind', label: 'Kind', render: (m) => KIND[m.kind] },
      { key: 'current_cost', label: 'Latest cost', type: 'num', render: (m) => (m.current_cost > 0 ? `${inr(m.current_cost)}<span class="muted small">/${esc(m.unit)}</span>${m.kind === 'filament' && m.spool_price ? `<div class="muted small">${inr(m.spool_price)} / ${n(m.spool_weight_g, 0)} g spool</div>` : ''}` : '<span class="tag warn">no cost</span>') },
      { key: 'purchased', label: 'Purchased', type: 'num', render: (m) => `${n(m.purchased)} ${esc(m.unit)}` },
      { key: 'consumed', label: 'Consumed', type: 'num', render: (m) => `${n(m.consumed)} ${esc(m.unit)}` },
      { key: 'on_hand', label: 'On hand', type: 'num', render: (m) => `<b>${n(m.on_hand)}</b> ${esc(m.unit)}${m.low_stock ? ' <span class="tag warn">low</span>' : ''}` },
      { key: 'stock_value', label: 'Value', type: 'money' },
      { key: 'supplier_name', label: 'Supplier' },
    ],
  });
}

async function materialForm(m) {
  const [suppliers, colours] = await Promise.all([store.suppliers(), GET('/api/e/filament_colours')]);
  const fields = [
    { key: 'sku', label: 'SKU', required: true }, { key: 'name', label: 'Name', required: true },
    { key: 'kind', label: 'Kind', type: 'select', blank: false, options: Object.entries(KIND) },
    { key: 'unit', label: 'Base unit', type: 'select', blank: false, options: Object.values(BASE_UNIT).map((u) => [u, `${u} (${UNITS[u].label})`]), help: 'Filament must use grams. Purchases in kg, cm, l etc. are converted.' },
    { key: 'supplier_id', label: 'Supplier', type: 'select', options: opts(suppliers) },
    { key: 'colour_id', label: 'Filament colour (library)', type: 'select', blank: 'Not linked', options: colours.map((c) => [c.id, `${c.brand} · ${c.material} · ${c.name}`]), help: 'Filament only. Shows the colour swatch everywhere.' },
        { key: 'material_type', label: 'Material type', placeholder: 'PLA, PETG, brass, oak…' }, { key: 'brand', label: 'Brand' }, { key: 'colour', label: 'Colour' },
    { key: 'spool_weight_g', label: 'Spool weight (filament)', type: 'number', unit: 'g', min: 0 },
    { key: 'spool_price', label: 'Spool price (filament)', type: 'money', min: 0, help: 'Cost per gram = spool price ÷ spool weight.' },
    { key: 'current_cost', label: 'Cost per base unit (non-filament)', type: 'number', unit: '₹', min: 0, step: '0.0001' },
    { key: 'min_stock', label: 'Minimum stock (low-stock alert)', type: 'number', min: 0 },
    { key: 'notes', label: 'Notes', type: 'textarea', wide: true },
    ...(m ? [{ key: '_note', label: 'Reason for change (for price history)', wide: true }] : []),
  ];
  openForm({
    title: m ? `Edit ${m.name}` : 'New material', fields, values: m || { kind: 'filament', unit: 'g', spool_weight_g: 1000 },
    intro: m ? '<p class="muted small">Changing the price records a price-history entry. Saved cost sheets keep their old prices; products show the new cost until you save a new version.</p>' : '',
    async onSubmit(v, close) {
      if (v.kind === 'filament') delete v.current_cost;
      const r = m ? await PUT(`/api/materials/${m.id}`, v) : await POST('/api/materials', v);
      invalidate('materials', 'products'); close(); toast('Material saved.');
      if (location.hash === `#/inventory/material/${r.id}`) (await import('../main.js')).rerender(); else location.hash = `#/inventory/material/${r.id}`;
    },
  });
}

export async function txnForm(pre = {}) {
  const [materials, suppliers] = await Promise.all([store.materials(), store.suppliers()]);
  const fields = [
    { key: 'material_id', label: 'Material', type: 'select', required: true, options: materials.map((m) => [m.id, `${m.name} (${m.unit})`]) },
    { key: 'type', label: 'Movement', type: 'select', blank: false, options: Object.entries(TXN) },
    { key: 'date', label: 'Date', type: 'date', required: true },
    { key: 'qty', label: 'Quantity', type: 'number', required: true, help: 'Adjustments: negative to reduce stock.' },
    { key: 'unit', label: 'Unit entered', type: 'select', blank: 'Material’s base unit', options: Object.keys(UNITS).map((u) => [u, u]) },
    { key: 'unit_cost', label: 'Cost per entered unit', type: 'number', unit: '₹', min: 0, step: '0.0001', help: 'Purchases / opening stock' },
    { key: 'total_cost', label: 'or total cost', type: 'money', min: 0 },
    { key: 'supplier_id', label: 'Supplier', type: 'select', options: opts(suppliers) },
    { key: 'reference', label: 'Invoice / reference' },
    { key: 'notes', label: 'Notes', type: 'textarea', wide: true },
  ];
  openForm({
    title: 'Record stock movement', fields, values: { type: 'purchase', date: today(), ...pre }, submitLabel: 'Record',
    intro: '<p class="muted small">Production batches post their own consumption when completed — use this for purchases, opening stock, wastage and corrections.</p>',
    async onSubmit(v, close) {
      await POST('/api/inventory/txns', v);
      invalidate('materials', 'products'); close(); toast('Stock movement recorded.');
      (await import('../main.js')).rerender();
    },
  });
}

async function materialDetail(el, id) {
  const m = await GET(`/api/materials/${id}`);
  const prices = [...m.prices].reverse();
  el.innerHTML = `${pageHead(`${esc(m.name)}${demoTag(m)}`, {
    crumbs: '<a href="#/inventory">Inventory</a> / <span class="mono">' + esc(m.sku) + '</span>',
    sub: `${KIND[m.kind]} · base unit ${esc(m.unit)} · ${esc(m.supplier_name || 'no supplier')}`,
    actions: `<button data-move>Record movement</button><button data-edit>Edit</button><button data-arch>${m.archived ? 'Unarchive' : 'Archive'}</button>`,
  })}
  <div class="kpis">
    <div class="kpi"><div class="label">On hand</div><div class="value">${n(m.on_hand)} ${esc(m.unit)}</div><div class="foot">Minimum ${n(m.min_stock)} ${esc(m.unit)}</div></div>
    <div class="kpi"><div class="label">Stock value</div><div class="value">${inr(m.stock_value)}</div><div class="foot">${m.costing_method === 'fifo' ? 'FIFO' : 'Weighted average'} ${n(m.avg_cost, 4)}/${esc(m.unit)}</div></div>
    <div class="kpi"><div class="label">Latest purchase cost</div><div class="value">${inr(m.current_cost)}<span class="small muted">/${esc(m.unit)}</span></div><div class="foot">${m.kind === 'filament' ? `${inr(m.spool_price)} per ${n(m.spool_weight_g, 0)} g spool` : ''}</div></div>
  </div>
  <div class="grid g2" style="margin-top:16px">
    <div class="card"><div class="card-head"><h3>Price history</h3></div>${lineChart([{ label: `Cost per ${m.unit}`, points: prices.map((p) => ({ x: p.date.slice(5), y: p.cost_per_unit })) }], { money: true })}
      ${simpleTable([{ label: 'Date', render: (p) => date(p.date) }, { label: `Cost / ${m.unit}`, render: (p) => `₹${n(p.cost_per_unit, 4)}` }, { label: 'Spool', render: (p) => (p.spool_price ? inr(p.spool_price) : '') }, { label: 'Source', render: (p) => esc(p.source) }, { label: 'Note', render: (p) => esc(p.note || '') }], m.prices, { cls: 'compact' })}</div>
    <div class="card"><div class="card-head"><h3>Details</h3></div><dl class="kv">
      <dt>Type / brand / colour</dt><dd>${esc([m.material_type, m.brand, m.colour].filter(Boolean).join(' · ') || '—')}</dd>
      <dt>Supplier</dt><dd>${esc(m.supplier_name || '—')}</dd><dt>Notes</dt><dd>${esc(m.notes || '—')}</dd></dl></div>
  </div>
  <div class="card"><div class="card-head"><h3>Stock ledger</h3>${actualTag()}</div><div data-ledger></div></div>`;
  dataTable(el.querySelector('[data-ledger]'), {
    rows: [...m.ledger].reverse(), search: false, rowClass: (t) => (t.voided ? 'muted-row' : ''),
    columns: [
      { key: 'date', label: 'Date', type: 'date' }, { key: 'type', label: 'Movement', render: (t) => `${esc(TXN[t.type] || t.type)}${t.voided ? ' <span class="tag bad">void</span>' : ''}${t.batch_code ? ` <a href="#/production/${t.batch_id}">${esc(t.batch_code)}</a>` : ''}` },
      { key: 'qty', label: 'Qty', type: 'num', render: (t) => `<span class="${t.qty < 0 ? 'neg' : 'pos'}">${t.qty > 0 ? '+' : ''}${n(t.qty)}</span> ${esc(m.unit)}${t.entered_unit && t.entered_unit !== m.unit ? `<div class="muted small">${n(t.entered_qty)} ${esc(t.entered_unit)}</div>` : ''}` },
      { key: 'valued_cost', label: 'Value', type: 'money', render: (t) => (t.voided ? '' : inr(t.valued_cost)) },
      { key: 'balance_qty', label: 'Balance', type: 'num', render: (t) => (t.voided ? '' : n(t.balance_qty)) },
      { key: 'reference', label: 'Reference', render: (t) => esc([t.reference, t.supplier_name, t.notes].filter(Boolean).join(' · ')) },
      { key: 'x', label: '', sort: false, render: (t) => (!t.voided && !t.batch_id ? `<button class="btn-sm" data-void="${t.id}">Void</button>` : '') },
    ],
  });
  el.querySelector('[data-move]').addEventListener('click', () => txnForm({ material_id: m.id }));
  el.querySelector('[data-edit]').addEventListener('click', () => materialForm(m));
  el.querySelector('[data-arch]').addEventListener('click', async () => { try { await POST(`/api/materials/${m.id}/archive`, { archived: !m.archived }); invalidate('materials'); toast('Saved.'); materialDetail(el, id); } catch (e) { showError(e); } });
  el.querySelector('[data-ledger]').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-void]'); if (!b) return;
    const reason = await confirmDialog({ title: 'Void this stock movement?', message: 'The entry stays in the ledger marked void and stock is recalculated.', confirmLabel: 'Void', danger: true, reason: true });
    if (!reason) return;
    try { await POST(`/api/inventory/txns/${b.dataset.void}/void`, { reason }); invalidate('materials'); toast('Voided.'); materialDetail(el, id); } catch (err) { showError(err); }
  });
}

async function ledgerTab(body, query) {
  const rows = await GET(`/api/inventory/txns${qs({ from: query.from, to: query.to, type: query.type })}`);
  body.innerHTML = `<div class="filters"><label class="field">From<input type="date" data-f="from" value="${esc(query.from || '')}"></label><label class="field">To<input type="date" data-f="to" value="${esc(query.to || '')}"></label><label class="field">Movement<select data-f="type"><option value="">All</option>${Object.entries(TXN).map(([k, v]) => `<option value="${k}" ${query.type === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div><div data-t></div>`;
  body.querySelectorAll('[data-f]').forEach((x) => x.addEventListener('change', () => { const v = (k) => body.querySelector(`[data-f=${k}]`).value; location.hash = `#/inventory/ledger${qs({ from: v('from'), to: v('to'), type: v('type') })}`; }));
  dataTable(body.querySelector('[data-t]'), {
    rows, rowClass: (t) => (t.voided ? 'muted-row' : ''), onRowClick: (t) => { location.hash = `#/inventory/material/${t.material_id}`; },
    columns: [
      { key: 'date', label: 'Date', type: 'date' }, { key: 'material_name', label: 'Material', render: (t) => `${esc(t.material_name)}${demoTag(t)}` },
      { key: 'type', label: 'Movement', render: (t) => `${esc(TXN[t.type] || t.type)}${t.voided ? ' <span class="tag bad">void</span>' : ''}` },
      { key: 'qty', label: 'Qty', type: 'num', render: (t) => `${t.qty > 0 ? '+' : ''}${n(t.qty)} ${esc(t.material_unit)}` },
      { key: 'total_cost', label: 'Value', type: 'money' }, { key: 'batch_code', label: 'Batch' }, { key: 'supplier_name', label: 'Supplier' }, { key: 'reference', label: 'Reference' },
    ],
  });
}

async function finishedTab(body) {
  const [rows, moves] = await Promise.all([GET('/api/finished'), GET('/api/finished/txns')]);
  const MOVE = { production: 'Production', sale: 'Shipped on order', return: 'Returned / restocked', adjustment: 'Adjustment', opening: 'Opening stock' };
  body.innerHTML = `<div class="daily-tools"><input type="search" placeholder="Find product or SKU" aria-label="Find product or SKU"><select aria-label="Stock filter"><option value="">All products</option><option value="low">Low or empty</option><option value="made">Made to order</option></select></div>
    <div data-stock class="card"></div>
    <details class="card"><summary>Stock history &amp; undo</summary><div data-m></div></details>`;
  const list=body.querySelector('[data-stock]');
  function display(){
    const q=body.querySelector('input').value.toLowerCase(), filter=body.querySelector('select').value;
    list.innerHTML=rows.filter(p=>p.sku!=='WEB-UNMAPPED' && (p.name+' '+p.sku).toLowerCase().includes(q) &&
      (!filter || (filter==='made'?p.availability==='made':p.available<=p.min_stock))).map(p=>`
      <div class="stock-row">
        <a class="with-swatch" href="#/products/${p.id}">${productThumb(p)}<span><b>${esc(p.name)}</b><small>${esc(p.sku)} · ${p.archived?'Archived':p.availability==='made'?'Made to order':p.availability==='off'?'Unavailable':'Ready stock'}</small></span></a>
        <div><b>${p.available} available</b> ${stockTag(p.stock_status)}<small>${p.reserved} reserved · Alert at ${p.min_stock}</small></div>
        <div class="stepper"><button data-stock-id="${p.id}" data-delta="-1" aria-label="Remove one ${esc(p.name)}" ${p.available<1?'disabled':''}>−</button>
        <button data-stock-id="${p.id}" data-delta="0" title="Edit physical count">${p.on_hand} on hand</button>
        <button data-stock-id="${p.id}" data-delta="1" aria-label="Add one ${esc(p.name)}">+</button></div>
      </div>`).join('') || '<p class="empty">No matching products.</p>';
  }
  body.querySelector('input').oninput=display;
  body.querySelector('select').onchange=display;
  display();
  list.onclick=async e=>{
    const b=e.target.closest('[data-stock-id]'); if(!b)return;
    const p=rows.find(x=>x.id===Number(b.dataset.stockId)), delta=Number(b.dataset.delta);
    async function change(qty,notes,date=today(),unit_cost=null){
      await POST('/api/finished/adjust',{product_id:p.id,qty,expected_count:p.on_hand,notes,date,unit_cost});
      invalidate('products');toast(p.name+' updated');await (await import('../main.js')).rerender();
    }
    if(delta){
      b.disabled=true;
      try{await change(delta,delta>0?'Added one from Inventory':'Removed one from Inventory');}
      catch(err){showError(err);b.disabled=false;}
      return;
    }
    openForm({title:p.name,values:{count:p.on_hand,date:today(),notes:'Physical count'},submitLabel:'Update count',
      fields:[{key:'count',label:'Total on hand including reserved',type:'number',step:1,min:p.reserved,required:true},
      {key:'date',type:'date',label:'Date',required:true},{key:'notes',label:'Reason',required:true},{key:'unit_cost',label:'Cost per added unit (optional)',type:'money',min:0}],
      async onSubmit(v,close){if(v.count!==p.on_hand) await change(v.count-p.on_hand,v.notes,v.date,v.unit_cost);close();}});
  };
  dataTable(body.querySelector('[data-m]'), {
    rows: moves, empty: 'No stock movements yet.', rowClass: (t) => (t.voided ? 'muted-row' : ''),
    columns: [
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'product_name', label: 'Product' },
      { key: 'type', label: 'Movement', render: (t) => `${esc(MOVE[t.type] || t.type)}${t.voided ? ' <span class="tag">void</span>' : ''}` },
      { key: 'qty', label: 'Units', type: 'num', dp: 0, render: (t) => `<span class="${t.qty < 0 ? 'neg' : 'pos'}">${t.qty > 0 ? '+' : ''}${n(t.qty, 0)}</span>` },
      { key: 'ref', label: 'Reference', render: (t) => (t.order_no ? `<a href="#/orders/${t.order_id}">${esc(t.order_no)}</a>` : t.batch_code ? `<a href="#/production/${t.batch_id}">${esc(t.batch_code)}</a>` : esc(t.notes || '')) },
      { key: 'undo', label: '', sort:false,render:t=>t.type==='adjustment'&&!t.voided?`<button data-undo="${t.id}">Undo</button>`:'' },
      { key: 'unit_cost', label: 'Unit cost', type: 'money' },
    ],
  });
  body.querySelector('[data-m]').onclick=async e=>{
    const b=e.target.closest('[data-undo]'); if(!b)return;
    if(!await confirmDialog({title:'Undo this adjustment?',message:'The original entry stays in history as void.',confirmLabel:'Undo'}))return;
    try{await POST('/api/finished/'+b.dataset.undo+'/undo');invalidate('products');toast('Adjustment undone');await (await import('../main.js')).rerender();}
    catch(err){showError(err);}
  };
}

async function suppliersTab(body) {
  const rows = await GET('/api/e/suppliers?archived=1');
  invalidate('suppliers');
  body.innerHTML = '<div class="actions" style="margin-bottom:10px"><button class="btn-primary" data-new>+ New supplier</button></div><div data-t></div>';
  const fields = [{ key: 'name', label: 'Name', required: true }, { key: 'contact_person', label: 'Contact person' }, { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email', type: 'email' }, { key: 'address', label: 'Address', type: 'textarea', wide: true }, { key: 'notes', label: 'Purchase notes', type: 'textarea', wide: true }];
  const form = (s) => openForm({ title: s ? `Edit ${s.name}` : 'New supplier', fields, values: s || {}, async onSubmit(v, close) { if (s) await PUT(`/api/e/suppliers/${s.id}`, v); else await POST('/api/e/suppliers', v); invalidate('suppliers'); close(); toast('Supplier saved.'); suppliersTab(body); } });
  dataTable(body.querySelector('[data-t]'), {
    rows, onRowClick: (s) => form(s), rowClass: (s) => (s.archived ? 'muted-row' : ''),
    columns: [{ key: 'name', label: 'Supplier', render: (s) => `<b>${esc(s.name)}</b>${demoTag(s)}${s.archived ? ' <span class="tag">archived</span>' : ''}` }, { key: 'contact_person', label: 'Contact' }, { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email' }, { key: 'notes', label: 'Notes' },
      { key: 'x', label: '', sort: false, render: (s) => `<button class="btn-sm" data-arch="${s.id}" data-a="${s.archived ? 0 : 1}">${s.archived ? 'Unarchive' : 'Archive'}</button>` }],
  });
  body.querySelector('[data-new]').addEventListener('click', () => form(null));
  body.onclick = async (e) => {
    const b = e.target.closest('[data-arch]'); if (!b) return;
    try { await POST(`/api/e/suppliers/${b.dataset.arch}/archive`, { archived: b.dataset.a === '1' }); suppliersTab(body); } catch (err) { showError(err); }
  };
}
