// Base configuration (first run) and clearly-labelled demonstration data.
import { now } from './db.js';
import { HttpError } from './services.js';

// Seeded once on an empty database. These are configuration, not demo data:
// categories have no amounts, channels have no fees — enter your own values.
export function seedBaseConfig(svc) {
  const { db } = svc;
  if (db.get('SELECT COUNT(*) AS n FROM cost_categories').n === 0) {
    const cats = [
      { name: 'Labour & assembly', method: 'hourly', classification: 'direct', basis: 'per_unit', default_hours: 0, apply_by_default: 1, notes: 'Hours of hands-on work per finished unit × your labour rate.' },
      { name: 'Post-processing (sanding, painting)', method: 'hourly', classification: 'direct', basis: 'per_unit', default_hours: 0 },
      { name: 'Packaging materials', method: 'qty_unit', classification: 'direct', basis: 'per_unit', default_qty: 1, default_unit_cost: 0, apply_by_default: 1, notes: 'Use this OR list packaging as components — not both.' },
      { name: 'Failed prints & QC losses', method: 'percent', classification: 'direct', pct_base: 'filament', default_pct: 0, is_loss_allowance: 1, notes: 'Only if you do NOT record expected failed units or filament waste on the sheet.' },
      { name: 'Design & prototyping recovery', method: 'fixed', classification: 'overhead', basis: 'per_unit', default_amount: 0 },
      { name: 'Outsourced services', method: 'fixed', classification: 'direct', basis: 'per_unit', default_amount: 0 },
      { name: 'Business overhead allocation', method: 'fixed', classification: 'overhead', basis: 'per_unit', default_amount: 0, notes: 'Share of rent, internet, software per unit (estimate).' },
      { name: 'Shipping materials', method: 'fixed', classification: 'selling', basis: 'per_unit', default_amount: 0 },
      { name: 'Miscellaneous', method: 'fixed', classification: 'direct', basis: 'per_unit', default_amount: 0 },
    ];
    cats.forEach((c, i) => svc.createEntity('cost_categories', { ...c, sort_order: i }));
  }
  if (db.get('SELECT COUNT(*) AS n FROM sales_channels').n === 0) {
    const chans = [
      ['Direct sale', 'direct'], ['Instagram orders', 'instagram'], ['Website', 'website'], ['Amazon', 'marketplace'],
      ['Flipkart', 'marketplace'], ['Wholesale', 'wholesale'], ['Bulk / corporate', 'bulk'],
    ];
    chans.forEach(([name, kind], i) => svc.createEntity('sales_channels', { name, kind, sort_order: i, verified: 0, notes: 'Fees not set. Enter the current commission, payment and shipping fees, then tick "Fees verified".' }));
  }
}

const DEMO_TABLES = ['scenarios', 'finished_txns', 'orders', 'inventory_txns', 'production_batches', 'expenses', 'machine_events', 'products', 'materials', 'tariffs', 'printers', 'suppliers', 'sales_channels', 'cost_categories'];

export function demoStatus(db) {
  const counts = Object.fromEntries(DEMO_TABLES.map((t) => [t, db.get(`SELECT COUNT(*) AS n FROM ${t} WHERE is_demo = 1`).n]));
  return { present: Object.values(counts).some((n) => n > 0), counts };
}

export function removeDemo(svc) {
  const { db } = svc;
  // Refuse if real records point at demo records.
  const blockers = [
    ["SELECT COUNT(*) AS n FROM order_items i JOIN orders o ON o.id = i.order_id JOIN products p ON p.id = i.product_id WHERE o.is_demo = 0 AND p.is_demo = 1", 'real orders use demo products'],
    ["SELECT COUNT(*) AS n FROM batch_items i JOIN production_batches b ON b.id = i.batch_id JOIN products p ON p.id = i.product_id WHERE b.is_demo = 0 AND p.is_demo = 1", 'real batches use demo products'],
    ["SELECT COUNT(*) AS n FROM batch_materials bm JOIN production_batches b ON b.id = bm.batch_id JOIN materials m ON m.id = bm.material_id WHERE b.is_demo = 0 AND m.is_demo = 1", 'real batches use demo materials'],
    ["SELECT COUNT(*) AS n FROM inventory_txns t JOIN materials m ON m.id = t.material_id WHERE t.is_demo = 0 AND m.is_demo = 1", 'real stock transactions use demo materials'],
    ["SELECT COUNT(*) AS n FROM orders o JOIN sales_channels c ON c.id = o.channel_id WHERE o.is_demo = 0 AND c.is_demo = 1", 'real orders use a demo sales channel'],
  ];
  for (const [sql, msg] of blockers) {
    const n = db.get(sql).n;
    if (n) throw new HttpError(409, `Cannot remove demo data: ${n} ${msg}. Re-assign or void those records first.`);
  }
  return db.tx(() => {
    const before = demoStatus(db).counts;
    for (const t of DEMO_TABLES) db.run(`DELETE FROM ${t} WHERE is_demo = 1`);
    const s = svc.getSettings();
    const patch = {};
    if (s.defaults.printerId && !db.get('SELECT id FROM printers WHERE id = ?', s.defaults.printerId)) patch.printerId = null;
    if (s.defaults.tariffId && !db.get('SELECT id FROM tariffs WHERE id = ?', s.defaults.tariffId)) patch.tariffId = null;
    if (Object.keys(patch).length) svc.saveSettings({ defaults: patch }, 'Cleared defaults that pointed at demo records');
    svc.audit('demo', null, 'remove', before, 'Demonstration data removed');
    return { removed: before };
  });
}

export function seedDemo(svc) {
  const { db } = svc;
  if (demoStatus(db).present) throw new HttpError(409, 'Demo data is already loaded.');
  const demo = { demo: true };
  const d = (offset) => new Date(Date.now() - offset * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return db.tx(() => {
    const sup1 = svc.createEntity('suppliers', { name: 'DEMO Filament Traders', contact_person: 'Sales desk', phone: '+91 00000 00000', email: 'demo-supplier@example.com', notes: 'Demonstration supplier' }, demo);
    const sup2 = svc.createEntity('suppliers', { name: 'DEMO Electricals', notes: 'Demonstration supplier' }, demo);
    const pr1 = svc.createEntity('printers', { name: 'DEMO CoreXY #1', model: 'Enclosed CoreXY', purchase_price: 60000, purchase_date: d(400), residual_value: 10000, useful_hours: 8000, power_watts: 120, maintenance_per_hour: 1.5, opening_hours: 950, maintenance_interval_hours: 300, notes: 'Demonstration printer' }, demo);
    const pr2 = svc.createEntity('printers', { name: 'DEMO Bedslinger #2', model: 'Open frame', purchase_price: 22000, purchase_date: d(700), residual_value: 2000, useful_hours: 5000, power_watts: 150, maintenance_per_hour: 2, opening_hours: 2400, maintenance_interval_hours: 250, notes: 'Demonstration printer' }, demo);
    const tariff = svc.createEntity('tariffs', { name: 'DEMO Domestic tariff', rate_per_kwh: 8.5, effective_from: d(200), verified: 0, notes: 'Demonstration value — replace with your bill rate' }, demo);
    svc.createEntity('machine_events', { printer_id: pr1.id, date: d(40), type: 'maintenance', cost: 650, resets_maintenance: 1, notes: 'DEMO: belts, nozzle, lubrication' }, demo);
    svc.createEntity('machine_events', { printer_id: pr2.id, date: d(15), type: 'repair', cost: 1200, downtime_hours: 6, notes: 'DEMO: hotend replacement' }, demo);
    const mk = (row) => svc.createMaterial({ supplier_id: sup1.id, ...row }, demo);
    const plaW = mk({ sku: 'DEMO-PLA-WHT', name: 'DEMO PLA Matte White', kind: 'filament', unit: 'g', material_type: 'PLA', brand: 'DemoBrand', colour: 'White', spool_weight_g: 1000, spool_price: 1100, min_stock: 1500 });
    const plaB = mk({ sku: 'DEMO-PLA-BLK', name: 'DEMO PLA Black', kind: 'filament', unit: 'g', material_type: 'PLA', brand: 'DemoBrand', colour: 'Black', spool_weight_g: 1000, spool_price: 1050, min_stock: 1000 });
    const petg = mk({ sku: 'DEMO-PETG-CLR', name: 'DEMO PETG Clear', kind: 'filament', unit: 'g', material_type: 'PETG', brand: 'DemoBrand', colour: 'Clear', spool_weight_g: 1000, spool_price: 1300, min_stock: 500 });
    const e27 = mk({ sku: 'DEMO-E27', name: 'DEMO E27 lamp holder', kind: 'component', unit: 'pcs', current_cost: 42, supplier_id: sup2.id, min_stock: 10 });
    const wire = mk({ sku: 'DEMO-WIRE', name: 'DEMO Braided cable 2-core', kind: 'component', unit: 'm', current_cost: 22, supplier_id: sup2.id, min_stock: 20 });
    const plug = mk({ sku: 'DEMO-PLUG', name: 'DEMO Plug with switch', kind: 'component', unit: 'pcs', current_cost: 35, supplier_id: sup2.id, min_stock: 10 });
    const mag = mk({ sku: 'DEMO-MAG6', name: 'DEMO Neodymium magnet 6×3 mm', kind: 'component', unit: 'pcs', current_cost: 4, min_stock: 50 });
    const box = mk({ sku: 'DEMO-BOX-M', name: 'DEMO Shipping box (medium)', kind: 'packaging', unit: 'pcs', current_cost: 28, min_stock: 20 });
    const label = mk({ sku: 'DEMO-LABEL', name: 'DEMO Brand sticker', kind: 'packaging', unit: 'pcs', current_cost: 3, min_stock: 100 });
    const buy = (m, qty, unit, unit_cost, date, ref) => svc.postInventoryTxn({ material_id: m.id, type: 'purchase', qty, unit, unit_cost, date, reference: ref, supplier_id: m.supplier_id }, demo);
    buy(plaW, 3, 'kg', 1100, d(90), 'DEMO-PO-001');
    buy(plaB, 2, 'kg', 1050, d(90), 'DEMO-PO-001');
    buy(petg, 1, 'kg', 1300, d(80), 'DEMO-PO-002');
    buy(e27, 20, 'pcs', 42, d(85), 'DEMO-PO-003');
    buy(wire, 30, 'm', 22, d(85), 'DEMO-PO-003');
    buy(plug, 20, 'pcs', 35, d(85), 'DEMO-PO-003');
    buy(mag, 200, 'pcs', 4, d(70), 'DEMO-PO-004');
    buy(box, 50, 'pcs', 28, d(70), 'DEMO-PO-004');
    buy(label, 300, 'pcs', 3, d(70), 'DEMO-PO-004');
    // filament price rose on the second purchase
    buy(plaW, 2, 'kg', 1250, d(20), 'DEMO-PO-005');

    const demoCh = svc.createEntity('sales_channels', { name: 'DEMO Marketplace (sample fees)', kind: 'marketplace', commission_pct: 15, payment_fee_pct: 2, fixed_fee_per_order: 40, shipping_per_order: 65, tax_mode: 'none', units_per_order: 1, target_margin_pct: 25, verified: 0, notes: 'Sample numbers for demonstration only — NOT real marketplace fees.', sort_order: 99 }, demo);
    const insta = db.get("SELECT * FROM sales_channels WHERE kind = 'instagram' AND is_demo = 0 ORDER BY id LIMIT 1");
    const direct = db.get("SELECT * FROM sales_channels WHERE kind = 'direct' AND is_demo = 0 ORDER BY id LIMIT 1");
    const labourCat = db.get("SELECT * FROM cost_categories WHERE name = 'Labour & assembly'");
    const machine = (p) => ({ printerId: p.id, printerName: p.name, purchasePrice: p.purchase_price, residualValue: p.residual_value, usefulHours: p.useful_hours, maintenancePerHour: p.maintenance_per_hour, includeDepreciation: true, includeMaintenance: true });
    const fil = (m, usedG, wasteG) => ({ materialId: m.id, label: m.name, materialType: m.material_type, brand: m.brand, colour: m.colour, spoolWeightG: m.spool_weight_g, spoolPrice: m.spool_price, usedG, wasteG });
    const comp = (m, qty) => ({ materialId: m.id, name: m.name, qty, unit: m.unit, unitCost: m.current_cost });
    const channels = (prices) => Object.fromEntries(db.all('SELECT id FROM sales_channels WHERE archived = 0').map((c) => [c.id, { enabled: c.id in prices, actualPrice: prices[c.id] ?? null }]));
    const pricing = (prices, marginPct = 30) => ({ config: { method: 'channel', markupPct: 60, marginPct, targetType: 'margin', targetProfitPerUnit: 0, includeOverhead: true, roundTo: 9 }, channels: channels(prices), orderQty: 1 });
    const labour = (hours, rate = 150) => ({ categoryId: labourCat?.id, name: 'Labour & assembly', method: 'hourly', classification: 'direct', basis: 'per_unit', enabled: true, hours, rate });

    const lamp = svc.createProduct({ sku: 'DEMO-LAMP-01', name: 'DEMO Ripple Table Lamp', category: 'Lamps', description: 'Demonstration product: spiral-vase lampshade with E27 fitting.', status: 'active', created_date: d(120), target_margin_pct: 30, design_version: 'v1' }, {
      ...demo,
      revision: { print_settings: '0.6 mm nozzle, vase mode, 0.3 mm layers', notes: 'First release' },
      sheet: {
        batch: { unitsPerJob: 1, expectedFailedUnits: 0, printHours: 7.5 },
        filaments: [fil(plaW, 210, 15)], filamentWasteIncluded: false,
        electricity: { printerWatts: pr1.power_watts, ratePerKwh: tariff.rate_per_kwh, tariffId: tariff.id, extra: [] },
        machine: machine(pr1),
        components: [comp(e27, 1), comp(wire, 1.8), comp(plug, 1), comp(box, 1), comp(label, 1)],
        custom: [labour(0.5), { name: 'Business overhead allocation', method: 'fixed', classification: 'overhead', basis: 'per_unit', enabled: true, amount: 40 }],
        pricing: pricing({ [direct.id]: 1499, [insta.id]: 1599, [demoCh.id]: 1799 }),
      },
    });
    const org = svc.createProduct({ sku: 'DEMO-ORG-02', name: 'DEMO Hex Desk Organiser', category: 'Organisers', description: 'Demonstration product: magnetic modular desk organiser, printed 4 per plate.', status: 'active', created_date: d(100), design_version: 'v1' }, {
      ...demo,
      sheet: {
        batch: { unitsPerJob: 4, expectedFailedUnits: 0, printHours: 9 },
        filaments: [fil(plaB, 320, 0)], filamentWasteIncluded: false,
        electricity: { printerWatts: pr2.power_watts, ratePerKwh: tariff.rate_per_kwh, tariffId: tariff.id, extra: [] },
        machine: machine(pr2),
        components: [comp(mag, 6), comp(label, 1)],
        custom: [labour(0.15), { name: 'Failed prints & QC losses', method: 'percent', classification: 'direct', pctBase: 'filament', pct: 8, isLossAllowance: true, enabled: true }],
        pricing: pricing({ [direct.id]: 449, [demoCh.id]: 499 }, 35),
      },
    });
    const planter = svc.createProduct({ sku: 'DEMO-PLANT-03', name: 'DEMO Faceted Planter', category: 'Home decor', description: 'Demonstration product in testing.', status: 'testing', created_date: d(30), design_version: 'v0.9' }, {
      ...demo,
      sheet: {
        batch: { unitsPerJob: 2, expectedFailedUnits: 0, printHours: 6 },
        filaments: [fil(petg, 260, 20)],
        electricity: { printerWatts: pr1.power_watts, ratePerKwh: tariff.rate_per_kwh, tariffId: tariff.id, extra: [] },
        machine: machine(pr1), components: [], custom: [labour(0.1)],
        pricing: pricing({}, 30),
      },
    });
    // lamp redesign: thinner walls, faster print
    const v1 = svc.currentSheet(lamp.id).sheet;
    const v2sheet = JSON.parse(JSON.stringify(v1));
    v2sheet.batch.printHours = 6; v2sheet.filaments[0].usedG = 185;
    svc.createRevision(lamp.id, { version: 'v2', date: d(60), print_settings: '0.6 mm nozzle, vase mode, 0.32 mm layers, 1.2 mm wall', notes: 'Thinner wall, 1.5 h faster', sheet: v2sheet });

    // production
    const b1 = svc.saveBatch({
      batch_code: 'DEMO-B001', date: d(55), printer_id: pr1.id, planned_hours: 12, actual_hours: 12.5, rate_per_kwh: tariff.rate_per_kwh,
      labour_hours: 1, labour_rate: 150, allocation_method: 'accepted_units', qc_notes: 'DEMO: one shade warped at the base.',
      items: [{ product_id: lamp.id, units_started: 2, units_failed: 0, units_reworked: 0, units_accepted: 2 }],
      materials: [{ material_id: plaW.id, qty: 400, waste_qty: 30 }, { material_id: e27.id, qty: 2, item_line: 1 }, { material_id: wire.id, qty: 3.6, item_line: 1 }, { material_id: plug.id, qty: 2, item_line: 1 }],
    }, null, demo);
    svc.completeBatch(b1.id);
    const b2 = svc.saveBatch({
      batch_code: 'DEMO-B002', date: d(35), printer_id: pr2.id, planned_hours: 18, actual_hours: 19, rate_per_kwh: tariff.rate_per_kwh,
      labour_hours: 1.5, labour_rate: 150, allocation_method: 'accepted_units', qc_notes: 'DEMO: 1 plate failed mid-print (bed adhesion). 1 unit sanded and accepted.',
      items: [{ product_id: org.id, units_started: 8, units_failed: 2, units_reworked: 1, units_accepted: 6 }],
      materials: [{ material_id: plaB.id, qty: 700, waste_qty: 80 }, { material_id: mag.id, qty: 36, item_line: 1 }],
    }, null, demo);
    svc.completeBatch(b2.id);
    const b3 = svc.saveBatch({
      batch_code: 'DEMO-B003', date: d(10), printer_id: pr1.id, planned_hours: 6, actual_hours: 6.3, rate_per_kwh: tariff.rate_per_kwh,
      allocation_method: 'accepted_units', qc_notes: 'DEMO draft batch — not completed, so no stock is deducted yet.',
      items: [{ product_id: planter.id, units_started: 2, units_failed: 0, units_reworked: 0, units_accepted: 0 }],
      materials: [{ material_id: petg.id, qty: 280, waste_qty: 20 }],
    }, null, demo);
    void b3;

    // orders
    svc.saveOrder({ order_no: 'DEMO-ORD-1001', date: d(30), customer_ref: 'Instagram @demo_customer', channel_id: insta.id, prices_include_tax: 0, items: [{ product_id: lamp.id, qty: 1, unit_price: 1599 }], shipping_charged: 80, payment_fee: 32, shipping_expense: 90, packaging_expense: 0, payment_status: 'paid', amount_paid: 1679, dispatch_status: 'dispatched', delivery_status: 'delivered' }, null, demo);
    svc.saveOrder({ order_no: 'DEMO-ORD-1002', date: d(20), customer_ref: 'DEMO marketplace order', channel_id: demoCh.id, prices_include_tax: 0, items: [{ product_id: org.id, qty: 2, unit_price: 499 }], commission: 149.7, payment_fee: 19.96, shipping_expense: 65, payment_status: 'paid', amount_paid: 998, dispatch_status: 'dispatched', delivery_status: 'delivered' }, null, demo);
    svc.saveOrder({ order_no: 'DEMO-ORD-1003', date: d(5), customer_ref: 'DEMO walk-in, pays on delivery', channel_id: direct.id, prices_include_tax: 0, items: [{ product_id: org.id, qty: 1, unit_price: 449 }, { product_id: lamp.id, qty: 1, unit_price: 1499 }], order_discount: 100, payment_status: 'unpaid', payment_due_date: d(1), dispatch_status: 'dispatched', delivery_status: 'pending' }, null, demo);
    svc.saveOrder({ order_no: 'DEMO-ORD-1004', date: d(3), customer_ref: 'DEMO custom planter enquiry', channel_id: direct.id, order_type: 'custom', prices_include_tax: 0, items: [{ product_id: planter.id, qty: 4, unit_price: 699 }], payment_status: 'partial', amount_paid: 1000 }, null, demo);

    // expenses
    const exp = (row) => svc.createEntity('expenses', row, demo);
    exp({ date: d(25), category: 'Rent', amount: 6000, supplier: 'DEMO landlord', notes: 'DEMO studio rent share', recurring: 1, recurrence: 'monthly' });
    exp({ date: d(25), category: 'Internet', amount: 799, supplier: 'DEMO ISP', recurring: 1, recurrence: 'monthly' });
    exp({ date: d(60), category: 'Software subscriptions', amount: 6000, allocation: 'spread', spread_months: 12, notes: 'DEMO annual CAD licence spread over 12 months' });
    exp({ date: d(18), category: 'Marketing', amount: 1500, notes: 'DEMO Instagram ads' });
    exp({ date: d(22), category: 'Electricity', amount: 900, included_in_costing: 1, notes: 'DEMO: printer electricity is already in batch costs, so excluded from operating expenses' });

    svc.saveScenario({ product_id: lamp.id, channel_id: demoCh.id, name: 'DEMO: PLA +15%, price ₹1,899', overrides: { filamentPriceChangePct: 15, sellingPrice: 1899 } }, demo);
    if (!svc.getSettings().defaults.printerId) svc.saveSettings({ defaults: { printerId: pr1.id, tariffId: tariff.id } }, 'Demo printer and tariff set as defaults');
    svc.audit('demo', null, 'seed', null, `Demo data loaded ${now()}`);
    return demoStatus(db);
  });
}
