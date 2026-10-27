// Dashboard, alerts, reports and global search. Read-only.
// Estimates (from cost sheets) and actuals (from recorded orders, batches and
// expenses) are always returned in separate sections.
import { computeOrder, profitSummary, money, num, round, expenseInPeriod } from '../shared/calc.js';
import { today } from './db.js';
import { HttpError } from './services.js';

const parse = (s, fb = null) => { try { return s ? JSON.parse(s) : fb; } catch { return fb; } };

export function createAnalytics(svc) {
  const { db } = svc;

  function orderCalcRows({ from, to, channelId } = {}) {
    const w = ['o.voided = 0'], p = [];
    if (from) { w.push('o.date >= ?'); p.push(from); }
    if (to) { w.push('o.date <= ?'); p.push(to); }
    if (channelId) { w.push('o.channel_id = ?'); p.push(channelId); }
    const orders = db.all(`SELECT o.*, c.name AS channel_name FROM orders o LEFT JOIN sales_channels c ON c.id = o.channel_id WHERE ${w.join(' AND ')} ORDER BY o.date`, ...p);
    return orders.map((o) => {
      const items = db.all('SELECT i.*, p.name AS product_name, p.sku, p.category FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = ?', o.id);
      return { row: o, items, calc: svc.orderToCalc(o, items), fin: computeOrder(svc.orderToCalc(o, items)) };
    });
  }

  // Split each recognized order's revenue and selling costs across its lines by merchandise value.
  function productActuals(params) {
    const rule = svc.getSettings().revenue.recognition;
    const by = new Map();
    for (const o of orderCalcRows(params)) {
      if (!svc.isRecognizedRow(o.row, rule)) continue;
      const merch = o.items.map((i) => i.qty * i.unit_price - i.discount);
      const tot = merch.reduce((a, b) => a + b, 0);
      o.items.forEach((it, k) => {
        if (params.category && it.category !== params.category) return;
        if (params.productId && it.product_id !== Number(params.productId)) return;
        const share = tot > 0 ? merch[k] / tot : 1 / o.items.length;
        const cur = by.get(it.product_id) || { product_id: it.product_id, sku: it.sku, name: it.product_name, category: it.category, qty: 0, revenue: 0, cogs: 0, variable: 0, estimatedCostLines: 0 };
        cur.qty += it.qty - it.returned_qty;
        cur.revenue += share * o.fin.netRevenue;
        cur.cogs += (it.qty - (it.restocked ? it.returned_qty : 0)) * it.unit_cost;
        cur.variable += share * o.fin.variableSelling;
        if (it.cost_source === 'estimate') cur.estimatedCostLines++;
        by.set(it.product_id, cur);
      });
    }
    return [...by.values()].map((r) => {
      const gross = r.revenue - r.cogs, contribution = gross - r.variable;
      return { ...r, revenue: money(r.revenue), cogs: money(r.cogs), variable: money(r.variable), gross_profit: money(gross), contribution: money(contribution), margin_pct: r.revenue > 0 ? round((contribution / r.revenue) * 100, 1) : null };
    });
  }

  function estimatedProducts({ category, channelId, productId } = {}) {
    return svc.listProducts({ category, includeArchived: false }).filter((p) => !productId || p.id === Number(productId)).map((p) => {
      const live = svc.liveCosting(p.id);
      const pick = live ? (channelId ? live.pricing.find((x) => x.channelId === Number(channelId)) : live.pricing.find((x) => x.actualPrice) || live.pricing[0]) : null;
      const r = pick?.result;
      return {
        id: p.id, sku: p.sku, name: p.name, category: p.category, status: p.status,
        cost: live?.liveDirect ?? null, saved_cost: p.saved_cost, original_cost: p.original_cost, live_delta: p.live_delta,
        channel: pick?.channelName ?? null, estimated_fees: pick ? !!pick.channel.estimated : null,
        actual_price: pick?.actualPrice ?? null, target_price: r?.targetPrice ?? null, recommended_price: r?.recommendedPrice ?? null,
        margin_pct: r?.atActual?.netMarginPct ?? null, target_margin_pct: pick?.marginPct ?? null, below_target: !!r?.belowTarget, below_break_even: !!r?.belowBreakEven,
      };
    });
  }

  function decliningMargins() {
    const out = [];
    for (const p of db.all('SELECT id, sku, name FROM products WHERE archived = 0')) {
      const two = db.all('SELECT version_no, saved_at, result, pricing FROM cost_sheets WHERE product_id = ? ORDER BY version_no DESC LIMIT 2', p.id);
      if (two.length < 2) continue;
      const [cur, prev] = two.map((s) => ({ v: s.version_no, res: parse(s.result, {}), pr: parse(s.pricing, []) }));
      const m = (s) => { const x = s.pr.find((q) => q.actualPrice) || s.pr[0]; return x ? (x.result.atActual || x.result.atRecommended)?.netMarginPct ?? null : null; };
      const a = m(cur), b = m(prev);
      const ca = cur.res.totals?.directPerUnit, cb = prev.res.totals?.directPerUnit;
      if ((a !== null && b !== null && a < b - 0.01) || (ca > cb + 0.005)) {
        out.push({ id: p.id, sku: p.sku, name: p.name, from_version: prev.v, to_version: cur.v, margin_before: b, margin_after: a, cost_before: cb, cost_after: ca, cost_change: money(num(ca) - num(cb)) });
      }
    }
    return out;
  }

  function productionSummary({ from, to, productId } = {}) {
    const w = ["b.status = 'completed'"], p = [];
    if (from) { w.push('b.date >= ?'); p.push(from); }
    if (to) { w.push('b.date <= ?'); p.push(to); }
    if (productId) { w.push('b.id IN (SELECT batch_id FROM batch_items WHERE product_id = ?)'); p.push(productId); }
    const batches = db.all(`SELECT b.* FROM production_batches b WHERE ${w.join(' AND ')}`, ...p);
    let started = 0, failed = 0, accepted = 0, cost = 0, failLoss = 0, hours = 0;
    for (const b of batches) {
      const r = parse(b.result, {});
      started += r.units?.started || 0; failed += r.units?.failed || 0; accepted += r.units?.accepted || 0;
      cost += num(b.total_cost); hours += num(b.actual_hours);
      for (const it of r.items || []) failLoss += num(it.lossFromFailedAndRejected);
    }
    const ids = batches.map((b) => b.id);
    const inList = ids.length ? `(${ids.join(',')})` : '(NULL)';
    const waste = db.all(`SELECT m.name, m.unit, SUM(bm.waste_qty) AS qty, SUM(bm.waste_qty * COALESCE(bm.unit_cost,0)) AS cost FROM batch_materials bm JOIN materials m ON m.id = bm.material_id WHERE bm.batch_id IN ${inList} AND bm.waste_qty > 0 GROUP BY m.id`);
    const tw = ['t.voided = 0'], tp = [];
    if (from) { tw.push('t.date >= ?'); tp.push(from); }
    if (to) { tw.push('t.date <= ?'); tp.push(to); }
    const consumption = db.all(`SELECT m.name, m.unit, m.kind, -SUM(CASE WHEN t.type='consumption' THEN t.qty ELSE 0 END) AS consumed_qty, -SUM(CASE WHEN t.type='consumption' THEN t.total_cost ELSE 0 END) AS consumed_cost,
      -SUM(CASE WHEN t.type='wastage' THEN t.qty ELSE 0 END) AS wasted_qty, -SUM(CASE WHEN t.type='wastage' THEN t.total_cost ELSE 0 END) AS wasted_cost
      FROM inventory_txns t JOIN materials m ON m.id = t.material_id WHERE ${tw.join(' AND ')} AND t.type IN ('consumption','wastage') GROUP BY m.id ORDER BY consumed_cost DESC`, ...tp);
    return {
      batches: batches.length, printing_hours: round(hours, 2), units_started: started, units_failed: failed, units_accepted: accepted,
      failure_rate_pct: started ? round((failed / started) * 100, 1) : null, yield_pct: started ? round((accepted / started) * 100, 1) : null,
      total_cost: money(cost), cost_per_accepted: accepted ? money(cost / accepted) : null,
      loss_in_failed_and_rejected: money(failLoss), recorded_waste: waste.map((x) => ({ ...x, cost: money(x.cost) })),
      material_flows: consumption.map((x) => ({ ...x, consumed_cost: money(x.consumed_cost || 0), wasted_cost: money(x.wasted_cost || 0) })),
      material_consumed_cost: money(consumption.reduce((a, x) => a + num(x.consumed_cost), 0)),
      material_wasted_cost: money(consumption.reduce((a, x) => a + num(x.wasted_cost), 0)),
    };
  }

  function expenseRows({ from, to } = {}) {
    return db.all('SELECT * FROM expenses WHERE voided = 0 ORDER BY date').map((e) => ({ ...e, portion: money(expenseInPeriod({ ...e, spreadMonths: e.spread_months }, from, to)) }));
  }

  function actualSummary({ from, to, channelId } = {}) {
    const rule = svc.getSettings().revenue.recognition;
    const rows = orderCalcRows({ channelId });
    // recognition is per order; map to calc's shape
    const orders = rows.map((o) => ({ ...o.calc, date: o.row.date, cancelled: !!o.row.cancelled, deliveryStatus: o.row.delivery_status, dispatchStatus: o.row.dispatch_status, paymentStatus: o.row.payment_status }));
    const expenses = db.all('SELECT * FROM expenses WHERE voided = 0').map((e) => ({ date: e.date, amount: e.amount, allocation: e.allocation, spreadMonths: e.spread_months, includedInCosting: !!e.included_in_costing }));
    const s = profitSummary({ orders, expenses: channelId ? [] : expenses, from, to, rule });
    const estimateLines = rows.filter((o) => (!from || o.row.date >= from) && (!to || o.row.date <= to) && svc.isRecognizedRow(o.row, rule)).reduce((a, o) => a + o.items.filter((i) => i.cost_source === 'estimate').length, 0);
    return { ...s, recognition_rule: rule, cogs_estimated_lines: estimateLines, expenses_excluded_by_channel_filter: !!channelId };
  }

  function dashboard(params = {}) {
    const { from, to, category, channelId, productId } = params;
    const prods = db.all('SELECT status, archived, category FROM products');
    const filt = prods.filter((p) => !category || p.category === category);
    const mats = svc.listMaterials();
    const fg = svc.finishedGoods();
    const est = estimatedProducts({ category, channelId, productId });
    const withMargin = est.filter((p) => p.margin_pct !== null).sort((a, b) => b.margin_pct - a.margin_pct);
    const prodActual = productActuals({ from, to, channelId, category, productId });
    const alerts = getAlerts();
    return {
      period: { from: from || null, to: to || null },
      products: {
        total: filt.length, active: filt.filter((p) => p.status === 'active' && !p.archived).length, archived: filt.filter((p) => p.archived).length,
        by_status: Object.fromEntries(['designing', 'testing', 'ready', 'active', 'archived'].map((s) => [s, filt.filter((p) => p.status === s).length])),
        categories: [...new Set(prods.map((p) => p.category).filter(Boolean))].sort(),
      },
      inventory: {
        materials_value: money(mats.reduce((a, m) => a + m.stock_value, 0)), finished_value: money(fg.reduce((a, p) => a + p.value, 0)),
        has_data: mats.some((m) => m.purchased > 0) || fg.length > 0, low_stock: mats.filter((m) => m.low_stock).length,
      },
      estimated: {
        note: 'Estimates from current cost sheets at today\'s catalogue prices and channel settings. Not actual profit.',
        highest_margin: withMargin.slice(0, 5), lowest_margin: withMargin.slice(-5).reverse(),
        below_target: est.filter((p) => p.below_target), cost_increased_since_save: est.filter((p) => p.live_delta > 0.004),
        cost_increased_since_original: est.filter((p) => p.original_cost !== null && p.saved_cost > p.original_cost + 0.004),
        declining: decliningMargins(), products: est,
      },
      production: productionSummary({ from, to, productId }),
      actual: {
        note: 'From recorded orders, production batches and expenses only.',
        ...actualSummary({ from, to, channelId }),
        best_selling: [...prodActual].sort((a, b) => b.qty - a.qty).slice(0, 5),
        most_profitable: [...prodActual].sort((a, b) => b.contribution - a.contribution).slice(0, 5),
        has_sales: prodActual.length > 0,
      },
      printers: svc.printerStats(from, to),
      alerts: { count: alerts.length, top: alerts.slice(0, 8) },
    };
  }

  function getAlerts() {
    const s = svc.getSettings().alerts;
    const out = [];
    const add = (type, severity, message, link) => out.push({ type, severity, message, link });
    if (s.lowStock) for (const m of svc.listMaterials()) if (m.low_stock) add('low_stock', 'warning', `${m.name} is below minimum stock (${round(m.on_hand, 2)} ${m.unit} < ${m.min_stock} ${m.unit}).`, `#/inventory/material/${m.id}`);
    if (s.incompleteRecords) {
      for (const m of db.all('SELECT * FROM materials WHERE archived = 0 AND (current_cost IS NULL OR current_cost <= 0)')) add('missing_cost', 'warning', `${m.name} has no purchase cost — cost sheets using it are understated.`, `#/inventory/material/${m.id}`);
    }
    const products = svc.listProducts({ includeArchived: false });
    for (const p of products) {
      if (s.belowTarget && p.below_target) add('below_target', 'warning', `${p.name} is priced below its target profitability on at least one channel.`, `#/products/${p.id}/pricing`);
      if (s.incompleteRecords) {
        if (!p.saved_cost) add('incomplete', 'info', `${p.name} has no manufacturing cost entered yet.`, `#/products/${p.id}/costing`);
        else if (!p.actual_price && ['ready', 'active'].includes(p.status)) add('incomplete', 'info', `${p.name} is ${p.status} but has no actual selling price set.`, `#/products/${p.id}/pricing`);
        const cur = svc.currentSheet(p.id);
        const warn = cur?.result.issues?.filter((i) => i.level === 'warning') || [];
        if (warn.length) add('incomplete', 'info', `${p.name}: ${warn[0].message}`, `#/products/${p.id}/costing`);
      }
      if (p.live_delta > 0.004) add('cost_change', 'info', `${p.name}: cost at current prices is ₹${p.live_delta.toFixed(2)} higher than the saved cost sheet. Review and save a new version.`, `#/products/${p.id}/costing`);
    }
    if (s.highCost) {
      const rows = db.all("SELECT i.*, b.batch_code, b.id AS bid, p.name FROM batch_items i JOIN production_batches b ON b.id = i.batch_id JOIN products p ON p.id = i.product_id WHERE b.status = 'completed' AND i.cost_per_unit IS NOT NULL AND i.estimated_unit_cost > 0 ORDER BY b.date DESC LIMIT 200");
      for (const r of rows) if (r.cost_per_unit > r.estimated_unit_cost * (1 + s.highCostPct / 100)) add('high_cost', 'warning', `Batch ${r.batch_code}: ${r.name} cost ₹${r.cost_per_unit.toFixed(2)}/unit vs ₹${r.estimated_unit_cost.toFixed(2)} estimated (+${round((r.cost_per_unit / r.estimated_unit_cost - 1) * 100, 1)}%).`, `#/production/${r.bid}`);
    }
    if (s.repeatedFailures) {
      for (const p of db.all('SELECT DISTINCT p.id, p.name FROM products p JOIN batch_items i ON i.product_id = p.id')) {
        const last = db.all("SELECT i.units_started, i.units_failed FROM batch_items i JOIN production_batches b ON b.id = i.batch_id WHERE i.product_id = ? AND b.status = 'completed' ORDER BY b.date DESC, b.id DESC LIMIT ?", p.id, s.failureLookbackBatches);
        const st = last.reduce((a, x) => a + x.units_started, 0), fl = last.reduce((a, x) => a + x.units_failed, 0);
        if (last.length >= 2 && st > 0 && (fl / st) * 100 > s.failureRatePct) add('failures', 'warning', `${p.name}: ${round((fl / st) * 100, 1)}% print failure rate over the last ${last.length} batches.`, `#/products/${p.id}/production`);
      }
    }
    if (s.overduePayments) {
      const terms = svc.getSettings().revenue.paymentTermsDays;
      for (const o of orderCalcRows()) {
        if (o.row.cancelled || o.fin.amountDue <= 0) continue;
        const due = o.row.payment_due_date || new Date(Date.parse(o.row.date) + terms * 86400000).toISOString().slice(0, 10);
        if (due < today()) add('overdue', 'warning', `Order ${o.row.order_no}: ₹${o.fin.amountDue.toFixed(2)} overdue since ${due}.`, `#/orders/${o.row.id}`);
      }
    }
    if (s.maintenance) {
      for (const p of svc.printerStats()) {
        if (p.archived || p.maintenance_due_in === null) continue;
        if (p.maintenance_due_in <= 0) add('maintenance', 'warning', `${p.name}: maintenance overdue by ${Math.abs(p.maintenance_due_in)} printing hours.`, '#/machines');
        else if (p.maintenance_due_in <= s.maintenanceWarnHours) add('maintenance', 'info', `${p.name}: maintenance due in ${p.maintenance_due_in} printing hours.`, '#/machines');
      }
    }
    const set = svc.getSettings();
    if (set.defaults.electricityRateIsPlaceholder) add('placeholder', 'info', `Default electricity rate ₹${set.defaults.electricityRatePerKwh}/kWh is a placeholder. Enter your tariff in Settings.`, '#/settings');
    const unverified = db.all('SELECT name FROM sales_channels WHERE archived = 0 AND verified = 0').map((c) => c.name);
    if (unverified.length) add('unverified_fees', 'info', `Fees not verified for ${unverified.length} channel${unverified.length === 1 ? '' : 's'} (${unverified.join(', ')}) — prices on them are estimates.`, '#/pricing');
    const order = { warning: 0, info: 1 };
    return out.sort((a, b) => order[a.severity] - order[b.severity]);
  }

  // ---------------- reports
  const col = (key, label, type = 'text') => ({ key, label, type });
  function report(type, params = {}) {
    const { from, to } = params;
    switch (type) {
      case 'product-costs': {
        const rows = estimatedProducts(params).map((p) => ({ ...p, change_vs_original: p.original_cost !== null ? money(num(p.saved_cost) - num(p.original_cost)) : null }));
        return { title: 'Product cost report (estimates)', notes: 'Saved cost = latest saved cost sheet. Cost now = recalculated with current catalogue prices.', columns: [col('sku', 'SKU'), col('name', 'Product'), col('category', 'Category'), col('status', 'Status'), col('original_cost', 'Original cost', 'money'), col('saved_cost', 'Saved cost', 'money'), col('cost', 'Cost now', 'money'), col('change_vs_original', 'Change vs original', 'money'), col('channel', 'Channel'), col('actual_price', 'Actual price', 'money'), col('target_price', 'Target price', 'money'), col('margin_pct', 'Est. margin %', 'pct'), col('below_target', 'Below target', 'bool')], rows };
      }
      case 'cost-sheet': {
        if (!params.productId) throw new HttpError(400, 'Choose a product.');
        const p = svc.getProduct(Number(params.productId));
        const s = params.sheetId ? svc.getSheet(Number(params.sheetId)) : p.current;
        const r = s.result;
        const rows = [
          ...r.filament.lines.map((l) => ({ section: 'Filament (per job)', item: l.label, qty: l.gramsCharged, unit: 'g', rate: l.costPerGram, amount: l.cost })),
          ...r.electricity.lines.map((l) => ({ section: 'Electricity (per job)', item: l.label, qty: l.kwh, unit: 'kWh', rate: s.sheet.electricity?.ratePerKwh, amount: l.cost })),
          { section: 'Machine (per job)', item: 'Depreciation', qty: r.batch.printHours, unit: 'h', rate: r.machine.depreciationPerHour, amount: r.machine.depreciationPerJob },
          { section: 'Machine (per job)', item: 'Maintenance', qty: r.batch.printHours, unit: 'h', rate: s.sheet.machine?.maintenancePerHour, amount: r.machine.maintenancePerJob },
          ...r.components.lines.map((l) => ({ section: 'Components (per unit)', item: l.name, qty: l.qty, unit: l.unit, rate: l.unitCost, amount: l.total })),
          ...r.custom.map((l) => ({ section: `Custom — ${l.classification}${l.included ? '' : ' (disabled)'}`, item: l.name, qty: null, unit: l.basis, rate: null, amount: l.costPerUnit })),
          { section: 'Totals (per saleable unit)', item: `Saleable units per job: ${r.batch.saleableUnits}`, amount: null },
          { section: 'Totals (per saleable unit)', item: 'Direct manufacturing cost', amount: r.totals.directPerUnit },
          { section: 'Totals (per saleable unit)', item: 'Allocated overhead', amount: r.totals.overheadPerUnit },
          { section: 'Totals (per saleable unit)', item: 'Full cost', amount: r.totals.fullCostPerUnit },
          ...s.pricing.map((x) => ({ section: `Pricing — ${x.channelName}${x.channel.estimated ? ' (estimated fees)' : ''}`, item: `Recommended ${x.result.recommendedPrice ?? '-'} · Target ${x.result.targetPrice ?? '-'} · Break-even ${x.result.breakEvenPrice ?? '-'} · Min viable ${x.result.minViablePrice ?? '-'}`, amount: x.actualPrice })),
        ];
        return { title: `Cost sheet — ${p.sku} ${p.name} (version ${s.version_no}, saved ${s.saved_at.slice(0, 10)})`, columns: [col('section', 'Section'), col('item', 'Item'), col('qty', 'Qty', 'num'), col('unit', 'Unit'), col('rate', 'Rate', 'num'), col('amount', 'Amount (₹)', 'money')], rows };
      }
      case 'batches': {
        const rows = [];
        for (const b of svc.listBatches({ from, to, productId: params.productId })) {
          const d = svc.batchDetail(b.id);
          for (const it of d.items) rows.push({ batch_code: d.batch_code, date: d.date, status: d.status, printer: d.printer_name, product: it.product_name, revision: it.revision, started: it.units_started, failed: it.units_failed, reworked: it.units_reworked, accepted: it.units_accepted, hours: d.actual_hours, total_cost: it.total_cost, cost_per_unit: it.cost_per_unit, estimated: it.estimated_unit_cost, variance_pct: it.cost_per_unit && it.estimated_unit_cost ? round((it.cost_per_unit / it.estimated_unit_cost - 1) * 100, 1) : null });
        }
        return { title: 'Batch production report', columns: [col('batch_code', 'Batch'), col('date', 'Date'), col('status', 'Status'), col('printer', 'Printer'), col('product', 'Product'), col('revision', 'Design'), col('started', 'Started', 'num'), col('failed', 'Failed', 'num'), col('reworked', 'Reworked', 'num'), col('accepted', 'Accepted', 'num'), col('hours', 'Print h', 'num'), col('total_cost', 'Actual cost', 'money'), col('cost_per_unit', 'Actual / unit', 'money'), col('estimated', 'Estimate / unit', 'money'), col('variance_pct', 'Variance %', 'pct')], rows };
      }
      case 'purchases': {
        const rows = svc.listInventoryTxns({ from, to, type: 'purchase' }).filter((t) => !t.voided).map((t) => ({ date: t.date, sku: t.material_sku, material: t.material_name, supplier: t.supplier_name, qty: t.entered_qty, unit: t.entered_unit, base_qty: t.qty, base_unit: t.material_unit, unit_cost: t.unit_cost, total: t.total_cost, reference: t.reference }));
        return { title: 'Material purchase report', columns: [col('date', 'Date'), col('sku', 'SKU'), col('material', 'Material'), col('supplier', 'Supplier'), col('qty', 'Qty', 'num'), col('unit', 'Unit'), col('base_qty', 'Base qty', 'num'), col('base_unit', 'Base unit'), col('unit_cost', 'Cost / base unit', 'num'), col('total', 'Total', 'money'), col('reference', 'Reference')], rows };
      }
      case 'inventory': {
        const method = svc.getSettings().inventory.costingMethod;
        const rows = svc.listMaterials().map((m) => ({ sku: m.sku, name: m.name, kind: m.kind, unit: m.unit, purchased: m.purchased, consumed: m.consumed, wasted: m.wasted, on_hand: m.on_hand, avg_cost: m.avg_cost, value: m.stock_value, current_cost: m.current_cost, min_stock: m.min_stock, low: m.low_stock }));
        const fg = svc.finishedGoods().map((p) => ({ sku: p.sku, name: p.name, kind: 'finished product', unit: 'pcs', on_hand: p.on_hand, avg_cost: p.avg_cost, value: p.value }));
        return { title: `Inventory valuation (${method === 'fifo' ? 'FIFO' : 'weighted-average cost'})`, columns: [col('sku', 'SKU'), col('name', 'Item'), col('kind', 'Kind'), col('unit', 'Unit'), col('purchased', 'Purchased', 'num'), col('consumed', 'Consumed', 'num'), col('wasted', 'Wasted', 'num'), col('on_hand', 'On hand', 'num'), col('avg_cost', 'Avg cost', 'num'), col('value', 'Value', 'money'), col('current_cost', 'Latest price', 'num'), col('min_stock', 'Min', 'num'), col('low', 'Low', 'bool')], rows: [...rows, ...fg] };
      }
      case 'profitability': {
        const est = new Map(estimatedProducts(params).map((p) => [p.id, p]));
        const act = productActuals(params);
        const ids = new Set([...est.keys(), ...act.map((a) => a.product_id)]);
        const rows = [...ids].map((id) => { const a = act.find((x) => x.product_id === id) || {}; const e = est.get(id) || {}; return { sku: e.sku || a.sku, name: e.name || a.name, qty: a.qty || 0, revenue: a.revenue ?? 0, cogs: a.cogs ?? 0, gross_profit: a.gross_profit ?? 0, contribution: a.contribution ?? 0, actual_margin: a.margin_pct ?? null, cogs_estimates: a.estimatedCostLines || 0, est_margin: e.margin_pct ?? null }; });
        return { title: 'Product profitability', notes: 'Actual columns come from recognized orders only. "Est. margin" is a cost-sheet estimate. "COGS estimate lines" counts order lines costed from the cost sheet because no production was recorded.', columns: [col('sku', 'SKU'), col('name', 'Product'), col('qty', 'Units sold', 'num'), col('revenue', 'Actual revenue', 'money'), col('cogs', 'Actual COGS', 'money'), col('gross_profit', 'Gross profit', 'money'), col('contribution', 'Contribution', 'money'), col('actual_margin', 'Actual margin %', 'pct'), col('cogs_estimates', 'COGS estimate lines', 'num'), col('est_margin', 'Est. margin %', 'pct')], rows };
      }
      case 'sales': {
        const rule = svc.getSettings().revenue.recognition;
        const rows = orderCalcRows(params).map((o) => ({ order_no: o.row.order_no, date: o.row.date, channel: o.row.channel_name, customer: o.row.customer_ref, status: o.row.cancelled ? 'cancelled' : `${o.row.dispatch_status}/${o.row.delivery_status}`, payment: o.row.payment_status, recognized: svc.isRecognizedRow(o.row, rule), customer_total: o.fin.customerTotal, tax: o.fin.taxCollected, net_revenue: o.fin.netRevenue, cogs: o.fin.cogs, selling: o.fin.variableSelling, contribution: o.fin.contribution, refunds: o.fin.refunds, due: o.fin.amountDue }));
        return { title: 'Sales report', notes: `Revenue is recognized when an order is ${rule}.`, columns: [col('order_no', 'Order'), col('date', 'Date'), col('channel', 'Channel'), col('customer', 'Customer'), col('status', 'Status'), col('payment', 'Payment'), col('recognized', 'Recognized', 'bool'), col('customer_total', 'Charged', 'money'), col('tax', 'Tax', 'money'), col('net_revenue', 'Net revenue', 'money'), col('cogs', 'COGS', 'money'), col('selling', 'Selling costs', 'money'), col('contribution', 'Contribution', 'money'), col('refunds', 'Refunds', 'money'), col('due', 'Due', 'money')], rows };
      }
      case 'expenses': {
        const rows = expenseRows({ from, to }).filter((e) => e.portion > 0 || (!from && !to)).map((e) => ({ date: e.date, category: e.category, supplier: e.supplier, amount: e.amount, allocation: e.allocation === 'spread' ? `spread ${e.spread_months} mo` : e.allocation, in_period: e.portion, in_costing: !!e.included_in_costing, status: e.payment_status, notes: e.notes }));
        return { title: 'Expense report', notes: 'Expenses marked "in costing" are already recovered through cost sheets and are excluded from operating expenses.', columns: [col('date', 'Date'), col('category', 'Category'), col('supplier', 'Supplier'), col('amount', 'Amount', 'money'), col('allocation', 'Allocation'), col('in_period', 'In period', 'money'), col('in_costing', 'In costing', 'bool'), col('status', 'Status'), col('notes', 'Notes')], rows };
      }
      case 'pnl': {
        const s = actualSummary(params);
        const rows = [
          ['Recognized orders', s.recognizedOrders, 'num'], ['Revenue (net of tax, discounts, refunds)', s.revenue], ['Cost of goods sold', s.cogs], ['Gross profit', s.grossProfit], ['Gross margin %', s.grossMarginPct, 'pct'],
          ['Variable selling expenses', s.variableSelling], ['Contribution profit', s.contribution], ['Operating expenses', s.operatingExpenses], ['Operating profit', s.operatingProfit], ['Operating margin %', s.operatingMarginPct, 'pct'],
          ['Excluded (already in product costing)', s.excludedAsInCosting], ['Pending (not yet recognized) revenue', s.pendingRevenue], ['Outstanding customer payments', s.outstandingPayments],
        ].map(([line, value]) => ({ line, value }));
        return { title: 'Profit & loss (actual records)', notes: `Recognition rule: ${s.recognition_rule}. ${s.cogs_estimated_lines ? `${s.cogs_estimated_lines} order line(s) use cost-sheet estimates for COGS.` : ''}`, columns: [col('line', 'Line'), col('value', 'Amount', 'money')], rows };
      }
      case 'audit': {
        const rows = db.all('SELECT * FROM audit_log ORDER BY id DESC LIMIT 5000').filter((a) => (!from || a.ts >= from) && (!to || a.ts.slice(0, 10) <= to)).map((a) => ({ ts: a.ts, entity: a.entity, entity_id: a.entity_id, action: a.action, note: a.note, changes: a.changes }));
        return { title: 'Audit log', columns: [col('ts', 'Time'), col('entity', 'Entity'), col('entity_id', 'ID', 'num'), col('action', 'Action'), col('note', 'Note'), col('changes', 'Changes')], rows };
      }
      default: throw new HttpError(404, `Unknown report "${type}"`);
    }
  }

  function search(q) {
    const s = String(q || '').trim();
    if (s.length < 2) return [];
    const like = `%${s}%`;
    const out = [];
    const push = (kind, rows, label, link, sub) => rows.forEach((r) => out.push({ kind, id: r.id, label: label(r), sub: sub(r), link: link(r) }));
    push('Product', db.all('SELECT id, sku, name, category FROM products WHERE sku LIKE ? OR name LIKE ? OR category LIKE ? OR description LIKE ? LIMIT 20', like, like, like, like), (r) => r.name, (r) => `#/products/${r.id}`, (r) => `${r.sku} · ${r.category || ''}`);
    push('Material', db.all('SELECT id, sku, name, kind, brand, colour FROM materials WHERE sku LIKE ? OR name LIKE ? OR brand LIKE ? OR colour LIKE ? LIMIT 20', like, like, like, like), (r) => r.name, (r) => `#/inventory/material/${r.id}`, (r) => `${r.sku} · ${r.kind}`);
    push('Batch', db.all('SELECT id, batch_code, date, status FROM production_batches WHERE batch_code LIKE ? OR qc_notes LIKE ? LIMIT 20', like, like), (r) => r.batch_code, (r) => `#/production/${r.id}`, (r) => `${r.date} · ${r.status}`);
    push('Order', db.all('SELECT id, order_no, date, customer_ref FROM orders WHERE order_no LIKE ? OR customer_ref LIKE ? OR notes LIKE ? LIMIT 20', like, like, like), (r) => r.order_no, (r) => `#/orders/${r.id}`, (r) => `${r.date} · ${r.customer_ref || ''}`);
    push('Supplier', db.all('SELECT id, name, contact_person, phone FROM suppliers WHERE name LIKE ? OR contact_person LIKE ? OR email LIKE ? OR phone LIKE ? LIMIT 20', like, like, like, like), (r) => r.name, () => '#/inventory/suppliers', (r) => [r.contact_person, r.phone].filter(Boolean).join(' · '));
    push('Expense', db.all('SELECT id, date, category, amount, supplier FROM expenses WHERE category LIKE ? OR supplier LIKE ? OR notes LIKE ? OR reference LIKE ? LIMIT 20', like, like, like, like), (r) => `${r.category} — ₹${r.amount}`, () => '#/expenses', (r) => `${r.date} · ${r.supplier || ''}`);
    return out;
  }

  return { dashboard, getAlerts, report, search, productActuals, productionSummary };
}
