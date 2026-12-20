// Connected workflows: catalogue → orders → stock → sales → reports / dashboard, plus the
// version-1 → version-2 database upgrade. Runs through the HTTP API with a real database file.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.js';

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = mkdtempSync(join(tmpdir(), 'taksa-flow-'));
let app, base;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function start() {
  app = createApp({ dataDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
}
async function stop() { await new Promise((r) => app.server.close(r)); app.db.close(); }
async function api(method, path, body) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'taksa' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  if (!res.ok) { const e = new Error(data.error || res.status); e.status = res.status; e.data = data; throw e; }
  return data;
}
const get = (p) => api('GET', p), post = (p, b = {}) => api('POST', p, b), put = (p, b) => api('PUT', p, b);
const stockOf = async (pid) => (await get('/api/finished')).find((p) => p.id === pid);

before(start);
after(async () => { await stop(); rmSync(dataDir, { recursive: true, force: true }); });

const st = {};

test('catalogue: create products with a price, low-stock level and several photos', async () => {
  const lamp = await post('/api/products', { sku: 'LAMP-1', name: 'Wave lamp', category: 'Lamps', status: 'active', selling_price: 1499, min_stock: 2, image: PNG });
  const tray = await post('/api/products', { sku: 'TRAY-1', name: 'Hex tray', category: 'Organisers', status: 'active', selling_price: 399 });
  assert.equal(lamp.price, 1499);
  assert.equal(lamp.min_stock, 2);
  const imgs = await post(`/api/products/${lamp.id}/images`, { image: PNG });
  assert.equal(imgs.length, 1, 'second photo is stored as an extra');
  const first = await post(`/api/products/${tray.id}/images`, { image: PNG });
  assert.equal(first.length, 0, 'first photo becomes the main photo');
  const photo = await fetch(`${base}/api/products/${tray.id}/photo`);
  assert.equal(photo.headers.get('content-type'), 'image/png');
  await assert.rejects(post(`/api/products/${tray.id}/images`, { image: 'data:text/html;base64,PGgxPg==' }), /PNG, JPEG/);
  const edited = await put(`/api/products/${tray.id}`, { selling_price: 449, description: 'Six-sided desk tray' });
  assert.equal(edited.price, 449);
  st.lamp = lamp; st.tray = tray;
  // stock enters only through production / adjustments
  await post('/api/finished/adjust', { product_id: lamp.id, qty: 5, unit_cost: 500, date: '2026-09-01', notes: 'Opening count' });
  await post('/api/finished/adjust', { product_id: tray.id, qty: 10, unit_cost: 120, date: '2026-09-01', notes: 'Opening count' });
  const cat = await get('/api/products');
  assert.equal(cat.find((p) => p.id === lamp.id).available, 5, 'catalogue stock matches inventory');
});

test('orders: creating does not touch stock; confirming reserves; shipping deducts once', async () => {
  const o = await post('/api/orders', { order_no: 'T-1', date: '2026-10-01', customer_ref: 'Asha', customer_contact: '98xxxxxx', status: 'pending',
    items: [{ product_id: st.lamp.id, qty: 2, unit_price: 1499, discount: 0 }, { product_id: st.tray.id, qty: 3, unit_price: 449, discount: 47 }] });
  assert.equal(o.items.length, 2, 'one order, several products');
  assert.equal((await stockOf(st.lamp.id)).on_hand, 5);
  assert.equal((await stockOf(st.lamp.id)).reserved, 0);

  const c = await put(`/api/orders/${o.id}`, { status: 'confirmed' });
  assert.equal(c.status, 'confirmed');
  let lamp = await stockOf(st.lamp.id);
  assert.deepEqual([lamp.on_hand, lamp.reserved, lamp.available], [5, 2, 3]);
  await put(`/api/orders/${o.id}`, { status: 'processing' });
  assert.equal((await stockOf(st.lamp.id)).reserved, 2, 'processing keeps the reservation, no double hold');

  await put(`/api/orders/${o.id}`, { status: 'shipped' });
  lamp = await stockOf(st.lamp.id);
  assert.deepEqual([lamp.on_hand, lamp.reserved], [3, 0], 'deducted on shipping, reservation released');
  await put(`/api/orders/${o.id}`, { status: 'shipped', notes: 'saved again' });
  await put(`/api/orders/${o.id}`, { status: 'delivered' });
  await put(`/api/orders/${o.id}`, { status: 'delivered', payment_status: 'paid', amount_paid: 3 * 449 - 47 + 2 * 1499 });
  assert.equal((await stockOf(st.lamp.id)).on_hand, 3, 'status changes never deduct twice');
  await assert.rejects(put(`/api/orders/${o.id}`, { status: 'pending' }), /already shipped/);
  st.o1 = o;
});

test('sales: a delivered order is one sale, however often it is saved', async () => {
  const sales = await get('/api/sales');
  assert.equal(sales.filter((x) => x.id === st.o1.id).length, 1);
  const s = sales.find((x) => x.id === st.o1.id);
  assert.equal(s.sale_date >= '2026-10-01', true);
  assert.equal(s.financials.netRevenue, 2 * 1499 + 3 * 449 - 47);
  assert.equal(s.financials.cogs, 2 * 500 + 3 * 120, 'cost of goods from stock');
  const pending = await post('/api/orders', { order_no: 'T-2', date: '2026-10-02', customer_ref: 'Ravi', status: 'pending', payment_status: 'paid', amount_paid: 399, items: [{ product_id: st.tray.id, qty: 1, unit_price: 399 }] });
  assert.ok(!(await get('/api/sales')).some((x) => x.id === pending.id), 'pending orders are not sales, even when paid');
  st.pending = pending;
});

test('cancelling releases reserved stock; cancelling after shipping puts it back', async () => {
  await put(`/api/orders/${st.pending.id}`, { status: 'confirmed' });
  assert.equal((await stockOf(st.tray.id)).reserved, 1);
  await assert.rejects(put(`/api/orders/${st.pending.id}`, { status: 'cancelled' }), /cancellation reason/);
  await put(`/api/orders/${st.pending.id}`, { status: 'cancelled', cancel_reason: 'Customer changed mind' });
  assert.equal((await stockOf(st.tray.id)).reserved, 0);

  const o = await post('/api/orders', { order_no: 'T-3', date: '2026-10-03', status: 'shipped', items: [{ product_id: st.tray.id, qty: 2, unit_price: 449 }] });
  assert.equal((await stockOf(st.tray.id)).on_hand, 5);
  await put(`/api/orders/${o.id}`, { status: 'cancelled', cancel_reason: 'Lost in transit, refunded' });
  assert.equal((await stockOf(st.tray.id)).on_hand, 7);
  assert.ok(!(await get('/api/sales')).some((x) => x.id === o.id));
});

test('returns: restock and refund adjust stock and sales once', async () => {
  const o = await post('/api/orders', { order_no: 'T-4', date: '2026-10-04', status: 'delivered', payment_status: 'paid', amount_paid: 1499, items: [{ product_id: st.lamp.id, qty: 1, unit_price: 1499 }] });
  assert.equal((await stockOf(st.lamp.id)).on_hand, 2);
  await assert.rejects(put(`/api/orders/${o.id}`, { status: 'returned' }), /Record which items came back/);
  const r = await put(`/api/orders/${o.id}`, { status: 'returned', payment_status: 'refunded', refund_amount: 1499, refund_date: '2026-10-06', items: [{ product_id: st.lamp.id, qty: 1, unit_price: 1499, discount: 0, returned_qty: 1, restocked: true }] });
  assert.equal(r.status, 'returned');
  assert.equal((await stockOf(st.lamp.id)).on_hand, 3);
  await put(`/api/orders/${o.id}`, { status: 'returned', notes: 'checked', items: [{ product_id: st.lamp.id, qty: 1, unit_price: 1499, discount: 0, returned_qty: 1, restocked: true }] });
  assert.equal((await stockOf(st.lamp.id)).on_hand, 3, 'saving again does not restock twice');
  const sale = (await get('/api/sales')).find((x) => x.id === o.id);
  assert.equal(sale.financials.netRevenue, 0, 'refund cancels the sale value');
  assert.equal(sale.financials.cogs, 0);
});

test('direct sale: one step updates stock and sales', async () => {
  const before = (await stockOf(st.tray.id)).on_hand;
  const o = await post('/api/orders', { order_no: 'T-5', date: '2026-10-05', customer_ref: 'Walk-in', status: 'delivered', payment_status: 'paid', amount_paid: 898, items: [{ product_id: st.tray.id, qty: 2, unit_price: 449 }] });
  assert.equal((await stockOf(st.tray.id)).on_hand, before - 2);
  assert.equal(o.shipped_date, '2026-10-05');
  assert.equal(o.delivered_date, '2026-10-05');
  const sales = (await get('/api/sales?from=2026-10-05&to=2026-10-05')).filter((x) => x.id === o.id);
  assert.equal(sales.length, 1);
});

test('expenses reach the dashboard and reports, with date filters', async () => {
  await post('/api/e/expenses', { title: 'PLA restock', date: '2026-10-02', category: 'Raw materials', amount: 2400, payment_status: 'paid', payment_method: 'UPI', supplier: 'Filament Co', receipt: PNG, receipt_name: 'bill.png' });
  await post('/api/e/expenses', { title: 'Instagram ads', date: '2026-11-02', category: 'Marketing', amount: 600 });
  const list = await get('/api/e/expenses');
  assert.equal(list[0].receipt, undefined, 'lists do not carry attachments');
  assert.equal(list.find((e) => e.title === 'PLA restock').has_receipt, 1);
  const rec = await fetch(`${base}/api/expenses/${list.find((e) => e.title === 'PLA restock').id}/receipt`);
  assert.equal(rec.headers.get('content-type'), 'image/png');

  const oct = await get('/api/home?from=2026-10-01&to=2026-10-31');
  assert.equal(oct.expenses.total, 2400);
  assert.equal(oct.orders.total, 5);
  assert.equal(oct.orders.completed, 2, 'T-1 and the direct sale T-5 are delivered; T-4 was returned');
  const salesOct = (await get('/api/sales?from=2026-10-01&to=2026-10-31')).reduce((a, s) => a + s.financials.netRevenue, 0);
  assert.equal(oct.sales.net, salesOct);
  assert.equal(oct.profit.operating, oct.sales.net - oct.profit.cogs - oct.profit.selling - 2400);
  const nov = await get('/api/home?from=2026-11-01&to=2026-11-30');
  assert.equal(nov.expenses.total, 600);
  assert.equal(nov.sales.net, 0);

  const exp = await get('/api/reports/expenses?from=2026-10-01&to=2026-10-31');
  assert.equal(exp.rows.length, 1);
  const sum = await get('/api/reports/summary?from=2026-10-01&to=2026-10-31');
  assert.equal(sum.rows.find((r) => r.line.startsWith('Sales')).value, oct.sales.net);
  const monthly = await get('/api/reports/monthly?from=2026-10-01&to=2026-11-30');
  assert.deepEqual(monthly.rows.map((r) => r.month), ['2026-10', '2026-11']);
  assert.equal(monthly.rows[1].expenses, 600);
  const ps = await get('/api/reports/product-sales?from=2026-10-01&to=2026-10-31');
  assert.ok(ps.rows.some((r) => r.sku === 'TRAY-1'));
  for (const t of ['orders', 'sales', 'stock', 'profitability']) assert.ok((await get(`/api/reports/${t}`)).columns.length);
  const csv = await fetch(`${base}/api/reports/sales?format=csv`);
  assert.match(csv.headers.get('content-disposition'), /\.csv/);
  const xlsx = await fetch(`${base}/api/reports/monthly?format=xlsx`);
  assert.equal((await xlsx.arrayBuffer()).byteLength > 100, true);
});

test('low-stock alert when available units reach the product level', async () => {
  const lamp = (await get('/api/products')).find((p) => p.id === st.lamp.id);
  assert.equal(lamp.available, 3);
  await post('/api/orders', { order_no: 'T-6', date: '2026-10-07', status: 'confirmed', items: [{ product_id: st.lamp.id, qty: 1, unit_price: 1499 }] });
  const home = await get('/api/home');
  assert.ok(home.low_stock.some((x) => x.kind === 'product' && x.id === st.lamp.id && x.available === 2));
});

test('data survives a restart', async () => {
  await stop();
  await start();
  assert.equal((await get('/api/products')).length, 2);
  assert.equal((await get('/api/orders')).length, 6);
  assert.equal((await stockOf(st.lamp.id)).reserved, 1);
});

test('a version-1 database is upgraded in place, with a copy taken first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'taksa-v1-'));
  const file = join(dir, 'taksa.db');
  const old = new DatabaseSync(file);
  old.exec(readFileSync(join(here, 'fixtures', 'schema-v1.sql'), 'utf8'));
  old.exec('PRAGMA user_version = 1');
  const t = '2026-01-01T00:00:00.000Z';
  old.prepare("INSERT INTO products (id, sku, name, status, created_date, created_at, updated_at) VALUES (1, 'OLD-1', 'Old lamp', 'active', '2026-01-01', ?, ?)").run(t, t);
  old.prepare("INSERT INTO cost_sheets (product_id, version_no, saved_at, sheet, result, pricing) VALUES (1, 1, ?, '{}', '{\"totals\":{\"directPerUnit\":321}}', '[]')").run(t);
  old.prepare("INSERT INTO printers (name, created_at, updated_at) VALUES ('Old printer', ?, ?)").run(t, t);
  const ins = old.prepare('INSERT INTO orders (order_no, date, dispatch_status, delivery_status, cancelled, payment_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  ins.run('V1-A', '2026-02-01', 'dispatched', 'delivered', 0, 'paid', t, t);
  ins.run('V1-B', '2026-02-02', 'dispatched', 'pending', 0, 'unpaid', t, t);
  ins.run('V1-C', '2026-02-03', 'pending', 'pending', 1, 'unpaid', t, t);
  ins.run('V1-D', '2026-02-04', 'pending', 'pending', 0, 'unpaid', t, t);
  old.close();

  const v2 = createApp({ dataDir: dir });
  const ver = v2.db.get('PRAGMA user_version').user_version;
  assert.equal(ver, 4);
  assert.ok(v2.db.columns('zoho_checkouts').includes('session_id'));
  const orders = Object.fromEntries(v2.db.all('SELECT order_no, status, delivered_date, paid_date FROM orders').map((o) => [o.order_no, o]));
  assert.equal(orders['V1-A'].status, 'delivered');
  assert.equal(orders['V1-A'].delivered_date, '2026-02-01');
  assert.equal(orders['V1-A'].paid_date, '2026-02-01');
  assert.equal(orders['V1-B'].status, 'shipped');
  assert.equal(orders['V1-C'].status, 'cancelled');
  assert.equal(orders['V1-D'].status, 'pending');
  assert.equal(v2.db.get('SELECT name FROM products WHERE id = 1').name, 'Old lamp');
  assert.equal(JSON.parse(v2.db.get('SELECT result FROM cost_sheets WHERE product_id = 1').result).totals.directPerUnit, 321, 'costing record intact');
  assert.equal(v2.db.get('SELECT name FROM printers').name, 'Old printer', 'machine record intact');
  assert.ok(v2.db.all('PRAGMA table_info(materials)').some((c) => c.name === 'colour_id'), 'materials gain a colour link');
  assert.ok(v2.db.get('SELECT COUNT(*) AS n FROM filament_colours').n > 100, 'colour library seeded');
  assert.ok(readdirSync(join(dir, 'backups')).some((f) => f.startsWith('taksa-before-v4-')), 'copy taken before upgrading');
  v2.db.close();
  // Opening again does not migrate (or copy) twice.
  const again = createApp({ dataDir: dir });
  assert.equal(readdirSync(join(dir, 'backups')).length, 1);
  again.db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('filament colour library: starter colours, unique per brand, editable', async () => {
  const lib = await get('/api/e/filament_colours');
  const jade = lib.find((c) => c.brand === 'Bambu Lab' && c.material === 'PLA Basic' && c.name === 'Jade White');
  assert.equal(jade.hex, '#FFFFFF');
  assert.equal(jade.verified, 1, 'manufacturer colours are marked verified');
  assert.ok(lib.some((c) => c.brand === 'eSUN' && c.verified === 0), 'approximate entries are unverified');
  // the same name from two brands stays two entries
  assert.ok(lib.filter((c) => c.name === 'Black' && c.material.startsWith('PLA')).length > 2);
  const mine = await post('/api/e/filament_colours', { brand: 'eSUN', material: 'PLA+', name: 'Peak Green', hex: '#3a7d44', family: 'green', finish: 'standard' });
  assert.equal(mine.hex, '#3A7D44');
  assert.equal(mine.verified, 0);
  await assert.rejects(post('/api/e/filament_colours', { brand: 'esun', material: 'pla+', name: 'peak green' }), /already in the library/);
  await post('/api/e/filament_colours', { brand: 'SUNLU', material: 'PLA+', name: 'Peak Green', hex: '#3A7D44' });
  await assert.rejects(post('/api/e/filament_colours', { brand: 'X', material: 'PLA', name: 'Bad', hex: 'green' }), /HEX colour/);
  st.colour = mine; st.jade = jade;
});

test('filament purchases: weight, price and colour go into stock and costing', async () => {
  await post('/api/filament/purchases', { colour_id: st.colour.id, weight_g: 1000, spools: 2, price_per_spool: 899, date: '2026-10-01' });
  const again = await post('/api/filament/purchases', { colour_id: st.colour.id, weight_g: 1000, spools: 1, price_per_spool: 949, date: '2026-10-08' });
  assert.equal(again.on_hand, 3000);
  assert.equal(again.colour_id, st.colour.id);
  assert.equal(again.name, 'eSUN PLA+ Peak Green');
  assert.equal(again.spool_price, 949, 'latest spool price drives costing');
  assert.equal(again.current_cost, 0.949);
  const fil = await get('/api/filament');
  assert.equal(fil.materials.filter((m) => m.colour_id === st.colour.id).length, 1, 'one material per colour');
  assert.equal(fil.purchases.filter((p) => p.colour_id === st.colour.id).length, 2);
  const mats = await get('/api/materials');
  assert.equal(mats.find((m) => m.id === again.id).colour_hex, '#3A7D44', 'costing material list carries the swatch');
  await assert.rejects(post('/api/filament/purchases', { colour_id: st.colour.id, weight_g: 0, spools: 1, price_per_spool: 10 }), /correct/);
  await assert.rejects(api('DELETE', `/api/e/filament_colours/${st.colour.id}`), /Archive it instead/);
  // renaming the colour renames its filament
  await put(`/api/e/filament_colours/${st.colour.id}`, { name: 'Peak Green Matte' });
  assert.equal((await get(`/api/materials/${again.id}`)).name, 'eSUN PLA+ Peak Green Matte');
});

test('Numakers colours: PLA+ codes verified, other lines approximate, added once to existing libraries', async () => {
  const lib = await get('/api/e/filament_colours');
  const nm = lib.filter((c) => c.brand === 'Numakers');
  assert.equal(nm.length, 211);
  const apricot = nm.find((c) => c.material === 'PLA+' && c.name === 'Apricot');
  assert.equal(apricot.hex, '#E6BAA8');
  assert.equal(apricot.verified, 1);
  assert.equal(nm.filter((c) => c.verified).length, 41, 'only PLA+ codes are published by Numakers');
  const plaBlack = nm.find((c) => c.material === 'PLA' && c.name === 'Pitch Black');
  assert.equal(plaBlack.verified, 0);
  assert.equal(plaBlack.hex, '#0E0E10');
  assert.ok(nm.find((c) => c.material === 'Dual/Tri-Color Silk PLA' && c.name === 'Red-Gold').family === 'multicolour');

  // A database from the first release (starter library only, one colour deleted) gains Numakers
  // on next start, and the deleted starter colour does not come back.
  const db = app.db;
  db.run("DELETE FROM filament_colours WHERE brand = 'Numakers'");
  db.run("DELETE FROM filament_colours WHERE brand = 'Bambu Lab' AND material = 'ABS' AND name = 'Olive'");
  db.run("DELETE FROM settings WHERE key = 'filament_library_sets'");
  db.run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('filament_library_seeded', '{}', '2026-10-27')");
  await stop(); await start();
  const after = await get('/api/e/filament_colours');
  assert.equal(after.filter((c) => c.brand === 'Numakers').length, 211);
  assert.ok(!after.some((c) => c.brand === 'Bambu Lab' && c.material === 'ABS' && c.name === 'Olive'), 'deleted colours stay deleted');
  await stop(); await start();
  assert.equal((await get('/api/e/filament_colours')).length, after.length, 'restarting adds nothing twice');
});
