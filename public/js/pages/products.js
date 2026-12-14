// Products: list, create/edit, detail tabs (overview, costing, pricing, history, design versions, production).
import { computePricing } from '/shared/calc.js';
import {
  GET, POST, PUT, DEL, esc, inr, inrSigned, n, pct, date, ts, today, store, invalidate, toast, showError, openForm, confirmDialog, modal,
  dataTable, simpleTable, pageHead, statusTag, estTag, actualTag, demoTag, STATUS_LABEL, resizeImage, lineChart, signCls, qs,
  productThumb, stockTag,
} from '../core.js';
import { mountSheetEditor, showSheetSnapshot, changesTable } from './sheet-editor.js';

export async function render(el, parts, query) {
  if (parts[0] === 'new') { await renderList(el, {}); return openProductForm(null); }
  if (parts[0]) return renderDetail(el, Number(parts[0]), parts[1] || 'overview');
  return renderList(el, query);
}

const SORTS = { name: 'Name', newest: 'Newest', price: 'Price', stock: 'Stock available' };

async function renderList(el, query) {
  const rows = await GET('/api/products');
  const cats = [...new Set(rows.map((r) => r.category).filter(Boolean))].sort();
  const st = { q: query.q || '', status: query.status || '', category: query.category || '', sort: query.sort || 'name', archived: query.archived === '1' };
  el.innerHTML = `${pageHead('Product Catalogue', { sub: `${rows.filter((r) => !r.archived).length} products`, actions: '<button class="btn-primary" data-new>+ Add product</button>' })}
    <div class="filters">
      <label class="field grow">Search<input type="search" data-f="q" value="${esc(st.q)}" placeholder="Name, SKU, category…"></label>
      <label class="field">Category<select data-f="category"><option value="">All</option>${cats.map((c) => `<option ${st.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label class="field">Status<select data-f="status"><option value="">All</option>${Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}" ${st.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="field">Sort by<select data-f="sort">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${st.sort === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="check" style="margin-bottom:10px"><input type="checkbox" data-f="archived" ${st.archived ? 'checked' : ''}> Show archived</label>
    </div>
    <div class="pgrid" data-grid></div>`;
  const draw = () => {
    const q = st.q.toLowerCase();
    let list = rows.filter((r) => (st.archived || !r.archived) && (!st.status || r.status === st.status) && (!st.category || r.category === st.category)
      && (!q || [r.name, r.sku, r.category].some((v) => String(v || '').toLowerCase().includes(q))));
    const by = { name: (a, b) => a.name.localeCompare(b.name), newest: (a, b) => String(b.created_date).localeCompare(String(a.created_date)), price: (a, b) => (b.price ?? -1) - (a.price ?? -1), stock: (a, b) => b.available - a.available };
    list = [...list].sort(by[st.sort] || by.name);
    el.querySelector('[data-grid]').innerHTML = list.length ? list.map((r) => `<a class="pcard${r.archived ? ' archived' : ''}" href="#/products/${r.id}">
        <div class="pcard-img">${productThumb({ ...r, has_image: r.has_image }, 'pimg')}</div>
        <div class="pcard-body">
          <div class="pcard-name">${esc(r.name)}${demoTag(r)}</div>
          <div class="muted small"><span class="mono">${esc(r.sku)}</span>${r.category ? ` · ${esc(r.category)}` : ''}</div>
          <div class="pcard-price">${r.price !== null ? inr(r.price) : '<span class="muted small">No price set</span>'}</div>
          <div class="pcard-foot">${stockTag(r.stock_status)} <span class="small">${n(r.available, 0)} available${r.reserved ? ` · ${n(r.reserved, 0)} reserved` : ''}</span></div>
          <div class="pcard-foot">${statusTag(r.status)}</div>
        </div></a>`).join('')
      : `<div class="empty card" style="grid-column:1/-1">${rows.length ? 'No products match these filters.' : 'No products yet. Click “Add product” to add your first one.'}</div>`;
  };
  draw();
  const sync = () => history.replaceState(null, '', `#/products${qs({ q: st.q, status: st.status, category: st.category, sort: st.sort === 'name' ? '' : st.sort, archived: st.archived ? '1' : '' })}`);
  el.querySelectorAll('[data-f]').forEach((x) => x.addEventListener(x.type === 'search' ? 'input' : 'change', () => {
    st[x.dataset.f] = x.type === 'checkbox' ? x.checked : x.value; draw(); sync();
  }));
  el.querySelector('[data-new]').addEventListener('click', () => openProductForm(null));
}

const skuFrom = (name) => `${String(name || 'ITEM').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 18) || 'ITEM'}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`;

async function openProductForm(p) {
  const all = await store.products();
  const shop=(await store.settings()).shop;
  const cats=[...new Set([...all.map(r=>r.category),...(shop.categories||'').split(',').map(x=>x.trim())].filter(Boolean))].sort();
  let image = null; // only sent when a new main photo is chosen
  const fields = [
    { key: 'name', label: 'Product name', required: true },
    { key: 'sku', label: 'SKU / product ID', help: p ? 'Must be unique.' : 'Leave blank to create one from the name.' },
    { key: 'category', label: 'Category', placeholder: cats.length ? cats.slice(0, 3).join(', ') : 'Lamps, Organisers, Home decor…' },
    {key:'availability',label:'Availability',type:'select',blank:false,options:[['ready','Ready stock'],['made','Made to order'],['off','Unavailable']]},
    {key:'website_id',label:'Website product ID',help:'Keep this ID when changing a linked SKU.'},
    {key:'mrp',label:'MRP',type:'money',min:0},
    {key:'lead_days',label:'Production days',type:'number',step:1,min:0},
    {key:'colours',label:'Colours (comma separated)',placeholder:shop.colours||'White, Black'},
    {key:'variants',label:'Variants (comma separated)',placeholder:'Small, Large'},
    { key: 'selling_price', label: 'Selling price', type: 'money', min: 0, help: 'Pre-fills new orders.' },
    { key: 'min_stock', label: 'Low-stock level', type: 'number', min: 0, step: 1, help: 'Alert when available units reach this.' },
    { key: 'status', label: 'Status', type: 'select', blank: false, options: Object.entries(STATUS_LABEL) },
    { key: 'description', label: 'Description', type: 'textarea', wide: true },
    { html: `<div class="wide"><label class="field">${p ? 'Replace main photo' : 'Photo'}<input type="file" accept="image/*" data-image></label><div data-preview style="margin-top:6px">${p?.image ? `<img src="/api/products/${p.id}/photo?v=${encodeURIComponent(p.updated_at)}" class="thumb" style="width:80px;height:80px">` : ''}</div><span class="help muted small">Add more photos on the product page.</span></div>` },
    { key: 'created_date', label: 'Date added', type: 'date' },
    { key: 'target_margin_pct', label: 'Target margin (optional)', type: 'pct', min: 0, max: 99.99, help: 'Used by the costing tools.' },
  ];
  const m = openForm({
    title: p ? `Edit ${p.name}` : 'Add product',
    fields, values: p ? { ...p, image: undefined } : { status: 'active', created_date: today(), min_stock: 0 },
    submitLabel: p ? 'Save changes' : 'Add product',
    async onSubmit(v, close) {
      const body = { ...v, sku: v.sku || (p ? p.sku : skuFrom(v.name)), created_date: v.created_date || today(), min_stock: v.min_stock ?? 0 };
      if (image) body.image = image;
      const r = p ? await PUT(`/api/products/${p.id}`, body) : await POST('/api/products', body);
      invalidate('products');
      close();
      toast(p ? 'Product updated.' : 'Product added.');
      if (p) (await import('../main.js')).rerender(); else location.hash = `#/products/${r.id}`;
    },
  });
  m.el.querySelector('[name=category]').setAttribute('list','shop-categories');
  m.el.insertAdjacentHTML('beforeend',`<datalist id="shop-categories">${cats.map(c=>`<option value="${esc(c)}"></option>`).join('')}</datalist>`);
  m.el.addEventListener('change', async (e) => {
    if (e.target.matches('[data-image]') && e.target.files[0]) {
      try { image = await resizeImage(e.target.files[0], 1200); m.el.querySelector('[data-preview]').innerHTML = `<img src="${image}" class="thumb" style="width:80px;height:80px">`; } catch (err) { toast(err.message, 'error'); }
    }
  });
}

const TABS = [['overview', 'Overview'], ['costing', 'Costing'], ['pricing', 'Pricing'], ['history', 'History'], ['design', 'Design versions'], ['production', 'Production']];

async function renderDetail(el, id, tab) {
  const p = await GET(`/api/products/${id}`);
  const rev = p.revisions.find((r) => r.id === p.current_revision_id);
  el.innerHTML = `${pageHead(`${esc(p.name)}${demoTag(p)}`, {
    crumbs: `<a href="#/products">Product Catalogue</a> / <span class="mono">${esc(p.sku)}</span>`,
    sub: `${statusTag(p.status)} ${esc(p.category || '')} · design ${esc(rev?.version || '—')} · cost sheet v${p.current?.version_no ?? '—'}`,
    actions: `<button data-act="edit">Edit product</button><button data-act="dup">Duplicate</button>${p.archived ? '<button data-act="unarchive">Restore</button>' : '<button data-act="archive">Archive</button>'}<button class="btn-danger" data-act="delete">Delete</button>`,
  })}
  <nav class="tabs">${TABS.map(([k, l]) => `<a href="#/products/${id}/${k}" class="${tab === k ? 'active' : ''}">${l}</a>`).join('')}</nav>
  <div data-tab></div>`;
  el.querySelector('[data-act=edit]').addEventListener('click', () => openProductForm(p));
  el.querySelector('[data-act=dup]').addEventListener('click', async () => {
    openForm({
      title: `Duplicate ${p.name}`, fields: [{ key: 'sku', label: 'New SKU', required: true }, { key: 'name', label: 'New name', required: true }],
      values: { sku: `${p.sku}-COPY`, name: `${p.name} (copy)` }, submitLabel: 'Duplicate',
      intro: '<p class="muted small">Copies details, image and the current cost sheet into a new, independent product.</p>',
      async onSubmit(v, close) { const r = await POST(`/api/products/${id}/duplicate`, v); invalidate('products'); close(); toast('Product duplicated.'); location.hash = `#/products/${r.id}`; },
    });
  });
  el.querySelector('[data-act=archive], [data-act=unarchive]').addEventListener('click', async (e) => {
    const archiving = e.target.dataset.act === 'archive';
    if (!(await confirmDialog({ title: archiving ? 'Archive product?' : 'Unarchive product?', message: archiving ? 'Archived products are hidden from lists and dashboards but all costing history, batches and orders are kept.' : 'The product returns to “Ready to sell”.', confirmLabel: archiving ? 'Archive' : 'Unarchive' }))) return;
    try { await POST(`/api/products/${id}/archive`, { archived: archiving }); invalidate('products'); toast(archiving ? 'Archived.' : 'Unarchived.'); renderDetail(el, id, tab); } catch (err) { showError(err); }
  });
  el.querySelector('[data-act=delete]').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete product permanently?', message: 'This removes the product and all its cost sheet versions. Products with production, stock or orders cannot be deleted — archive them instead. The deletion is recorded in the audit log.', confirmLabel: 'Delete', danger: true, typeToConfirm: p.sku });
    if (!ok) return;
    try { await DEL(`/api/products/${id}?confirm=${encodeURIComponent(p.sku)}`); invalidate('products'); toast('Product deleted.'); location.hash = '#/products'; } catch (err) { showError(err); }
  });
  const box = el.querySelector('[data-tab]');
  const tabs = { overview: tabOverview, costing: tabCosting, pricing: tabPricing, history: tabHistory, design: tabDesign, production: tabProduction };
  await (tabs[tab] || tabOverview)(box, p, () => renderDetail(el, id, tab));
}

function tabOverview(box, p, reload) {
  const c = p.current?.result, live = p.live;
  const prices = live?.pricing || [];
  const max = Math.max(1, ...(c?.breakdown || []).map((x) => x.perUnit || 0));
  const photos = [...(p.image ? [{ main: true, src: `/api/products/${p.id}/photo?v=${encodeURIComponent(p.updated_at)}` }] : []), ...p.images.map((im) => ({ id: im.id, src: `/api/product-images/${im.id}` }))];
  box.innerHTML = `
  ${live && Math.abs(live.delta) > 0.004 ? `<div class="notice warn">Material prices have changed since the last costing save: cost is now <b>${inr(live.liveDirect)}</b> vs saved <b>${inr(live.savedDirect)}</b> (${inrSigned(live.delta)}). <a href="#/products/${p.id}/costing">Review and save a new version →</a></div>` : ''}
  <div class="grid g2">
    <div class="card">
      <div class="gallery">
        <div class="gallery-main">${photos.length ? `<img src="${photos[0].src}" alt="" data-main>` : '<div class="ph">No photo yet</div>'}</div>
        <div class="gallery-strip">${photos.map((ph, i) => `<button class="gthumb${i === 0 ? ' sel' : ''}" data-show="${esc(ph.src)}" title="${ph.main ? 'Main photo' : 'Photo'}"><img src="${ph.src}" alt=""></button>`).join('')}
          <label class="gthumb add" title="Add photo"><input type="file" accept="image/*" multiple data-add-photo hidden>+</label></div>
        <div class="actions small" data-photo-actions></div>
      </div>
      ${p.description ? `<p style="margin-top:14px">${esc(p.description)}</p>` : ''}
    </div>
    <div class="card"><dl class="kv">
      <dt>SKU</dt><dd class="mono">${esc(p.sku)}</dd><dt>Category</dt><dd>${esc(p.category || '—')}</dd>
      <dt>Status</dt><dd>${statusTag(p.status)}</dd>
      <dt>Selling price</dt><dd><b>${inr(p.price)}</b>${p.selling_price === null && p.price !== null ? ' <span class="muted small">from costing</span>' : ''}</dd>
      <dt>Product cost</dt><dd>${c ? `${inr(c.totals.directPerUnit)} ${estTag('per unit · costing v' + p.current.version_no)}` : '—'}</dd>
      <dt>Margin at this price</dt><dd>${c && p.price ? pct(((p.price - c.totals.directPerUnit) / p.price) * 100) : '—'}</dd>
      <dt>Available stock</dt><dd>${stockTag(p.stock.status)} <b>${n(p.stock.available, 0)}</b> available · ${n(p.stock.onHand, 0)} on hand${p.stock.reserved ? ` · ${n(p.stock.reserved, 0)} reserved` : ''}</dd>
      <dt>Low-stock level</dt><dd>${n(p.min_stock, 0)}</dd>
      <dt>Added</dt><dd>${date(p.created_date)}</dd>
    </dl><div class="actions" style="margin-top:14px"><button data-act2="edit">Edit product</button><a class="btn" href="#/orders/new?product=${p.id}">Create order</a><a class="btn" href="#/inventory/finished">Stock</a></div></div>
  </div>
  <div class="grid g2" style="margin-top:18px">
    <div class="card">
      <div class="card-head"><h3>Cost per saleable unit</h3>${estTag('Estimate · saved v' + (p.current?.version_no ?? '-'))}</div>
      ${c ? `${c.breakdown.filter((x) => x.perUnit > 0).map((x) => `<div style="margin-bottom:6px"><div class="result-row"><span class="k">${esc(x.label)}</span><span>${inr(x.perUnit)}</span></div><div class="bar ${x.classification}"><span style="width:${(x.perUnit / max) * 100}%"></span></div></div>`).join('')}
        <div class="result-row big"><span>Manufacturing cost</span><span>${inr(c.totals.directPerUnit)}</span></div>
        <div class="result-row"><span class="k">+ Allocated overhead</span><span>${inr(c.totals.overheadPerUnit)}</span></div>
        <div class="result-row"><span class="k">Full cost</span><span>${inr(c.totals.fullCostPerUnit)}</span></div>` : '<p class="muted">No cost sheet yet.</p>'}
    </div>
  </div>
  <div class="card"><div class="card-head"><h3>Pricing by channel</h3><span class="hint">At current catalogue prices and channel fees ${estTag()}</span></div>
    ${simpleTable([
      { label: 'Channel', render: (x) => `${esc(x.channelName)} ${x.channel.estimated ? estTag('Est. fees') : ''}` },
      { label: 'Actual price', type: 'money', render: (x) => inr(x.actualPrice) },
      { label: 'Recommended', render: (x) => inr(x.result.recommendedPrice) },
      { label: 'Break-even', render: (x) => inr(x.result.breakEvenPrice) },
      { label: 'Net profit / unit', render: (x) => (x.result.atActual ? `<span class="${signCls(x.result.atActual.netProfit)}">${inr(x.result.atActual.netProfit)}</span>` : '—') },
      { label: 'Margin', render: (x) => `${pct(x.result.atActual?.netMarginPct)} ${x.result.belowTarget ? '<span class="tag warn">below target</span>' : ''}` },
    ], prices, { empty: 'No channels enabled on this product — set prices on the Costing tab.' })}
  </div>`;
  const acts = box.querySelector('[data-photo-actions]');
  const showActions = (src) => {
    const ph = photos.find((x) => x.src === src);
    acts.innerHTML = ph && !ph.main ? `<button class="btn-sm" data-main-photo="${ph.id}">Make main photo</button><button class="btn-sm btn-danger" data-del-photo="${ph.id}">Remove photo</button>` : ph ? '<span class="muted small">Main photo · shown on the catalogue card</span>' : '';
  };
  if (photos.length) showActions(photos[0].src);
  box.addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.show) {
      box.querySelector('[data-main]').src = t.dataset.show;
      box.querySelectorAll('.gthumb').forEach((g) => g.classList.toggle('sel', g === t));
      showActions(t.dataset.show);
    }
    if (t.dataset.act2 === 'edit') openProductForm(p);
    try {
      if (t.dataset.mainPhoto) { await POST(`/api/product-images/${t.dataset.mainPhoto}/main`); invalidate('products'); toast('Main photo changed.'); reload(); }
      if (t.dataset.delPhoto && await confirmDialog({ title: 'Remove this photo?', message: 'The photo is deleted from this product.', confirmLabel: 'Remove', danger: true })) {
        await DEL(`/api/product-images/${t.dataset.delPhoto}`); toast('Photo removed.'); reload();
      }
    } catch (err) { showError(err); }
  });
  box.querySelector('[data-add-photo]').addEventListener('change', async (e) => {
    try {
      for (const f of e.target.files) await POST(`/api/products/${p.id}/images`, { image: await resizeImage(f, 1200) });
      invalidate('products'); toast('Photo added.'); reload();
    } catch (err) { showError(err); }
  });
}

async function tabCosting(box, p, reload) {
  const sheet = p.live?.sheet && p.current ? p.current.sheet : (await GET('/api/products/default-sheet'));
  box.innerHTML = '<div data-editor></div>';
  if (p.live && Math.abs(p.live.delta) > 0.004) box.insertAdjacentHTML('afterbegin', `<div class="notice warn">Catalogue prices changed since version ${p.current.version_no} was saved (${inrSigned(p.live.delta)} per unit). Click <b>Refresh prices</b> to load today's prices into the editor, then save a new version. Earlier versions stay in History.</div>`);
  await mountSheetEditor(box.querySelector('[data-editor]'), { product: p, sheet, title: `Cost sheet — editing from v${p.current?.version_no ?? 1}`, onSaved: () => reload() });
}

function tabPricing(box, p) {
  const live = p.live;
  if (!live) { box.innerHTML = '<p class="muted">No cost sheet yet.</p>'; return; }
  const draw = (qty) => live.pricing.map((x) => {
    const r = computePricing({ costs: { mfgCostPerUnit: live.result.totals.directPerUnit, overheadPerUnit: live.result.totals.overheadPerUnit, sellingPerUnit: live.result.totals.sellingPerUnit }, channel: x.channel, config: { ...(live.sheet.pricing?.config || {}), marginPct: x.marginPct }, actualPrice: x.actualPrice, orderQty: qty });
    const a = r.atActual || r.atRecommended;
    const row = (k, v, cls = '') => `<div class="result-row"><span class="k">${k}</span><span class="${cls}">${v}</span></div>`;
    return `<div class="card"><div class="card-head"><h3>${esc(x.channelName)}</h3>${x.channel.estimated ? estTag('Fees not verified') : '<span class="tag good">Fees verified</span>'}</div>
      ${r.issues.length ? `<ul class="issues">${r.issues.map((i) => `<li class="${i.level}">${esc(i.message)}</li>`).join('')}</ul>` : ''}
      ${row('Manufacturing cost / unit', inr(r.costs.mfgCostPerUnit))}${row('Allocated overhead / unit', inr(r.costs.overheadPerUnit))}${row('Fixed selling costs / unit', inr(r.costs.sellingPerUnit))}
      <hr>${row('Minimum viable price', inr(r.minViablePrice))}${row('Break-even price', inr(r.breakEvenPrice))}${row(`Target price (${pct(x.marginPct)} margin)`, inr(r.targetPrice))}${row('<b>Recommended price</b>', `<b>${inr(r.recommendedPrice)}</b>`)}
      ${row('Pre-fee price: markup method', inr(r.preFeePrice.markup))}${row('Pre-fee price: margin method', inr(r.preFeePrice.margin))}
      <hr><div class="muted small" style="margin-bottom:4px">${r.atActual ? `At actual price ${inr(r.actualPrice)}` : `No actual price set — showing recommended ${inr(r.recommendedPrice)}`}</div>
      ${a ? `${row('Customer pays', inr(a.customerPays))}${row('Tax', inr(a.tax))}${row('Net revenue', inr(a.netRevenue))}${row('Commission + payment fees', inr(a.commission + a.paymentFee + a.feeTax))}${row('Total selling & distribution', inr(a.sellingTotal))}
        ${row('Gross profit / unit', inr(a.grossProfit), signCls(a.grossProfit))}${row('Contribution / unit', inr(a.contribution), signCls(a.contribution))}${row('<b>Est. net profit / unit</b>', `<b>${inr(a.netProfit)}</b>`, signCls(a.netProfit))}
        ${row('Net margin', pct(a.netMarginPct))}${row('Markup on cost', pct(a.markupPct))}${row(`Profit for ${qty} unit order`, `<b>${inr(a.orderProfit)}</b>`, signCls(a.orderProfit))}` : ''}
      ${r.belowTarget ? '<div class="notice warn" style="margin-top:8px">Actual price is below the target price.</div>' : ''}${r.belowBreakEven ? '<div class="notice bad">Actual price is below break-even.</div>' : ''}
    </div>`;
  }).join('');
  box.innerHTML = `<div class="notice est">All figures are estimates from the cost sheet at today's catalogue prices and channel settings. Edit channel fees in <a href="#/pricing">Pricing</a>; edit prices on the Costing tab; try what-ifs in <a href="#/pricing/scenarios?product=${p.id}">Scenarios</a>.</div>
    <div class="filters"><label class="field">Order quantity<input type="number" min="1" step="1" value="1" data-qty></label></div>
    <div class="grid g3" data-cards>${draw(1)}</div>`;
  box.querySelector('[data-qty]').addEventListener('input', (e) => { box.querySelector('[data-cards]').innerHTML = draw(Math.max(1, Number(e.target.value) || 1)); });
  if (!live.pricing.length) box.querySelector('[data-cards]').innerHTML = '<p class="muted">No channels enabled. Tick channels in the Costing tab’s Selling price section.</p>';
}

function tabHistory(box, p, reload) {
  const versions = [...p.sheets].reverse();
  const chans = [...new Set(p.sheets.flatMap((s) => s.prices.filter((x) => x.actualPrice).map((x) => x.channelName)))];
  const series = [
    { label: 'Manufacturing cost', points: versions.map((s) => ({ x: `v${s.version_no}`, y: s.totals?.directPerUnit })) },
    { label: 'Full cost', points: versions.map((s) => ({ x: `v${s.version_no}`, y: s.totals?.fullCostPerUnit })) },
    ...chans.slice(0, 2).map((c) => ({ label: `${c} price`, points: versions.map((s) => ({ x: `v${s.version_no}`, y: s.prices.find((x) => x.channelName === c)?.actualPrice ?? null })) })),
  ];
  const first = versions[0]?.totals?.directPerUnit, last = versions[versions.length - 1]?.totals?.directPerUnit;
  box.innerHTML = `
  <div class="grid g2">
    <div class="card"><div class="card-head"><h3>Cost &amp; price over versions</h3>${first !== undefined ? `<span class="hint">Since the original: <b class="${last > first ? 'neg' : 'pos'}">${inrSigned(last - first)}</b> (${pct(first ? ((last - first) / first) * 100 : null)})</span>` : ''}</div>${lineChart(series)}</div>
    <div class="card"><div class="card-head"><h3>Compare two versions</h3></div><p class="muted small">Tick two versions in the table below, then compare.</p><button data-compare disabled>Compare selected</button></div>
  </div>
  <div class="card"><div class="card-head"><h3>Cost sheet versions</h3><span class="hint">Every save is kept. Restoring creates a new version.</span></div>
    ${simpleTable([
      { label: '', render: (s) => `<input type="checkbox" data-pick="${s.id}" aria-label="Select version ${s.version_no}">` },
      { label: 'Version', render: (s) => `<b>v${s.version_no}</b>${s.version_no === p.current.version_no ? ' <span class="tag good">current</span>' : ''}${s.restored_from ? ' <span class="tag">restored</span>' : ''}` },
      { label: 'Saved', render: (s) => ts(s.saved_at) },
      { label: 'Design', render: (s) => esc(p.revisions.find((r) => r.id === s.revision_id)?.version || '—') },
      { label: 'Reason', render: (s) => `${esc(s.note || '')}${s.change_count ? ` <span class="muted small">(${s.change_count} changes)</span>` : ''}` },
      { label: 'Mfg cost', type: 'money', render: (s) => inr(s.totals?.directPerUnit) },
      { label: 'Full cost', type: 'money', render: (s) => inr(s.totals?.fullCostPerUnit) },
      { label: 'Prices', render: (s) => s.prices.filter((x) => x.actualPrice).map((x) => `${esc(x.channelName)} ${inr(x.actualPrice)}`).join('<br>') || '<span class="muted">—</span>' },
      { label: '', render: (s) => `<button class="btn-sm" data-view="${s.id}">View</button> ${s.version_no !== p.current.version_no ? `<button class="btn-sm" data-restore="${s.id}" data-v="${s.version_no}">Restore</button>` : ''}` },
    ], p.sheets)}
  </div>
  <div class="card"><div class="card-head"><h3>Audit trail</h3></div>
    ${simpleTable([
      { label: 'When', render: (a) => ts(a.ts) }, { label: 'Record', render: (a) => esc(a.entity.replace('_', ' ')) }, { label: 'Action', render: (a) => esc(a.action) },
      { label: 'Note', render: (a) => esc(a.note || '') },
      { label: 'Changes', render: (a) => (Array.isArray(a.changes) && a.changes.length ? `<button class="btn-sm" data-audit="${a.id}">${a.changes.length} field${a.changes.length === 1 ? '' : 's'}</button>` : '') },
    ], p.audit)}
  </div>`;
  const picks = () => [...box.querySelectorAll('[data-pick]:checked')].map((x) => Number(x.dataset.pick));
  box.addEventListener('change', (e) => { if (e.target.matches('[data-pick]')) box.querySelector('[data-compare]').disabled = picks().length !== 2; });
  box.querySelector('[data-compare]').addEventListener('click', async () => {
    const [a, b] = picks().sort((x, y) => x - y);
    try {
      const r = await GET(`/api/sheets/compare?a=${a}&b=${b}`);
      const ta = r.a.result.totals, tb = r.b.result.totals;
      modal({ title: `Compare v${r.a.version_no} → v${r.b.version_no}`, wide: true, body: `<div class="kpis" style="margin-bottom:12px">${[['Manufacturing', ta.directPerUnit, tb.directPerUnit], ['Overhead', ta.overheadPerUnit, tb.overheadPerUnit], ['Full cost', ta.fullCostPerUnit, tb.fullCostPerUnit]].map(([l, x, y]) => `<div class="kpi"><div class="label">${l}</div><div class="value">${inr(y)}</div><div class="foot">was ${inr(x)} · <span class="${y > x ? 'neg' : 'pos'}">${inrSigned(y - x)}</span></div></div>`).join('')}</div>${changesTable(r.changes)}` });
    } catch (e) { showError(e); }
  });
  box.addEventListener('click', async (e) => {
    const v = e.target.closest('[data-view]'), rs = e.target.closest('[data-restore]'), au = e.target.closest('[data-audit]');
    if (v) { const s = await GET(`/api/sheets/${v.dataset.view}`); showSheetSnapshot(s, `Cost sheet v${s.version_no}`); }
    if (au) { const a = p.audit.find((x) => x.id === Number(au.dataset.audit)); modal({ title: `${a.entity} ${a.action}`, wide: true, body: `<p class="muted">${ts(a.ts)} · ${esc(a.note || '')}</p>${changesTable(a.changes)}` }); }
    if (rs) {
      const reason = await confirmDialog({ title: `Restore version ${rs.dataset.v}?`, message: 'The inputs of that version are saved as a new current version. Nothing is deleted.', confirmLabel: 'Restore', reason: true });
      if (!reason) return;
      try { await POST(`/api/sheets/${rs.dataset.restore}/restore`, { note: reason }); invalidate('products'); toast('Restored as a new version.'); reload(); } catch (err) { showError(err); }
    }
  });
}

async function tabDesign(box, p, reload) {
  const cmp = await GET(`/api/products/${p.id}/revisions/compare`);
  box.innerHTML = `<div class="card"><div class="card-head"><h3>Design versions</h3><button class="btn-primary" data-new-rev>+ New design version</button></div>
    <p class="muted small">Each design version keeps its own print settings, cost sheet and pricing. Orders and batches remember the design version they used.</p>
    ${simpleTable([
      { label: 'Version', render: (r) => `<b>${esc(r.version)}</b>${r.revision_id === p.current_revision_id ? ' <span class="tag good">current</span>' : ''}` },
      { label: 'Date', render: (r) => date(r.date) },
      { label: 'Print time / job', render: (r) => (r.print_hours !== null ? `${n(r.print_hours)} h` : '—') },
      { label: 'Units / job', render: (r) => (r.units_per_job !== null ? `${r.saleable_units} of ${r.units_per_job}` : '—') },
      { label: 'Filament / unit', render: (r) => (r.grams_per_unit !== null ? `${n(r.grams_per_unit, 1)} g` : '—') },
      { label: 'Mfg cost', type: 'money', render: (r) => inr(r.direct_cost) },
      { label: 'Full cost', type: 'money', render: (r) => inr(r.full_cost) },
      { label: 'Price', render: (r) => `${inr(r.actual_price ?? r.recommended_price)} <span class="muted small">${esc(r.channel || '')}</span>` },
      { label: 'Est. margin', render: (r) => pct(r.est_margin_pct) },
      { label: 'Notes', render: (r) => `${esc(r.notes || '')}${r.print_settings ? `<div class="muted small">${esc(r.print_settings)}</div>` : ''}` },
    ], cmp)}
  </div>`;
  box.querySelector('[data-new-rev]').addEventListener('click', () => openForm({
    title: 'New design version',
    intro: '<p class="muted small">The current cost sheet is copied to the new version so you can adjust print time, filament and yield.</p>',
    fields: [{ key: 'version', label: 'Version label', required: true, placeholder: 'v2' }, { key: 'date', label: 'Date', type: 'date', required: true }, { key: 'print_settings', label: 'Print settings', type: 'textarea', wide: true }, { key: 'notes', label: 'What changed (improvements / defects fixed)', type: 'textarea', wide: true }],
    values: { date: today(), version: `v${p.revisions.length + 1}` },
    async onSubmit(v, close) { await POST(`/api/products/${p.id}/revisions`, v); close(); toast('Design version created — update its costing next.'); location.hash = `#/products/${p.id}/costing`; },
  }));
  void reload;
}

function tabProduction(box, p) {
  box.innerHTML = `<div class="card"><div class="card-head"><h3>Production batches</h3><a class="btn" href="#/production/new?product=${p.id}">+ New batch</a></div>
    ${simpleTable([
      { label: 'Batch', render: (b) => `<a href="#/production/${b.id}">${esc(b.batch_code)}</a>` }, { label: 'Date', render: (b) => date(b.date) },
      { label: 'Status', render: (b) => `<span class="tag ${b.status === 'completed' ? 'actual' : b.status === 'voided' ? 'bad' : ''}">${esc(b.status)}</span>` },
      { label: 'Started', type: 'num', render: (b) => b.units_started }, { label: 'Failed', type: 'num', render: (b) => b.units_failed }, { label: 'Accepted', type: 'num', render: (b) => b.units_accepted },
      { label: 'Actual cost / unit', render: (b) => inr(b.cost_per_unit) }, { label: 'Estimate / unit', render: (b) => inr(b.estimated_unit_cost) },
      { label: 'Variance', render: (b) => (b.cost_per_unit && b.estimated_unit_cost ? `<span class="${b.cost_per_unit > b.estimated_unit_cost ? 'neg' : 'pos'}">${pct((b.cost_per_unit / b.estimated_unit_cost - 1) * 100)}</span>` : '—') },
    ], p.batches, { empty: 'No batches recorded for this product.' })}</div>`;
}
