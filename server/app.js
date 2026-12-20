import { acceptWebsite, signedRequest, websiteKey } from './website.js';
import { createCheckout } from './zoho.js';
// HTTP layer: routing, JSON handling, static files, optional password, security headers.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { openDb, TABLES, today } from './db.js';
import { createServices, HttpError, ENTITY_SPECS } from './services.js';
import { createAnalytics } from './analytics.js';
import { toCsv, toXlsx, tableColumns, makeBackup, saveBackupFile, listBackupFiles, readBackupFile, restoreBackup, verifyBackup, integrityCheck } from './exporter.js';
import { seedBaseConfig, seedDemo, removeDemo, demoStatus } from './demo.js';
import { COLOUR_SETS } from './filament-colours.js';
import { computeCostSheet } from '../shared/calc.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

// trustProxy: behind a hosting proxy (Render) that sets X-Forwarded-For / X-Forwarded-Proto.
// onWrite: called after each successful request that may have changed data (cloud sync).
// cloudStatus: returns the cloud sync state shown in the sidebar, or null when not used.
export function createApp({ dataDir, dbFile, password = null, trustProxy = false, onWrite = null, cloudStatus = null, signingKey = websiteKey, persistWebsite = null } = {}) {
  const db = openDb(dbFile || join(dataDir, 'taksa.db'));
  const backupDir = join(dataDir, 'backups');
  const svc = createServices(db);
  const an = createAnalytics(svc);
  seedBaseConfig(svc);
  svc.seedFilamentLibrary(COLOUR_SETS);
  const checkout=createCheckout({db,svc,persist:async()=>{
    onWrite?.();
    if(persistWebsite && !(await persistWebsite()))throw new HttpError(503,'Save pending.');
  }});
  const processPayments=()=>checkout?.tick().catch(()=>console.error('Zoho worker unavailable'));
  const paymentTimer=checkout?setInterval(processPayments,30000).unref():null;

  const sessions = new Set();
  const pwHash = password ? createHash('sha256').update(password).digest() : null;
  // Failed sign-ins: at most 10 per client and 100 overall in any 15 minutes.
  const LOCK_MS = 15 * 60_000;
  const failures = new Map();
  let allFailures = [];
  const clientIp = (req) => (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
  const isHttps = (req) => trustProxy && req.headers['x-forwarded-proto'] === 'https';
  const recentFailures = (ip) => {
    const cutoff = Date.now() - LOCK_MS;
    allFailures = allFailures.filter((t) => t > cutoff);
    const mine = (failures.get(ip) || []).filter((t) => t > cutoff);
    if (mine.length) failures.set(ip, mine); else failures.delete(ip);
    return { mine: mine.length, all: allFailures.length };
  };

  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler });
  };
  const id = (p) => { const n = Number(p.id); if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id'); return n; };

  // ---------------- meta
  route('GET', '/api/meta', () => ({ today: today(), entities: Object.fromEntries(Object.entries(ENTITY_SPECS).map(([k, v]) => [k, { label: v.label, archive: v.archive, fields: v.fields }])), tables: TABLES, auth: !!password, cloud: cloudStatus ? cloudStatus() : null }));
  route('GET', '/api/settings', () => svc.getSettings());
  route('PUT', '/api/settings', ({ body }) => svc.saveSettings(body.settings ?? body, body.note));

  // ---------------- products & costing
  route('GET', '/api/products', ({ query }) => svc.listProducts({ q: query.q, status: query.status, category: query.category }));
  route('POST', '/api/products', ({ body }) => svc.createProduct(body));
  route('GET', '/api/products/default-sheet', () => svc.defaultSheet());
  route('GET', '/api/products/:id', ({ params }) => svc.getProduct(id(params)));
  route('PUT', '/api/products/:id', ({ params, body }) => svc.updateProduct(id(params), body));
  route('POST', '/api/products/:id/duplicate', ({ params, body }) => svc.duplicateProduct(id(params), body));
  route('POST', '/api/products/:id/archive', ({ params, body }) => svc.archiveProduct(id(params), body.archived !== false, body.note));
  route('DELETE', '/api/products/:id', ({ params, query }) => svc.deleteProduct(id(params), query.confirm));
  route('GET', '/api/products/:id/photo', ({ params }) => { const f = svc.imageData('main', id(params)); return inlineFile(f.data, f.type); });
  route('POST', '/api/products/:id/images', ({ params, body }) => svc.addProductImage(id(params), body.image));
  route('GET', '/api/product-images/:id', ({ params }) => { const f = svc.imageData('extra', id(params)); return inlineFile(f.data, f.type); });
  route('DELETE', '/api/product-images/:id', ({ params }) => svc.deleteProductImage(id(params)));
  route('POST', '/api/product-images/:id/main', ({ params }) => svc.setMainImage(id(params)));
  route('POST', '/api/products/:id/sheets', ({ params, body }) => svc.saveSheet(id(params), body));
  route('GET', '/api/products/:id/live', ({ params }) => svc.liveCosting(id(params)));
  route('POST', '/api/products/:id/revisions', ({ params, body }) => svc.createRevision(id(params), body));
  route('GET', '/api/products/:id/revisions/compare', ({ params }) => svc.compareRevisions(id(params)));
  route('GET', '/api/sheets/compare', ({ query }) => svc.compareSheets(Number(query.a), Number(query.b)));
  route('GET', '/api/sheets/:id', ({ params }) => svc.getSheet(id(params)));
  route('POST', '/api/sheets/:id/restore', ({ params, body }) => svc.restoreSheet(id(params), body.note));
  // compute a sheet + channel pricing without saving (editor preview with current channel settings)
  route('POST', '/api/calc/sheet', ({ body }) => { const result = computeCostSheet(body.sheet || {}); return { result, pricing: svc.priceSheet(body.sheet || {}, result) }; });
  route('POST', '/api/calc/refresh', ({ body }) => svc.refreshSheet(body.sheet));
  route('POST', '/api/categories/reorder', ({ body }) => svc.reorderCategories(body.ids));

  // ---------------- materials & inventory
  route('GET', '/api/materials', ({ query }) => svc.listMaterials({ includeArchived: query.archived === '1' }));
  route('POST', '/api/materials', ({ body }) => svc.createMaterial(body));
  route('GET', '/api/materials/:id', ({ params }) => svc.getMaterial(id(params)));
  route('PUT', '/api/materials/:id', ({ params, body }) => svc.updateMaterial(id(params), body));
  route('POST', '/api/materials/:id/archive', ({ params, body }) => svc.archiveMaterial(id(params), body.archived !== false));
  route('GET', '/api/inventory/txns', ({ query }) => svc.listInventoryTxns({ from: query.from, to: query.to, type: query.type, materialId: query.material_id }));
  route('POST', '/api/inventory/txns', ({ body }) => svc.postInventoryTxn(body));
  route('POST', '/api/inventory/txns/:id/void', ({ params, body }) => svc.voidInventoryTxn(id(params), body.reason));
  route('GET', '/api/filament', () => svc.filamentOverview());
  route('POST', '/api/filament/purchases', ({ body }) => svc.recordFilamentPurchase(body));
  route('GET','/api/production-queue',()=>svc.allocations().queue);
  route('POST','/api/finished/:id/undo',({params})=>svc.undoAdjustment(id(params)));
  route('GET','/api/stock.xlsx',()=>{
    const columns=['sku','name','availability','on_hand','reserved','available','min_stock','stock_status','value'].map(key=>({key,label:key.replaceAll('_',' ')}));
    return file(toXlsx([{name:'Stock',columns,rows:svc.finishedGoods()}]),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',`stock-${today()}.xlsx`);
  });
  route('GET', '/api/finished', () => svc.finishedGoods());
  route('GET', '/api/finished/txns', ({ query }) => svc.finishedTxns({ productId: query.product_id ? Number(query.product_id) : null }));
  route('POST', '/api/finished/adjust', ({ body }) => svc.adjustFinished(body));

  // ---------------- production
  route('GET', '/api/batches', ({ query }) => svc.listBatches({ from: query.from, to: query.to, productId: query.product_id, status: query.status }));
  route('POST', '/api/batches/preview', ({ body }) => svc.previewBatch(body));
  route('POST', '/api/batches', ({ body }) => svc.saveBatch(body));
  route('GET', '/api/batches/:id', ({ params }) => svc.batchDetail(id(params)));
  route('PUT', '/api/batches/:id', ({ params, body }) => svc.saveBatch(body, id(params)));
  route('POST', '/api/batches/:id/complete', ({ params }) => svc.completeBatch(id(params)));
  route('POST', '/api/batches/:id/void', ({ params, body }) => svc.voidBatch(id(params), body.reason));
  route('GET', '/api/printers/stats', ({ query }) => svc.printerStats(query.from, query.to));

  // ---------------- orders
  route('GET', '/api/orders', ({ query }) => svc.listOrders({ tests:query.tests==='1', from: query.from, to: query.to, channelId: query.channel_id, status: query.status, q: query.q }));
  route('POST', '/api/orders', ({ body }) => svc.saveOrder(body));
  route('GET', '/api/orders/:id', ({ params }) => svc.orderDetail(id(params)));
  route('PUT', '/api/orders/:id', ({ params, body }) => svc.saveOrder(body, id(params)));
  route('GET', '/api/sales', ({ query }) => svc.listSales({ from: query.from, to: query.to, productId: query.product_id, paymentStatus: query.payment_status, channelId: query.channel_id, q: query.q }));
  route('GET', '/api/expenses/:id/receipt', ({ params }) => { const f = svc.expenseReceipt(id(params)); return inlineFile(f.data, f.type, f.name); });
  route('POST', '/api/orders/:id/void', ({ params, body }) => svc.voidOrder(id(params), body.reason));

  // ---------------- scenarios
  route('POST', '/api/scenarios/preview', ({ body }) => svc.runScenario(body));
  route('GET', '/api/scenarios', ({ query }) => svc.listScenarios(query.product_id ? Number(query.product_id) : null));
  route('POST', '/api/scenarios', ({ body }) => svc.saveScenario(body));
  route('POST', '/api/scenarios/:id/apply', ({ params, body }) => svc.applyScenarioAsVersion(id(params), body.note));

  // ---------------- analytics
  route('GET', '/api/dashboard', ({ query }) => an.dashboard({ from: query.from, to: query.to, category: query.category, channelId: query.channel_id, productId: query.product_id }));
  route('GET', '/api/home', ({ query }) => an.home({ from: query.from, to: query.to }));
  route('GET', '/api/alerts', () => an.getAlerts());
  route('GET', '/api/search', ({ query }) => an.search(query.q));
  route('GET', '/api/audit', ({ query }) => db.all(`SELECT * FROM audit_log ${query.entity ? 'WHERE entity = ?' + (query.entity_id ? ' AND entity_id = ?' : '') : ''} ORDER BY id DESC LIMIT 500`, ...[query.entity, query.entity_id].filter(Boolean)));
  route('GET', '/api/reports/:type', ({ params, query }) => {
    const r = an.report(params.type, { from: query.from, to: query.to, category: query.category, channelId: query.channel_id, productId: query.product_id, sheetId: query.sheet_id, paymentStatus: query.payment_status });
    if (query.format === 'csv') return file(toCsv(r.columns, r.rows), 'text/csv; charset=utf-8', `${params.type}-${today()}.csv`);
    if (query.format === 'xlsx') return file(toXlsx([{ name: params.type, columns: r.columns, rows: r.rows }]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${params.type}-${today()}.xlsx`);
    return r;
  });

  // ---------------- export / backup
  route('GET', '/api/export/:table', ({ params, query }) => {
    if (params.table === 'all') {
      const sheets = TABLES.map((t) => ({ name: t, columns: tableColumns(db, t), rows: db.all(`SELECT * FROM ${t} ORDER BY rowid`).map((r) => (r.image ? { ...r, image: '(image omitted)' } : r)) }));
      return file(toXlsx(sheets), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `taksa-all-data-${today()}.xlsx`);
    }
    if (!TABLES.includes(params.table)) throw new HttpError(404, 'Unknown table');
    const rows = db.all(`SELECT * FROM ${params.table} ORDER BY rowid`).map((r) => (r.image ? { ...r, image: '(image omitted)' } : r));
    const cols = tableColumns(db, params.table);
    if (query.format === 'xlsx') return file(toXlsx([{ name: params.table, columns: cols, rows }]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${params.table}-${today()}.xlsx`);
    return file(toCsv(cols, rows), 'text/csv; charset=utf-8', `${params.table}-${today()}.csv`);
  });
  route('GET', '/api/backup/download', () => {
    const b = makeBackup(db);
    db.insert('backup_log', { ts: b.createdAt, kind: 'backup', file: '(downloaded)', checksum: b.checksum, counts: JSON.stringify(b.counts), note: 'Downloaded from browser' });
    return file(JSON.stringify(b), 'application/json', `taksa-backup-${b.createdAt.replace(/[:.]/g, '-')}.json`);
  });
  route('GET', '/api/backups', () => ({ files: listBackupFiles(backupDir), log: db.all('SELECT * FROM backup_log ORDER BY id DESC LIMIT 50'), dir: backupDir }));
  route('POST', '/api/backups', ({ body }) => saveBackupFile(db, backupDir, 'backup', body.note || 'Manual server backup'));
  route('POST', '/api/backup/verify', ({ body }) => ({ problems: verifyBackup(db, body.backup), counts: body.backup?.counts, createdAt: body.backup?.createdAt }));
  route('POST', '/api/restore', ({ body }) => {
    if (body.confirm !== 'RESTORE') throw new HttpError(400, 'Type RESTORE to confirm. Restoring replaces all current data (a safety backup is taken first).');
    const backup = body.file ? readBackupFile(backupDir, body.file) : body.backup;
    return restoreBackup(db, backup, backupDir);
  });
  route('GET', '/api/integrity', () => integrityCheck(db, svc));

  // ---------------- demo data
  route('GET', '/api/demo', () => demoStatus(db));
  route('POST', '/api/demo/seed', () => seedDemo(svc));
  route('POST', '/api/demo/remove', ({ body }) => { if (body.confirm !== 'REMOVE') throw new HttpError(400, 'Type REMOVE to confirm.'); return removeDemo(svc); });

  // ---------------- generic entities (suppliers, printers, machine_events, tariffs, cost_categories, sales_channels, expenses)
  route('GET', '/api/e/:entity', ({ params, query }) => svc.listEntity(params.entity, { includeArchived: query.archived === '1' }));
  route('POST', '/api/e/:entity', ({ params, body }) => svc.createEntity(params.entity, body));
  route('GET', '/api/e/:entity/:id', ({ params }) => svc.getEntity(params.entity, id(params)));
  route('PUT', '/api/e/:entity/:id', ({ params, body }) => svc.updateEntity(params.entity, id(params), body));
  route('POST', '/api/e/:entity/:id/archive', ({ params, body }) => svc.archiveEntity(params.entity, id(params), body.archived !== false, body.reason));
  route('DELETE', '/api/e/:entity/:id', ({ params }) => svc.deleteEntity(params.entity, id(params)));

  const file = (data, type, name) => ({ __file: true, data, type, name });
  // Photos and receipts shown in the page rather than downloaded.
  const inlineFile = (data, type, name = null) => ({ __file: true, inline: true, data, type, name });

  function send(res, status, payload, headers = {}) {
    const body = typeof payload === 'string' || Buffer.isBuffer(payload) ? payload : JSON.stringify(payload);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(body);
  }
  function securityHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (isHttps(res.req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }
  function readBody(req, limit, raw=false) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Request too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => {
        if(raw)return resolve(Buffer.concat(chunks));
        if (!chunks.length) return resolve({});
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'Request body is not valid JSON')); }
      });
      req.on('error', reject);
    });
  }
  const cookieToken = (req) => (req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith('taksa_session='))?.slice(14);

  async function handle(req, res) {
    securityHeaders(res);
    const url = new URL(req.url, 'http://localhost');
    const path = decodeURIComponent(url.pathname);
    try {
      if (path === '/healthz') return send(res, 200, { ok: true });
      if(path==='/api/zoho' && req.method==='POST'){
        const data=signedRequest(await readBody(req,65536),signingKey);
        if(!checkout)return send(res,503,{enabled:false});
        return send(res,200,await checkout.handle(data));
      }
      if(path==='/api/zoho-webhook' && req.method==='POST'){
        if(!checkout)throw new HttpError(503,'Checkout disabled.');
        await checkout.webhook(await readBody(req,131072,true),req.headers['x-zoho-webhook-signature']);
        send(res,200,{ok:true});
        setImmediate(processPayments);
        return;
      }
      if (path === '/api/website' && req.method === 'POST') {
        const receipt = acceptWebsite(db, svc, await readBody(req, 65536), signingKey);
        if (receipt.connected || receipt.catalogue) return send(res, 200, receipt);
        onWrite?.();
        if (persistWebsite && !(await persistWebsite())) throw new HttpError(503, 'Retry this request.');
        return send(res, 200, receipt);
      }
      if (path.startsWith('/api/')) {
        if (password && path !== '/api/login') {
          const t = cookieToken(req);
          if (!t || !sessions.has(t)) throw new HttpError(401, 'Please sign in.');
        }
        if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'taksa') throw new HttpError(403, 'Missing request header.');
        if (path === '/api/login' && req.method === 'POST') {
          const ip = clientIp(req);
          const recent = recentFailures(ip);
          if (recent.mine >= 10 || recent.all >= 100) throw new HttpError(429, 'Too many incorrect attempts. Try again in 15 minutes.');
          const body = await readBody(req, 10_000);
          const ok = password && timingSafeEqual(createHash('sha256').update(String(body.password || '')).digest(), pwHash);
          if (!ok) {
            const t = Date.now();
            failures.set(ip, [...(failures.get(ip) || []), t]);
            allFailures.push(t);
            await new Promise((r) => setTimeout(r, 600));
            throw new HttpError(401, 'Incorrect password.');
          }
          failures.delete(ip);
          const tok = randomBytes(32).toString('hex');
          sessions.add(tok);
          return send(res, 200, { ok: true }, { 'Set-Cookie': `taksa_session=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${isHttps(req) ? '; Secure' : ''}` });
        }
        if (path === '/api/logout' && req.method === 'POST') {
          sessions.delete(cookieToken(req));
          return send(res, 200, { ok: true }, { 'Set-Cookie': `taksa_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${isHttps(req) ? '; Secure' : ''}` });
        }
        const r = routes.find((x) => x.method === req.method && x.re.test(path));
        if (!r) throw new HttpError(404, 'Not found');
        const m = path.match(r.re);
        const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
        const body = ['POST', 'PUT', 'DELETE'].includes(req.method) ? await readBody(req, path === '/api/restore' || path === '/api/backup/verify' ? 200_000_000 : 20_000_000) : {};
        const query = Object.fromEntries(url.searchParams);
        const out = await r.handler({ params, body, query, req });
        if (req.method !== 'GET' && onWrite) onWrite();
        if (out && out.__file && out.inline) {
          // Only serve types a browser displays safely; anything else downloads.
          const safe = /^(image\/(png|jpeg|webp|gif)|application\/pdf)$/.test(out.type);
          const name = String(out.name || 'file').replace(/[^\w.\- ]/g, '_');
          res.writeHead(200, { 'Content-Type': safe ? out.type : 'application/octet-stream', 'Content-Disposition': `${safe ? 'inline' : 'attachment'}; filename="${name}"`, 'Cache-Control': 'private, max-age=300' });
          return res.end(out.data);
        }
        if (out && out.__file) {
          res.writeHead(200, { 'Content-Type': out.type, 'Content-Disposition': `attachment; filename="${out.name}"`, 'Cache-Control': 'no-store' });
          return res.end(out.data);
        }
        return send(res, 200, out ?? { ok: true });
      }
      // static
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      let rel = path === '/' ? '/index.html' : path;
      let base = join(root, 'public');
      if (rel.startsWith('/shared/')) { base = join(root, 'shared'); rel = rel.slice(7); }
      const full = normalize(join(base, rel));
      if (!full.startsWith(base)) throw new HttpError(403, 'Forbidden');
      try {
        const data = await readFile(full);
        res.writeHead(200, { 'Content-Type': MIME[extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        return res.end(data);
      } catch {
        if (!extname(rel)) { const data = await readFile(join(root, 'public', 'index.html')); res.writeHead(200, { 'Content-Type': MIME['.html'] }); return res.end(data); }
        throw new HttpError(404, 'Not found');
      }
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      const msg = status === 500 ? (/constraint/i.test(e.message) ? `Database rule violated: ${e.message}` : 'Unexpected server error. Your data was not changed.') : e.message;
      return send(res, status, { error: msg, ...(e.details || {}) });
    }
  }

  const server = createServer((req, res) => { handle(req, res); });
  return { server, db, svc, an, close: () => { clearInterval(paymentTimer); server.close(); db.close(); } };
}
