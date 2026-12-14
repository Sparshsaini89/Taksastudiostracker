// End-to-end acceptance tests through the HTTP API with a real on-disk database.
// Numbered tests map to section 11 of the brief.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

const dataDir = mkdtempSync(join(tmpdir(), 'taksa-test-'));
let app, base;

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

before(start);
after(async () => { await stop(); rmSync(dataDir, { recursive: true, force: true }); });

const state = {};

test('setup: printer, tariff, filament and components', async () => {
  state.printer = await post('/api/e/printers', { name: 'Test printer', purchase_price: 30000, residual_value: 5000, useful_hours: 5000, power_watts: 120, maintenance_per_hour: 1, maintenance_interval_hours: 200 });
  state.tariff = await post('/api/e/tariffs', { name: 'Home', rate_per_kwh: 8, effective_from: '2026-01-01', verified: 1 });
  state.pla = await post('/api/materials', { sku: 'PLA-W', name: 'PLA White', kind: 'filament', unit: 'g', spool_weight_g: 1000, spool_price: 1200, material_type: 'PLA', min_stock: 100 });
  assert.equal(state.pla.current_cost, 1.2);
  state.e27 = await post('/api/materials', { sku: 'E27', name: 'E27 holder', kind: 'component', unit: 'pcs', current_cost: 45 });
  state.wire = await post('/api/materials', { sku: 'WIRE', name: 'Wire', kind: 'component', unit: 'm', current_cost: 20 });
  const chans = await get('/api/e/sales_channels');
  assert.ok(chans.length >= 7, 'default channels seeded');
  assert.ok(chans.every((c) => c.commission_pct === 0 && c.verified === 0), 'no marketplace fees assumed');
  state.direct = chans.find((c) => c.kind === 'direct');
  state.amazon = chans.find((c) => c.name === 'Amazon');
  // user enters their own fee structure
  state.amazon = await put(`/api/e/sales_channels/${state.amazon.id}`, { commission_pct: 15, payment_fee_pct: 2, fixed_fee_per_order: 40, shipping_per_order: 60, target_margin_pct: 20 });
});

const lampSheet = () => ({
  batch: { unitsPerJob: 1, expectedFailedUnits: 0, printHours: 6 },
  filaments: [{ materialId: state.pla.id, label: 'PLA White', spoolWeightG: 1000, spoolPrice: 1200, usedG: 180, wasteG: 20 }],
  electricity: { printerWatts: 120, ratePerKwh: 8, tariffId: state.tariff.id },
  machine: { printerId: state.printer.id, purchasePrice: 30000, residualValue: 5000, usefulHours: 5000, maintenancePerHour: 1 },
  components: [{ materialId: state.e27.id, name: 'E27 holder', qty: 1, unit: 'pcs', unitCost: 45 }, { materialId: state.wire.id, name: 'Wire', qty: 1.5, unit: 'm', unitCost: 20 }],
  custom: [{ name: 'Labour', method: 'hourly', classification: 'direct', basis: 'per_unit', hours: 0.5, rate: 200 }],
  pricing: { config: { method: 'channel', marginPct: 30, targetType: 'margin', roundTo: 1 }, channels: { [state.direct.id]: { enabled: true, actualPrice: 999 }, [state.amazon.id]: { enabled: true, actualPrice: 1199 } } },
});

test('1. two products with different cost structures saved independently', async () => {
  state.lamp = await post('/api/products', { sku: 'LAMP-1', name: 'Lamp', category: 'Lamps', status: 'active', design_version: 'v1' });
  state.org = await post('/api/products', { sku: 'ORG-1', name: 'Organiser', category: 'Organisers' });
  await post(`/api/products/${state.lamp.id}/sheets`, { sheet: lampSheet(), note: 'First real costing' });
  await post(`/api/products/${state.org.id}/sheets`, {
    sheet: {
      batch: { unitsPerJob: 4, expectedFailedUnits: 1, printHours: 10 },
      filaments: [{ materialId: state.pla.id, label: 'PLA White', spoolWeightG: 1000, spoolPrice: 1200, usedG: 400 }],
      electricity: { printerWatts: 100, ratePerKwh: 10 }, machine: { includeDepreciation: false, includeMaintenance: false },
      components: [], custom: [], pricing: { config: { method: 'markup', markupPct: 100 }, channels: { [state.direct.id]: { enabled: true, actualPrice: 399 } } },
    },
  });
  const lamp = await get(`/api/products/${state.lamp.id}`);
  const org = await get(`/api/products/${state.org.id}`);
  // lamp: 240 + 5.76 + 30 + 6 + 75 + 100 = 456.76
  assert.equal(lamp.current.result.totals.directPerUnit, 456.76);
  // organiser: (480 + 10) / 3 = 163.33
  assert.equal(org.current.result.totals.directPerUnit, 163.33);
  assert.equal(lamp.sheets.length, 2); // default sheet at creation + saved sheet
  // duplicate SKU rejected
  await assert.rejects(post('/api/products', { sku: 'LAMP-1', name: 'Dup' }), (e) => e.status === 409);
});

test('2. filament price change updates cost without deleting earlier records', async () => {
  const before = await get(`/api/products/${state.lamp.id}`);
  const savedVersion = before.current.version_no;
  await put(`/api/materials/${state.pla.id}`, { spool_price: 1500, _note: 'Supplier price rise' });
  const after = await get(`/api/products/${state.lamp.id}`);
  assert.equal(after.current.version_no, savedVersion, 'no silent new version');
  assert.equal(after.current.result.totals.directPerUnit, 456.76, 'saved snapshot unchanged');
  // live: filament 200 g × 1.50 = 300 → +60
  assert.equal(after.live.liveDirect, 516.76);
  assert.equal(after.live.delta, 60);
  const mat = await get(`/api/materials/${state.pla.id}`);
  assert.deepEqual(mat.prices.map((p) => p.cost_per_unit).sort(), [1.2, 1.5]);
  // user saves the recalculated version
  const saved = await post(`/api/products/${state.lamp.id}/sheets`, { sheet: after.live.sheet, note: 'PLA price increase' });
  assert.equal(saved.result.totals.directPerUnit, 516.76);
  assert.ok(saved.changes.some((c) => c.field.includes('spoolPrice') && c.before === 1200 && c.after === 1500));
  const v = await get(`/api/products/${state.lamp.id}`);
  assert.equal(v.sheets.length, 3);
  assert.equal(v.sheets.find((s) => s.version_no === savedVersion).totals.directPerUnit, 456.76);
});

test('3. new cost category without code changes', async () => {
  const cat = await post('/api/e/cost_categories', { name: 'Laser engraving (outsourced)', method: 'qty_unit', classification: 'direct', basis: 'per_unit', default_qty: 1, default_unit_cost: 25, apply_by_default: 1 });
  const def = await get('/api/products/default-sheet');
  const line = def.custom.find((c) => c.categoryId === cat.id);
  assert.ok(line, 'new category appears on new sheets');
  const sheet = (await get(`/api/products/${state.lamp.id}`)).current.sheet;
  sheet.custom.push(line);
  const s = await post(`/api/products/${state.lamp.id}/sheets`, { sheet, note: 'Added engraving' });
  assert.equal(s.result.totals.directPerUnit, 541.76);
  // disable it for this product: history kept, cost removed
  sheet.custom[sheet.custom.length - 1].enabled = false;
  const s2 = await post(`/api/products/${state.lamp.id}/sheets`, { sheet, note: 'Engraving off' });
  assert.equal(s2.result.totals.directPerUnit, 516.76);
  assert.ok(s2.sheet.custom.some((c) => c.name === 'Laser engraving (outsourced)' && c.enabled === false));
  // rename + reorder
  await put(`/api/e/cost_categories/${cat.id}`, { name: 'Engraving' });
  const cats = await get('/api/e/cost_categories');
  await post('/api/categories/reorder', { ids: [cat.id, ...cats.filter((c) => c.id !== cat.id).map((c) => c.id)] });
  assert.equal((await get('/api/e/cost_categories'))[0].name, 'Engraving');
});

test('4. batch with successful units and failed prints', async () => {
  await post('/api/inventory/txns', { material_id: state.pla.id, type: 'purchase', qty: 2, unit: 'kg', unit_cost: 1500, date: '2026-10-01' });
  await post('/api/inventory/txns', { material_id: state.e27.id, type: 'purchase', qty: 10, unit_cost: 45, date: '2026-10-01' });
  const b = await post('/api/batches', {
    batch_code: 'B-001', date: '2026-10-05', printer_id: state.printer.id, actual_hours: 10, rate_per_kwh: 8, labour_hours: 1, labour_rate: 200,
    items: [{ product_id: state.lamp.id, units_started: 6, units_failed: 1, units_reworked: 1, units_accepted: 4 }, { product_id: state.org.id, units_started: 4, units_failed: 0, units_accepted: 4 }],
    materials: [{ material_id: state.pla.id, qty: 450, waste_qty: 40 }, { material_id: state.e27.id, qty: 4, item_line: 1 }],
  });
  assert.equal(b.status, 'draft');
  let pla = await get(`/api/materials/${state.pla.id}`);
  assert.equal(pla.on_hand, 2000, 'draft does not deduct stock');
  const done = await post(`/api/batches/${b.id}/complete`);
  // shared: elec 1.2 kWh × 8 = 9.6, dep 50, maint 10, labour 200, PLA 450 g × 1.5 = 675 → 944.6; split 4:4 = 472.3 each
  // lamp: 472.3 + 4 × 45 = 652.3 → ₹163.08 per accepted unit; organiser 472.3 / 4 = 118.08 (rounded to paise)
  assert.equal(done.status, 'completed');
  assert.equal(done.total_cost, 1124.6);
  assert.equal(done.items[0].cost_per_unit, 163.08);
  assert.equal(done.items[1].cost_per_unit, 118.08);
  pla = await get(`/api/materials/${state.pla.id}`);
  assert.equal(pla.on_hand, 1550, 'stock deducted only when production is recorded');
  const fg = await get('/api/finished');
  assert.equal(fg.find((p) => p.id === state.lamp.id).on_hand, 4);
  // duplicate batch ID rejected
  await assert.rejects(post('/api/batches', { batch_code: 'B-001', date: '2026-10-06', items: [{ product_id: state.lamp.id, units_started: 1, units_accepted: 1 }] }), (e) => e.status === 409);
  // impossible counts rejected
  await assert.rejects(post('/api/batches', { batch_code: 'B-BAD', date: '2026-10-06', items: [{ product_id: state.lamp.id, units_started: -1 }] }), (e) => e.status === 400);
});

test('5. marketplace % fees and target margin', async () => {
  const p = await get(`/api/products/${state.lamp.id}`);
  const amz = p.current.pricing.find((x) => x.channelId === state.amazon.id);
  // (516.76 + 40 + 60) / (1 − 0.17 − 0.20) = 616.76 / 0.63 = 978.98
  assert.equal(amz.result.targetPrice, 978.98);
  assert.equal(amz.result.recommendedPrice, 979);
  assert.equal(amz.channel.estimated, true, 'unverified fees flagged as estimate');
  // at ₹1,199: revenue 1199, fees 203.83, contribution 1199 − 516.76 − 203.83 − 100 = 378.41
  assert.equal(amz.result.atActual.contribution, 378.41);
  assert.equal(amz.result.belowTarget, false);
});

test('6. save, close, reopen and retrieve', async () => {
  const countBefore = (await get('/api/products')).length;
  await stop();
  await start();
  const products = await get('/api/products');
  assert.equal(products.length, countBefore);
  const lamp = await get(`/api/products/${state.lamp.id}`);
  assert.equal(lamp.sheets.length, 5);
  assert.equal((await get(`/api/batches/${1}`)).batch_code, 'B-001');
});

test('7. history of cost and selling-price changes', async () => {
  const sheet = (await get(`/api/products/${state.lamp.id}`)).current.sheet;
  sheet.pricing.channels[state.amazon.id].actualPrice = 1299;
  await post(`/api/products/${state.lamp.id}/sheets`, { sheet, note: 'Price rise on Amazon' });
  const p = await get(`/api/products/${state.lamp.id}`);
  const latest = p.sheets[0];
  assert.equal(latest.note, 'Price rise on Amazon');
  assert.equal(latest.prices.find((x) => x.channelId === state.amazon.id).actualPrice, 1299);
  assert.equal(p.sheets.find((s) => s.version_no === 1 + 1).prices.find((x) => x.channelId === state.amazon.id).actualPrice, 1199);
  const full = await get(`/api/sheets/${latest.id}`);
  assert.ok(full.changes.some((c) => c.field.includes('actualPrice') && c.before === 1199 && c.after === 1299));
  assert.ok(p.audit.some((a) => a.note === 'Price rise on Amazon'));
  // compare and restore an earlier configuration
  const v2 = p.sheets.find((s) => s.version_no === 2);
  const cmp = await get(`/api/sheets/compare?a=${v2.id}&b=${latest.id}`);
  assert.ok(cmp.changes.some((c) => c.field === 'totals.directPerUnit' && c.before === 456.76 && c.after === 516.76));
  const restored = await post(`/api/sheets/${v2.id}/restore`, { note: 'Undo test' });
  assert.equal(restored.result.totals.directPerUnit, 456.76);
  assert.equal(restored.restored_from, v2.id);
  assert.equal((await get(`/api/products/${state.lamp.id}`)).sheets.length, 7, 'restore adds a version, never deletes');
});

test('orders: revenue only when recognized, stock + COGS, returns', async () => {
  const o = await post('/api/orders', { order_no: 'ORD-1', date: '2026-10-10', channel_id: state.amazon.id, prices_include_tax: 0, items: [{ product_id: state.lamp.id, qty: 2, unit_price: 1299 }], commission: 389.7, payment_fee: 51.96, shipping_expense: 120 });
  assert.equal(o.recognized, false, 'created order is not revenue');
  let dash = await get('/api/dashboard');
  assert.equal(dash.actual.revenue, 0);
  const shippedO = await put(`/api/orders/${o.id}`, { dispatch_status: 'dispatched', shipped_date: '2026-10-12' });
  assert.equal(shippedO.stock_deducted, 1);
  assert.equal(shippedO.items[0].cost_source, 'actual');
  assert.equal(shippedO.items[0].unit_cost, 163.08);
  assert.equal((await get('/api/finished')).find((p) => p.id === state.lamp.id).on_hand, 2);
  const delivered = await put(`/api/orders/${o.id}`, { delivery_status: 'delivered', delivered_date: '2026-10-13', paid_date: '2026-10-13', payment_status: 'paid', amount_paid: 2598 });
  assert.equal(delivered.recognized, true);
  // revenue 2598; COGS 2 × 163.08 = 326.16; selling 561.66; contribution 1710.18
  assert.equal(delivered.financials.contribution, 1710.18);
  // duplicate order number
  await assert.rejects(post('/api/orders', { order_no: 'ORD-1', date: '2026-10-11', items: [{ product_id: state.lamp.id, qty: 1, unit_price: 1 }] }), (e) => e.status === 409);
  // items locked after dispatch
  await assert.rejects(put(`/api/orders/${o.id}`, { items: [{ product_id: state.lamp.id, qty: 5, unit_price: 1299 }] }), (e) => e.status === 400);
  // return 1, restocked, refund
  const ret = await put(`/api/orders/${o.id}`, { delivery_status: 'returned', refund_amount: 1299, refund_date: '2026-10-15', items: [{ product_id: state.lamp.id, qty: 2, unit_price: 1299, returned_qty: 1, restocked: true }] });
  assert.equal(ret.financials.netRevenue, 1299);
  assert.equal(ret.financials.cogs, 163.08);
  assert.equal((await get('/api/finished')).find((p) => p.id === state.lamp.id).on_hand, 3);
});

test('9. dashboard separates estimates from actuals', async () => {
  await post('/api/e/expenses', { date: '2026-10-01', category: 'Rent', amount: 3000 });
  await post('/api/e/expenses', { date: '2026-10-02', category: 'Electricity bill', amount: 500, included_in_costing: 1 });
  const d = await get('/api/dashboard?from=2026-10-01&to=2026-10-31');
  assert.ok(d.estimated.note.includes('Not actual'));
  assert.ok(d.estimated.products.length >= 2);
  assert.equal(d.actual.recognizedOrders, 1);
  assert.equal(d.actual.revenue, 1299);
  assert.equal(d.actual.operatingExpenses, 3000, 'costed electricity excluded');
  assert.equal(d.actual.excludedAsInCosting, 500);
  assert.equal(d.actual.operatingProfit, money(1299 - 163.08 - 561.66 - 3000));
  assert.equal(d.production.units_failed, 1);
  const alerts = await get('/api/alerts');
  assert.ok(Array.isArray(alerts));
  // financial records cannot be hard-deleted
  const exps = await get('/api/e/expenses');
  await assert.rejects(api('DELETE', `/api/e/expenses/${exps[0].id}`), (e) => e.status === 400);
  await post(`/api/e/expenses/${exps[0].id}/archive`, { reason: 'Entered twice' });
  assert.equal((await get('/api/e/expenses')).length, exps.length - 1);
});
function money(v) { return Math.round(v * 100) / 100; }

test('scenario is kept separate until explicitly applied', async () => {
  const before = (await get(`/api/products/${state.lamp.id}`)).sheets.length;
  const r = await post('/api/scenarios/preview', { product_id: state.lamp.id, channel_id: state.amazon.id, overrides: { filamentPriceChangePct: 20, sellingPrice: 1399 } });
  assert.ok(r.proposed.cost.totals.directPerUnit > r.current.cost.totals.directPerUnit);
  const s = await post('/api/scenarios', { product_id: state.lamp.id, channel_id: state.amazon.id, name: 'PLA +20%', overrides: { filamentPriceChangePct: 20, sellingPrice: 1399 } });
  assert.equal((await get(`/api/products/${state.lamp.id}`)).sheets.length, before, 'saving a scenario does not change costs');
  const applied = await post(`/api/scenarios/${s.id}/apply`, {});
  assert.equal(applied.pricing.find((p) => p.channelId === state.amazon.id).actualPrice, 1399);
  assert.equal((await get(`/api/products/${state.lamp.id}`)).sheets.length, before + 1);
});

test('8. export and restore', async () => {
  const csv = await get('/api/export/products');
  assert.ok(csv.toString('utf8').includes('LAMP-1'));
  const xlsx = await get('/api/export/all');
  assert.equal(xlsx.slice(0, 2).toString(), 'PK', 'xlsx is a zip file');
  const rep = await get('/api/reports/product-costs?format=csv');
  assert.ok(rep.toString('utf8').includes('Lamp'));
  const backup = await get('/api/backup/download');
  assert.equal(backup.app, 'taksa-costing');
  const products = backup.counts.products;
  const lampSheets = (await get(`/api/products/${state.lamp.id}`)).sheets.length;
  // damage data, then restore
  await post('/api/products', { sku: 'TEMP', name: 'Temporary' });
  assert.equal((await get('/api/products')).length, products + 1);
  await assert.rejects(post('/api/restore', { backup: { ...backup, checksum: 'x' }, confirm: 'RESTORE' }), (e) => e.status === 400);
  const res = await post('/api/restore', { backup, confirm: 'RESTORE' });
  assert.equal(res.restored, true);
  assert.equal((await get('/api/products')).length, products);
  assert.equal((await get(`/api/products/${state.lamp.id}`)).sheets.length, lampSheets);
  const ic = await get('/api/integrity');
  assert.equal(ic.ok, true, JSON.stringify(ic.checks.filter((c) => !c.ok)));
});

test('demo data loads, is labelled, and can be removed', async () => {
  const st = await post('/api/demo/seed');
  assert.equal(st.present, true);
  const prods = await get('/api/products');
  assert.ok(prods.filter((p) => p.is_demo).every((p) => p.name.startsWith('DEMO')));
  const d = await get('/api/dashboard');
  assert.ok(d.actual.recognizedOrders >= 3);
  await assert.rejects(post('/api/demo/remove', {}), (e) => e.status === 400);
  await post('/api/demo/remove', { confirm: 'REMOVE' });
  assert.equal((await get('/api/demo')).present, false);
  assert.ok((await get('/api/products')).every((p) => !p.is_demo));
  assert.equal((await get('/api/integrity')).ok, true);
});
