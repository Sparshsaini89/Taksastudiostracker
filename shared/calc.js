// Taksa Studios calculation engine.
// Pure functions only: no I/O, no DOM. Shared by the server (authoritative
// calculations, tests) and the browser (instant recalculation while editing).
// All money is INR. Intermediate values keep full precision; rounding to paise
// happens only on outputs via money().
// See docs/CALCULATIONS.md for the formulas and worked examples.

// ---------------------------------------------------------------- numbers

// Half away from zero on the decimal value, so 163.075 → 163.08 even though
// the binary float is 163.07499999999998863.
export function round(v, dp = 2) {
  if (!Number.isFinite(v)) return v;
  const n = Number(v.toPrecision(15)); // drop float noise
  const s = String(Math.abs(n));
  const r = s.includes('e')
    ? Math.round(Math.abs(n) * 10 ** dp) / 10 ** dp
    : Number(`${Math.round(Number(`${s}e${dp}`))}e-${dp}`);
  return n < 0 ? -r : r;
}
export const money = (v) => round(v, 2);
export const pct = (v) => round(v, 2);

export function num(v, fallback = 0) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

function ceilTo(v, step) {
  if (!Number.isFinite(v)) return v;
  if (!step || step <= 0) return money(v);
  return round(Math.ceil(round(v / step, 6)) * step, 2);
}

// ---------------------------------------------------------------- units

export const UNITS = {
  g: { dim: 'mass', f: 1, label: 'grams' },
  kg: { dim: 'mass', f: 1000, label: 'kilograms' },
  mm: { dim: 'length', f: 0.001, label: 'millimetres' },
  cm: { dim: 'length', f: 0.01, label: 'centimetres' },
  m: { dim: 'length', f: 1, label: 'metres' },
  ml: { dim: 'volume', f: 1, label: 'millilitres' },
  l: { dim: 'volume', f: 1000, label: 'litres' },
  pcs: { dim: 'count', f: 1, label: 'pieces' },
};
export const BASE_UNIT = { mass: 'g', length: 'm', volume: 'ml', count: 'pcs' };

export function unitsCompatible(a, b) {
  return !!UNITS[a] && !!UNITS[b] && UNITS[a].dim === UNITS[b].dim;
}
export function convertQty(qty, from, to) {
  if (from === to) return num(qty);
  if (!UNITS[from]) throw new Error(`Unknown unit "${from}"`);
  if (!UNITS[to]) throw new Error(`Unknown unit "${to}"`);
  if (UNITS[from].dim !== UNITS[to].dim) {
    throw new Error(`Cannot convert ${UNITS[from].label} to ${UNITS[to].label}`);
  }
  return (num(qty) * UNITS[from].f) / UNITS[to].f;
}
// Cost per `to` unit, given a cost per `from` unit (e.g. ₹/kg -> ₹/g).
export function convertUnitCost(cost, from, to) {
  return num(cost) / convertQty(1, from, to);
}

// ---------------------------------------------------------------- issues

function issues() {
  const list = [];
  return {
    list,
    error: (field, message) => list.push({ level: 'error', field, message }),
    warn: (field, message) => list.push({ level: 'warning', field, message }),
    hasErrors: () => list.some((i) => i.level === 'error'),
  };
}

// ---------------------------------------------------------------- primitives

export function filamentCostPerGram(spoolPrice, spoolWeightG) {
  const w = num(spoolWeightG);
  if (w <= 0) return NaN;
  return num(spoolPrice) / w;
}

export function electricityKwh(watts, hours) {
  return (num(watts) * num(hours)) / 1000;
}

export function depreciationPerHour(purchasePrice, residualValue, usefulHours) {
  const h = num(usefulHours);
  if (h <= 0) return NaN;
  return (num(purchasePrice) - num(residualValue)) / h;
}

// Split `total` across `weights` so the rounded shares sum exactly to the
// rounded total (largest-remainder on paise).
export function allocateShared(total, weights) {
  const w = weights.map((x) => Math.max(0, num(x)));
  const sum = w.reduce((a, b) => a + b, 0);
  if (w.length === 0) return [];
  const paise = Math.round(money(total) * 100);
  const norm = sum > 0 ? w.map((x) => x / sum) : w.map(() => 1 / w.length);
  const raw = norm.map((x) => x * paise);
  const floor = raw.map(Math.floor);
  let rem = paise - floor.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - floor[i], i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; k < order.length && rem > 0; k++, rem--) floor[order[k][1]] += 1;
  return floor.map((p) => p / 100);
}

// ---------------------------------------------------------------- cost sheet

export const CALC_METHODS = {
  fixed: 'Fixed amount',
  qty_unit: 'Quantity × unit cost',
  hourly: 'Hours × hourly rate',
  percent: 'Percentage of a cost base',
};
export const CLASSIFICATIONS = {
  direct: 'Direct manufacturing',
  overhead: 'Allocated business overhead',
  selling: 'Selling & distribution',
};
export const PERCENT_BASES = {
  filament: 'Filament cost',
  electricity: 'Electricity cost',
  components: 'Materials & components',
  machine: 'Machine depreciation + maintenance',
  direct_subtotal: 'Direct cost before percentage lines',
};

function customLineAmount(line) {
  switch (line.method) {
    case 'fixed': return num(line.amount);
    case 'qty_unit': return num(line.qty) * num(line.unitCost);
    case 'hourly': return num(line.hours) * num(line.rate);
    default: return 0;
  }
}

/**
 * Compute a product cost sheet.
 * A cost sheet describes one print job (one plate) that yields
 * `batch.unitsPerJob` units, of which `batch.expectedFailedUnits` are expected
 * to fail. Job-level costs (filament, electricity, machine time, per-batch
 * lines) are divided by saleable units, which is how failed-print losses are
 * absorbed. Per-unit costs (components, packaging) apply to saleable units
 * only, since failed prints are not assembled.
 */
export function computeCostSheet(sheet = {}) {
  const iss = issues();
  const b = sheet.batch || {};
  const unitsPerJob = num(b.unitsPerJob, 1);
  const failed = num(b.expectedFailedUnits, 0);
  const printHours = num(b.printHours, 0);
  if (!(unitsPerJob >= 1) || !Number.isInteger(unitsPerJob)) iss.error('batch.unitsPerJob', 'Units per print job must be a whole number of at least 1.');
  if (failed < 0) iss.error('batch.expectedFailedUnits', 'Expected failed units cannot be negative.');
  if (printHours < 0) iss.error('batch.printHours', 'Printing time cannot be negative.');
  if (printHours > 1000) iss.warn('batch.printHours', 'Printing time above 1,000 hours looks unusual — check the value.');
  const saleable = unitsPerJob - failed;
  if (saleable <= 0) iss.error('batch.expectedFailedUnits', 'Expected failed units must be fewer than units per print job.');
  const div = saleable > 0 ? saleable : NaN;

  // A. Filament (job level)
  const wasteIncluded = !!sheet.filamentWasteIncluded;
  let filamentJob = 0, gramsUsed = 0, gramsWaste = 0;
  const filamentLines = (sheet.filaments || []).map((f, i) => {
    const cpg = filamentCostPerGram(f.spoolPrice, f.spoolWeightG);
    const used = num(f.usedG), waste = num(f.wasteG);
    if (num(f.spoolWeightG) <= 0) iss.error(`filaments.${i}.spoolWeightG`, `Filament "${f.label || i + 1}": spool weight must be greater than 0 g.`);
    if (num(f.spoolPrice) <= 0) iss.warn(`filaments.${i}.spoolPrice`, `Filament "${f.label || i + 1}": spool price is missing or zero.`);
    if (used < 0 || waste < 0) iss.error(`filaments.${i}.usedG`, `Filament "${f.label || i + 1}": grams cannot be negative.`);
    if (num(f.spoolWeightG) > 0 && used + waste > num(f.spoolWeightG) * 10) iss.warn(`filaments.${i}.usedG`, `Filament "${f.label || i + 1}": usage is more than 10 spools — check grams.`);
    const charged = wasteIncluded ? used : used + waste;
    const cost = Number.isFinite(cpg) ? charged * cpg : 0;
    filamentJob += cost; gramsUsed += used; gramsWaste += waste;
    return { label: f.label || `Filament ${i + 1}`, costPerGram: cpg, gramsCharged: charged, cost };
  });

  // B. Electricity (job level)
  const e = sheet.electricity || {};
  const rate = num(e.ratePerKwh);
  if (rate < 0) iss.error('electricity.ratePerKwh', 'Electricity rate cannot be negative.');
  if (num(e.printerWatts) < 0) iss.error('electricity.printerWatts', 'Printer power cannot be negative.');
  const printerKwh = electricityKwh(e.printerWatts, printHours);
  const elecLines = [{ label: 'Printer', kwh: printerKwh, cost: printerKwh * rate }];
  for (const x of e.extra || []) {
    const kwh = electricityKwh(x.watts, x.hours);
    elecLines.push({ label: x.label || 'Other equipment', kwh, cost: kwh * rate });
  }
  const kwhTotal = elecLines.reduce((a, l) => a + l.kwh, 0);
  const elecJob = kwhTotal * rate;

  // Machine depreciation + maintenance (job level, productive hours only)
  const m = sheet.machine || {};
  let depHour = 0, depJob = 0, mntJob = 0;
  if (m.includeDepreciation !== false && (num(m.purchasePrice) > 0 || num(m.usefulHours) > 0)) {
    if (num(m.usefulHours) <= 0) iss.error('machine.usefulHours', 'Expected useful printing hours must be greater than 0.');
    else if (num(m.residualValue) > num(m.purchasePrice)) iss.error('machine.residualValue', 'Residual value cannot exceed the purchase price.');
    else {
      depHour = depreciationPerHour(m.purchasePrice, m.residualValue, m.usefulHours);
      depJob = depHour * printHours;
    }
  }
  if (m.includeMaintenance !== false) mntJob = num(m.maintenancePerHour) * printHours;

  // C. Components & packaging (per saleable unit)
  let compUnit = 0;
  const compLines = (sheet.components || []).map((c, i) => {
    const qty = num(c.qty), uc = num(c.unitCost);
    if (qty < 0) iss.error(`components.${i}.qty`, `Component "${c.name || i + 1}": quantity cannot be negative.`);
    if (uc < 0) iss.error(`components.${i}.unitCost`, `Component "${c.name || i + 1}": unit cost cannot be negative.`);
    if (!c.name) iss.warn(`components.${i}.name`, `Component line ${i + 1} has no name.`);
    if (uc === 0 && qty > 0) iss.warn(`components.${i}.unitCost`, `Component "${c.name || i + 1}" has no purchase cost.`);
    const total = qty * uc;
    compUnit += total;
    return { name: c.name, qty, unit: c.unit || 'pcs', unitCost: uc, total };
  });

  // D. Custom categories
  const perUnitOf = (job) => job / div;
  const bases = {
    filament: perUnitOf(filamentJob),
    electricity: perUnitOf(elecJob),
    components: compUnit,
    machine: perUnitOf(depJob + mntJob),
  };
  const customLines = (sheet.custom || []).map((l) => ({ ...l }));
  let directNonPct = bases.filament + bases.electricity + bases.components + bases.machine;
  const sums = { direct: 0, overhead: 0, selling: 0 };
  // non-percentage lines first
  customLines.forEach((l, i) => {
    l.included = l.enabled !== false;
    if (l.method === 'percent') return;
    if (!CALC_METHODS[l.method]) iss.error(`custom.${i}.method`, `Cost line "${l.name}": unknown calculation method.`);
    const amt = customLineAmount(l);
    if (amt < 0) iss.error(`custom.${i}`, `Cost line "${l.name}": amount cannot be negative.`);
    l.costPerUnit = l.basis === 'per_batch' ? amt / div : amt;
    l.costPerBatch = l.basis === 'per_batch' ? amt : amt * saleable;
    if (l.included) {
      sums[l.classification || 'direct'] += l.costPerUnit;
      if ((l.classification || 'direct') === 'direct') directNonPct += l.costPerUnit;
    }
  });
  bases.direct_subtotal = directNonPct;
  customLines.forEach((l, i) => {
    if (l.method !== 'percent') return;
    const p = num(l.pct);
    if (p < 0 || p > 1000) iss.error(`custom.${i}.pct`, `Cost line "${l.name}": percentage must be between 0 and 1000.`);
    const base = bases[l.pctBase || 'direct_subtotal'];
    if (base === undefined) iss.error(`custom.${i}.pctBase`, `Cost line "${l.name}": unknown percentage base.`);
    l.costPerUnit = ((base || 0) * p) / 100;
    l.costPerBatch = l.costPerUnit * saleable;
    if (l.included) sums[l.classification || 'direct'] += l.costPerUnit;
  });
  const lossLines = customLines.filter((l) => l.included && l.isLossAllowance);
  if (lossLines.length && (failed > 0 || (!wasteIncluded && gramsWaste > 0))) {
    iss.warn('custom', `"${lossLines.map((l) => l.name).join(', ')}" is a failed-print/waste allowance, but failed units or filament waste are also recorded. This may count the same loss twice.`);
  }

  const direct = bases.filament + bases.electricity + bases.components + bases.machine + sums.direct;
  const fullCost = direct + sums.overhead;
  const breakdown = [
    { key: 'filament', label: 'Filament', classification: 'direct', perUnit: bases.filament },
    { key: 'electricity', label: 'Electricity', classification: 'direct', perUnit: bases.electricity },
    { key: 'components', label: 'Materials & components', classification: 'direct', perUnit: compUnit },
    { key: 'depreciation', label: 'Machine depreciation', classification: 'direct', perUnit: perUnitOf(depJob) },
    { key: 'maintenance', label: 'Machine maintenance', classification: 'direct', perUnit: perUnitOf(mntJob) },
    ...customLines.filter((l) => l.included).map((l) => ({
      key: `custom:${l.categoryId ?? l.name}`, label: l.name, classification: l.classification || 'direct', perUnit: l.costPerUnit,
    })),
  ];
  const r = (v) => (Number.isFinite(v) ? money(v) : null);
  return {
    valid: !iss.hasErrors(),
    issues: iss.list,
    batch: {
      unitsPerJob, failedUnits: failed, saleableUnits: saleable, printHours,
      failureRatePct: unitsPerJob > 0 ? pct((failed / unitsPerJob) * 100) : 0,
    },
    filament: {
      lines: filamentLines.map((l) => ({ ...l, costPerGram: Number.isFinite(l.costPerGram) ? round(l.costPerGram, 4) : null, cost: money(l.cost) })),
      gramsUsed: round(gramsUsed, 2), gramsWaste: round(gramsWaste, 2), wasteIncluded,
      gramsPerUnit: Number.isFinite(div) ? round((wasteIncluded ? gramsUsed : gramsUsed + gramsWaste) / div, 2) : null,
      costPerJob: money(filamentJob), costPerUnit: r(bases.filament),
    },
    electricity: {
      lines: elecLines.map((l) => ({ ...l, kwh: round(l.kwh, 4), cost: money(l.cost) })),
      kwh: round(kwhTotal, 4), costPerJob: money(elecJob), costPerUnit: r(bases.electricity),
    },
    machine: {
      depreciationPerHour: round(depHour, 4), depreciationPerJob: money(depJob), maintenancePerJob: money(mntJob),
      depreciationPerUnit: r(perUnitOf(depJob)), maintenancePerUnit: r(perUnitOf(mntJob)),
    },
    components: { lines: compLines.map((l) => ({ ...l, total: money(l.total) })), costPerUnit: money(compUnit) },
    custom: customLines.map((l) => ({
      categoryId: l.categoryId ?? null, name: l.name, method: l.method, classification: l.classification || 'direct',
      basis: l.basis || 'per_unit', included: l.included, costPerUnit: r(l.costPerUnit), costPerBatch: r(l.costPerBatch),
    })),
    totals: {
      jobCost: r(direct * saleable),
      directPerUnit: r(direct),
      overheadPerUnit: r(sums.overhead),
      sellingPerUnit: r(sums.selling),
      fullCostPerUnit: r(fullCost),
    },
    breakdown: breakdown.map((x) => ({ ...x, perUnit: r(x.perUnit) })),
  };
}

// ---------------------------------------------------------------- pricing

export const TAX_MODES = {
  none: 'No tax charged',
  inclusive: 'Listed price includes tax',
  exclusive: 'Tax added on top of listed price',
};

function channelFactors(ch) {
  const d = num(ch.discountPct) / 100;
  const g = ch.taxMode === 'none' || !ch.taxMode ? 0 : num(ch.gstPct) / 100;
  // n: share of listed price P that is the business's net revenue (ex tax, after discount)
  const n = ch.taxMode === 'inclusive' ? (1 - d) / (1 + g) : 1 - d;
  // b: share of P on which percentage fees are charged
  let b;
  if (ch.feeBase === 'net') b = n;
  else b = ch.taxMode === 'exclusive' ? (1 - d) * (1 + g) : 1 - d;
  const f = ((num(ch.commissionPct) + num(ch.paymentFeePct)) / 100) * (1 + num(ch.feeTaxPct) / 100);
  return { d, g, n, b, f };
}

export function validateChannel(ch = {}) {
  const iss = issues();
  for (const k of ['commissionPct', 'paymentFeePct', 'discountPct', 'gstPct', 'feeTaxPct']) {
    const v = num(ch[k]);
    if (v < 0 || v >= 100) iss.error(k, `${k} must be at least 0 and below 100%.`);
  }
  for (const k of ['fixedFeePerOrder', 'shippingPerOrder', 'packagingPerUnit', 'promoPerUnit']) {
    if (num(ch[k]) < 0) iss.error(k, `${k} cannot be negative.`);
  }
  if (num(ch.unitsPerOrder, 1) < 1) iss.error('unitsPerOrder', 'Average units per order must be at least 1.');
  if (ch.taxMode && !TAX_MODES[ch.taxMode]) iss.error('taxMode', 'Unknown tax treatment.');
  return iss.list;
}

/**
 * Price a product on a sales channel.
 * costs: { mfgCostPerUnit, overheadPerUnit, sellingPerUnit (selling-class cost-sheet lines) }
 * channel: fee/tax structure, see validateChannel
 * config: { method: markup|margin|channel, markupPct, marginPct, targetType: margin|profit,
 *           targetProfitPerUnit, includeOverhead, roundTo }
 * actualPrice: listed selling price currently charged (optional)
 * orderQty: quantity for the order-profit projection
 */
export function computePricing({ costs = {}, channel = {}, config = {}, actualPrice = null, orderQty = 1 } = {}) {
  const iss = issues();
  for (const x of validateChannel(channel)) iss.list.push(x);
  const mfg = num(costs.mfgCostPerUnit);
  const overhead = num(costs.overheadPerUnit);
  const sheetSelling = num(costs.sellingPerUnit);
  const includeOverhead = config.includeOverhead !== false;
  const upo = Math.max(1, num(channel.unitsPerOrder, 1));
  const perOrder = num(channel.fixedFeePerOrder) + num(channel.shippingPerOrder);
  const perUnitSelling = num(channel.packagingPerUnit) + num(channel.promoPerUnit) + sheetSelling;
  const fixedSellingPerUnit = perUnitSelling + perOrder / upo;
  const { n, b, f, g, d } = channelFactors(channel);
  const k = n - f * b; // share of P left after percentage fees
  if (k <= 0) iss.error('channel', 'Percentage fees and discounts consume the whole selling price — no price can be profitable.');

  const costBase = mfg + (includeOverhead ? overhead : 0);
  // price needed to make `profitAmount` per unit on this channel
  const solveForProfit = (profit) => (k > 0 ? (costBase + fixedSellingPerUnit + profit) / k : NaN);

  // Method 1/2: price before selling fees, then grossed up for this channel
  const markup = num(config.markupPct) / 100;
  const margin = num(config.marginPct) / 100;
  if (margin >= 1) iss.error('marginPct', 'Target gross margin must be below 100%.');
  if (markup < 0) iss.error('markupPct', 'Markup cannot be negative.');
  const preFeeMarkup = mfg * (1 + markup);
  const preFeeMargin = margin < 1 ? mfg / (1 - margin) : NaN;
  // The pre-fee price is what the business should keep after selling fees, so
  // gross it up: k·P − fixed selling costs = pre-fee price.
  const grossUp = (pre) => (k > 0 ? (pre + fixedSellingPerUnit) / k : NaN);

  // Method 3: solve for P with fees as % of price
  let targetPrice;
  if ((config.targetType || 'margin') === 'profit') {
    targetPrice = solveForProfit(num(config.targetProfitPerUnit));
  } else {
    const denom = n - f * b - margin * n;
    if (denom <= 0) iss.error('marginPct', 'Fees plus target margin reach 100% of revenue — lower the margin or fees.');
    targetPrice = denom > 0 ? (costBase + fixedSellingPerUnit) / denom : NaN;
  }
  const minViablePrice = k > 0 ? (mfg + fixedSellingPerUnit) / k : NaN;
  const breakEvenPrice = k > 0 ? (mfg + overhead + fixedSellingPerUnit) / k : NaN;

  const method = config.method || 'channel';
  const recommendedRaw = method === 'markup' ? grossUp(preFeeMarkup) : method === 'margin' ? grossUp(preFeeMargin) : targetPrice;
  const recommendedPrice = ceilTo(recommendedRaw, num(config.roundTo, 1));

  const analyse = (P) => {
    if (!Number.isFinite(P)) return null;
    const revenue = n * P;
    const customerPays = channel.taxMode === 'exclusive' ? P * (1 - d) * (1 + g) : P * (1 - d);
    const tax = customerPays - revenue;
    const feeBase = b * P;
    const commission = (num(channel.commissionPct) / 100) * feeBase;
    const paymentFee = (num(channel.paymentFeePct) / 100) * feeBase;
    const feeTax = ((commission + paymentFee) * num(channel.feeTaxPct)) / 100;
    const pctFees = commission + paymentFee + feeTax;
    const sellingTotal = pctFees + fixedSellingPerUnit;
    const grossProfit = revenue - mfg;
    const contribution = revenue - mfg - sellingTotal;
    const netProfit = contribution - overhead;
    const q = Math.max(0, num(orderQty, 1));
    const orderProfit = q * (revenue - mfg - overhead - pctFees - perUnitSelling) - (q > 0 ? perOrder : 0);
    return {
      listedPrice: money(P), discount: money(P * d), customerPays: money(customerPays), tax: money(tax),
      netRevenue: money(revenue), commission: money(commission), paymentFee: money(paymentFee), feeTax: money(feeTax),
      fixedSelling: money(fixedSellingPerUnit), sellingTotal: money(sellingTotal),
      grossProfit: money(grossProfit), contribution: money(contribution), netProfit: money(netProfit),
      grossMarginPct: revenue > 0 ? pct((grossProfit / revenue) * 100) : null,
      netMarginPct: revenue > 0 ? pct((netProfit / revenue) * 100) : null,
      markupPct: mfg > 0 ? pct(((revenue - mfg) / mfg) * 100) : null,
      orderQty: q, orderProfit: money(orderProfit),
    };
  };
  const m = (v) => (Number.isFinite(v) ? money(v) : null);
  const actual = actualPrice !== null && actualPrice !== '' && num(actualPrice) > 0 ? num(actualPrice) : null;
  const atActual = actual !== null ? analyse(actual) : null;
  return {
    valid: !iss.hasErrors(),
    issues: iss.list,
    method,
    estimated: !!channel.estimated,
    costs: { mfgCostPerUnit: money(mfg), overheadPerUnit: money(overhead), sellingPerUnit: money(fixedSellingPerUnit) },
    preFeePrice: { markup: m(preFeeMarkup), margin: m(preFeeMargin) },
    recommendedPrice: m(recommendedPrice),
    targetPrice: m(targetPrice),
    minViablePrice: m(minViablePrice),
    breakEvenPrice: m(breakEvenPrice),
    actualPrice: actual,
    atActual,
    atRecommended: analyse(recommendedPrice),
    belowTarget: actual !== null && Number.isFinite(targetPrice) ? actual + 0.005 < money(targetPrice) : false,
    belowBreakEven: actual !== null && Number.isFinite(breakEvenPrice) ? actual + 0.005 < money(breakEvenPrice) : false,
  };
}

// ---------------------------------------------------------------- scenarios

const clone = (o) => JSON.parse(JSON.stringify(o ?? {}));

/**
 * Apply what-if overrides to a copy of a sheet + channel. Never mutates inputs.
 * ov: { filamentPriceChangePct, spoolPrices: {index: price}, ratePerKwh, printHours,
 *       usefulHours, residualValue, maintenancePerHour, channel: {...}, discountPct,
 *       sellingPrice, orderQty, marginPct, markupPct }
 */
export function applyScenario(sheet, channel, ov = {}) {
  const s = clone(sheet), ch = clone(channel);
  s.filaments = (s.filaments || []).map((f, i) => {
    let price = num(f.spoolPrice);
    if (ov.spoolPrices && ov.spoolPrices[i] !== undefined && ov.spoolPrices[i] !== '') price = num(ov.spoolPrices[i]);
    else if (num(ov.filamentPriceChangePct)) price *= 1 + num(ov.filamentPriceChangePct) / 100;
    return { ...f, spoolPrice: price };
  });
  s.electricity = s.electricity || {};
  s.batch = s.batch || {};
  s.machine = s.machine || {};
  if (ov.ratePerKwh !== undefined && ov.ratePerKwh !== '') s.electricity.ratePerKwh = num(ov.ratePerKwh);
  if (ov.printHours !== undefined && ov.printHours !== '') s.batch.printHours = num(ov.printHours);
  if (ov.usefulHours !== undefined && ov.usefulHours !== '') s.machine.usefulHours = num(ov.usefulHours);
  if (ov.residualValue !== undefined && ov.residualValue !== '') s.machine.residualValue = num(ov.residualValue);
  if (ov.maintenancePerHour !== undefined && ov.maintenancePerHour !== '') s.machine.maintenancePerHour = num(ov.maintenancePerHour);
  Object.assign(ch, ov.channel || {});
  if (ov.discountPct !== undefined && ov.discountPct !== '') ch.discountPct = num(ov.discountPct);
  return { sheet: s, channel: ch };
}

export function compareScenario({ sheet, channel, config, actualPrice, orderQty = 1, overrides = {} }) {
  const run = (sh, ch, cfg, price, qty) => {
    const cost = computeCostSheet(sh);
    const pricing = computePricing({
      costs: { mfgCostPerUnit: cost.totals.directPerUnit || 0, overheadPerUnit: cost.totals.overheadPerUnit || 0, sellingPerUnit: cost.totals.sellingPerUnit || 0 },
      channel: ch, config: cfg, actualPrice: price, orderQty: qty,
    });
    return { cost, pricing };
  };
  const current = run(sheet, channel, config, actualPrice, orderQty);
  const { sheet: s2, channel: c2 } = applyScenario(sheet, channel, overrides);
  const cfg2 = { ...config };
  if (overrides.marginPct !== undefined && overrides.marginPct !== '') { cfg2.marginPct = num(overrides.marginPct); cfg2.targetType = 'margin'; }
  if (overrides.markupPct !== undefined && overrides.markupPct !== '') cfg2.markupPct = num(overrides.markupPct);
  const price2 = overrides.sellingPrice !== undefined && overrides.sellingPrice !== '' ? num(overrides.sellingPrice) : actualPrice;
  const qty2 = overrides.orderQty !== undefined && overrides.orderQty !== '' ? num(overrides.orderQty) : orderQty;
  const proposed = run(s2, c2, cfg2, price2, qty2);
  return { current, proposed, proposedSheet: s2, proposedChannel: c2, proposedConfig: cfg2 };
}

// ---------------------------------------------------------------- production

/**
 * Actual cost of a production batch (one or more products on the same run).
 * batch: { actualHours, printer: {purchasePrice, residualValue, usefulHours, maintenancePerHour, watts},
 *          ratePerKwh, extraKwh, labourHours, labourRate, postHours, postRate, otherCosts,
 *          allocationMethod: accepted_units|started_units|weight|equal,
 *          materials: [{qty, unitCost, item: index|null}],
 *          items: [{unitsStarted, unitsFailed, unitsReworked, unitsAccepted, reworkCost, allocWeight}] }
 * Failed prints are not charged separately: the filament they used is already in
 * `materials` (actual consumption), so dividing by accepted units absorbs the loss.
 */
export function computeBatch(batch = {}) {
  const iss = issues();
  const items = batch.items || [];
  if (!items.length) iss.error('items', 'A batch needs at least one product.');
  const hours = num(batch.actualHours);
  if (hours < 0) iss.error('actualHours', 'Actual printing time cannot be negative.');
  const p = batch.printer || {};
  let depHour = 0;
  if (num(p.usefulHours) > 0) depHour = depreciationPerHour(p.purchasePrice, p.residualValue, p.usefulHours);
  const shared = {
    electricity: (electricityKwh(p.watts, hours) + num(batch.extraKwh)) * num(batch.ratePerKwh),
    depreciation: depHour * hours,
    maintenance: num(p.maintenancePerHour) * hours,
    labour: num(batch.labourHours) * num(batch.labourRate),
    postProcessing: num(batch.postHours) * num(batch.postRate),
    other: num(batch.otherCosts),
    materials: 0,
  };
  for (const k of ['labourHours', 'labourRate', 'postHours', 'postRate', 'otherCosts', 'ratePerKwh']) {
    if (num(batch[k]) < 0) iss.error(k, `${k} cannot be negative.`);
  }
  const directMat = items.map(() => 0);
  (batch.materials || []).forEach((mt, i) => {
    const c = num(mt.qty) * num(mt.unitCost);
    if (num(mt.qty) < 0) iss.error(`materials.${i}.qty`, 'Material quantity cannot be negative.');
    if (num(mt.unitCost) <= 0) iss.warn(`materials.${i}.unitCost`, `Material line ${i + 1} has no cost — batch cost will be understated.`);
    if (mt.item === null || mt.item === undefined || mt.item === '' || !items[mt.item]) shared.materials += c;
    else directMat[mt.item] += c;
  });
  let started = 0, failed = 0, accepted = 0, reworked = 0;
  items.forEach((it, i) => {
    const s = num(it.unitsStarted), f = num(it.unitsFailed), a = num(it.unitsAccepted), r = num(it.unitsReworked);
    const completed = s - f;
    if ([s, f, a, r].some((x) => x < 0 || !Number.isInteger(x))) iss.error(`items.${i}`, `Product line ${i + 1}: unit counts must be whole, non-negative numbers.`);
    if (f > s) iss.error(`items.${i}.unitsFailed`, `Product line ${i + 1}: failed units exceed units started.`);
    if (a > completed) iss.error(`items.${i}.unitsAccepted`, `Product line ${i + 1}: accepted units exceed completed units (${completed}).`);
    if (r > completed) iss.error(`items.${i}.unitsReworked`, `Product line ${i + 1}: reworked units exceed completed units.`);
    if (s > 0 && a === 0) iss.warn(`items.${i}.unitsAccepted`, `Product line ${i + 1}: no accepted units — its cost is a total loss.`);
    started += s; failed += f; accepted += a; reworked += r;
  });
  const method = batch.allocationMethod || 'accepted_units';
  const weights = items.map((it) => {
    if (method === 'equal') return 1;
    if (method === 'started_units') return num(it.unitsStarted);
    if (method === 'weight') return num(it.allocWeight);
    return num(it.unitsAccepted);
  });
  if (method === 'weight' && items.length > 1 && weights.every((w) => w <= 0)) iss.warn('allocationMethod', 'No allocation weights entered — shared costs split equally.');
  const sharedTotal = Object.values(shared).reduce((a, b) => a + b, 0);
  const shares = allocateShared(sharedTotal, weights);
  const itemResults = items.map((it, i) => {
    const total = shares[i] + directMat[i] + num(it.reworkCost);
    const a = num(it.unitsAccepted), s = num(it.unitsStarted), f = num(it.unitsFailed);
    return {
      sharedShare: money(shares[i]), directMaterials: money(directMat[i]), reworkCost: money(num(it.reworkCost)),
      totalCost: money(total), costPerAcceptedUnit: a > 0 ? money(total / a) : null,
      completed: s - f, rejected: s - f - a,
      failureRatePct: s > 0 ? pct((f / s) * 100) : 0,
      yieldPct: s > 0 ? pct((a / s) * 100) : 0,
      // informational only — already inside totalCost
      lossFromFailedAndRejected: s > 0 ? money((total * (s - a)) / s) : 0,
    };
  });
  const totalCost = itemResults.reduce((a, r) => a + r.totalCost, 0);
  return {
    valid: !iss.hasErrors(), issues: iss.list,
    shared: Object.fromEntries(Object.entries(shared).map(([k, v]) => [k, money(v)])),
    sharedTotal: money(sharedTotal), totalCost: money(totalCost),
    units: { started, failed, completed: started - failed, accepted, reworked, rejected: started - failed - accepted },
    failureRatePct: started > 0 ? pct((failed / started) * 100) : 0,
    costPerAcceptedUnit: accepted > 0 ? money(totalCost / accepted) : null,
    items: itemResults,
  };
}

// ---------------------------------------------------------------- inventory

/**
 * Value a stock ledger. txns sorted chronologically: { qty (signed, base unit), unitCost }.
 * Positive qty with unitCost = receipt; negative = issue (consumption, wastage, sale).
 * method: 'wac' (weighted average, perpetual) or 'fifo'.
 */
export function valueStock(txns = [], method = 'wac') {
  let onHand = 0, value = 0;
  const layers = [];
  let negative = false;
  const out = txns.map((t) => {
    const q = num(t.qty);
    let cost = 0;
    if (q > 0) {
      const uc = t.unitCost === null || t.unitCost === undefined || t.unitCost === '' ? (onHand > 0 ? value / onHand : 0) : num(t.unitCost);
      cost = q * uc;
      layers.push({ qty: q, uc });
      onHand += q; value += cost;
    } else if (q < 0) {
      let need = -q;
      if (method === 'fifo') {
        while (need > 1e-9 && layers.length) {
          const L = layers[0];
          const take = Math.min(need, L.qty);
          cost -= take * L.uc; L.qty -= take; need -= take;
          if (L.qty <= 1e-9) layers.shift();
        }
        if (need > 1e-9) { negative = true; const lastUc = onHand > 0 ? value / onHand : 0; cost -= need * lastUc; }
      } else {
        const avg = onHand > 0 ? value / onHand : 0;
        cost = q * avg;
        if (onHand + q < -1e-9) negative = true;
      }
      onHand += q; value += cost;
      if (Math.abs(onHand) < 1e-9) { onHand = 0; value = 0; }
      if (method !== 'fifo' && onHand <= 0) layers.length = 0;
    }
    return { ...t, cost: money(cost), balanceQty: round(onHand, 4), balanceValue: money(value) };
  });
  return {
    method, onHand: round(onHand, 4), value: money(Math.max(0, value)),
    avgCost: onHand > 0 ? round(value / onHand, 4) : 0,
    negativeStock: negative, ledger: out,
  };
}

// ---------------------------------------------------------------- orders

export function isRecognized(order, rule = 'delivered') {
  if (order.cancelled || order.status === 'cancelled') return false;
  if (rule === 'paid') return order.paymentStatus === 'paid';
  if (rule === 'dispatched') return ['dispatched', 'delivered', 'returned'].includes(order.dispatchStatus) || ['delivered', 'returned'].includes(order.deliveryStatus);
  return ['delivered', 'returned'].includes(order.deliveryStatus);
}

/**
 * Financials of a recorded order (actual amounts).
 * order: { items: [{qty, unitPrice, discount, unitCost, returnedQty, restocked}], orderDiscount,
 *          shippingCharged, pricesIncludeTax, taxAmount, commission, paymentFee, shippingExpense,
 *          packagingExpense, otherExpense, refundAmount, refundTax, amountPaid, cancelled }
 */
export function computeOrder(o = {}) {
  const iss = issues();
  let itemsGross = 0, lineDisc = 0, cogs = 0, returnedCost = 0;
  (o.items || []).forEach((it, i) => {
    const q = num(it.qty), up = num(it.unitPrice), uc = num(it.unitCost), rq = num(it.returnedQty);
    if (q <= 0) iss.error(`items.${i}.qty`, `Line ${i + 1}: quantity must be greater than 0.`);
    if (up < 0) iss.error(`items.${i}.unitPrice`, `Line ${i + 1}: price cannot be negative.`);
    if (rq < 0 || rq > q) iss.error(`items.${i}.returnedQty`, `Line ${i + 1}: returned quantity must be between 0 and ordered quantity.`);
    itemsGross += q * up; lineDisc += num(it.discount); cogs += q * uc;
    if (it.restocked) returnedCost += rq * uc;
  });
  for (const k of ['orderDiscount', 'shippingCharged', 'taxAmount', 'commission', 'paymentFee', 'shippingExpense', 'packagingExpense', 'otherExpense', 'refundAmount', 'refundTax']) {
    if (num(o[k]) < 0) iss.error(k, `${k} cannot be negative.`);
  }
  const discounts = lineDisc + num(o.orderDiscount);
  const merchandise = itemsGross - discounts;
  if (merchandise < 0) iss.error('orderDiscount', 'Discounts exceed the order value.');
  const tax = num(o.taxAmount);
  const customerTotal = merchandise + num(o.shippingCharged) + (o.pricesIncludeTax ? 0 : tax);
  const refund = num(o.refundAmount), refundTax = num(o.refundTax);
  if (refund > customerTotal + 0.005) iss.error('refundAmount', 'Refund exceeds the amount charged.');
  if (refundTax > refund) iss.error('refundTax', 'Tax portion of refund exceeds the refund.');
  const cancelled = !!o.cancelled;
  const variable = num(o.commission) + num(o.paymentFee) + num(o.shippingExpense) + num(o.packagingExpense) + num(o.otherExpense);
  const netRevenue = cancelled ? 0 : customerTotal - tax - (refund - refundTax);
  const netCogs = cancelled ? 0 : cogs - returnedCost;
  const grossProfit = netRevenue - netCogs;
  const contribution = grossProfit - variable;
  const due = cancelled ? 0 : Math.max(0, customerTotal - refund - num(o.amountPaid));
  return {
    valid: !iss.hasErrors(), issues: iss.list,
    itemsGross: money(itemsGross), discounts: money(discounts), customerTotal: money(customerTotal),
    taxCollected: money(cancelled ? 0 : tax - refundTax), refunds: money(refund),
    netRevenue: money(netRevenue), cogs: money(netCogs), grossProfit: money(grossProfit),
    variableSelling: money(variable), contribution: money(contribution),
    grossMarginPct: netRevenue > 0 ? pct((grossProfit / netRevenue) * 100) : null,
    amountDue: money(due),
  };
}

// ---------------------------------------------------------------- expenses

const monthIndex = (iso) => { const [y, m] = iso.slice(0, 7).split('-').map(Number); return y * 12 + (m - 1); };

/** Portion of an expense that falls in [from, to] (ISO dates, inclusive). */
export function expenseInPeriod(exp, from, to) {
  if (exp.voided) return 0;
  const amt = num(exp.amount);
  const months = Math.max(1, Math.round(num(exp.spreadMonths, 1)));
  if (!from && !to) return amt;
  const f = from || '0000-01-01', t = to || '9999-12-31';
  if (months === 1 || exp.allocation !== 'spread') return exp.date >= f && exp.date <= t ? amt : 0;
  const start = monthIndex(exp.date), fm = monthIndex(f), tm = monthIndex(t);
  let n = 0;
  for (let i = 0; i < months; i++) if (start + i >= fm && start + i <= tm) n++;
  return (amt * n) / months;
}

/** Business P&L from actual records only. */
export function profitSummary({ orders = [], expenses = [], from, to, rule = 'delivered' }) {
  let revenue = 0, cogs = 0, variable = 0, recognizedCount = 0, pendingRevenue = 0, outstanding = 0;
  for (const o of orders) {
    const c = computeOrder(o);
    outstanding += c.amountDue;
    if (from && o.date < from) continue;
    if (to && o.date > to) continue;
    if (isRecognized(o, rule)) {
      revenue += c.netRevenue; cogs += c.cogs; variable += c.variableSelling; recognizedCount++;
    } else if (!o.cancelled) {
      pendingRevenue += c.customerTotal - num(o.taxAmount);
    } else {
      variable += c.variableSelling; // fees on cancelled orders are still real costs
    }
  }
  let opex = 0, excluded = 0;
  for (const e of expenses) {
    const part = expenseInPeriod(e, from, to);
    if (e.includedInCosting) excluded += part; else opex += part;
  }
  const gross = revenue - cogs, contribution = gross - variable;
  return {
    recognizedOrders: recognizedCount,
    revenue: money(revenue), cogs: money(cogs), grossProfit: money(gross),
    grossMarginPct: revenue > 0 ? pct((gross / revenue) * 100) : null,
    variableSelling: money(variable), contribution: money(contribution),
    operatingExpenses: money(opex), excludedAsInCosting: money(excluded),
    operatingProfit: money(contribution - opex),
    operatingMarginPct: revenue > 0 ? pct(((contribution - opex) / revenue) * 100) : null,
    pendingRevenue: money(pendingRevenue), outstandingPayments: money(outstanding),
  };
}
