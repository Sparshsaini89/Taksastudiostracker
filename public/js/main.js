// App shell: hash router, global search, alerts pill, demo banner, sign-in.
import { setOrderLabels, GET, POST, esc, store, invalidate, debounce, showError } from './core.js';

const PAGES = {
  dashboard: () => import('./pages/dashboard.js'),
  products: () => import('./pages/products.js'),
  costing: () => import('./pages/costing.js'),
  inventory: () => import('./pages/inventory.js'),
  production: () => import('./pages/production.js'),
  pricing: () => import('./pages/pricing.js'),
  orders: () => import('./pages/orders.js'),
  sales: () => import('./pages/sales.js'),
  filament: () => import('./pages/filament.js'),
  expenses: () => import('./pages/expenses.js'),
  machines: () => import('./pages/machines.js'),
  reports: () => import('./pages/reports.js'),
  settings: () => import('./pages/settings.js'),
};

const view = document.getElementById('view');
let renderSeq = 0;

export async function route() {
  document.querySelector('.more-nav').open=false;
  const hash = location.hash.replace(/^#\/?/, '') || 'orders';
  const [pathPart, query = ''] = hash.split('?');
  const parts = pathPart.split('/').filter(Boolean);
  const page = PAGES[parts[0]] ? parts[0] : 'dashboard';
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === page));
  document.querySelector('.more-nav')?.toggleAttribute('data-current', !['orders', 'inventory'].includes(page));
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('modal-root').replaceChildren();
  const seq = ++renderSeq;
  view.innerHTML = '<div class="empty">Loading…</div>';
  try {
    const mod = await PAGES[page]();
    if (page==='orders'||page==='dashboard'||page==='sales') setOrderLabels((await store.settings()).shop||{});
    if (seq !== renderSeq) return;
    await mod.render(view, parts.slice(1), Object.fromEntries(new URLSearchParams(query)));
    if (seq === renderSeq) view.focus({ preventScroll: true });
  } catch (e) {
    if (seq !== renderSeq || view.querySelector('.login')) return;
    view.innerHTML = `<div class="card"><h2>Something went wrong</h2><p class="muted">${esc(e.message)}</p><p><a href="#/dashboard">Back to dashboard</a></p></div>`;
    console.error(e);
  }
  refreshChrome();
}
// Re-render the current page in place (after a save).
export const rerender = () => route();

const refreshChrome = debounce(async () => {
  try {
    const [alerts, demo, settings, meta] = await Promise.all([GET('/api/alerts'), GET('/api/demo'), store.settings(), GET('/api/meta')]);
    const pill = document.getElementById('alert-pill');
    const warn = alerts.filter((a) => a.severity === 'warning').length;
    pill.hidden = alerts.length === 0;
    pill.textContent = warn ? `${warn} alert${warn === 1 ? '' : 's'}` : `${alerts.length} note${alerts.length === 1 ? '' : 's'}`;
    pill.href = '#/dashboard';
    document.getElementById('demo-banner').hidden = !demo.present;
    document.getElementById('brand-name').textContent = settings.business.name || 'Taksa Studios';
    const logo = document.getElementById('brand-logo');
    logo.hidden = !settings.business.logo;
    if (settings.business.logo) logo.src = settings.business.logo;
    const foot = document.getElementById('sidebar-foot');
    foot.textContent = `Currency ₹ INR · costing ${settings.inventory.costingMethod === 'fifo' ? 'FIFO' : 'weighted average'}`;
    if (meta.cloud) {
      const c = meta.cloud;
      const line = document.createElement('span');
      line.className = c.lastError ? 'neg' : 'muted';
      line.textContent = c.lastError ? 'Cloud save failing. Download a backup.'
        : c.pending ? 'Saving to cloud…'
        : c.lastSavedAt ? `Saved to cloud ${new Date(c.lastSavedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : 'Cloud copy loaded';
      if (c.lastError) line.title = c.lastError;
      foot.append(document.createElement('br'), line);
      if (c.pending) setTimeout(refreshChrome, 4000);
    }
    if (meta.auth) {
      const out = document.createElement('button');
      out.type = 'button'; out.className = 'btn-sm'; out.textContent = 'Sign out';
      out.addEventListener('click', async () => { try { await POST('/api/logout', {}); } finally { invalidate(); window.dispatchEvent(new CustomEvent('taksa:login')); } });
      foot.append(document.createElement('br'), out);
    }
  } catch { /* chrome is best-effort */ }
}, 150);

// ---------------- global search
const box = document.getElementById('global-search');
const results = document.getElementById('search-results');
let sel = -1;
const doSearch = debounce(async () => {
  const q = box.value.trim();
  if (q.length < 2) { results.hidden = true; return; }
  try {
    const r = await GET(`/api/search?q=${encodeURIComponent(q)}`);
    sel = -1;
    results.innerHTML = r.length ? r.map((x) => `<a href="${esc(x.link)}"><span><b>${esc(x.label)}</b><br><span class="muted small">${esc(x.sub || '')}</span></span><span class="kind">${esc(x.kind)}</span></a>`).join('') : '<div class="empty">No matches</div>';
    results.hidden = false;
  } catch (e) { showError(e); }
}, 200);
box.addEventListener('input', doSearch);
box.addEventListener('keydown', (e) => {
  const links = [...results.querySelectorAll('a')];
  if (e.key === 'ArrowDown') { sel = Math.min(links.length - 1, sel + 1); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); e.preventDefault(); }
  else if (e.key === 'Enter' && links[sel >= 0 ? sel : 0]) { location.hash = links[sel >= 0 ? sel : 0].getAttribute('href'); results.hidden = true; box.blur(); return; }
  else if (e.key === 'Escape') { results.hidden = true; return; }
  links.forEach((a, i) => a.classList.toggle('sel', i === sel));
});
results.addEventListener('click', () => { results.hidden = true; box.value = ''; });
document.addEventListener('click', (e) => { if (!e.target.closest('.search-wrap')) results.hidden = true; });
document.getElementById('menu-btn')?.addEventListener('click', () => document.getElementById('sidebar').classList.toggle('open'));

// ---------------- sign-in (only when TAKSA_PASSWORD is set on the server)
window.addEventListener('taksa:login', () => {
  if (document.querySelector('.login')) return;
  view.innerHTML = `<div class="card login"><h2>Sign in</h2><p class="muted">This workspace is password protected.</p><form><label class="field">Password<input type="password" name="password" autocomplete="current-password" required></label><p></p><button class="btn-primary" type="submit">Sign in</button><p class="err small neg" data-msg></p></form></div>`;
  view.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await POST('/api/login', { password: e.target.password.value }); invalidate(); route(); } catch (err) { view.querySelector('[data-msg]').textContent = err.message; }
  });
});

// Unsaved cost-sheet edits: confirm before leaving.
let lastHash = location.hash;
window.addEventListener('hashchange', () => {
  if (window.taksaDirty && !window.confirm('You have unsaved cost-sheet changes. Leave without saving?')) { history.replaceState(null, '', lastHash); return; }
  window.taksaDirty = false;
  lastHash = location.hash;
  route();
});
window.addEventListener('beforeunload', (e) => { if (window.taksaDirty) { e.preventDefault(); e.returnValue = ''; } });
route();
