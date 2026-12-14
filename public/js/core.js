// Shared UI helpers: API client, formatting, forms, tables, modals, toasts, cache.

// ---------------------------------------------------------------- api
export class ApiError extends Error {
  constructor(status, data) { super(data?.error || `Request failed (${status})`); this.status = status; this.errors = data?.errors || []; }
}
export async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'taksa' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (res.status === 401 && path !== '/api/login') { window.dispatchEvent(new CustomEvent('taksa:login')); }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}
export const GET = (p) => api('GET', p);
export const POST = (p, b = {}) => api('POST', p, b);
export const PUT = (p, b) => api('PUT', p, b);
export const DEL = (p) => api('DELETE', p);
export function qs(obj) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj || {})) if (v !== null && v !== undefined && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}
export function download(path) {
  const a = document.createElement('a');
  a.href = path; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
}

// ---------------------------------------------------------------- formatting
const inrFmt = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const numFmt = (dp) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: dp, minimumFractionDigits: 0 });
export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export const inr = (v) => (isNum(v) ? inrFmt.format(v) : '—');
export const inrSigned = (v) => (isNum(v) ? `${v > 0 ? '+' : ''}${inrFmt.format(v)}` : '—');
export const n = (v, dp = 2) => (isNum(v) ? numFmt(dp).format(v) : '—');
export const pct = (v, dp = 1) => (isNum(v) ? `${numFmt(dp).format(v)}%` : '—');
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const date = (iso) => { if (!iso) return '—'; const [y, m, d] = iso.slice(0, 10).split('-'); return `${Number(d)} ${months[Number(m) - 1]} ${y}`; };
export const ts = (iso) => (iso ? `${date(iso)} ${new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : '—');
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
export const daysAgo = (d) => new Date(Date.now() - d * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
export const monthStart = () => `${today().slice(0, 7)}-01`;
export function esc(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export const signCls = (v) => (isNum(v) ? (v < 0 ? 'neg' : v > 0 ? 'pos' : '') : '');
export const STATUS_LABEL = { designing: 'Designing', testing: 'Testing', ready: 'Ready to sell', active: 'Active', archived: 'Archived' };
export const STATUS_TAG = { designing: 'info', testing: 'warn', ready: 'good', active: 'actual', archived: '' };
export const statusTag = (s) => `<span class="tag ${STATUS_TAG[s] || ''}">${esc(STATUS_LABEL[s] || s)}</span>`;
export const estTag = (label = 'Estimate') => `<span class="tag est" title="Calculated from cost sheets and settings, not from recorded transactions">${esc(label)}</span>`;
export const actualTag = (label = 'Actual') => `<span class="tag actual" title="From recorded orders, batches and expenses">${esc(label)}</span>`;
export const demoTag = (row) => (row?.is_demo ? ' <span class="tag demo">DEMO</span>' : '');

// ---------------------------------------------------------------- toasts
export function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? 7000 : 3500);
}
export function showError(e) {
  console.error(e);
  const extra = e.errors?.length ? ` ${e.errors.slice(0, 3).map((x) => x.message).join(' ')}` : '';
  toast(`${e.message}${extra}`, 'error');
}

// ---------------------------------------------------------------- modal
export function modal({ title, body, foot = '', wide = false, onMount }) {
  const root = document.getElementById('modal-root');
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>
    <div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div>`;
  root.appendChild(back);
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  back.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  const el = back.querySelector('.modal');
  onMount?.(el, close);
  setTimeout(() => el.querySelector('input:not([type=hidden]), select, textarea')?.focus(), 30);
  return { el, close };
}
export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false, typeToConfirm = null, reason = false }) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title,
      body: `<p>${message}</p>${reason ? `<label class="field">Reason (kept in the audit trail)<textarea data-reason required></textarea></label>` : ''}${typeToConfirm ? `<label class="field">Type <b>${esc(typeToConfirm)}</b> to confirm<input data-type autocomplete="off"></label>` : ''}`,
      foot: `<button data-close>Cancel</button><button class="${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${esc(confirmLabel)}</button>`,
      onMount(el, close) {
        el.querySelector('[data-ok]').addEventListener('click', () => {
          const r = el.querySelector('[data-reason]');
          const t = el.querySelector('[data-type]');
          if (r && !r.value.trim()) { r.classList.add('invalid'); r.focus(); return; }
          if (t && t.value.trim() !== typeToConfirm) { t.classList.add('invalid'); t.focus(); return; }
          done = true; close(); resolve(reason ? r.value.trim() : true);
        });
        const obs = new MutationObserver(() => { if (!el.isConnected) { obs.disconnect(); if (!done) resolve(false); } });
        obs.observe(document.getElementById('modal-root'), { childList: true });
      },
    });
    void m;
  });
}

// ---------------------------------------------------------------- forms
// field: { key, label, type: text|number|money|pct|date|select|checkbox|textarea|email, options: [[v,l]], help, unit, step, min, wide, required, placeholder }
export function fieldHtml(f, value) {
  const id = `f_${f.key.replace(/\W/g, '_')}_${Math.random().toString(36).slice(2, 7)}`;
  const v = value ?? (f.default ?? '');
  const req = f.required ? ' required' : '';
  const help = f.help ? `<span class="help">${f.help}</span>` : '';
  const cls = f.wide ? ' wide' : '';
  if (f.type === 'checkbox') return `<label class="check${cls}"><input type="checkbox" name="${esc(f.key)}" ${value ? 'checked' : ''}> ${esc(f.label)}${f.help ? `<span class="muted small">— ${f.help}</span>` : ''}</label>`;
  let input;
  if (f.type === 'select') {
    input = `<select id="${id}" name="${esc(f.key)}"${req}>${f.blank !== false ? `<option value="">${esc(f.blank || '—')}</option>` : ''}${(f.options || []).map(([ov, ol]) => `<option value="${esc(ov)}" ${String(ov) === String(v) ? 'selected' : ''}>${esc(ol)}</option>`).join('')}</select>`;
  } else if (f.type === 'textarea') {
    input = `<textarea id="${id}" name="${esc(f.key)}" placeholder="${esc(f.placeholder || '')}"${req}>${esc(v)}</textarea>`;
  } else {
    const t = ['number', 'money', 'pct'].includes(f.type) ? 'number' : f.type || 'text';
    const step = f.step ?? (f.type === 'money' ? '0.01' : t === 'number' ? 'any' : undefined);
    const unit = f.unit ?? (f.type === 'money' ? '₹' : f.type === 'pct' ? '%' : null);
    const inp = `<input id="${id}" type="${t}" name="${esc(f.key)}" value="${esc(v)}"${step ? ` step="${step}"` : ''}${f.min !== undefined ? ` min="${f.min}"` : ''}${f.max !== undefined ? ` max="${f.max}"` : ''} placeholder="${esc(f.placeholder || '')}"${req}${f.readonly ? ' readonly' : ''}>`;
    input = unit ? `<div class="unit-input">${inp}<span>${esc(unit)}</span></div>` : inp;
  }
  return `<label class="field${cls}" for="${id}">${esc(f.label)}${f.required ? ' *' : ''}${input}${help}<span class="err" data-err="${esc(f.key)}"></span></label>`;
}
export const formHtml = (fields, values = {}) => `<div class="form-grid">${fields.map((f) => (f.html ? f.html : fieldHtml(f, values[f.key]))).join('')}</div>`;
export function readForm(el, fields) {
  const out = {};
  for (const f of fields) {
    if (f.html) continue;
    const inp = el.querySelector(`[name="${CSS.escape(f.key)}"]`);
    if (!inp) continue;
    if (f.type === 'checkbox') out[f.key] = inp.checked;
    else if (['number', 'money', 'pct'].includes(f.type)) out[f.key] = inp.value === '' ? null : Number(inp.value);
    else out[f.key] = inp.value === '' ? null : inp.value;
  }
  return out;
}
export function validateForm(el, fields, values) {
  clearErrors(el);
  const errs = [];
  for (const f of fields) {
    if (f.html) continue;
    const v = values[f.key];
    if (f.required && (v === null || v === '' || v === undefined)) errs.push({ field: f.key, message: `${f.label} is required.` });
    else if (['number', 'money', 'pct'].includes(f.type) && v !== null && v !== undefined) {
      if (!Number.isFinite(v)) errs.push({ field: f.key, message: 'Enter a number.' });
      else if (f.min !== undefined && v < f.min) errs.push({ field: f.key, message: `Must be at least ${f.min}.` });
      else if (f.max !== undefined && v > f.max) errs.push({ field: f.key, message: `Must be at most ${f.max}.` });
    }
  }
  showFieldErrors(el, errs);
  return errs.length === 0;
}
export function clearErrors(el) {
  el.querySelectorAll('.invalid').forEach((x) => x.classList.remove('invalid'));
  el.querySelectorAll('[data-err]').forEach((x) => { x.textContent = ''; });
  el.querySelectorAll('.form-error').forEach((x) => x.remove());
}
export function showFieldErrors(el, errors = []) {
  let unmatched = [];
  for (const e of errors) {
    const slot = el.querySelector(`[data-err="${CSS.escape(e.field || '')}"]`);
    const inp = el.querySelector(`[name="${CSS.escape(e.field || '')}"], [data-path="${CSS.escape(e.field || '')}"]`);
    if (inp) inp.classList.add('invalid');
    if (slot) slot.textContent = e.message; else unmatched.push(e.message);
  }
  if (unmatched.length) {
    const box = document.createElement('ul');
    box.className = 'issues form-error';
    box.innerHTML = unmatched.map((m) => `<li class="error">${esc(m)}</li>`).join('');
    el.prepend(box);
  }
}
/** Modal form. onSubmit(values) may throw ApiError; field errors are shown inline. */
export function openForm({ title, fields, values = {}, submitLabel = 'Save', onSubmit, intro = '', wide = false, extraFoot = '' }) {
  return modal({
    title, wide,
    body: `${intro}<form novalidate>${formHtml(fields, values)}<button type="submit" hidden></button></form>`,
    foot: `${extraFoot}<button data-close>Cancel</button><button class="btn-primary" data-submit>${esc(submitLabel)}</button>`,
    onMount(el, close) {
      const form = el.querySelector('form');
      const submit = async (ev) => {
        ev?.preventDefault();
        const v = readForm(form, fields);
        if (!validateForm(form, fields, v)) return;
        const btn = el.querySelector('[data-submit]');
        btn.disabled = true;
        try { await onSubmit(v, close, el); } catch (e) {
          if (e instanceof ApiError) { showFieldErrors(form, e.errors.length ? e.errors : [{ message: e.message }]); } else showError(e);
        } finally { btn.disabled = false; }
      };
      form.addEventListener('submit', submit);
      el.querySelector('[data-submit]').addEventListener('click', submit);
    },
  });
}

// ---------------------------------------------------------------- tables
/**
 * Interactive table with search, sorting and pagination.
 * columns: [{ key, label, type: text|money|num|pct|date|bool, render(row), sortValue(row), cls }]
 */
export function dataTable(container, { columns, rows, pageSize = 25, search = true, onRowClick, empty = 'Nothing here yet.', tools = '', rowClass, footer }) {
  const st = { q: '', sort: null, dir: 1, page: 0 };
  const val = (r, c) => (c.sortValue ? c.sortValue(r) : r[c.key]);
  const cell = (r, c) => {
    if (c.render) return c.render(r);
    const v = r[c.key];
    switch (c.type) {
      case 'money': return inr(v);
      case 'num': return n(v, c.dp ?? 2);
      case 'pct': return pct(v);
      case 'date': return date(v);
      case 'bool': return v ? 'Yes' : '';
      default: return esc(v ?? '');
    }
  };
  const isNumType = (c) => ['money', 'num', 'pct'].includes(c.type) || c.align === 'right';
  function draw() {
    let list = rows;
    if (st.q) {
      const q = st.q.toLowerCase();
      list = list.filter((r) => columns.some((c) => { const v = val(r, c); return v !== null && v !== undefined && String(v).toLowerCase().includes(q); }));
    }
    if (st.sort) {
      const c = columns.find((x) => x.key === st.sort);
      list = [...list].sort((a, b) => {
        const x = val(a, c), y = val(b, c);
        if (x === y) return 0;
        if (x === null || x === undefined || x === '') return 1;
        if (y === null || y === undefined || y === '') return -1;
        return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true })) * st.dir;
      });
    }
    const pages = Math.max(1, Math.ceil(list.length / pageSize));
    st.page = Math.min(st.page, pages - 1);
    const shown = list.slice(st.page * pageSize, st.page * pageSize + pageSize);
    container.querySelector('[data-tbody]').innerHTML = shown.length
      ? shown.map((r, i) => `<tr data-i="${rows.indexOf(r)}" class="${onRowClick ? 'clickable' : ''} ${rowClass ? rowClass(r) : ''}">${columns.map((c) => `<td class="${isNumType(c) ? 'num' : ''} ${c.cls || ''}">${cell(r, c)}</td>`).join('')}</tr>`).join('')
      : `<tr><td colspan="${columns.length}"><div class="empty">${empty}</div></td></tr>`;
    container.querySelector('[data-pager]').innerHTML = list.length > pageSize
      ? `${st.page * pageSize + 1}–${Math.min(list.length, (st.page + 1) * pageSize)} of ${list.length} <button class="btn-sm" data-prev ${st.page === 0 ? 'disabled' : ''}>‹</button><button class="btn-sm" data-next ${st.page >= pages - 1 ? 'disabled' : ''}>›</button>`
      : list.length ? `${list.length} row${list.length === 1 ? '' : 's'}` : '';
    container.querySelectorAll('th[data-k]').forEach((th) => { th.querySelector('.arrow').textContent = th.dataset.k === st.sort ? (st.dir > 0 ? ' ▲' : ' ▼') : ''; });
  }
  container.innerHTML = `${search || tools ? `<div class="table-tools">${search ? '<input type="search" placeholder="Filter rows…" data-q aria-label="Filter rows">' : '<span></span>'}<div class="actions">${tools}</div></div>` : ''}
    <div class="table-wrap"><table><thead><tr>${columns.map((c) => `<th class="${c.sort === false ? '' : 'sortable'} ${isNumType(c) ? 'num' : ''}" ${c.sort === false ? '' : `data-k="${esc(c.key)}"`}>${esc(c.label)}<span class="arrow"></span></th>`).join('')}</tr></thead><tbody data-tbody></tbody>${footer ? `<tfoot>${footer}</tfoot>` : ''}</table><div class="pager" data-pager></div></div>`;
  container.querySelector('[data-q]')?.addEventListener('input', (e) => { st.q = e.target.value; st.page = 0; draw(); });
  container.querySelectorAll('th[data-k]').forEach((th) => th.addEventListener('click', () => { if (st.sort === th.dataset.k) st.dir *= -1; else { st.sort = th.dataset.k; st.dir = 1; } draw(); }));
  container.querySelector('[data-pager]').addEventListener('click', (e) => { if (e.target.matches('[data-prev]')) { st.page--; draw(); } if (e.target.matches('[data-next]')) { st.page++; draw(); } });
  if (onRowClick) container.querySelector('[data-tbody]').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-i]'); if (tr && !e.target.closest('button, a, input, select')) onRowClick(rows[Number(tr.dataset.i)], e); });
  draw();
  return { redraw: draw, setRows(r) { rows = r; draw(); } };
}
export function simpleTable(columns, rows, { empty = 'Nothing here yet.', cls = '' } = {}) {
  const isNumType = (c) => ['money', 'num', 'pct'].includes(c.type);
  const cell = (r, c) => (c.render ? c.render(r) : c.type === 'money' ? inr(r[c.key]) : c.type === 'pct' ? pct(r[c.key]) : c.type === 'num' ? n(r[c.key], c.dp ?? 2) : c.type === 'date' ? date(r[c.key]) : esc(r[c.key] ?? ''));
  return `<div class="table-wrap"><table class="${cls}"><thead><tr>${columns.map((c) => `<th class="${isNumType(c) ? 'num' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map((r) => `<tr class="${r._cls || ''}">${columns.map((c) => `<td class="${isNumType(c) ? 'num' : ''}">${cell(r, c)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${columns.length}"><div class="empty">${empty}</div></td></tr>`}</tbody></table></div>`;
}

// ---------------------------------------------------------------- cache
const cache = new Map();
export async function cached(key, path) {
  if (!cache.has(key)) cache.set(key, GET(path).catch((e) => { cache.delete(key); throw e; }));
  return cache.get(key);
}
export const invalidate = (...keys) => { if (!keys.length) cache.clear(); else keys.forEach((k) => cache.delete(k)); };
export const store = {
  settings: () => cached('settings', '/api/settings'),
  channels: () => cached('channels', '/api/e/sales_channels'),
  materials: () => cached('materials', '/api/materials'),
  printers: () => cached('printers', '/api/e/printers'),
  tariffs: () => cached('tariffs', '/api/e/tariffs'),
  categories: () => cached('categories', '/api/e/cost_categories'),
  suppliers: () => cached('suppliers', '/api/e/suppliers'),
  products: () => cached('products', '/api/products'),
};

// Mirror of server channelToCalc so the editor prices channels instantly.
export function channelToCalc(c) {
  return {
    channelId: c.id, channelName: c.name, kind: c.kind, commissionPct: c.commission_pct, paymentFeePct: c.payment_fee_pct, feeTaxPct: c.fee_tax_pct,
    fixedFeePerOrder: c.fixed_fee_per_order, shippingPerOrder: c.shipping_per_order, packagingPerUnit: c.packaging_per_unit,
    promoPerUnit: c.promo_per_unit, discountPct: c.discount_pct, taxMode: c.tax_mode, gstPct: c.gst_pct, feeBase: c.fee_base,
    unitsPerOrder: c.units_per_order, targetMarginPct: c.target_margin_pct, estimated: !c.verified,
  };
}

// ---------------------------------------------------------------- misc
export function debounce(fn, ms = 250) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
export function getPath(obj, path) { return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
export function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  keys.slice(0, -1).forEach((k, i) => { if (o[k] === undefined || o[k] === null) o[k] = /^\d+$/.test(keys[i + 1]) ? [] : {}; o = o[k]; });
  o[keys[keys.length - 1]] = value;
}
export function resizeImage(file, max = 800, quality = 0.82, type = 'image/jpeg') {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) return reject(new Error('Choose an image file.'));
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL(type, quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image.')); };
    img.src = url;
  });
}
export function lineChart(series, { height = 160, money = true } = {}) {
  // series: [{ label, points: [{x: label, y: number}] , cls }]
  const all = series.flatMap((s) => s.points.map((p) => p.y)).filter(isNum);
  if (!all.length || series[0].points.length < 2) return '<div class="muted small">Not enough history to chart yet.</div>';
  const w = 600, h = height, pad = 34;
  const min = Math.min(...all), max = Math.max(...all);
  const lo = min - (max - min) * 0.1 || min * 0.9, hi = max + (max - min) * 0.1 || max * 1.1 || 1;
  const xs = series[0].points.length;
  const X = (i) => pad + (i * (w - pad - 10)) / (xs - 1);
  const Y = (v) => h - 20 - ((v - lo) / (hi - lo || 1)) * (h - 34);
  const colors = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)'];
  const ticks = [lo, (lo + hi) / 2, hi];
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Trend chart">
    ${ticks.map((t) => `<line class="gridline" x1="${pad}" x2="${w - 10}" y1="${Y(t)}" y2="${Y(t)}"/><text x="2" y="${Y(t) + 3}">${money ? '₹' : ''}${Math.round(t)}</text>`).join('')}
    ${series[0].points.map((p, i) => `<text x="${X(i)}" y="${h - 4}" text-anchor="middle">${esc(p.x)}</text>`).join('')}
    ${series.map((s, si) => { const pts = s.points.map((p, i) => (isNum(p.y) ? `${X(i)},${Y(p.y)}` : null)).filter(Boolean); return `<polyline fill="none" style="stroke:${colors[si % 4]}" stroke-width="2" points="${pts.join(' ')}"/>${s.points.map((p, i) => (isNum(p.y) ? `<circle cx="${X(i)}" cy="${Y(p.y)}" r="3" style="fill:${colors[si % 4]}"><title>${esc(s.label)} ${esc(p.x)}: ${money ? inr(p.y) : p.y}</title></circle>` : '')).join('')}`; }).join('')}
  </svg><div class="chip-row small">${series.map((s, si) => `<span><span style="color:${colors[si % 4]}">●</span> ${esc(s.label)}</span>`).join('')}</div>`;
}
export function pageHead(title, { sub = '', crumbs = '', actions = '' } = {}) {
  return `<div class="page-head"><div>${crumbs ? `<div class="crumbs">${crumbs}</div>` : ''}<h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div><div class="actions">${actions}</div></div>`;
}
export const opts = (rows, label = (r) => r.name, value = (r) => r.id) => rows.map((r) => [value(r), label(r)]);

// ---------------------------------------------------------------- catalogue, orders, stock
export const photoUrl = (p) => (p.has_image || p.image ? `/api/products/${p.id}/photo?v=${encodeURIComponent(p.updated_at || '')}` : null);
export const productThumb = (p, cls = 'thumb') => { const u = photoUrl(p); return u ? `<img class="${cls}" src="${u}" alt="" loading="lazy">` : `<span class="${cls} ph" aria-hidden="true"></span>`; };
export const ORDER_STATUS = { pending: 'Pending', confirmed: 'Confirmed', processing: 'Processing', shipped: 'Shipped', delivered: 'Delivered', cancelled: 'Cancelled', returned: 'Returned' };
const ORDER_TAG = { pending: '', confirmed: 'info', processing: 'est', shipped: 'warn', delivered: 'actual', cancelled: 'bad', returned: 'bad' };
export function setOrderLabels(shop) {
  for(const k of Object.keys(ORDER_STATUS)) ORDER_STATUS[k]=shop['label_'+k] || originalLabels[k];
}
const originalLabels={...ORDER_STATUS};
export const orderTag = (s) => `<span class="tag ${ORDER_TAG[s] || ''}">${esc(ORDER_STATUS[s] || s)}</span>`;
export const PAYMENT_STATUS = { unpaid: 'Unpaid', partial: 'Partially paid', paid: 'Paid', refunded: 'Refunded' };
const PAY_TAG = { unpaid: 'warn', partial: 'info', paid: 'actual', refunded: '' };
export const paymentTag = (s) => `<span class="tag ${PAY_TAG[s] || ''}">${esc(PAYMENT_STATUS[s] || s)}</span>`;
export const stockTag = (status) => (status === 'out' ? '<span class="tag bad">Out of stock</span>' : status === 'low' ? '<span class="tag warn">Low stock</span>' : '<span class="tag good">In stock</span>');
// Horizontal bars; data: [{ label, value, value2? }]
export function barChart(data, { money = true, legend = null } = {}) {
  if (!data.length) return '<div class="muted small">Nothing to chart for this period.</div>';
  const max = Math.max(1, ...data.flatMap((d) => [d.value || 0, d.value2 || 0]));
  const fmt = (v) => (money ? inr(v) : n(v, 0));
  return `${legend ? `<div class="chip-row small" style="margin-bottom:8px"><span><span style="color:var(--chart-1)">●</span> ${esc(legend[0])}</span><span><span style="color:var(--chart-2)">●</span> ${esc(legend[1])}</span></div>` : ''}
  <div class="hbars">${data.map((d) => `<div class="hbar"><span class="hbar-label" title="${esc(d.label)}">${esc(d.label)}</span><div class="hbar-track">
    <span style="width:${Math.max(0, (d.value || 0) / max) * 100}%"></span>${d.value2 !== undefined ? `<span class="two" style="width:${Math.max(0, (d.value2 || 0) / max) * 100}%"></span>` : ''}</div>
    <span class="hbar-value">${fmt(d.value)}${d.value2 !== undefined ? ` <span class="muted">/ ${fmt(d.value2)}</span>` : ''}</span></div>`).join('')}</div>`;
}
export const kpi = (label, value, foot = '', cls = '') => `<div class="kpi ${cls}"><div class="label">${label}</div><div class="value">${value}</div>${foot ? `<div class="foot">${foot}</div>` : ''}</div>`;
// Date range picker shared by Home, Sales and Reports. onChange({ from, to }).
export function rangeFilter(query) {
  return `<label class="field">From<input type="date" data-f="from" value="${esc(query.from || '')}"></label>
    <label class="field">To<input type="date" data-f="to" value="${esc(query.to || '')}"></label>
    <div class="actions range-quick"><button class="btn-sm" data-range="month">This month</button><button class="btn-sm" data-range="30">30 days</button><button class="btn-sm" data-range="365">12 months</button><button class="btn-sm" data-range="all">All time</button></div>`;
}
export function bindRange(el, go) {
  el.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => {
    const r = b.dataset.range;
    if (r === 'all') return go({ from: '', to: '' });
    if (r === 'month') return go({ from: monthStart(), to: today() });
    go({ from: daysAgo(Number(r) - 1), to: today() });
  }));
}

// ---------------------------------------------------------------- filament colours
const lum = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return 1; const v = parseInt(m[1], 16); return (0.299 * (v >> 16) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) / 255; };
// 12 px circle. Very light, very dark, transparent or unknown colours get a visible ring (so they
// show on either theme); multicolour gets a dashed one.
export function swatch(hex, { family = '', title = '' } = {}) {
  const ring = !hex || lum(hex) > 0.82 || lum(hex) < 0.16 || family === 'transparent' || family === 'white' || family === 'black';
  const cls = `swatch${ring ? ' ring' : ''}${family === 'multicolour' ? ' multi' : ''}${family === 'transparent' ? ' clear' : ''}`;
  return `<span class="${cls}" style="background:${/^#[0-9a-f]{6}$/i.test(hex || '') ? hex : 'transparent'}" title="${esc(title || hex || 'No colour set')}" aria-hidden="true"></span>`;
}
export const colourSourceTag = (c) => (c.verified ? '<span class="tag good" title="Colour reference published by the manufacturer">Verified</span>' : /starter|approximate/i.test(c.source || '') ? '<span class="tag" title="Approximate screen colour: check against your spool">Approximate</span>' : '<span class="tag info" title="Added by you">Custom</span>');
