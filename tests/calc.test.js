// Calculation tests. Every expected value below was worked out by hand; the
// arithmetic is shown in the comments and in docs/CALCULATIONS.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  money, convertQty, convertUnitCost, filamentCostPerGram, electricityKwh, depreciationPerHour,
  allocateShared, computeCostSheet, computePricing, applyScenario, compareScenario,
  computeBatch, valueStock, computeOrder, isRecognized, expenseInPeriod, profitSummary,
} from '../shared/calc.js';

const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.006, `${msg ?? ''} expected ${b}, got ${a}`);

// ---------------------------------------------------------------- example sheets
// Lamp: 1 unit per job, 6 h print.
export const lampSheet = () => ({
  batch: { unitsPerJob: 1, expectedFailedUnits: 0, printHours: 6 },
  filaments: [{ label: 'PLA Matte White', spoolWeightG: 1000, spoolPrice: 1200, usedG: 180, wasteG: 20 }],
  filamentWasteIncluded: false,
  electricity: { printerWatts: 120, ratePerKwh: 8, extra: [] },
  machine: { purchasePrice: 30000, residualValue: 5000, usefulHours: 5000, maintenancePerHour: 1 },
  components: [
    { name: 'E27 lamp holder', qty: 1, unit: 'pcs', unitCost: 45 },
    { name: 'Braided wire', qty: 1.5, unit: 'm', unitCost: 20 },
    { name: 'Plug', qty: 1, unit: 'pcs', unitCost: 25 },
  ],
  custom: [
    { categoryId: 1, name: 'Labour & assembly', method: 'hourly', classification: 'direct', basis: 'per_unit', hours: 0.5, rate: 200 },
    { categoryId: 2, name: 'Packaging box', method: 'fixed', classification: 'direct', basis: 'per_unit', amount: 35 },
    { categoryId: 3, name: 'Quality control', method: 'percent', classification: 'direct', pct: 5, pctBase: 'direct_subtotal' },
    { categoryId: 4, name: 'Rent allocation', method: 'fixed', classification: 'overhead', basis: 'per_unit', amount: 15 },
    { categoryId: 5, name: 'Photography', method: 'fixed', classification: 'overhead', basis: 'per_unit', amount: 99, enabled: false },
  ],
});

test('primitive formulas', () => {
  assert.equal(filamentCostPerGram(1200, 1000), 1.2);
  assert.equal(electricityKwh(120, 6), 0.72);
  assert.equal(depreciationPerHour(30000, 5000, 5000), 5);
  assert.ok(Number.isNaN(filamentCostPerGram(1200, 0)));
});

test('unit conversion', () => {
  assert.equal(convertQty(2, 'kg', 'g'), 2000);
  assert.equal(convertQty(1, 'm', 'cm'), 100);
  assert.equal(convertQty(250, 'ml', 'l'), 0.25);
  close(convertUnitCost(1500, 'kg', 'g'), 1.5); // ₹1500/kg = ₹1.50/g
  assert.throws(() => convertQty(1, 'g', 'm'), /Cannot convert/);
  assert.throws(() => convertQty(1, 'g', 'furlong'), /Unknown unit/);
});

test('lamp cost sheet — every category', () => {
  const r = computeCostSheet(lampSheet());
  assert.equal(r.valid, true);
  // filament (180 + 20) g × ₹1.20 = ₹240
  assert.equal(r.filament.costPerUnit, 240);
  // 120 W × 6 h / 1000 = 0.72 kWh × ₹8 = ₹5.76
  assert.equal(r.electricity.costPerUnit, 5.76);
  // (30000 − 5000) / 5000 = ₹5/h × 6 h = ₹30; maintenance ₹1/h × 6 = ₹6
  assert.equal(r.machine.depreciationPerUnit, 30);
  assert.equal(r.machine.maintenancePerUnit, 6);
  // 45 + 1.5×20 + 25 = ₹100
  assert.equal(r.components.costPerUnit, 100);
  // direct before % = 240 + 5.76 + 30 + 6 + 100 + 100 (labour) + 35 = 516.76; QC 5% = 25.838
  const qc = r.custom.find((c) => c.name === 'Quality control');
  assert.equal(qc.costPerUnit, 25.84);
  assert.equal(r.totals.directPerUnit, 542.6); // 542.598
  assert.equal(r.totals.overheadPerUnit, 15); // disabled photography line excluded
  assert.equal(r.totals.fullCostPerUnit, 557.6);
  assert.equal(r.custom.find((c) => c.name === 'Photography').included, false);
});

test('waste is not double counted when already included in grams used', () => {
  const s = lampSheet();
  s.filamentWasteIncluded = true;
  const r = computeCostSheet(s);
  assert.equal(r.filament.costPerUnit, 216); // 180 g × 1.20, the 20 g is informational
});

test('multi-unit batch with failed prints', () => {
  // 4 units per plate, 1 expected to fail → 3 saleable.
  // filament 400 g × ₹1.00 = ₹400; electricity 100 W × 10 h = 1 kWh × ₹10 = ₹10;
  // labour ₹60 per batch; magnets 2 × ₹5 per saleable unit.
  const r = computeCostSheet({
    batch: { unitsPerJob: 4, expectedFailedUnits: 1, printHours: 10 },
    filaments: [{ label: 'PETG', spoolWeightG: 1000, spoolPrice: 1000, usedG: 400, wasteG: 0 }],
    electricity: { printerWatts: 100, ratePerKwh: 10 },
    machine: { includeDepreciation: false, includeMaintenance: false },
    components: [{ name: 'Magnet', qty: 2, unitCost: 5 }],
    custom: [{ name: 'Labour', method: 'fixed', basis: 'per_batch', classification: 'direct', amount: 60 }],
  });
  assert.equal(r.valid, true);
  assert.equal(r.batch.saleableUnits, 3);
  assert.equal(r.batch.failureRatePct, 25);
  assert.equal(r.filament.costPerUnit, 133.33); // 400 / 3
  assert.equal(r.electricity.costPerUnit, 3.33);
  // (400 + 10 + 60) / 3 + 10 = 166.667
  assert.equal(r.totals.directPerUnit, 166.67);
  // job cost = 400 + 10 + 60 + 3 × 10 = 500
  assert.equal(r.totals.jobCost, 500);
});

test('double-count warning for loss allowance plus recorded failures', () => {
  const s = lampSheet();
  s.batch.unitsPerJob = 2; s.batch.expectedFailedUnits = 1;
  s.custom.push({ name: 'Failed print allowance', method: 'percent', pct: 10, pctBase: 'filament', isLossAllowance: true });
  const r = computeCostSheet(s);
  assert.ok(r.issues.some((i) => i.level === 'warning' && /count the same loss twice/.test(i.message)));
});

test('validation rejects impossible values', () => {
  const r = computeCostSheet({
    batch: { unitsPerJob: 2, expectedFailedUnits: 2, printHours: -1 },
    filaments: [{ spoolWeightG: 0, spoolPrice: 100, usedG: 10 }],
    machine: { purchasePrice: 1000, residualValue: 2000, usefulHours: 100 },
  });
  assert.equal(r.valid, false);
  const fields = r.issues.filter((i) => i.level === 'error').map((i) => i.field);
  assert.ok(fields.includes('batch.expectedFailedUnits'));
  assert.ok(fields.includes('batch.printHours'));
  assert.ok(fields.includes('filaments.0.spoolWeightG'));
  assert.ok(fields.includes('machine.residualValue'));
});

// ---------------------------------------------------------------- pricing

const marketplace = { commissionPct: 15, paymentFeePct: 2, fixedFeePerOrder: 40, shippingPerOrder: 60, unitsPerOrder: 1, taxMode: 'none' };

test('marketplace price solves for % fees and target margin', () => {
  // P = (500 + 40 + 60) / (1 − 0.17 − 0.20) = 600 / 0.63 = 952.38
  const r = computePricing({ costs: { mfgCostPerUnit: 500 }, channel: marketplace, config: { method: 'channel', marginPct: 20, roundTo: 1 } });
  assert.equal(r.valid, true);
  assert.equal(r.targetPrice, 952.38);
  assert.equal(r.recommendedPrice, 953);
  // break-even 600 / 0.83
  assert.equal(r.breakEvenPrice, 722.89);
  // at the exact target price, profit is exactly 20 % of revenue
  const check = computePricing({ costs: { mfgCostPerUnit: 500 }, channel: marketplace, config: { marginPct: 20 }, actualPrice: 600 / 0.63 });
  assert.equal(check.atActual.netMarginPct, 20);
  // naive "add the fee % to cost" would be wrong:
  assert.notEqual(r.targetPrice, money(600 * 1.17 * 1.2));
});

test('overhead affects break-even but not minimum viable price', () => {
  const r = computePricing({ costs: { mfgCostPerUnit: 500, overheadPerUnit: 50 }, channel: marketplace, config: { marginPct: 20 } });
  assert.equal(r.minViablePrice, 722.89); // 600 / 0.83
  assert.equal(r.breakEvenPrice, 783.13); // 650 / 0.83
  assert.equal(r.targetPrice, 1031.75); // 650 / 0.63
});

test('markup and gross margin methods', () => {
  const direct = { taxMode: 'none' };
  const a = computePricing({ costs: { mfgCostPerUnit: 500 }, channel: direct, config: { method: 'markup', markupPct: 50 } });
  assert.equal(a.preFeePrice.markup, 750);
  assert.equal(a.recommendedPrice, 750);
  const b = computePricing({ costs: { mfgCostPerUnit: 500 }, channel: direct, config: { method: 'margin', marginPct: 40, roundTo: 0 } });
  assert.equal(b.preFeePrice.margin, 833.33);
  assert.equal(b.recommendedPrice, 833.33);
  // markup price grossed up for a 10 % commission: 750 / 0.9
  const c = computePricing({ costs: { mfgCostPerUnit: 500 }, channel: { commissionPct: 10 }, config: { method: 'markup', markupPct: 50, roundTo: 0 } });
  assert.equal(c.recommendedPrice, 833.33);
  assert.equal(computePricing({ costs: { mfgCostPerUnit: 1 }, config: { marginPct: 100 } }).valid, false);
});

test('GST-inclusive price with commission on gross and target profit', () => {
  // n = 1/1.18; k = n − 0.10; P = (300 + 100) / k = 535.15
  const r = computePricing({
    costs: { mfgCostPerUnit: 300 }, channel: { commissionPct: 10, taxMode: 'inclusive', gstPct: 18, feeBase: 'gross' },
    config: { method: 'channel', targetType: 'profit', targetProfitPerUnit: 100, roundTo: 0 }, actualPrice: 535.15,
  });
  assert.equal(r.targetPrice, 535.15);
  assert.equal(r.atActual.tax, 81.63); // 535.15 − 535.15/1.18
  close(r.atActual.netProfit, 100);
});

test('GST-exclusive pricing adds tax on top and fees on the tax-inclusive amount', () => {
  const r = computePricing({ costs: { mfgCostPerUnit: 100 }, channel: { commissionPct: 10, taxMode: 'exclusive', gstPct: 18 }, actualPrice: 200 });
  assert.equal(r.atActual.customerPays, 236);
  assert.equal(r.atActual.netRevenue, 200);
  assert.equal(r.atActual.commission, 23.6);
});

test('discount reduces revenue before fees', () => {
  const r = computePricing({ costs: { mfgCostPerUnit: 400 }, channel: { discountPct: 10, commissionPct: 10 }, actualPrice: 1000 });
  assert.equal(r.atActual.netRevenue, 900);
  assert.equal(r.atActual.commission, 90);
  assert.equal(r.atActual.contribution, 410);
});

test('analysis at an actual price, plus order quantity profit', () => {
  const r = computePricing({ costs: { mfgCostPerUnit: 500 }, channel: marketplace, config: { marginPct: 20 }, actualPrice: 1000, orderQty: 3 });
  const a = r.atActual;
  assert.equal(a.commission, 150);
  assert.equal(a.paymentFee, 20);
  assert.equal(a.sellingTotal, 270);
  assert.equal(a.grossProfit, 500);
  assert.equal(a.contribution, 230);
  assert.equal(a.netMarginPct, 23);
  assert.equal(a.markupPct, 100);
  // three units in one order: 3 × (1000 − 500 − 170) − (40 + 60) = 890
  assert.equal(a.orderProfit, 890);
  assert.equal(r.belowTarget, false);
  const low = computePricing({ costs: { mfgCostPerUnit: 500 }, channel: marketplace, config: { marginPct: 20 }, actualPrice: 900 });
  assert.equal(low.belowTarget, true);
  assert.equal(low.belowBreakEven, false);
});

test('impossible fee structure is flagged', () => {
  const r = computePricing({ costs: { mfgCostPerUnit: 100 }, channel: { commissionPct: 60 }, config: { marginPct: 45 } });
  assert.equal(r.valid, false);
  assert.equal(r.targetPrice, null);
});

// ---------------------------------------------------------------- scenarios

test('scenario applies overrides without touching the saved sheet', () => {
  const sheet = lampSheet();
  const before = JSON.stringify(sheet);
  const r = compareScenario({ sheet, channel: { taxMode: 'none' }, config: { marginPct: 30 }, actualPrice: 999, overrides: { filamentPriceChangePct: 10, ratePerKwh: 10 } });
  assert.equal(JSON.stringify(sheet), before);
  // filament +10 % → +24; electricity 0.72 kWh × 10 = 7.20 (+1.44); QC 5 % on +25.44 → +1.272
  assert.equal(r.current.cost.totals.directPerUnit, 542.6);
  assert.equal(r.proposed.cost.totals.directPerUnit, 569.31); // 542.598 + 25.44 + 1.272
  const { sheet: s2 } = applyScenario(sheet, {}, { spoolPrices: { 0: 1500 } });
  assert.equal(s2.filaments[0].spoolPrice, 1500);
});

// ---------------------------------------------------------------- production

test('production batch actual cost with two products and allocation', () => {
  const r = computeBatch({
    actualHours: 10, ratePerKwh: 8,
    printer: { purchasePrice: 30000, residualValue: 5000, usefulHours: 5000, maintenancePerHour: 1, watts: 120 },
    labourHours: 1, labourRate: 200,
    materials: [{ qty: 450, unitCost: 1.2, item: null }, { qty: 10, unitCost: 5, item: 0 }],
    items: [
      { unitsStarted: 6, unitsFailed: 1, unitsReworked: 1, unitsAccepted: 4 },
      { unitsStarted: 4, unitsFailed: 0, unitsReworked: 0, unitsAccepted: 4 },
    ],
    allocationMethod: 'accepted_units',
  });
  assert.equal(r.valid, true);
  // shared: 1.2 kWh × 8 = 9.6 + dep 50 + maint 10 + labour 200 + filament 540 = 809.6
  assert.equal(r.sharedTotal, 809.6);
  assert.equal(r.items[0].totalCost, 454.8); // 404.8 + 50
  assert.equal(r.items[0].costPerAcceptedUnit, 113.7);
  assert.equal(r.items[1].costPerAcceptedUnit, 101.2);
  assert.equal(r.totalCost, 859.6);
  assert.equal(r.units.failed, 1);
  assert.equal(r.units.rejected, 1); // 5 completed − 4 accepted on line 1
  assert.equal(r.failureRatePct, 10);
});

test('batch validation', () => {
  const r = computeBatch({ items: [{ unitsStarted: 3, unitsFailed: 4, unitsAccepted: 1 }] });
  assert.equal(r.valid, false);
  const r2 = computeBatch({ items: [{ unitsStarted: 3, unitsFailed: 1, unitsAccepted: 3 }] });
  assert.ok(r2.issues.some((i) => /accepted units exceed/.test(i.message)));
});

test('shared allocation sums exactly', () => {
  assert.deepEqual(allocateShared(100, [1, 1, 1]), [33.34, 33.33, 33.33]);
  assert.deepEqual(allocateShared(10, [0, 0]), [5, 5]);
  assert.deepEqual(allocateShared(90, [1, 2]), [30, 60]);
});

// ---------------------------------------------------------------- inventory

test('weighted-average and FIFO stock valuation', () => {
  const txns = [{ qty: 1000, unitCost: 1.2 }, { qty: 1000, unitCost: 1.5 }, { qty: -500 }];
  const w = valueStock(txns, 'wac');
  assert.equal(w.ledger[2].cost, -675); // avg 1.35 × 500
  assert.equal(w.onHand, 1500);
  assert.equal(w.value, 2025);
  assert.equal(w.avgCost, 1.35);
  const f = valueStock(txns, 'fifo');
  assert.equal(f.ledger[2].cost, -600); // 500 × 1.20 from the first lot
  assert.equal(f.value, 2100);
  assert.equal(valueStock([{ qty: 10, unitCost: 1 }, { qty: -20 }]).negativeStock, true);
});

// ---------------------------------------------------------------- orders

const order = () => ({
  date: '2026-03-10', deliveryStatus: 'delivered', paymentStatus: 'paid', amountPaid: 1950,
  items: [{ qty: 2, unitPrice: 1000, discount: 100, unitCost: 500 }],
  shippingCharged: 50, pricesIncludeTax: true, taxAmount: 290,
  commission: 150, paymentFee: 40, shippingExpense: 70, packagingExpense: 20,
});

test('order revenue, COGS and contribution', () => {
  const c = computeOrder(order());
  assert.equal(c.customerTotal, 1950); // 2000 − 100 + 50
  assert.equal(c.netRevenue, 1660); // 1950 − 290 GST
  assert.equal(c.cogs, 1000);
  assert.equal(c.grossProfit, 660);
  assert.equal(c.variableSelling, 280);
  assert.equal(c.contribution, 380);
  assert.equal(c.amountDue, 0);
});

test('return with refund and restock', () => {
  const o = order();
  o.items[0].returnedQty = 1; o.items[0].restocked = true;
  o.refundAmount = 1000; o.refundTax = 152.54;
  const c = computeOrder(o);
  assert.equal(c.netRevenue, 812.54); // 1660 − (1000 − 152.54)
  assert.equal(c.cogs, 500);
  assert.equal(c.grossProfit, 312.54);
  assert.equal(c.taxCollected, 137.46);
});

test('tax-exclusive order and cancellation', () => {
  const c = computeOrder({ items: [{ qty: 1, unitPrice: 100, unitCost: 40 }], pricesIncludeTax: false, taxAmount: 18 });
  assert.equal(c.customerTotal, 118);
  assert.equal(c.netRevenue, 100);
  const x = computeOrder({ items: [{ qty: 1, unitPrice: 100, unitCost: 40 }], cancelled: true, paymentFee: 2 });
  assert.equal(x.netRevenue, 0);
  assert.equal(x.contribution, -2);
});

test('revenue recognition rules', () => {
  assert.equal(isRecognized({ deliveryStatus: 'pending', dispatchStatus: 'pending' }), false);
  assert.equal(isRecognized({ deliveryStatus: 'delivered' }), true);
  assert.equal(isRecognized({ dispatchStatus: 'dispatched' }, 'dispatched'), true);
  assert.equal(isRecognized({ deliveryStatus: 'delivered', cancelled: true }), false);
  assert.equal(isRecognized({ paymentStatus: 'paid' }, 'paid'), true);
});

// ---------------------------------------------------------------- expenses / P&L

test('spread expense allocation by month', () => {
  const e = { date: '2026-01-15', amount: 12000, allocation: 'spread', spreadMonths: 12 };
  assert.equal(expenseInPeriod(e, '2026-03-01', '2026-03-31'), 1000);
  assert.equal(expenseInPeriod(e, '2026-01-01', '2026-06-30'), 6000);
  assert.equal(expenseInPeriod({ date: '2026-02-01', amount: 500 }, '2026-03-01', '2026-03-31'), 0);
  assert.equal(expenseInPeriod({ date: '2026-03-05', amount: 500, voided: true }, '2026-03-01', '2026-03-31'), 0);
});

test('profit summary uses recognized orders only and skips costed expenses', () => {
  const pending = { ...order(), deliveryStatus: 'pending', paymentStatus: 'unpaid', amountPaid: 0 };
  const s = profitSummary({
    orders: [order(), pending],
    expenses: [
      { date: '2026-03-01', amount: 3000, category: 'Rent' },
      { date: '2026-03-02', amount: 800, category: 'Electricity', includedInCosting: true },
    ],
    from: '2026-03-01', to: '2026-03-31',
  });
  assert.equal(s.recognizedOrders, 1);
  assert.equal(s.revenue, 1660);
  assert.equal(s.contribution, 380);
  assert.equal(s.operatingExpenses, 3000);
  assert.equal(s.excludedAsInCosting, 800);
  assert.equal(s.operatingProfit, -2620);
  assert.equal(s.pendingRevenue, 1660);
  assert.equal(s.outstandingPayments, 1950);
});
