// Business logic: validation, persistence, transactions and audit trail.
// Every operation that touches more than one table runs inside db.tx().
import {
  computeCostSheet, computePricing, computeBatch, valueStock, computeOrder, convertQty,
  convertUnitCost, UNITS, BASE_UNIT, CALC_METHODS, CLASSIFICATIONS, PERCENT_BASES, TAX_MODES,
  money, num, round, compareScenario,
} from '../shared/calc.js';
import { now, today } from './db.js';

export class HttpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}
const bad = (message, errors) => new HttpError(400, message, errors ? { errors } : undefined);
const notFound = (what) => new HttpError(404, `${what} not found`);

export const PRODUCT_STATUSES = ['designing', 'testing', 'ready', 'active', 'archived'];
export const ORDER_STATUSES = ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned'];
import { FAMILIES, FINISHES } from './filament-colours.js';
const RESERVING = ['confirmed', 'processing'];   // stock is held for these, not yet deducted
const SHIPPED = ['shipped', 'delivered', 'returned'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const DEFAULT_SETTINGS = {
  shop: { shipping: 0, freeOver: 999, methods: 'UPI, Cash, Bank transfer, Card', couriers: '', categories: '', colours: '', labels: {} },
  business: { name: 'Taksa Studios', logo: null, currency: 'INR', massUnit: 'g', timeUnit: 'h' },
  defaults: {
    printerId: null, tariffId: null,
    electricityRatePerKwh: 8, electricityRateIsPlaceholder: true,
    labourRatePerHour: 0, labourRateIsPlaceholder: true,
    pricingMethod: 'channel', markupPct: 50, targetMarginPct: 30, targetMarginIsPlaceholder: true,
    includeOverheadInTarget: true, roundTo: 1,
  },
  inventory: { costingMethod: 'wac', costingPriceSource: 'latest', allowNegativeStock: false },
  revenue: { recognition: 'delivered', paymentTermsDays: 7 },
  tax: { gstRegistered: false, defaultGstPct: null, notes: 'Not configured. Confirm GST registration and rates with your accountant.' },
  discounts: { maxDiscountPct: null },
  alerts: {
    lowStock: true, belowTarget: true, highCost: true, highCostPct: 15, repeatedFailures: true,
    failureRatePct: 20, failureLookbackBatches: 5, overduePayments: true, maintenance: true,
    maintenanceWarnHours: 20, incompleteRecords: true,
  },
  utilization: { availableHoursPerDay: 24 },
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function deepMerge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) out[k] = isObj(v) && isObj(base[k]) ? deepMerge(base[k], v) : v;
  return out;
}
const parse = (s, fb = null) => { if (s === null || s === undefined) return fb; try { return JSON.parse(s); } catch { return fb; } };

// ---------------------------------------------------------------- field specs

// type: text | num | int | bool | date | enum | json
function coerceRow(fields, input, { partial = false } = {}) {
  const row = {}, errors = [];
  for (const [name, f] of Object.entries(fields)) {
    if (!(name in input)) {
      if (!partial && f.required && f.default === undefined) errors.push({ field: name, message: `${f.label || name} is required.` });
      else if (!partial && f.default !== undefined) row[name] = typeof f.default === 'function' ? f.default() : f.default;
      continue;
    }
    let v = input[name];
    if (v === '' || v === undefined) v = null;
    const label = f.label || name;
    if (v === null) {
      if (f.required) { errors.push({ field: name, message: `${label} is required.` }); continue; }
      // blank optional field: fall back to its default (keeps NOT NULL columns valid)
      row[name] = f.type === 'text' || f.default === undefined ? null : typeof f.default === 'function' ? f.default() : f.default;
      continue;
    }
    switch (f.type) {
      case 'num': case 'int': {
        const n = typeof v === 'number' ? v : Number(v);
        if (!Number.isFinite(n)) { errors.push({ field: name, message: `${label} must be a number.` }); continue; }
        if (f.type === 'int' && !Number.isInteger(n)) { errors.push({ field: name, message: `${label} must be a whole number.` }); continue; }
        if (f.min !== undefined && n < f.min) { errors.push({ field: name, message: `${label} must be at least ${f.min}.` }); continue; }
        if (f.max !== undefined && n > f.max) { errors.push({ field: name, message: `${label} must be at most ${f.max}.` }); continue; }
        if (f.lt !== undefined && n >= f.lt) { errors.push({ field: name, message: `${label} must be below ${f.lt}.` }); continue; }
        row[name] = f.money ? money(n) : n; break;
      }
      case 'bool': row[name] = v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0; break;
      case 'date':
        if (!ISO_DATE.test(String(v)) || Number.isNaN(Date.parse(v))) { errors.push({ field: name, message: `${label} must be a valid date (YYYY-MM-DD).` }); continue; }
        row[name] = String(v); break;
      case 'enum':
        if (!f.values.includes(v)) { errors.push({ field: name, message: `${label} must be one of: ${f.values.join(', ')}.` }); continue; }
        row[name] = v; break;
      case 'json': row[name] = typeof v === 'string' ? v : JSON.stringify(v); break;
      default: {
        const s = String(v).trim();
        if (f.maxLength && s.length > f.maxLength) { errors.push({ field: name, message: `${label} is too long (max ${f.maxLength}).` }); continue; }
        if (f.required && !s) { errors.push({ field: name, message: `${label} is required.` }); continue; }
        row[name] = s || null;
      }
    }
  }
  if (errors.length) throw bad('Please correct the highlighted fields.', errors);
  return row;
}

const T = (label, o = {}) => ({ type: 'text', label, maxLength: 500, ...o });
const N = (label, o = {}) => ({ type: 'num', label, min: 0, default: 0, ...o });
const B = (label, o = {}) => ({ type: 'bool', label, default: 0, ...o });
const D = (label, o = {}) => ({ type: 'date', label, ...o });
const E = (label, values, o = {}) => ({ type: 'enum', label, values, ...o });

export const ENTITY_SPECS = {
  suppliers: {
    label: 'Supplier', archive: 'archived',
    fields: { name: T('Name', { required: true }), contact_person: T('Contact person'), phone: T('Phone'), email: T('Email'), address: T('Address', { maxLength: 2000 }), notes: T('Notes', { maxLength: 4000 }) },
  },
  printers: {
    label: 'Printer', archive: 'archived',
    fields: {
      name: T('Name', { required: true }), model: T('Model'), purchase_price: N('Purchase price', { money: true }), purchase_date: D('Purchase date'),
      residual_value: N('Residual value', { money: true }), useful_hours: N('Expected useful printing hours'), power_watts: N('Power consumption (W)'),
      maintenance_per_hour: N('Maintenance allowance per printing hour'), opening_hours: N('Printing hours before this system'),
      maintenance_interval_hours: N('Maintenance interval (printing hours)'), status: E('Status', ['active', 'maintenance', 'retired'], { default: 'active' }),
      notes: T('Notes', { maxLength: 4000 }),
    },
    validate(row, prev) {
      const r = { ...prev, ...row };
      if (num(r.residual_value) > num(r.purchase_price)) throw bad('Residual value cannot exceed purchase price.', [{ field: 'residual_value', message: 'Residual value cannot exceed purchase price.' }]);
    },
  },
  machine_events: {
    label: 'Machine event', archive: 'voided',
    fields: {
      printer_id: { type: 'int', label: 'Printer', required: true }, date: D('Date', { required: true }),
      type: E('Type', ['maintenance', 'repair', 'downtime', 'failure', 'note'], { required: true }), cost: N('Cost', { money: true }),
      downtime_hours: N('Downtime hours'), resets_maintenance: B('Counts as scheduled maintenance'), notes: T('Notes', { maxLength: 4000 }),
    },
  },
  tariffs: {
    label: 'Electricity tariff', archive: 'archived',
    fields: { name: T('Name', { required: true }), rate_per_kwh: N('Rate per kWh', { required: true }), effective_from: D('Effective from', { required: true }), verified: B('Verified from a bill'), notes: T('Notes', { maxLength: 4000 }) },
  },
  cost_categories: {
    label: 'Cost category', archive: null,
    fields: {
      name: T('Name', { required: true }), method: E('Calculation method', Object.keys(CALC_METHODS), { required: true }),
      classification: E('Classification', Object.keys(CLASSIFICATIONS), { default: 'direct' }), basis: E('Basis', ['per_unit', 'per_batch'], { default: 'per_unit' }),
      pct_base: { type: 'enum', label: 'Percentage base', values: Object.keys(PERCENT_BASES) },
      default_amount: N('Default amount', { default: null }), default_qty: N('Default quantity', { default: null }), default_unit_cost: N('Default unit cost', { default: null }),
      default_hours: N('Default hours', { default: null }), default_rate: N('Default hourly rate', { default: null }), default_pct: N('Default percentage', { default: null, max: 1000 }),
      is_loss_allowance: B('Failed-print / waste allowance'), enabled: B('Enabled', { default: 1 }), apply_by_default: B('Add to new cost sheets'),
      sort_order: { type: 'int', label: 'Order', default: 0 }, notes: T('Notes', { maxLength: 4000 }),
    },
  },
  sales_channels: {
    label: 'Sales channel', archive: 'archived',
    fields: {
      name: T('Name', { required: true }), kind: E('Type', ['direct', 'instagram', 'website', 'marketplace', 'wholesale', 'bulk', 'custom'], { default: 'direct' }),
      commission_pct: N('Commission %', { lt: 100 }), payment_fee_pct: N('Payment fee %', { lt: 100 }), fee_tax_pct: N('Tax on fees %', { lt: 100 }),
      fixed_fee_per_order: N('Fixed fee per order', { money: true }), shipping_per_order: N('Shipping paid by you per order', { money: true }),
      packaging_per_unit: N('Extra packaging per unit', { money: true }), promo_per_unit: N('Promotion cost per unit', { money: true }),
      discount_pct: N('Typical discount %', { lt: 100 }), tax_mode: E('Tax treatment', Object.keys(TAX_MODES), { default: 'none' }),
      gst_pct: N('GST %', { lt: 100 }), fee_base: E('Fee base', ['gross', 'net'], { default: 'gross' }), units_per_order: N('Average units per order', { min: 1, default: 1 }),
      target_margin_pct: N('Target margin % (channel)', { default: null, lt: 100 }), verified: B('Fees verified'),
      notes: T('Notes', { maxLength: 4000 }), sort_order: { type: 'int', label: 'Order', default: 0 },
    },
  },
  filament_colours: {
    label: 'Filament colour', archive: 'archived',
    fields: {
      brand: T('Brand', { required: true, maxLength: 80 }), material: T('Material', { required: true, maxLength: 80 }), name: T('Colour name', { required: true, maxLength: 120 }),
      hex: T('HEX colour', { maxLength: 7 }), family: E('Colour family', FAMILIES, { default: 'specialty' }), finish: E('Finish', FINISHES, { default: 'standard' }),
      verified: B('Verified manufacturer colour'), source: T('Source'), notes: T('Notes', { maxLength: 2000 }),
    },
    validate(row) {
      if (row.hex && !/^#[0-9A-Fa-f]{6}$/.test(row.hex)) throw bad('HEX colour must look like #1A2B3C.', [{ field: 'hex', message: 'Use #RRGGBB.' }]);
      if (row.hex) row.hex = row.hex.toUpperCase();
    },
  },
  expenses: {
    label: 'Expense', archive: 'voided',
    fields: {
      title: T('Title'), date: D('Date', { required: true }), category: T('Category', { required: true }), amount: N('Amount', { required: true, money: true }),
      payment_status: E('Payment status', ['paid', 'unpaid', 'partial'], { default: 'paid' }), payment_method: T('Payment method'), supplier: T('Supplier / recipient'), reference: T('Reference'),
      receipt: { type: 'text', label: 'Receipt', maxLength: 4_000_000 }, receipt_name: T('Receipt file name'),
      notes: T('Notes', { maxLength: 4000 }), recurring: B('Recurring'), recurrence: E('Recurrence', ['monthly', 'quarterly', 'yearly']),
      allocation: E('Allocation', ['period', 'spread', 'product'], { default: 'period' }), spread_months: { type: 'int', label: 'Spread over months', min: 1, max: 120, default: 1 },
      product_id: { type: 'int', label: 'Product' }, included_in_costing: B('Already included in product costing'),
    },
    validate(row, prev) {
      const r = { ...prev, ...row };
      if (row.receipt && !/^data:(image\/(png|jpeg|webp|gif)|application\/pdf);base64,/.test(row.receipt)) throw bad('Receipts must be an image or a PDF.', [{ field: 'receipt', message: 'Image or PDF only.' }]);
      if (num(r.amount) <= 0) throw bad('Amount must be greater than 0.', [{ field: 'amount', message: 'Amount must be greater than 0.' }]);
      if (r.allocation === 'product' && !r.product_id) throw bad('Choose the product this expense is allocated to.', [{ field: 'product_id', message: 'Choose a product.' }]);
    },
  },
};

const MATERIAL_FIELDS = {
  sku: T('SKU', { required: true, maxLength: 64 }), name: T('Name', { required: true }),
  kind: E('Kind', ['filament', 'component', 'packaging', 'other'], { default: 'component' }),
  unit: E('Base unit', Object.values(BASE_UNIT), { required: true }), supplier_id: { type: 'int', label: 'Supplier' },
  current_cost: N('Current cost per base unit'), material_type: T('Material type'), brand: T('Brand'), colour: T('Colour'),
  spool_weight_g: N('Spool weight (g)', { default: null }), spool_price: N('Spool price', { default: null, money: true }),
  min_stock: N('Minimum stock'), notes: T('Notes', { maxLength: 4000 }), colour_id: { type: 'int', label: 'Library colour' },
};
const PRODUCT_FIELDS = {
  availability: E('Availability', ['ready','made','off'], {default:'ready'}),
  mrp: {type:'num', label:'MRP', min:0}, lead_days: {type:'int',label:'Production days',min:0},
  colours:T('Colours'), variants:T('Variants'), website_id:T('Website ID',{maxLength:64}),
  sku: T('SKU', { required: true, maxLength: 64 }), name: T('Name', { required: true }), category: T('Category'),
  description: T('Description', { maxLength: 8000 }), image: { type: 'text', label: 'Image', maxLength: 3_000_000 },
  status: E('Status', PRODUCT_STATUSES, { default: 'designing' }), created_date: D('Date created', { default: today }),
  target_margin_pct: N('Target margin %', { default: null, lt: 100 }),
  selling_price: { type: 'num', label: 'Selling price', min: 0, money: true }, min_stock: { type: 'int', label: 'Low-stock level', min: 0, default: 0 },
};

// ---------------------------------------------------------------- audit helpers

function flatten(obj, prefix = '', out = {}) {
  if (Array.isArray(obj)) {
    const seen = {};
    obj.forEach((v, i) => {
      let key = isObj(v) ? (v.name || v.label || v.channelName || String(i)) : String(i);
      seen[key] = (seen[key] || 0) + 1;
      if (seen[key] > 1) key = `${key}#${seen[key]}`;
      flatten(v, `${prefix}[${key}]`, out);
    });
  } else if (isObj(obj)) {
    for (const [k, v] of Object.entries(obj)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else out[prefix] = obj;
  return out;
}
export function diffValues(before, after, { ignore = [] } = {}) {
  const a = flatten(before ?? {}), b = flatten(after ?? {});
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const changes = [];
  for (const k of keys) {
    if (ignore.some((i) => k === i || k.startsWith(`${i}.`) || k.endsWith(`.${i}`))) continue;
    const x = a[k] ?? null, y = b[k] ?? null;
    const same = x === y || (typeof x === 'number' && typeof y === 'number' && Math.abs(x - y) < 1e-9) || (x !== null && y !== null && String(x) === String(y));
    if (!same) changes.push({ field: k, before: x, after: y });
  }
  return changes;
}

// ---------------------------------------------------------------- services

export function createServices(db) {
  const audit = (entity, entityId, action, changes = null, note = null) =>
    db.insert('audit_log', { ts: now(), entity, entity_id: entityId, action, changes: changes ? JSON.stringify(changes) : null, note });

  // ---------------- settings
  function getSettings() {
    const rows = db.all('SELECT key, value FROM settings');
    const stored = Object.fromEntries(rows.map((r) => [r.key, parse(r.value, {})]));
    return deepMerge(DEFAULT_SETTINGS, stored);
  }
  function saveSettings(patch, note) {
    if (!isObj(patch)) throw bad('Settings must be an object.');
    const errors = [];
    if (patch.shop) for (const key of ['shipping','freeOver']) {
      if (key in patch.shop && (!Number.isFinite(patch.shop[key])||patch.shop[key]<0)) throw bad('Enter a non-negative shipping amount.');
    }
    const d = patch.defaults || {};
    for (const k of ['electricityRatePerKwh', 'labourRatePerHour', 'markupPct', 'roundTo']) if (k in d && (!Number.isFinite(Number(d[k])) || Number(d[k]) < 0)) errors.push({ field: `defaults.${k}`, message: `${k} must be a non-negative number.` });
    if ('targetMarginPct' in d && !(Number(d.targetMarginPct) >= 0 && Number(d.targetMarginPct) < 100)) errors.push({ field: 'defaults.targetMarginPct', message: 'Target margin must be between 0 and 99.99%.' });
    if (patch.inventory?.costingMethod && !['wac', 'fifo'].includes(patch.inventory.costingMethod)) errors.push({ field: 'inventory.costingMethod', message: 'Costing method must be wac or fifo.' });
    if (patch.revenue?.recognition && !['delivered', 'dispatched', 'paid'].includes(patch.revenue.recognition)) errors.push({ field: 'revenue.recognition', message: 'Unknown recognition rule.' });
    if (patch.business?.logo && String(patch.business.logo).length > 1_500_000) errors.push({ field: 'business.logo', message: 'Logo image is too large.' });
    if (errors.length) throw bad('Please correct the highlighted settings.', errors);
    return db.tx(() => {
      const before = getSettings();
      for (const [key, value] of Object.entries(patch)) {
        if (!(key in DEFAULT_SETTINGS)) continue;
        const merged = isObj(value) ? deepMerge(before[key], value) : value;
        db.run('INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at', key, JSON.stringify(merged), now());
      }
      const after = getSettings();
      const changes = diffValues(before, after, { ignore: ['business.logo'] });
      if (changes.length) audit('settings', null, 'update', changes, note || 'Settings changed. Existing cost snapshots are not modified.');
      return after;
    });
  }

  // ---------------- generic entities
  function spec(entity) {
    const s = ENTITY_SPECS[entity];
    if (!s) throw notFound(`Entity "${entity}"`);
    return s;
  }
  function listEntity(entity, { includeArchived = false } = {}) {
    const s = spec(entity);
    const where = s.archive && !includeArchived ? `WHERE ${s.archive} = 0` : '';
    const order = entity === 'expenses' || entity === 'machine_events' ? 'ORDER BY date DESC, id DESC' : entity === 'cost_categories' || entity === 'sales_channels' ? 'ORDER BY sort_order, id'
      : entity === 'filament_colours' ? 'ORDER BY brand COLLATE NOCASE, material COLLATE NOCASE, name COLLATE NOCASE' : 'ORDER BY name COLLATE NOCASE, id';
    const rows = db.all(`SELECT * FROM ${entity} ${where} ${order}`);
    if (entity !== 'expenses') return rows;
    return rows.map(({ receipt, ...r }) => ({ ...r, has_receipt: receipt ? 1 : 0 }));
  }
  function getEntity(entity, id) {
    spec(entity);
    const r = db.get(`SELECT * FROM ${entity} WHERE id = ?`, id);
    if (!r) throw notFound(spec(entity).label);
    return r;
  }
  function createEntity(entity, input, { demo = false } = {}) {
    const s = spec(entity);
    const row = coerceRow(s.fields, input);
    s.validate?.(row, {});
    if (entity === 'filament_colours') uniqueColour(row);
    if (entity === 'machine_events') getEntity('printers', row.printer_id);
    if (entity === 'expenses' && row.product_id) getProduct(row.product_id);
    return db.tx(() => {
      const id = db.insert(entity, { ...row, is_demo: demo ? 1 : 0, created_at: now(), updated_at: now() });
      audit(entity, id, 'create', null, null);
      return getEntity(entity, id);
    });
  }
  function updateEntity(entity, id, input, note) {
    const s = spec(entity);
    const prev = getEntity(entity, id);
    if (s.archive === 'voided' && prev.voided) throw bad('This record is voided and can no longer be edited.');
    const row = coerceRow(s.fields, input, { partial: true });
    s.validate?.(row, prev);
    if (entity === 'filament_colours') uniqueColour({ ...prev, ...row }, id);
    return db.tx(() => {
      db.update(entity, id, { ...row, updated_at: now() });
      if (entity === 'filament_colours') syncColourMaterials(id);
      const next = getEntity(entity, id);
      const changes = diffValues(prev, next, { ignore: ['updated_at', 'receipt'] });
      if (prev.receipt !== next.receipt) changes.push({ field: 'receipt', before: prev.receipt ? '(attached)' : null, after: next.receipt ? '(new attachment)' : null });
      if (changes.length) audit(entity, id, 'update', changes, note || input._note || null);
      return next;
    });
  }
  function archiveEntity(entity, id, archived = true, reason = null) {
    const s = spec(entity);
    const prev = getEntity(entity, id);
    if (!s.archive) throw bad(`${s.label} records cannot be archived; disable them instead.`);
    if (s.archive === 'voided') {
      if (!archived) throw bad('Voided records cannot be restored; create a new record instead.');
      if (!reason) throw bad('Give a reason for voiding this record.', [{ field: 'reason', message: 'A reason is required.' }]);
    }
    return db.tx(() => {
      const patch = { [s.archive]: archived ? 1 : 0, updated_at: now() };
      if (s.archive === 'voided') patch.void_reason = reason;
      db.update(entity, id, patch);
      audit(entity, id, s.archive === 'voided' ? 'void' : archived ? 'archive' : 'unarchive', [{ field: s.archive, before: prev[s.archive], after: archived ? 1 : 0 }], reason);
      return getEntity(entity, id);
    });
  }
  function deleteEntity(entity, id) {
    const s = spec(entity);
    const prev = getEntity(entity, id);
    if (s.archive === 'voided') throw bad('Financial records cannot be deleted. Void the record instead so the audit trail is kept.');
    const refs = {
      suppliers: [['materials', 'supplier_id'], ['inventory_txns', 'supplier_id']],
      printers: [['production_batches', 'printer_id'], ['machine_events', 'printer_id']],
      sales_channels: [['orders', 'channel_id']],
      tariffs: [],
      cost_categories: [],
      filament_colours: [['materials', 'colour_id']],
    }[entity] || [];
    for (const [t, c] of refs) {
      const n = db.get(`SELECT COUNT(*) AS n FROM ${t} WHERE ${c} = ?`, id).n;
      if (n) throw new HttpError(409, `This ${s.label.toLowerCase()} is used by ${n} ${t.replace(/_/g, ' ')} record(s). Archive it instead.`);
    }
    return db.tx(() => {
      db.run(`DELETE FROM ${entity} WHERE id = ?`, id);
      audit(entity, id, 'delete', prev, 'Deleted with confirmation');
      return { deleted: true };
    });
  }
  // Same brand + material + colour name is one entry; the same name from another brand is another.
  function uniqueColour(r, id = 0) {
    const dup = db.get('SELECT id FROM filament_colours WHERE brand = ? COLLATE NOCASE AND material = ? COLLATE NOCASE AND name = ? COLLATE NOCASE AND id <> ?', r.brand, r.material, r.name, id);
    if (dup) throw new HttpError(409, `${r.brand} ${r.material} “${r.name}” is already in the library.`, { errors: [{ field: 'name', message: 'Already in the library for this brand and material.' }] });
  }
  // Keep filament materials named after their library colour.
  function syncColourMaterials(colourId) {
    const c = db.get('SELECT * FROM filament_colours WHERE id = ?', colourId);
    for (const m of db.all('SELECT id FROM materials WHERE colour_id = ?', colourId)) {
      db.update('materials', m.id, { name: `${c.brand} ${c.material} ${c.name}`, brand: c.brand, material_type: c.material, colour: c.name, updated_at: now() });
    }
  }
  // ---------------- filament purchases
  // One material per library colour; each purchase is a normal stock purchase in grams.
  function filamentMaterial(colourId, { spoolWeight, spoolPrice } = {}) {
    const c = db.get('SELECT * FROM filament_colours WHERE id = ?', colourId);
    if (!c) throw bad('Choose a colour from the library.', [{ field: 'colour_id', message: 'Choose a colour.' }]);
    const found = db.get("SELECT * FROM materials WHERE colour_id = ? AND kind = 'filament' ORDER BY archived, id LIMIT 1", colourId);
    if (found) {
      if (found.archived) db.update('materials', found.id, { archived: 0, updated_at: now() });
      return found;
    }
    const base = `FIL-${c.brand}-${c.material}-${c.name}`.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/-+$/, '').slice(0, 56);
    let sku = base, k = 2;
    while (db.get('SELECT id FROM materials WHERE sku = ?', sku)) sku = `${base}-${k++}`;
    const m = createMaterial({ sku, name: `${c.brand} ${c.material} ${c.name}`, kind: 'filament', unit: 'g', material_type: c.material, brand: c.brand, colour: c.name, spool_weight_g: spoolWeight || 1000, spool_price: spoolPrice || null });
    db.update('materials', m.id, { colour_id: colourId });
    return db.get('SELECT * FROM materials WHERE id = ?', m.id);
  }
  function recordFilamentPurchase(input) {
    const errors = [];
    const weight = Number(input.weight_g), spools = Number(input.spools || 1), price = Number(input.price_per_spool);
    if (!input.colour_id) errors.push({ field: 'colour_id', message: 'Choose the filament colour.' });
    if (!(weight > 0)) errors.push({ field: 'weight_g', message: 'Weight per spool must be above 0 g.' });
    if (!(Number.isInteger(spools) && spools > 0)) errors.push({ field: 'spools', message: 'Number of spools must be a whole number above 0.' });
    if (!(price >= 0) || input.price_per_spool === '' || input.price_per_spool === null || input.price_per_spool === undefined) errors.push({ field: 'price_per_spool', message: 'Enter the price paid per spool.' });
    if (errors.length) throw bad('Please correct the highlighted fields.', errors);
    return db.tx(() => {
      const m = filamentMaterial(Number(input.colour_id), { spoolWeight: weight, spoolPrice: price });
      if (num(m.spool_weight_g) !== weight || num(m.spool_price) !== price) db.update('materials', m.id, { spool_weight_g: weight, updated_at: now() });
      postInventoryTxn({ material_id: m.id, type: 'purchase', date: input.date || today(), qty: weight * spools, unit: 'g', total_cost: money(price * spools), supplier_id: input.supplier_id || null, reference: input.reference || `${spools} × ${weight} g spool`, notes: input.notes || null });
      return getMaterial(m.id);
    });
  }
  function filamentOverview() {
    const mats = listMaterials({ includeArchived: false }).filter((m) => m.kind === 'filament');
    const purchases = db.all(`SELECT t.id, t.date, t.qty, t.entered_qty, t.total_cost, t.unit_cost, t.reference, t.notes, t.voided, m.id AS material_id, m.name, m.colour_id,
        c.hex, c.brand AS c_brand, c.material AS c_material, c.name AS c_name, c.verified, s.name AS supplier_name
      FROM inventory_txns t JOIN materials m ON m.id = t.material_id LEFT JOIN filament_colours c ON c.id = m.colour_id LEFT JOIN suppliers s ON s.id = t.supplier_id
      WHERE m.kind = 'filament' AND t.type IN ('purchase', 'opening') ORDER BY t.date DESC, t.id DESC LIMIT 500`);
    return { materials: mats, purchases };
  }
  // Each colour set is added once; entries already present (or edited) are left alone and
  // a set is never re-added after you delete colours from it.
  function seedFilamentLibrary(sets) {
    const done = new Set(parse(db.get("SELECT value FROM settings WHERE key = 'filament_library_sets'")?.value, []));
    if (db.get("SELECT 1 FROM settings WHERE key = 'filament_library_seeded'")) done.add('starter-v1'); // first release
    let added = 0;
    const todo = sets.filter((s) => !done.has(s.id));
    if (!todo.length) return 0;
    db.tx(() => {
      for (const set of todo) {
        for (const r of set.rows()) {
          if (db.get('SELECT 1 FROM filament_colours WHERE brand = ? COLLATE NOCASE AND material = ? COLLATE NOCASE AND name = ? COLLATE NOCASE', r.brand, r.material, r.name)) continue;
          db.insert('filament_colours', { ...r, created_at: now(), updated_at: now() });
          added++;
        }
        done.add(set.id);
      }
      db.run("INSERT INTO settings (key, value, updated_at) VALUES ('filament_library_sets', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", JSON.stringify([...done]), now());
    });
    return added;
  }
  function reorderCategories(ids) {
    if (!Array.isArray(ids)) throw bad('ids must be an array.');
    db.tx(() => ids.forEach((id, i) => db.run('UPDATE cost_categories SET sort_order = ?, updated_at = ? WHERE id = ?', i, now(), id)));
    audit('cost_categories', null, 'reorder', ids);
    return listEntity('cost_categories');
  }

  // ---------------- materials & inventory
  function materialStockMap() {
    const method = getSettings().inventory.costingMethod;
    const txns = db.all('SELECT * FROM inventory_txns WHERE voided = 0 ORDER BY date, id');
    const by = new Map();
    for (const t of txns) { if (!by.has(t.material_id)) by.set(t.material_id, []); by.get(t.material_id).push({ id: t.id, qty: t.qty, unitCost: t.unit_cost, type: t.type, date: t.date }); }
    const out = new Map();
    for (const [id, list] of by) out.set(id, valueStock(list, method));
    return out;
  }
  function stockOf(materialId) {
    const txns = db.all('SELECT * FROM inventory_txns WHERE voided = 0 AND material_id = ? ORDER BY date, id', materialId);
    return valueStock(txns.map((t) => ({ ...t, qty: t.qty, unitCost: t.unit_cost })), getSettings().inventory.costingMethod);
  }
  function listMaterials({ includeArchived = false } = {}) {
    const rows = db.all(`SELECT m.*, s.name AS supplier_name, c.hex AS colour_hex, c.family AS colour_family, c.finish AS colour_finish, c.verified AS colour_verified
      FROM materials m LEFT JOIN suppliers s ON s.id = m.supplier_id LEFT JOIN filament_colours c ON c.id = m.colour_id ${includeArchived ? '' : 'WHERE m.archived = 0'} ORDER BY m.kind, m.name COLLATE NOCASE`);
    const stock = materialStockMap();
    return rows.map((m) => {
      const s = stock.get(m.id) || { onHand: 0, value: 0, avgCost: 0, negativeStock: false };
      const flows = db.get(`SELECT COALESCE(SUM(CASE WHEN qty > 0 AND type IN ('purchase','opening') THEN qty END),0) AS purchased,
        COALESCE(-SUM(CASE WHEN type = 'consumption' THEN qty END),0) AS consumed,
        COALESCE(-SUM(CASE WHEN type = 'wastage' THEN qty END),0) AS wasted FROM inventory_txns WHERE voided = 0 AND material_id = ?`, m.id);
      return { ...m, on_hand: s.onHand, stock_value: s.value, avg_cost: s.avgCost, negative_stock: s.negativeStock, low_stock: m.min_stock > 0 && s.onHand < m.min_stock, ...flows };
    });
  }
  function getMaterial(id) {
    const m = db.get('SELECT m.*, s.name AS supplier_name FROM materials m LEFT JOIN suppliers s ON s.id = m.supplier_id WHERE m.id = ?', id);
    if (!m) throw notFound('Material');
    const stock = stockOf(id);
    const prices = db.all('SELECT * FROM material_prices WHERE material_id = ? ORDER BY date DESC, id DESC', id);
    const ledger = db.all('SELECT t.*, s.name AS supplier_name, b.batch_code FROM inventory_txns t LEFT JOIN suppliers s ON s.id = t.supplier_id LEFT JOIN production_batches b ON b.id = t.batch_id WHERE t.material_id = ? ORDER BY t.date, t.id', id);
    const vmap = new Map(stock.ledger.map((l) => [l.id, l]));
    return { ...m, on_hand: stock.onHand, stock_value: stock.value, avg_cost: stock.avgCost, costing_method: stock.method, prices, ledger: ledger.map((t) => ({ ...t, valued_cost: vmap.get(t.id)?.cost ?? null, balance_qty: vmap.get(t.id)?.balanceQty ?? null })) };
  }
  function normaliseMaterial(row, prev = {}) {
    const r = { ...prev, ...row };
    if (r.kind === 'filament') {
      if (r.unit !== 'g') throw bad('Filament must use grams as its base unit.', [{ field: 'unit', message: 'Use grams (g) for filament.' }]);
      if (num(r.spool_weight_g) > 0 && num(r.spool_price) > 0 && ('spool_price' in row || 'spool_weight_g' in row)) row.current_cost = round(num(r.spool_price) / num(r.spool_weight_g), 6);
    }
    return row;
  }
  function createMaterial(input, { demo = false } = {}) {
    const row = normaliseMaterial(coerceRow(MATERIAL_FIELDS, input));
    if (db.get('SELECT id FROM materials WHERE sku = ?', row.sku)) throw new HttpError(409, `SKU "${row.sku}" is already used by another material.`, { errors: [{ field: 'sku', message: 'SKU must be unique.' }] });
    return db.tx(() => {
      const id = db.insert('materials', { ...row, is_demo: demo ? 1 : 0, created_at: now(), updated_at: now() });
      db.insert('material_prices', { material_id: id, date: today(), cost_per_unit: row.current_cost || 0, spool_price: row.spool_price, source: 'initial', note: 'Initial catalogue price', created_at: now() });
      audit('materials', id, 'create');
      return getMaterial(id);
    });
  }
  function updateMaterial(id, input) {
    const prev = db.get('SELECT * FROM materials WHERE id = ?', id);
    if (!prev) throw notFound('Material');
    const row = normaliseMaterial(coerceRow(MATERIAL_FIELDS, input, { partial: true }), prev);
    if (row.sku && row.sku !== prev.sku && db.get('SELECT id FROM materials WHERE sku = ? AND id <> ?', row.sku, id)) throw new HttpError(409, `SKU "${row.sku}" is already used.`);
    if (row.unit && row.unit !== prev.unit && db.get('SELECT COUNT(*) AS n FROM inventory_txns WHERE material_id = ?', id).n) throw bad('The base unit cannot change once stock has been recorded.');
    return db.tx(() => {
      db.update('materials', id, { ...row, updated_at: now() });
      const next = db.get('SELECT * FROM materials WHERE id = ?', id);
      if (Math.abs(num(next.current_cost) - num(prev.current_cost)) > 1e-9) {
        db.insert('material_prices', { material_id: id, date: input.price_date || today(), cost_per_unit: next.current_cost, spool_price: next.spool_price, source: 'manual', note: input._note || 'Catalogue price updated', created_at: now() });
      }
      const changes = diffValues(prev, next, { ignore: ['updated_at'] });
      if (changes.length) audit('materials', id, 'update', changes, input._note || null);
      return getMaterial(id);
    });
  }
  function archiveMaterial(id, archived = true) {
    const prev = db.get('SELECT * FROM materials WHERE id = ?', id);
    if (!prev) throw notFound('Material');
    db.update('materials', id, { archived: archived ? 1 : 0, updated_at: now() });
    audit('materials', id, archived ? 'archive' : 'unarchive');
    return getMaterial(id);
  }

  const TXN_TYPES = ['opening', 'purchase', 'consumption', 'wastage', 'adjustment'];
  function postInventoryTxn(input, { demo = false, batchId = null, allowNegative = null } = {}) {
    const errors = [];
    const m = db.get('SELECT * FROM materials WHERE id = ?', input.material_id);
    if (!m) throw bad('Choose a material.', [{ field: 'material_id', message: 'Choose a material.' }]);
    if (!TXN_TYPES.includes(input.type)) errors.push({ field: 'type', message: 'Unknown transaction type.' });
    const date = input.date || today();
    if (!ISO_DATE.test(date)) errors.push({ field: 'date', message: 'Date must be YYYY-MM-DD.' });
    const enteredUnit = input.unit || m.unit;
    if (!UNITS[enteredUnit]) errors.push({ field: 'unit', message: 'Unknown unit.' });
    else if (UNITS[enteredUnit].dim !== UNITS[m.unit].dim) errors.push({ field: 'unit', message: `${m.name} is measured in ${UNITS[m.unit].label}; ${UNITS[enteredUnit].label} cannot be converted.` });
    const entered = Number(input.qty);
    if (!Number.isFinite(entered) || entered === 0) errors.push({ field: 'qty', message: 'Quantity must be a non-zero number.' });
    if (input.type !== 'adjustment' && entered < 0) errors.push({ field: 'qty', message: 'Enter a positive quantity; the type decides the direction.' });
    if (errors.length) throw bad('Please correct the highlighted fields.', errors);
    const baseQty = convertQty(Math.abs(entered), enteredUnit, m.unit);
    const sign = ['opening', 'purchase'].includes(input.type) ? 1 : input.type === 'adjustment' ? Math.sign(entered) : -1;
    const qty = round(sign * baseQty, 6);
    let unitCost = null, totalCost = null;
    if (qty > 0) {
      if (input.total_cost !== undefined && input.total_cost !== null && input.total_cost !== '') {
        totalCost = money(num(input.total_cost));
        unitCost = baseQty > 0 ? totalCost / baseQty : 0;
      } else if (input.unit_cost !== undefined && input.unit_cost !== null && input.unit_cost !== '') {
        unitCost = convertUnitCost(num(input.unit_cost), enteredUnit, m.unit);
        totalCost = money(unitCost * baseQty);
      } else if (input.type === 'adjustment') {
        unitCost = null; // valued at current average
      } else throw bad('Enter the purchase cost (per unit or total).', [{ field: 'unit_cost', message: 'Purchase cost is required.' }]);
      if (unitCost !== null && unitCost < 0) throw bad('Cost cannot be negative.', [{ field: 'unit_cost', message: 'Cost cannot be negative.' }]);
    }
    const settings = getSettings();
    return db.tx(() => {
      if (qty < 0 && !(allowNegative ?? settings.inventory.allowNegativeStock)) {
        const s = stockOf(m.id);
        if (s.onHand + qty < -1e-6) throw new HttpError(409, `Not enough ${m.name} in stock: ${round(s.onHand, 2)} ${m.unit} on hand, ${round(-qty, 2)} ${m.unit} needed. Record a purchase or opening stock first.`);
      }
      const id = db.insert('inventory_txns', {
        material_id: m.id, date, type: input.type, qty, entered_qty: entered, entered_unit: enteredUnit,
        unit_cost: unitCost, total_cost: totalCost, supplier_id: input.supplier_id || null, batch_id: batchId,
        reference: input.reference || null, notes: input.notes || null, is_demo: demo ? 1 : 0, created_at: now(),
      });
      if (qty < 0 || unitCost === null) {
        const s = stockOf(m.id);
        const line = s.ledger.find((l) => l.id === id);
        db.update('inventory_txns', id, { total_cost: line ? line.cost : null });
      }
      if (input.type === 'purchase' && unitCost !== null && Math.abs(unitCost - num(m.current_cost)) > 1e-9) {
        const patch = { current_cost: round(unitCost, 6), updated_at: now() };
        if (m.kind === 'filament' && num(m.spool_weight_g) > 0) patch.spool_price = money(unitCost * m.spool_weight_g);
        db.update('materials', m.id, patch);
        db.insert('material_prices', { material_id: m.id, date, cost_per_unit: patch.current_cost, spool_price: patch.spool_price ?? m.spool_price, source: 'purchase', note: input.reference ? `Purchase ${input.reference}` : 'Purchase', created_at: now() });
        audit('materials', m.id, 'price-change', [{ field: 'current_cost', before: m.current_cost, after: patch.current_cost }], 'Updated from purchase');
      }
      audit('inventory_txns', id, 'create', [{ field: 'qty', before: null, after: qty }], `${input.type} of ${m.name}`);
      return db.get('SELECT * FROM inventory_txns WHERE id = ?', id);
    });
  }
  function voidInventoryTxn(id, reason) {
    const t = db.get('SELECT * FROM inventory_txns WHERE id = ?', id);
    if (!t) throw notFound('Inventory transaction');
    if (t.voided) throw bad('Already voided.');
    if (t.batch_id) throw bad('This consumption belongs to a production batch. Void the batch instead.');
    if (!reason) throw bad('Give a reason for voiding.', [{ field: 'reason', message: 'A reason is required.' }]);
    return db.tx(() => {
      db.update('inventory_txns', id, { voided: 1, void_reason: reason });
      const s = stockOf(t.material_id);
      if (s.negativeStock && !getSettings().inventory.allowNegativeStock) throw new HttpError(409, 'Voiding this receipt would make stock negative — later consumption depends on it.');
      audit('inventory_txns', id, 'void', [{ field: 'voided', before: 0, after: 1 }], reason);
      return db.get('SELECT * FROM inventory_txns WHERE id = ?', id);
    });
  }
  function listInventoryTxns({ from, to, type, materialId } = {}) {
    const w = ['1=1'], p = [];
    if (from) { w.push('t.date >= ?'); p.push(from); }
    if (to) { w.push('t.date <= ?'); p.push(to); }
    if (type) { w.push('t.type = ?'); p.push(type); }
    if (materialId) { w.push('t.material_id = ?'); p.push(materialId); }
    return db.all(`SELECT t.*, m.name AS material_name, m.sku AS material_sku, m.unit AS material_unit, s.name AS supplier_name, b.batch_code
      FROM inventory_txns t JOIN materials m ON m.id = t.material_id LEFT JOIN suppliers s ON s.id = t.supplier_id LEFT JOIN production_batches b ON b.id = t.batch_id
      WHERE ${w.join(' AND ')} ORDER BY t.date DESC, t.id DESC`, ...p);
  }

  // ---------------- cost sheets
  function categoryToLine(c) {
    return {
      categoryId: c.id, name: c.name, method: c.method, classification: c.classification, basis: c.basis,
      pctBase: c.pct_base || 'direct_subtotal', isLossAllowance: !!c.is_loss_allowance, enabled: true,
      amount: c.default_amount ?? 0, qty: c.default_qty ?? 0, unitCost: c.default_unit_cost ?? 0,
      hours: c.default_hours ?? 0, rate: c.default_rate ?? (c.method === 'hourly' ? getSettings().defaults.labourRatePerHour : 0), pct: c.default_pct ?? 0,
    };
  }
  function defaultSheet() {
    const s = getSettings();
    const printer = s.defaults.printerId ? db.get('SELECT * FROM printers WHERE id = ?', s.defaults.printerId) : db.get('SELECT * FROM printers WHERE archived = 0 ORDER BY id LIMIT 1');
    const tariff = s.defaults.tariffId ? db.get('SELECT * FROM tariffs WHERE id = ?', s.defaults.tariffId) : null;
    const cats = db.all('SELECT * FROM cost_categories WHERE enabled = 1 AND apply_by_default = 1 ORDER BY sort_order, id');
    const channels = db.all('SELECT * FROM sales_channels WHERE archived = 0 ORDER BY sort_order, id');
    return {
      batch: { unitsPerJob: 1, expectedFailedUnits: 0, printHours: 0 },
      filaments: [], filamentWasteIncluded: false,
      electricity: { printerWatts: printer?.power_watts ?? 0, ratePerKwh: tariff?.rate_per_kwh ?? s.defaults.electricityRatePerKwh, tariffId: tariff?.id ?? null, extra: [] },
      machine: printer ? printerToMachine(printer) : { printerId: null, purchasePrice: 0, residualValue: 0, usefulHours: 0, maintenancePerHour: 0, includeDepreciation: true, includeMaintenance: true },
      components: [],
      custom: cats.map(categoryToLine),
      pricing: {
        config: { method: s.defaults.pricingMethod, markupPct: s.defaults.markupPct, marginPct: s.defaults.targetMarginPct, targetType: 'margin', targetProfitPerUnit: 0, includeOverhead: s.defaults.includeOverheadInTarget, roundTo: s.defaults.roundTo },
        channels: Object.fromEntries(channels.map((c) => [c.id, { enabled: true, actualPrice: null }])),
        orderQty: 1,
      },
      printSettings: '',
    };
  }
  function printerToMachine(p) {
    return { printerId: p.id, printerName: p.name, purchasePrice: p.purchase_price, residualValue: p.residual_value, usefulHours: p.useful_hours, maintenancePerHour: p.maintenance_per_hour, includeDepreciation: true, includeMaintenance: true };
  }
  function channelToCalc(c, { marginOverride } = {}) {
    return {
      channelId: c.id, channelName: c.name, kind: c.kind, commissionPct: c.commission_pct, paymentFeePct: c.payment_fee_pct, feeTaxPct: c.fee_tax_pct,
      fixedFeePerOrder: c.fixed_fee_per_order, shippingPerOrder: c.shipping_per_order, packagingPerUnit: c.packaging_per_unit,
      promoPerUnit: c.promo_per_unit, discountPct: c.discount_pct, taxMode: c.tax_mode, gstPct: c.gst_pct, feeBase: c.fee_base,
      unitsPerOrder: c.units_per_order, targetMarginPct: marginOverride ?? c.target_margin_pct, estimated: !c.verified,
    };
  }
  // Price every enabled channel. channelSource: 'live' (current channel settings) or a saved snapshot list.
  function priceSheet(sheet, result, channelSnapshots = null) {
    const cfg = sheet.pricing?.config || {};
    const chCfg = sheet.pricing?.channels || {};
    let channels;
    if (channelSnapshots) channels = channelSnapshots.map((s) => s.channel);
    else channels = db.all('SELECT * FROM sales_channels WHERE archived = 0 ORDER BY sort_order, id').map((c) => channelToCalc(c));
    return channels.filter((c) => chCfg[c.channelId]?.enabled !== false).map((ch) => {
      const own = chCfg[ch.channelId] || {};
      const config = { ...cfg };
      if (ch.targetMarginPct !== null && ch.targetMarginPct !== undefined && own.useChannelMargin !== false && cfg.targetType !== 'profit') config.marginPct = ch.targetMarginPct;
      if (own.marginPct !== undefined && own.marginPct !== null && own.marginPct !== '') config.marginPct = num(own.marginPct);
      const pricing = computePricing({
        costs: { mfgCostPerUnit: result.totals.directPerUnit || 0, overheadPerUnit: result.totals.overheadPerUnit || 0, sellingPerUnit: result.totals.sellingPerUnit || 0 },
        channel: ch, config, actualPrice: own.actualPrice ?? null, orderQty: sheet.pricing?.orderQty || 1,
      });
      return { channelId: ch.channelId, channelName: ch.channelName, channel: ch, marginPct: config.marginPct, actualPrice: own.actualPrice ?? null, result: pricing };
    });
  }
  // Copy current catalogue prices into a sheet (for "live" recalculation).
  function refreshSheet(sheet) {
    const s = JSON.parse(JSON.stringify(sheet));
    const settings = getSettings();
    const stock = settings.inventory.costingPriceSource === 'wac' ? materialStockMap() : null;
    const costOf = (m) => (stock && stock.get(m.id)?.avgCost > 0 ? stock.get(m.id).avgCost : m.current_cost);
    for (const f of s.filaments || []) {
      if (!f.materialId) continue;
      const m = db.get('SELECT * FROM materials WHERE id = ?', f.materialId);
      if (!m) continue;
      const w = num(m.spool_weight_g) > 0 ? m.spool_weight_g : f.spoolWeightG;
      f.spoolWeightG = w;
      f.spoolPrice = money(costOf(m) * w);
      Object.assign(f, { materialType: m.material_type, brand: m.brand, colour: m.colour });
    }
    for (const c of s.components || []) {
      if (!c.materialId) continue;
      const m = db.get('SELECT * FROM materials WHERE id = ?', c.materialId);
      if (!m) continue;
      try { c.unitCost = round(convertUnitCost(costOf(m), m.unit, c.unit || m.unit), 4); } catch { /* incompatible unit: keep saved cost */ }
    }
    if (s.electricity?.tariffId) {
      const t = db.get('SELECT * FROM tariffs WHERE id = ?', s.electricity.tariffId);
      if (t) s.electricity.ratePerKwh = t.rate_per_kwh;
    }
    if (s.machine?.printerId) {
      const p = db.get('SELECT * FROM printers WHERE id = ?', s.machine.printerId);
      if (p) {
        Object.assign(s.machine, { printerName: p.name, purchasePrice: p.purchase_price, residualValue: p.residual_value, usefulHours: p.useful_hours, maintenancePerHour: p.maintenance_per_hour });
        if (s.electricity) s.electricity.printerWatts = p.power_watts;
      }
    }
    return s;
  }
  function sheetRow(r) {
    if (!r) return null;
    return { ...r, sheet: parse(r.sheet, {}), result: parse(r.result, {}), pricing: parse(r.pricing, []), changes: parse(r.changes, []) };
  }
  function currentSheet(productId) {
    return sheetRow(db.get('SELECT * FROM cost_sheets WHERE product_id = ? ORDER BY version_no DESC LIMIT 1', productId));
  }
  function validateSheetShape(sheet) {
    if (!isObj(sheet)) throw bad('Cost sheet must be an object.');
    for (const k of ['filaments', 'components', 'custom']) if (sheet[k] !== undefined && !Array.isArray(sheet[k])) throw bad(`${k} must be a list.`);
    if (JSON.stringify(sheet).length > 500_000) throw bad('Cost sheet is too large.');
  }
  function saveSheet(productId, { sheet, note, revisionId, restoredFrom = null } = {}) {
    const product = db.get('SELECT * FROM products WHERE id = ?', productId);
    if (!product) throw notFound('Product');
    validateSheetShape(sheet);
    const result = computeCostSheet(sheet);
    if (!result.valid) throw bad('The cost sheet has errors. Fix them before saving.', result.issues.filter((i) => i.level === 'error'));
    const pricing = priceSheet(sheet, result);
    return db.tx(() => {
      const prev = currentSheet(productId);
      const rev = revisionId || prev?.revision_id || product.current_revision_id;
      if (rev && !db.get('SELECT id FROM product_revisions WHERE id = ? AND product_id = ?', rev, productId)) throw bad('Unknown design revision for this product.');
      const versionNo = (prev?.version_no || 0) + 1;
      const pricingSnap = pricing.map((p) => ({ channelId: p.channelId, channelName: p.channelName, channel: p.channel, actualPrice: p.actualPrice, marginPct: p.marginPct, result: p.result }));
      const changes = prev ? diffValues(
        { inputs: prev.sheet, totals: prev.result.totals, prices: prev.pricing.map((x) => ({ channelName: x.channelName, actualPrice: x.actualPrice, recommended: x.result.recommendedPrice, fees: { commissionPct: x.channel.commissionPct, paymentFeePct: x.channel.paymentFeePct, fixedFeePerOrder: x.channel.fixedFeePerOrder, shippingPerOrder: x.channel.shippingPerOrder, gstPct: x.channel.gstPct, discountPct: x.channel.discountPct }, marginPct: x.marginPct })) },
        { inputs: sheet, totals: result.totals, prices: pricingSnap.map((x) => ({ channelName: x.channelName, actualPrice: x.actualPrice, recommended: x.result.recommendedPrice, fees: { commissionPct: x.channel.commissionPct, paymentFeePct: x.channel.paymentFeePct, fixedFeePerOrder: x.channel.fixedFeePerOrder, shippingPerOrder: x.channel.shippingPerOrder, gstPct: x.channel.gstPct, discountPct: x.channel.discountPct }, marginPct: x.marginPct })) },
        { ignore: ['inputs.pricing.channels'] },
      ) : [];
      const id = db.insert('cost_sheets', {
        product_id: productId, revision_id: rev || null, version_no: versionNo, saved_at: now(),
        note: note || (prev ? null : 'Original cost sheet'), sheet: JSON.stringify(sheet), result: JSON.stringify(result),
        pricing: JSON.stringify(pricingSnap), changes: JSON.stringify(changes), restored_from: restoredFrom,
      });
      db.update('products', productId, { updated_at: now() });
      audit('cost_sheets', id, prev ? 'save-version' : 'create', changes.slice(0, 400), note || null);
      return sheetRow(db.get('SELECT * FROM cost_sheets WHERE id = ?', id));
    });
  }
  function restoreSheet(sheetId, note) {
    const old = sheetRow(db.get('SELECT * FROM cost_sheets WHERE id = ?', sheetId));
    if (!old) throw notFound('Cost sheet version');
    return saveSheet(old.product_id, { sheet: old.sheet, revisionId: old.revision_id, restoredFrom: old.id, note: `Restored from version ${old.version_no}${note ? `: ${note}` : ''}` });
  }
  function liveCosting(productId) {
    const cur = currentSheet(productId);
    if (!cur) return null;
    const live = refreshSheet(cur.sheet);
    const result = computeCostSheet(live);
    const pricing = priceSheet(live, result);
    const priceChanges = diffValues(cur.sheet, live, { ignore: ['pricing'] });
    return {
      sheet: live, result, pricing, priceChanges,
      savedDirect: cur.result.totals.directPerUnit, liveDirect: result.totals.directPerUnit,
      delta: money(num(result.totals.directPerUnit) - num(cur.result.totals.directPerUnit)),
      channelChanges: diffValues(cur.pricing.map((p) => ({ channelName: p.channelName, ...p.channel })), pricing.map((p) => ({ channelName: p.channelName, ...p.channel }))),
    };
  }

  // ---------------- products
  function finishedStockMap() {
    const method = getSettings().inventory.costingMethod;
    const rows = db.all('SELECT * FROM finished_txns WHERE voided = 0 ORDER BY date, id');
    const by = new Map();
    for (const r of rows) { if (!by.has(r.product_id)) by.set(r.product_id, []); by.get(r.product_id).push({ id: r.id, qty: r.qty, unitCost: r.unit_cost }); }
    const out = new Map();
    for (const [id, l] of by) out.set(id, valueStock(l, method));
    return out;
  }
  // Units held for confirmed / processing orders that have not shipped yet.
  // Allocate each physical unit once, oldest confirmed order first.
  function allocations(stock=finishedStockMap()) {
    const held=new Map(), queue=[], claims=[];
    const lines=db.all(`SELECT o.id AS oid,o.order_no,i.product_id,i.qty,i.colour,i.variant,p.name,p.lead_days
      FROM orders o JOIN order_items i ON o.id=i.order_id JOIN products p ON p.id=i.product_id
      WHERE o.voided=0 AND o.cancelled=0 AND o.stock_deducted=0 AND o.is_test=0
      AND (o.status IN ('confirmed','processing') OR (o.status='pending' AND EXISTS
        (SELECT 1 FROM zoho_checkouts z WHERE z.order_id=o.id AND z.expires>? AND z.stage IN ('pending','verify'))))
      ORDER BY COALESCE(o.hold_seq,o.id),o.id,i.id`, Date.now());
    for (const line of lines) {
      const id=line.product_id, used=held.get(id)||0;
      const taken=Math.min(line.qty,Math.max(0,(stock.get(id)?.onHand||0)-used));
      held.set(id,used+taken);
      claims.push({...line,taken});
      if (taken<line.qty) queue.push({...line,needed:line.qty-taken});
    }
    return {held,queue,claims};
  }
  function reservedMap(exceptOrderId=0) {
    const {held,claims}=allocations();
    for (const c of claims) if (c.oid===exceptOrderId) held.set(c.product_id,held.get(c.product_id)-c.taken);
    return held;
  }
  function demand(items) {
    const totals = new Map();
    for (const it of items) totals.set(it.product_id, (totals.get(it.product_id) || 0) + it.qty);
    return totals;
  }
  function shortage(items, orderId, held=reservedMap(orderId)) {
    const stock = finishedStockMap();
    for (const [id, qty] of demand(items)) {
      const free = (stock.get(id)?.onHand || 0) - (held.get(id) || 0);
      if (free < qty) return new HttpError(409, `${db.get('SELECT name FROM products WHERE id = ?', id).name}: ${qty} needed, ${Math.max(0, free)} available. Record production first.`);
    }
  }
  // Old versions allowed dispatch without recording a stock issue.
  function reconcileDispatches() {
    for (const o of db.all("SELECT id FROM orders WHERE voided=0 AND cancelled=0 AND stock_deducted=0 AND status IN ('shipped','delivered','returned') ORDER BY shipped_date,id")) {
      const lines = db.all('SELECT * FROM order_items WHERE order_id=?', o.id);
      if (lines.length && !shortage(lines, o.id)) saveOrder({}, o.id);
    }
  }
  function stockStatus(available, minStock) {
    if (available <= 0) return 'out';
    if (minStock > 0 && available <= minStock) return 'low';
    return 'ok';
  }
  const IMAGE_RE = /^data:image\/(png|jpeg|webp|gif);base64,/;
  function productImages(productId) {
    return db.all('SELECT id, sort_order, created_at FROM product_images WHERE product_id = ? ORDER BY sort_order, id', productId);
  }
  function addProductImage(productId, image) {
    const p = db.get('SELECT id, image FROM products WHERE id = ?', productId);
    if (!p) throw notFound('Product');
    if (!IMAGE_RE.test(String(image || '')) || image.length > 3_000_000) throw bad('Choose a PNG, JPEG, WebP or GIF image under 2 MB.', [{ field: 'image', message: 'Image only.' }]);
    return db.tx(() => {
      // The first photo becomes the main one.
      if (!p.image) db.update('products', productId, { image, updated_at: now() });
      else {
        const next = (db.get('SELECT MAX(sort_order) AS m FROM product_images WHERE product_id = ?', productId).m ?? 0) + 1;
        db.insert('product_images', { product_id: productId, image, sort_order: next, created_at: now() });
      }
      audit('products', productId, 'update', [{ field: 'image', before: null, after: '(photo added)' }]);
      return productImages(productId);
    });
  }
  function deleteProductImage(imageId) {
    const r = db.get('SELECT id, product_id FROM product_images WHERE id = ?', imageId);
    if (!r) throw notFound('Photo');
    return db.tx(() => {
      db.run('DELETE FROM product_images WHERE id = ?', imageId);
      audit('products', r.product_id, 'update', [{ field: 'image', before: '(photo)', after: '(photo removed)' }]);
      return productImages(r.product_id);
    });
  }
  // Swap an extra photo with the main one.
  function setMainImage(imageId) {
    const r = db.get('SELECT * FROM product_images WHERE id = ?', imageId);
    if (!r) throw notFound('Photo');
    const p = db.get('SELECT image FROM products WHERE id = ?', r.product_id);
    return db.tx(() => {
      db.update('products', r.product_id, { image: r.image, updated_at: now() });
      if (p.image) db.update('product_images', r.id, { image: p.image }); else db.run('DELETE FROM product_images WHERE id = ?', r.id);
      audit('products', r.product_id, 'update', [{ field: 'image', before: '(main photo)', after: '(another photo set as main)' }]);
      return productImages(r.product_id);
    });
  }
  // Raw photo bytes for <img src>: kind 'main' (product id) or 'extra' (product_images id).
  function imageData(kind, imgId) {
    const row = kind === 'main' ? db.get('SELECT image FROM products WHERE id = ?', imgId) : db.get('SELECT image FROM product_images WHERE id = ?', imgId);
    const m = /^data:([^;]+);base64,(.*)$/s.exec(row?.image || '');
    if (!m) throw notFound('Photo');
    return { type: m[1], data: Buffer.from(m[2], 'base64') };
  }
  function expenseReceipt(expenseId) {
    const row = db.get('SELECT receipt, receipt_name FROM expenses WHERE id = ?', expenseId);
    const m = /^data:([^;]+);base64,(.*)$/s.exec(row?.receipt || '');
    if (!m) throw notFound('Receipt');
    return { type: m[1], data: Buffer.from(m[2], 'base64'), name: row.receipt_name || 'receipt' };
  }
  function primaryPricing(pricing) {
    if (!pricing?.length) return null;
    return pricing.find((p) => p.actualPrice) || pricing[0];
  }
  function listProducts({ q, status, category, includeArchived = true } = {}) {
    const w = ['1=1'], p = [];
    if (!includeArchived) w.push('p.archived = 0');
    if (status) { w.push('p.status = ?'); p.push(status); }
    if (category) { w.push('p.category = ?'); p.push(category); }
    if (q) { w.push('(p.sku LIKE ? OR p.name LIKE ? OR p.category LIKE ? OR p.description LIKE ?)'); p.push(...Array(4).fill(`%${q}%`)); }
    const rows = db.all(`SELECT p.id, p.sku, p.name, p.category, p.status, p.created_date, p.archived, p.is_demo, p.target_margin_pct, p.updated_at, p.selling_price, p.min_stock, p.availability, p.lead_days, p.colours, p.variants, p.website_id, p.mrp,
      (SELECT COUNT(*) FROM product_images pi WHERE pi.product_id = p.id) AS extra_images,
      r.version AS revision, (SELECT COUNT(*) FROM cost_sheets c WHERE c.product_id = p.id) AS sheet_count,
      CASE WHEN p.image IS NOT NULL AND p.image <> '' THEN 1 ELSE 0 END AS has_image
      FROM products p LEFT JOIN product_revisions r ON r.id = p.current_revision_id WHERE ${w.join(' AND ')} ORDER BY p.name COLLATE NOCASE`, ...p);
    const fg = finishedStockMap(), reserved = reservedMap();
    return rows.map((r) => {
      const cur = currentSheet(r.id);
      const live = cur ? liveCosting(r.id) : null;
      const prim = live ? primaryPricing(live.pricing) : null;
      const first = cur ? sheetRow(db.get('SELECT * FROM cost_sheets WHERE product_id = ? ORDER BY version_no LIMIT 1', r.id)) : null;
      return {
        ...r,
        cost_version: cur?.version_no ?? null,
        saved_cost: cur?.result.totals.directPerUnit ?? null,
        full_cost: cur?.result.totals.fullCostPerUnit ?? null,
        live_cost: live?.liveDirect ?? null,
        live_delta: live?.delta ?? null,
        original_cost: first?.result.totals.directPerUnit ?? null,
        primary_channel: prim?.channelName ?? null,
        actual_price: prim?.actualPrice ?? null,
        recommended_price: prim?.result.recommendedPrice ?? null,
        target_price: prim?.result.targetPrice ?? null,
        est_margin_pct: prim?.result.atActual?.netMarginPct ?? null,
        below_target: live ? live.pricing.some((x) => x.result.belowTarget) : false,
        stock_on_hand: fg.get(r.id)?.onHand ?? 0,
        reserved: reserved.get(r.id) ?? 0,
        available: (fg.get(r.id)?.onHand ?? 0) - (reserved.get(r.id) ?? 0),
        stock_status: stockStatus((fg.get(r.id)?.onHand ?? 0) - (reserved.get(r.id) ?? 0), r.min_stock),
        // What the catalogue shows and orders pre-fill: own price, else the cost sheet's actual price.
        price: r.selling_price ?? prim?.actualPrice ?? null,
      };
    });
  }
  function getProduct(id) {
    const p = db.get('SELECT * FROM products WHERE id = ?', id);
    if (!p) throw notFound('Product');
    const revisions = db.all('SELECT * FROM product_revisions WHERE product_id = ? ORDER BY date, id', id);
    const sheets = db.all('SELECT id, version_no, saved_at, note, revision_id, restored_from, result, pricing, changes FROM cost_sheets WHERE product_id = ? ORDER BY version_no DESC', id).map((r) => {
      const res = parse(r.result, {}), pr = parse(r.pricing, []);
      return { id: r.id, version_no: r.version_no, saved_at: r.saved_at, note: r.note, revision_id: r.revision_id, restored_from: r.restored_from, totals: res.totals, change_count: parse(r.changes, []).length, prices: pr.map((x) => ({ channelId: x.channelId, channelName: x.channelName, actualPrice: x.actualPrice, recommended: x.result.recommendedPrice, target: x.result.targetPrice, margin: x.result.atActual?.netMarginPct ?? null, estimated: x.channel.estimated })) };
    });
    const fg = finishedStockMap().get(id) || { onHand: 0, value: 0, avgCost: 0 };
    const reserved = reservedMap().get(id) ?? 0;
    const live = liveCosting(id);
    return {
      ...p, revisions, sheets, current: currentSheet(id), live,
      stock: { ...fg, reserved, available: fg.onHand - reserved, status: stockStatus(fg.onHand - reserved, p.min_stock) },
      images: productImages(id),
      price: p.selling_price ?? primaryPricing(live?.pricing)?.actualPrice ?? null,
      audit: db.all("SELECT * FROM audit_log WHERE (entity = 'products' AND entity_id = ?) OR (entity = 'cost_sheets' AND entity_id IN (SELECT id FROM cost_sheets WHERE product_id = ?)) OR (entity = 'product_revisions' AND entity_id IN (SELECT id FROM product_revisions WHERE product_id = ?)) ORDER BY id DESC LIMIT 300", id, id, id).map((a) => ({ ...a, changes: parse(a.changes) })),
      batches: db.all('SELECT b.id, b.batch_code, b.date, b.status, i.units_started, i.units_failed, i.units_accepted, i.cost_per_unit, i.estimated_unit_cost FROM batch_items i JOIN production_batches b ON b.id = i.batch_id WHERE i.product_id = ? ORDER BY b.date DESC', id),
    };
  }
  function createProduct(input, { demo = false, sheet = null, revision = {} } = {}) {
    const row = coerceRow(PRODUCT_FIELDS, input);
    if (db.get('SELECT id FROM products WHERE sku = ?', row.sku)) throw new HttpError(409, `SKU "${row.sku}" is already used by another product.`, { errors: [{ field: 'sku', message: 'SKU must be unique.' }] });
    checkWebsiteId(row);
    if (row.status === 'archived') row.archived = 1;
    return db.tx(() => {
      const id = db.insert('products', { ...row, is_demo: demo ? 1 : 0, created_at: now(), updated_at: now() });
      const revId = db.insert('product_revisions', { product_id: id, version: input.design_version || revision.version || 'v1', date: row.created_date, print_settings: revision.print_settings || null, notes: revision.notes || 'Initial design', created_at: now() });
      db.update('products', id, { current_revision_id: revId });
      audit('products', id, 'create', null, `Created ${row.sku}`);
      saveSheet(id, { sheet: sheet || defaultSheet(), revisionId: revId, note: 'Original cost sheet' });
      return getProduct(id);
    });
  }
  function checkWebsiteId(row,id=0) {
    if (row.website_id && (!/^[a-z0-9_-]+$/i.test(row.website_id) || db.get('SELECT id FROM products WHERE id<>? AND website_id=? COLLATE NOCASE',id,row.website_id))) throw bad('Use a unique website product ID.');
  }
  function updateProduct(id, input) {
    const prev = db.get('SELECT * FROM products WHERE id = ?', id);
    if (!prev) throw notFound('Product');
    const row = coerceRow(PRODUCT_FIELDS, input, { partial: true });
    checkWebsiteId(row,id);
    if (row.sku && row.sku !== prev.sku && db.get('SELECT id FROM products WHERE sku = ? AND id <> ?', row.sku, id)) throw new HttpError(409, `SKU "${row.sku}" is already used.`, { errors: [{ field: 'sku', message: 'SKU must be unique.' }] });
    if (row.status) row.archived = row.status === 'archived' ? 1 : 0;
    return db.tx(() => {
      db.update('products', id, { ...row, updated_at: now() });
      const next = db.get('SELECT * FROM products WHERE id = ?', id);
      const changes = diffValues(prev, next, { ignore: ['updated_at', 'image'] });
      if (prev.image !== next.image) changes.push({ field: 'image', before: prev.image ? '(image)' : null, after: next.image ? '(new image)' : null });
      if (changes.length) audit('products', id, 'update', changes, input._note || null);
      return getProduct(id);
    });
  }
  function archiveProduct(id, archived = true, note) {
    const prev = db.get('SELECT * FROM products WHERE id = ?', id);
    if (!prev) throw notFound('Product');
    db.tx(() => {
      db.update('products', id, { archived: archived ? 1 : 0, status: archived ? 'archived' : (prev.status === 'archived' ? 'ready' : prev.status), updated_at: now() });
      audit('products', id, archived ? 'archive' : 'unarchive', [{ field: 'status', before: prev.status, after: archived ? 'archived' : 'ready' }], note || null);
    });
    return getProduct(id);
  }
  function duplicateProduct(id, { sku, name } = {}) {
    const p = db.get('SELECT * FROM products WHERE id = ?', id);
    if (!p) throw notFound('Product');
    const cur = currentSheet(id);
    let newSku = sku || `${p.sku}-COPY`;
    for (let i = 2; !sku && db.get('SELECT id FROM products WHERE sku = ?', newSku); i++) newSku = `${p.sku}-COPY${i}`;
    const rev = db.get('SELECT * FROM product_revisions WHERE id = ?', p.current_revision_id);
    return createProduct({ sku: newSku, name: name || `${p.name} (copy)`, mrp:p.mrp, colours:p.colours, variants:p.variants, lead_days:p.lead_days, selling_price:p.selling_price, min_stock:p.min_stock, category: p.category, description: p.description, image: p.image, status: 'designing', created_date: today(), target_margin_pct: p.target_margin_pct, design_version: rev?.version || 'v1' },
      { sheet: cur?.sheet || defaultSheet(), revision: { print_settings: rev?.print_settings, notes: `Duplicated from ${p.sku}` } });
  }
  function deleteProduct(id, confirmSku) {
    const p = db.get('SELECT * FROM products WHERE id = ?', id);
    if (!p) throw notFound('Product');
    if (confirmSku !== p.sku) throw bad(`Type the SKU "${p.sku}" to confirm deletion.`, [{ field: 'confirm', message: 'SKU does not match.' }]);
    const used = db.get('SELECT (SELECT COUNT(*) FROM batch_items WHERE product_id = ?) + (SELECT COUNT(*) FROM order_items WHERE product_id = ?) + (SELECT COUNT(*) FROM finished_txns WHERE product_id = ?) AS n', id, id, id).n;
    if (used) throw new HttpError(409, 'This product has production, stock or order records. Archive it instead so history is preserved.');
    return db.tx(() => {
      const sheets = db.all('SELECT * FROM cost_sheets WHERE product_id = ?', id);
      db.run('UPDATE expenses SET product_id = NULL WHERE product_id = ?', id);
      db.run('DELETE FROM products WHERE id = ?', id);
      audit('products', id, 'delete', { product: { ...p, image: p.image ? '(image)' : null }, cost_sheets: sheets.length }, 'Deleted with SKU confirmation');
      return { deleted: true };
    });
  }
  function createRevision(productId, input) {
    const p = db.get('SELECT * FROM products WHERE id = ?', productId);
    if (!p) throw notFound('Product');
    const row = coerceRow({ version: T('Design version', { required: true, maxLength: 40 }), date: D('Date', { default: today }), print_settings: T('Print settings', { maxLength: 4000 }), notes: T('Notes', { maxLength: 4000 }) }, input);
    if (db.get('SELECT id FROM product_revisions WHERE product_id = ? AND version = ?', productId, row.version)) throw new HttpError(409, `Version "${row.version}" already exists for this product.`, { errors: [{ field: 'version', message: 'Version must be unique for this product.' }] });
    return db.tx(() => {
      const id = db.insert('product_revisions', { product_id: productId, ...row, created_at: now() });
      db.update('products', productId, { current_revision_id: id, updated_at: now() });
      audit('product_revisions', id, 'create', null, `New design version ${row.version}`);
      const base = input.sheet || currentSheet(productId)?.sheet || defaultSheet();
      saveSheet(productId, { sheet: base, revisionId: id, note: `Design version ${row.version}${row.notes ? `: ${row.notes}` : ''}` });
      return getProduct(productId);
    });
  }
  function compareRevisions(productId) {
    const revs = db.all('SELECT * FROM product_revisions WHERE product_id = ? ORDER BY date, id', productId);
    return revs.map((r) => {
      const s = sheetRow(db.get('SELECT * FROM cost_sheets WHERE product_id = ? AND revision_id = ? ORDER BY version_no DESC LIMIT 1', productId, r.id));
      const prim = s ? primaryPricing(s.pricing) : null;
      return {
        revision_id: r.id, version: r.version, date: r.date, notes: r.notes, print_settings: r.print_settings,
        cost_version: s?.version_no ?? null, print_hours: s?.result.batch.printHours ?? null, units_per_job: s?.result.batch.unitsPerJob ?? null,
        saleable_units: s?.result.batch.saleableUnits ?? null, grams_per_unit: s?.result.filament.gramsPerUnit ?? null,
        direct_cost: s?.result.totals.directPerUnit ?? null, full_cost: s?.result.totals.fullCostPerUnit ?? null,
        channel: prim?.channelName ?? null, actual_price: prim?.actualPrice ?? null, recommended_price: prim?.result.recommendedPrice ?? null,
        est_margin_pct: prim?.result.atActual?.netMarginPct ?? prim?.result.atRecommended?.netMarginPct ?? null,
      };
    });
  }
  function getSheet(id) {
    const s = sheetRow(db.get('SELECT * FROM cost_sheets WHERE id = ?', id));
    if (!s) throw notFound('Cost sheet version');
    return s;
  }
  function compareSheets(aId, bId) {
    const a = getSheet(aId), b = getSheet(bId);
    if (a.product_id !== b.product_id) throw bad('Both versions must belong to the same product.');
    return { a, b, changes: diffValues({ inputs: a.sheet, totals: a.result.totals }, { inputs: b.sheet, totals: b.result.totals }) };
  }

  // ---------------- production
  const BATCH_FIELDS = {
    batch_code: T('Batch ID', { required: true, maxLength: 64 }), date: D('Production date', { required: true }), printer_id: { type: 'int', label: 'Printer' },
    planned_hours: N('Planned printing hours'), actual_hours: N('Actual printing hours'), rate_per_kwh: N('Electricity rate'),
    extra_kwh: N('Other equipment kWh'), labour_hours: N('Labour hours'), labour_rate: N('Labour rate'), post_hours: N('Post-processing hours'),
    post_rate: N('Post-processing rate'), other_costs: N('Other batch costs', { money: true }),
    allocation_method: E('Shared cost allocation', ['accepted_units', 'started_units', 'weight', 'equal'], { default: 'accepted_units' }), qc_notes: T('Quality-control notes', { maxLength: 8000 }),
  };
  function batchDetail(id) {
    const b = db.get('SELECT b.*, p.name AS printer_name FROM production_batches b LEFT JOIN printers p ON p.id = b.printer_id WHERE b.id = ?', id);
    if (!b) throw notFound('Production batch');
    const items = db.all('SELECT i.*, p.sku, p.name AS product_name, r.version AS revision FROM batch_items i JOIN products p ON p.id = i.product_id LEFT JOIN product_revisions r ON r.id = i.revision_id WHERE i.batch_id = ? ORDER BY line_no', id);
    const materials = db.all('SELECT bm.*, m.name AS material_name, m.sku AS material_sku, m.unit FROM batch_materials bm JOIN materials m ON m.id = bm.material_id WHERE bm.batch_id = ? ORDER BY bm.id', id);
    return { ...b, printer_snapshot: parse(b.printer_snapshot), result: parse(b.result), items, materials };
  }
  function listBatches({ from, to, productId, status } = {}) {
    const w = ['1=1'], p = [];
    if (from) { w.push('b.date >= ?'); p.push(from); }
    if (to) { w.push('b.date <= ?'); p.push(to); }
    if (status) { w.push('b.status = ?'); p.push(status); }
    if (productId) { w.push('b.id IN (SELECT batch_id FROM batch_items WHERE product_id = ?)'); p.push(productId); }
    return db.all(`SELECT b.id, b.batch_code, b.date, b.status, b.actual_hours, b.planned_hours, b.total_cost, b.is_demo, pr.name AS printer_name,
      (SELECT GROUP_CONCAT(p.name, ', ') FROM batch_items i JOIN products p ON p.id = i.product_id WHERE i.batch_id = b.id) AS products,
      (SELECT SUM(units_started) FROM batch_items WHERE batch_id = b.id) AS units_started,
      (SELECT SUM(units_failed) FROM batch_items WHERE batch_id = b.id) AS units_failed,
      (SELECT SUM(units_accepted) FROM batch_items WHERE batch_id = b.id) AS units_accepted
      FROM production_batches b LEFT JOIN printers pr ON pr.id = b.printer_id WHERE ${w.join(' AND ')} ORDER BY b.date DESC, b.id DESC`, ...p);
  }
  function batchCalcInput(b, items, materials, printer) {
    return {
      actualHours: b.actual_hours, ratePerKwh: b.rate_per_kwh, extraKwh: b.extra_kwh,
      printer: printer ? { purchasePrice: printer.purchase_price, residualValue: printer.residual_value, usefulHours: printer.useful_hours, maintenancePerHour: printer.maintenance_per_hour, watts: printer.power_watts } : {},
      labourHours: b.labour_hours, labourRate: b.labour_rate, postHours: b.post_hours, postRate: b.post_rate, otherCosts: b.other_costs,
      allocationMethod: b.allocation_method,
      materials: materials.map((m) => ({ qty: m.qty, unitCost: m.unit_cost, item: m.item_line === null || m.item_line === undefined ? null : items.findIndex((i) => i.line_no === m.item_line) })),
      items: items.map((i) => ({ unitsStarted: i.units_started, unitsFailed: i.units_failed, unitsReworked: i.units_reworked, unitsAccepted: i.units_accepted, reworkCost: i.rework_cost, allocWeight: i.alloc_weight })),
    };
  }
  function previewBatch(input) {
    const b = coerceRow(BATCH_FIELDS, { batch_code: 'preview', date: today(), ...input });
    const printer = b.printer_id ? db.get('SELECT * FROM printers WHERE id = ?', b.printer_id) : null;
    const items = (input.items || []).map((i, n) => ({ ...i, line_no: n + 1 }));
    const stock = materialStockMap();
    const materials = (input.materials || []).map((m) => {
      const mat = db.get('SELECT * FROM materials WHERE id = ?', m.material_id);
      const avg = stock.get(Number(m.material_id))?.avgCost;
      return { ...m, unit_cost: avg > 0 ? avg : mat?.current_cost ?? 0 };
    });
    return computeBatch(batchCalcInput(b, items, materials, printer));
  }
  function saveBatch(input, id = null, { demo = false } = {}) {
    const row = coerceRow(BATCH_FIELDS, input, { partial: !!id });
    const items = input.items, materials = input.materials || [];
    if (!Array.isArray(items) || !items.length) throw bad('Add at least one product to the batch.', [{ field: 'items', message: 'Add a product.' }]);
    const errors = [];
    items.forEach((it, i) => {
      if (!db.get('SELECT id FROM products WHERE id = ?', it.product_id)) errors.push({ field: `items.${i}.product_id`, message: `Line ${i + 1}: choose a product.` });
      for (const k of ['units_started', 'units_failed', 'units_reworked', 'units_accepted']) {
        const v = Number(it[k] ?? 0);
        if (!Number.isInteger(v) || v < 0) errors.push({ field: `items.${i}.${k}`, message: `Line ${i + 1}: ${k.replace(/_/g, ' ')} must be a whole number ≥ 0.` });
      }
    });
    materials.forEach((m, i) => {
      const mat = db.get('SELECT * FROM materials WHERE id = ?', m.material_id);
      if (!mat) errors.push({ field: `materials.${i}.material_id`, message: `Material line ${i + 1}: choose a material.` });
      if (!(Number(m.qty) >= 0)) errors.push({ field: `materials.${i}.qty`, message: `Material line ${i + 1}: quantity must be ≥ 0.` });
      if (mat && m.unit && m.unit !== mat.unit && !(UNITS[m.unit] && UNITS[m.unit].dim === UNITS[mat.unit].dim)) errors.push({ field: `materials.${i}.unit`, message: `Material line ${i + 1}: unit is not compatible with ${mat.unit}.` });
      if (Number(m.waste_qty || 0) > Number(m.qty || 0)) errors.push({ field: `materials.${i}.waste_qty`, message: `Material line ${i + 1}: waste cannot exceed the quantity consumed.` });
    });
    if (errors.length) throw bad('Please correct the batch.', errors);
    return db.tx(() => {
      if (id) {
        const prev = db.get('SELECT * FROM production_batches WHERE id = ?', id);
        if (!prev) throw notFound('Production batch');
        if (prev.status !== 'draft') throw bad('Only draft batches can be edited. Void and re-enter a completed batch.');
      }
      const code = row.batch_code;
      if (code && db.get('SELECT id FROM production_batches WHERE batch_code = ? AND id <> ?', code, id || 0)) throw new HttpError(409, `Batch ID "${code}" already exists.`, { errors: [{ field: 'batch_code', message: 'Batch ID must be unique.' }] });
      let bid = id;
      if (id) db.update('production_batches', id, { ...row, updated_at: now() });
      else bid = db.insert('production_batches', { ...row, status: 'draft', is_demo: demo ? 1 : 0, created_at: now(), updated_at: now() });
      db.run('DELETE FROM batch_items WHERE batch_id = ?', bid);
      db.run('DELETE FROM batch_materials WHERE batch_id = ?', bid);
      items.forEach((it, i) => {
        const p = db.get('SELECT * FROM products WHERE id = ?', it.product_id);
        const sheet = currentSheet(p.id);
        db.insert('batch_items', {
          batch_id: bid, line_no: i + 1, product_id: p.id, revision_id: it.revision_id || p.current_revision_id, cost_sheet_id: sheet?.id ?? null,
          units_started: num(it.units_started), units_failed: num(it.units_failed), units_reworked: num(it.units_reworked), units_accepted: num(it.units_accepted),
          rework_cost: money(num(it.rework_cost)), alloc_weight: num(it.alloc_weight), estimated_unit_cost: sheet?.result.totals.directPerUnit ?? null,
        });
      });
      materials.forEach((m) => {
        const mat = db.get('SELECT * FROM materials WHERE id = ?', m.material_id);
        const unit = m.unit || mat.unit;
        db.insert('batch_materials', {
          batch_id: bid, material_id: mat.id, item_line: m.item_line === '' || m.item_line === undefined ? null : m.item_line,
          estimated_qty: m.estimated_qty ?? null, qty: round(convertQty(num(m.qty), unit, mat.unit), 6),
          waste_qty: round(convertQty(num(m.waste_qty), unit, mat.unit), 6), notes: m.notes || null,
        });
      });
      audit('production_batches', bid, id ? 'update' : 'create', null, row.batch_code || null);
      return batchDetail(bid);
    });
  }
  // Completing a batch posts inventory consumption and finished goods in one transaction.
  function completeBatch(id) {
    return db.tx(() => {
      const b = db.get('SELECT * FROM production_batches WHERE id = ?', id);
      if (!b) throw notFound('Production batch');
      if (b.status !== 'draft') throw bad(`Batch is already ${b.status}.`);
      const items = db.all('SELECT * FROM batch_items WHERE batch_id = ? ORDER BY line_no', id);
      const mats = db.all('SELECT * FROM batch_materials WHERE batch_id = ? ORDER BY id', id);
      const printer = b.printer_id ? db.get('SELECT * FROM printers WHERE id = ?', b.printer_id) : null;
      // post consumption (actual), value each issue from the ledger
      for (const m of mats) {
        if (num(m.qty) <= 0) { db.update('batch_materials', m.id, { unit_cost: 0 }); continue; }
        const t = postInventoryTxn({ material_id: m.material_id, date: b.date, type: 'consumption', qty: m.qty, reference: b.batch_code, notes: `Production batch ${b.batch_code}` }, { batchId: id, demo: !!b.is_demo });
        const uc = num(m.qty) > 0 ? -num(t.total_cost) / num(m.qty) : 0;
        db.update('batch_materials', m.id, { unit_cost: round(uc, 6) });
      }
      const matsValued = db.all('SELECT * FROM batch_materials WHERE batch_id = ? ORDER BY id', id);
      const result = computeBatch(batchCalcInput(b, items, matsValued, printer));
      if (!result.valid) throw bad('Batch has errors.', result.issues.filter((i) => i.level === 'error'));
      items.forEach((it, i) => {
        const r = result.items[i];
        db.update('batch_items', it.id, { total_cost: r.totalCost, cost_per_unit: r.costPerAcceptedUnit });
        if (it.units_accepted > 0) {
          db.insert('finished_txns', { product_id: it.product_id, date: b.date, type: 'production', qty: it.units_accepted, unit_cost: r.costPerAcceptedUnit, total_cost: r.totalCost, batch_id: id, notes: `Batch ${b.batch_code}`, is_demo: b.is_demo, created_at: now() });
        }
      });
      db.update('production_batches', id, {
        status: 'completed', completed_at: now(), result: JSON.stringify(result), total_cost: result.totalCost, updated_at: now(),
        printer_snapshot: printer ? JSON.stringify({ name: printer.name, purchase_price: printer.purchase_price, residual_value: printer.residual_value, useful_hours: printer.useful_hours, maintenance_per_hour: printer.maintenance_per_hour, power_watts: printer.power_watts }) : null,
      });
      reconcileDispatches();
      audit('production_batches', id, 'complete', [{ field: 'total_cost', before: null, after: result.totalCost }], `Accepted ${result.units.accepted} of ${result.units.started} units`);
      return { ...batchDetail(id), warnings: result.issues.filter((i) => i.level === 'warning') };
    });
  }
  function voidBatch(id, reason) {
    if (!reason) throw bad('Give a reason for voiding.', [{ field: 'reason', message: 'A reason is required.' }]);
    return db.tx(() => {
      const b = db.get('SELECT * FROM production_batches WHERE id = ?', id);
      if (!b) throw notFound('Production batch');
      if (b.status === 'voided') throw bad('Batch is already voided.');
      if (b.status === 'completed') {
        db.run('UPDATE inventory_txns SET voided = 1, void_reason = ? WHERE batch_id = ?', `Batch voided: ${reason}`, id);
        db.run("UPDATE finished_txns SET voided = 1 WHERE batch_id = ? AND type = 'production'", id);
        const fg = finishedStockMap();
        for (const it of db.all('SELECT DISTINCT product_id FROM batch_items WHERE batch_id = ?', id)) {
          if ((fg.get(it.product_id)?.onHand ?? 0) < (reservedMap().get(it.product_id) || 0)) throw new HttpError(409, 'Units from this batch have already been sold or reserved. Record a stock adjustment instead of voiding.');
        }
      }
      db.update('production_batches', id, { status: 'voided', void_reason: reason, updated_at: now() });
      audit('production_batches', id, 'void', [{ field: 'status', before: b.status, after: 'voided' }], reason);
      return batchDetail(id);
    });
  }

  // ---------------- finished goods
  function finishedGoods() {
    const fg = finishedStockMap(), res = reservedMap();
    return db.all("SELECT id, sku, name, category, status, archived, min_stock, availability, lead_days, website_id, updated_at, CASE WHEN image IS NOT NULL AND image <> '' THEN 1 ELSE 0 END AS has_image FROM products ORDER BY name COLLATE NOCASE").map((p) => {
      const s = fg.get(p.id) || { onHand: 0, value: 0, avgCost: 0 };
      const reserved = res.get(p.id) ?? 0;
      return { ...p, on_hand: s.onHand, value: s.value, avg_cost: s.avgCost, reserved, available: s.onHand - reserved, stock_status: stockStatus(s.onHand - reserved, p.min_stock) };
    }).filter((p) => !p.archived || p.on_hand !== 0);
  }
  function finishedTxns({ productId } = {}) {
    return db.all(`SELECT t.*, p.sku, p.name AS product_name, o.order_no, b.batch_code FROM finished_txns t JOIN products p ON p.id = t.product_id
      LEFT JOIN orders o ON o.id = t.order_id LEFT JOIN production_batches b ON b.id = t.batch_id
      ${productId ? 'WHERE t.product_id = ?' : ''} ORDER BY t.date DESC, t.id DESC LIMIT 1000`, ...(productId ? [productId] : []));
  }
  function adjustFinished({ product_id, qty, unit_cost, date, notes, expected_count }) {
    const p = db.get('SELECT * FROM products WHERE id = ?', product_id);
    if (!p) throw bad('Choose a product.');
    const q = Number(qty);
    if (unit_cost != null && (!Number.isFinite(Number(unit_cost)) || Number(unit_cost)<0)) throw bad('Enter a non-negative cost.');
    if (!Number.isInteger(q) || q === 0) throw bad('Quantity must be a non-zero whole number.', [{ field: 'qty', message: 'Whole number, not zero.' }]);
    if (!notes) throw bad('Explain the stock adjustment.', [{ field: 'notes', message: 'A note is required.' }]);
    return db.tx(() => {
      const s = finishedStockMap().get(p.id) || { onHand: 0, avgCost: 0 };
      if (expected_count != null && Number(expected_count)!==s.onHand) throw new HttpError(409,'Stock changed. Refresh and count again.');
      if (q < 0 && s.onHand + q < (reservedMap().get(p.id) || 0)) throw new HttpError(409, 'Insufficient unreserved stock.');
      let uc = q > 0 ? (unit_cost !== undefined && unit_cost !== '' && unit_cost !== null ? num(unit_cost) : (s.avgCost || currentSheet(p.id)?.result.totals.directPerUnit || 0)) : null;
      const id = db.insert('finished_txns', { product_id: p.id, date: date || today(), type: 'adjustment', qty: q, unit_cost: uc, total_cost: uc !== null ? money(uc * q) : null, notes, created_at: now() });
      if (q > 0) reconcileDispatches();
      audit('finished_txns', id, 'create', [{ field: 'qty', before: null, after: q }], notes);
      return finishedGoods();
    });
  }

  function undoAdjustment(id) {
    return db.tx(()=>{
      const t=db.get("SELECT * FROM finished_txns WHERE id=? AND type='adjustment' AND voided=0",id);
      if (!t) throw bad('This adjustment cannot be undone.');
      if (db.get('SELECT 1 FROM finished_txns WHERE product_id=? AND voided=0 AND (id>? OR date>?)',t.product_id,id,t.date))
        throw bad('Later movements exist. Enter a count correction instead.');
      const held=reservedMap().get(t.product_id)||0;
      db.update('finished_txns',id,{voided:1});
      if ((finishedStockMap().get(t.product_id)?.onHand||0)<held) throw bad('This stock is reserved.');
      audit('finished_txns',id,'void',null,'Undid manual stock adjustment');
      return {ok:true};
    });
  }
  // ---------------- orders
  const ORDER_FIELDS = {
    phone:T('Phone'), address:T('Address'), pincode:T('Pincode'), courier:T('Courier'), tracking:T('Tracking ID'),
    instructions:T('Customer instructions',{maxLength:8000}), payment_method:T('Payment method'), is_test:B('Test order'),
    order_no: T('Order number', { required: true, maxLength: 64 }), date: D('Order date', { required: true }), customer_ref: T('Customer reference'),
    channel_id: { type: 'int', label: 'Sales channel' }, order_type: E('Order type', ['retail', 'wholesale', 'custom', 'bulk'], { default: 'retail' }),
    prices_include_tax: B('Prices include tax', { default: 1 }), order_discount: N('Order discount', { money: true }), shipping_charged: N('Shipping charged to customer', { money: true }),
    tax_amount: N('Tax amount', { money: true }), commission: N('Marketplace commission', { money: true }), payment_fee: N('Payment fees', { money: true }),
    shipping_expense: N('Shipping expense', { money: true }), packaging_expense: N('Packaging expense', { money: true }), other_expense: N('Other selling expense', { money: true }),
    payment_status: E('Payment status', ['unpaid', 'partial', 'paid', 'refunded'], { default: 'unpaid' }), amount_paid: N('Amount paid', { money: true }),
    payment_due_date: D('Payment due date'), dispatch_status: E('Dispatch status', ['pending', 'dispatched'], { default: 'pending' }),
    delivery_status: E('Delivery status', ['pending', 'delivered', 'returned'], { default: 'pending' }), cancelled: B('Cancelled'), cancel_reason: T('Cancellation reason'),
    refund_amount: N('Refund amount', { money: true }), refund_tax: N('Tax portion of refund', { money: true }), refund_date: D('Refund date'), notes: T('Notes', { maxLength: 8000 }),
    customer_contact: T('Customer contact', { maxLength: 1000 }), status: E('Order status', ORDER_STATUSES),
    shipped_date: D('Shipped date'), delivered_date: D('Delivered date'), paid_date: D('Paid date'),
  };
  // Status from the version-1 fields (used when a caller sends those instead of `status`).
  function statusFromFields(o) {
    if (o.cancelled) return 'cancelled';
    if (o.delivery_status === 'returned') return 'returned';
    if (o.delivery_status === 'delivered') return 'delivered';
    if (o.dispatch_status === 'dispatched') return 'shipped';
    return ['confirmed', 'processing'].includes(o.status) ? o.status : 'pending';
  }
  // Keep `status` and the dispatch / delivery / cancelled fields in step, and stamp milestone dates.
  function applyStatus(row, prev) {
    if (row.status) {
      row.cancelled = row.status === 'cancelled' ? 1 : 0;
      row.dispatch_status = SHIPPED.includes(row.status) ? 'dispatched' : 'pending';
      row.delivery_status = row.status === 'delivered' ? 'delivered' : row.status === 'returned' ? 'returned' : 'pending';
    } else if (!prev || ['cancelled', 'dispatch_status', 'delivery_status'].some((k) => k in row)) {
      row.status = statusFromFields({ ...(prev || {}), ...row });
    }
    const m = { ...(prev || {}), ...row };
    if (prev && (shipped(prev) || prev.stock_deducted) && !prev.cancelled && ['pending', 'confirmed', 'processing'].includes(m.status)) {
      throw bad('This order has already shipped and its stock has left. Cancel it or record a return instead of moving it back.', [{ field: 'status', message: 'Already shipped.' }]);
    }
    // A new order entered as already shipped / delivered / paid (e.g. a direct sale) uses its order date.
    const stamp = prev ? today() : m.date;
    if (SHIPPED.includes(m.status) && !m.shipped_date) row.shipped_date = stamp;
    if (['delivered', 'returned'].includes(m.status) && !m.delivered_date) row.delivered_date = stamp;
    if (m.payment_status === 'paid' && !m.paid_date) row.paid_date = stamp;
  }
  // The date an order counts as a sale, under the recognition rule in Settings.
  function saleDate(o, rule = getSettings().revenue.recognition) {
    if (rule === 'paid') return o.paid_date || o.date;
    if (rule === 'dispatched') return o.shipped_date || o.delivered_date || o.date;
    return o.delivered_date || o.date;
  }
  function orderToCalc(o, items) {
    return {
      date: saleDate(o), items: items.map((i) => ({ qty: i.qty, unitPrice: i.unit_price, discount: i.discount, unitCost: i.unit_cost, returnedQty: i.returned_qty, restocked: !!i.restocked })),
      orderDiscount: o.order_discount, shippingCharged: o.shipping_charged, pricesIncludeTax: !!o.prices_include_tax, taxAmount: o.tax_amount,
      commission: o.commission, paymentFee: o.payment_fee, shippingExpense: o.shipping_expense, packagingExpense: o.packaging_expense, otherExpense: o.other_expense,
      refundAmount: o.refund_amount, refundTax: o.refund_tax, amountPaid: o.amount_paid, cancelled: !!o.cancelled,
      paymentStatus: o.payment_status, dispatchStatus: o.dispatch_status, deliveryStatus: o.delivery_status, channelId: o.channel_id,
    };
  }
  function orderDetail(id) {
    const o = db.get('SELECT o.*, c.name AS channel_name FROM orders o LEFT JOIN sales_channels c ON c.id = o.channel_id WHERE o.id = ?', id);
    if (!o) throw notFound('Order');
    const items = db.all('SELECT i.*, p.sku, p.name AS product_name, r.version AS revision, cs.version_no AS cost_version FROM order_items i JOIN products p ON p.id = i.product_id LEFT JOIN product_revisions r ON r.id = i.revision_id LEFT JOIN cost_sheets cs ON cs.id = i.cost_sheet_id WHERE i.order_id = ? ORDER BY i.id', id);
    const rule = getSettings().revenue.recognition;
    const calc = computeOrder(orderToCalc(o, items));
    const recognized = !o.voided && isRecognizedRow(o, rule);
    return { ...o, items, financials: calc, recognized, sale_date: recognized ? saleDate(o, rule) : null, recognition_rule: rule };
  }
  // Sales are the orders that meet the recognition rule. They are read from the orders
  // themselves, so one order can never produce two sales however often its status changes.
  function listSales({ from, to, productId, paymentStatus, channelId, q } = {}) {
    const w = ['o.voided = 0', 'o.cancelled = 0', 'o.is_test=0'], p = [];
    if (channelId) { w.push('o.channel_id = ?'); p.push(channelId); }
    if (paymentStatus) { w.push('o.payment_status = ?'); p.push(paymentStatus); }
    if (productId) { w.push('o.id IN (SELECT order_id FROM order_items WHERE product_id = ?)'); p.push(productId); }
    if (q) { w.push('(o.order_no LIKE ? OR o.customer_ref LIKE ?)'); p.push(`%${q}%`, `%${q}%`); }
    return db.all(`SELECT o.id FROM orders o WHERE ${w.join(' AND ')} ORDER BY o.date DESC, o.id DESC`, ...p)
      .map((r) => orderDetail(r.id))
      .filter((o) => o.recognized && (!from || o.sale_date >= from) && (!to || o.sale_date <= to))
      .sort((a, b) => b.sale_date.localeCompare(a.sale_date) || b.id - a.id);
  }
  function isRecognizedRow(o, rule) {
    if (o.voided || o.cancelled) return false;
    if (rule === 'paid') return o.payment_status === 'paid';
    if (rule === 'dispatched') return o.dispatch_status === 'dispatched' || ['delivered', 'returned'].includes(o.delivery_status);
    return ['delivered', 'returned'].includes(o.delivery_status);
  }
  function listOrders({ from, to, channelId, status, q, tests=false } = {}) {
    const w = [tests ? 'o.is_test=1' : 'o.is_test=0'], p = [];
    if (from) { w.push('o.date >= ?'); p.push(from); }
    if (to) { w.push('o.date <= ?'); p.push(to); }
    if (channelId) { w.push('o.channel_id = ?'); p.push(channelId); }
    if (q) { w.push('(o.order_no LIKE ? OR o.customer_ref LIKE ?)'); p.push(`%${q}%`, `%${q}%`); }
    if (ORDER_STATUSES.includes(status)) { w.push('o.status = ?'); p.push(status); }
    if (status === 'active') w.push("o.status IN ('pending', 'confirmed', 'processing', 'shipped')");
    if (status === 'open') w.push("o.cancelled = 0 AND o.voided = 0 AND o.delivery_status = 'pending'");
    if (status === 'unpaid') w.push("o.cancelled = 0 AND o.voided = 0 AND o.payment_status <> 'paid'");
    if (status === 'cancelled') w.push('o.cancelled = 1');
    if (status === 'voided') w.push('o.voided = 1'); else w.push('o.voided = 0');
    const ids = db.all(`SELECT o.id FROM orders o WHERE ${w.join(' AND ')} ORDER BY o.date DESC, o.id DESC`, ...p);
    return ids.map((r) => orderDetail(r.id));
  }
  function estimateUnitCost(productId, qty) {
    const s = finishedStockMap().get(productId);
    if (s && s.onHand >= qty && s.avgCost > 0) return { unit_cost: s.avgCost, cost_source: 'actual' };
    const sheet = currentSheet(productId);
    return { unit_cost: sheet?.result.totals.directPerUnit ?? 0, cost_source: 'estimate' };
  }
  function shipped(o) { return !o.cancelled && !o.voided && (o.dispatch_status === 'dispatched' || ['delivered', 'returned'].includes(o.delivery_status)); }
  function saveOrder(input, id = null, { demo = false } = {}) {
    const row = coerceRow(ORDER_FIELDS, input, { partial: !!id });
    return db.tx(() => {
      const prev = id ? db.get('SELECT * FROM orders WHERE id = ?', id) : null;
      if (id && !prev) throw notFound('Order');
      if (prev?.voided) throw bad('This order is voided.');
      if (prev && input.expected_status && input.expected_status !== prev.status) throw new HttpError(409,'Order changed. Refresh before continuing.');
      const code = row.order_no ?? prev?.order_no;
      if (db.get('SELECT id FROM orders WHERE order_no = ? AND id <> ?', code, id || 0)) throw new HttpError(409, `Order number "${code}" already exists.`, { errors: [{ field: 'order_no', message: 'Duplicate order number.' }] });
      if (row.channel_id && !db.get('SELECT id FROM sales_channels WHERE id = ?', row.channel_id)) throw bad('Unknown sales channel.');
      applyStatus(row, prev);
      if (RESERVING.includes(row.status) && !RESERVING.includes(prev?.status))
        row.hold_seq=db.get('SELECT COALESCE(MAX(MAX(id,COALESCE(hold_seq,0))),0)+1 AS seq FROM orders').seq;
      const merged = { ...(prev || {}), ...row };
      if (prev?.cancelled && !merged.cancelled) throw bad('Create a new order instead of reopening a cancellation.');
      if (prev && shipped(prev) && merged.order_discount !== prev.order_discount) throw bad('Order discount is locked after dispatch.');
      if (prev?.stock_deducted && merged.shipped_date !== prev.shipped_date) throw bad('Shipment date is locked after stock leaves.');
      if (prev?.order_no.startsWith('WEB-') && code !== prev.order_no) throw bad('Website reference is permanent.');
      if (merged.is_test && (merged.status !== 'pending' || prev?.stock_deducted || merged.payment_status && merged.payment_status !== 'unpaid')) throw bad('Test orders must remain pending and unpaid.');
      if (merged.cancelled && !merged.cancel_reason) throw bad('Give a cancellation reason.', [{ field: 'cancel_reason', message: 'Required when cancelling.' }]);
      // Preserve the shipping order's allocation until its stock issue posts.
      const priorHolds=(shipped(merged)||RESERVING.includes(merged.status)) && !prev?.stock_deducted ? reservedMap(id||0) : null;
      let oid = id;
      if (id) db.update('orders', id, { ...row, updated_at: now() });
      else oid = db.insert('orders', { ...row, is_demo: demo ? 1 : 0, created_at: now(), updated_at: now() });
      // items
      const prevItems = id ? db.all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', id) : [];
      if (input.items) {
        if (prev && shipped(prev)) {
          // only returns may change once stock has left
          const errs = [];
          if (input.items.length !== prevItems.length) errs.push({ field: 'items', message: 'Items cannot be added or removed after dispatch. Record a return instead.' });
          input.items.forEach((it, i) => {
            const pi = prevItems[i];
            if (!pi) return;
            if (String(it.colour ?? pi.colour ?? '') !== (pi.colour || '') || String(it.variant ?? pi.variant ?? '') !== (pi.variant || '') || Number(it.product_id) !== pi.product_id || Number(it.qty) !== pi.qty || money(num(it.unit_price)) !== pi.unit_price || money(num(it.discount ?? pi.discount)) !== pi.discount) errs.push({ field: `items.${i}`, message: `Line ${i + 1}: product, quantity, price and discount are locked after dispatch.` });
            const rq = Number(it.returned_qty || 0);
            if (!Number.isInteger(rq) || rq < 0 || rq > pi.qty) errs.push({ field: `items.${i}.returned_qty`, message: `Line ${i + 1}: returned quantity must be 0–${pi.qty}.` });
            if (rq < pi.returned_qty) errs.push({ field: `items.${i}.returned_qty`, message: `Line ${i + 1}: returned quantity cannot decrease.` });
          });
          if (errs.length) throw bad('This order has been dispatched.', errs);
          input.items.forEach((it, i) => {
            const pi = prevItems[i];
            const rq = Number(it.returned_qty || 0), restock = it.restocked ? 1 : 0;
            if (pi.restocked && !restock && pi.returned_qty > 0) throw bad('Restocked returns cannot be un-restocked.');
            const newlyRestocked = restock ? rq - (pi.restocked ? pi.returned_qty : 0) : 0;
            if (prev.stock_deducted && newlyRestocked > 0) db.insert('finished_txns', { product_id: pi.product_id, date: merged.refund_date || today(), type: 'return', qty: newlyRestocked, unit_cost: pi.unit_cost, total_cost: money(pi.unit_cost * newlyRestocked), order_id: oid, notes: `Return on ${code}`, is_demo: merged.is_demo || 0, created_at: now() });
            db.update('order_items', pi.id, { returned_qty: rq, restocked: restock, discount: money(num(it.discount ?? pi.discount)) });
          });
        } else {
          if (!input.items.length) throw bad('Add at least one product.', [{ field: 'items', message: 'Add a product.' }]);
          const errs = [];
          input.items.forEach((it, i) => {
            if (!db.get('SELECT id FROM products WHERE id = ?', it.product_id)) errs.push({ field: `items.${i}.product_id`, message: `Line ${i + 1}: choose a product.` });
            if (!(Number.isInteger(Number(it.qty)) && Number(it.qty) > 0)) errs.push({ field: `items.${i}.qty`, message: `Line ${i + 1}: quantity must be a whole number above 0.` });
            if (!(Number(it.unit_price) >= 0)) errs.push({ field: `items.${i}.unit_price`, message: `Line ${i + 1}: price must be ≥ 0.` });
            if (Number(it.discount || 0) < 0) errs.push({ field: `items.${i}.discount`, message: `Line ${i + 1}: discount cannot be negative.` });
          });
          if (errs.length) throw bad('Please correct the order lines.', errs);
          db.run('DELETE FROM order_items WHERE order_id = ?', oid);
          input.items.forEach((it, i) => {
            const p = db.get('SELECT * FROM products WHERE id = ?', it.product_id);
            const keep = prevItems[i] && prevItems[i].product_id === p.id && prevItems[i].qty === Number(it.qty) ? prevItems[i] : null;
            const cost = keep ? { unit_cost: keep.unit_cost, cost_source: keep.cost_source } : estimateUnitCost(p.id, Number(it.qty));
            const sheet = currentSheet(p.id);
            db.insert('order_items', {
              order_id: oid, product_id: p.id, revision_id: keep?.revision_id ?? p.current_revision_id, cost_sheet_id: keep?.cost_sheet_id ?? sheet?.id ?? null,
              qty: Number(it.qty), unit_price: money(num(it.unit_price)), discount: money(num(it.discount)), ...cost,
              colour:String(it.colour || '').trim().slice(0,120), variant:String(it.variant || '').trim().slice(0,120),
              returned_qty: 0, restocked: 0,
            });
          });
        }
      } else if (!id) throw bad('Add at least one product.', [{ field: 'items', message: 'Add a product.' }]);

      // stock movements driven by status
      const o = db.get('SELECT * FROM orders WHERE id = ?', oid);
      const items = db.all('SELECT * FROM order_items WHERE order_id = ?', oid);
      const warnings = [];
      if (RESERVING.includes(o.status) && allocations().queue.some(q=>q.oid===oid)) warnings.push('Missing units are in the production queue.');
      if ((shipped(o) || RESERVING.includes(o.status)) && db.get("SELECT 1 FROM order_items i JOIN products p ON p.id=i.product_id WHERE i.order_id=? AND p.sku='WEB-UNMAPPED'", oid)) {
        throw bad('Select a stocked product for each website request line before confirming.');
      }
      if (shipped(o) && !o.stock_deducted) {
        const issue = shortage(items, oid, priorHolds||reservedMap(oid));
        if (issue && !(prev && shipped(prev))) throw issue;
        if (!issue) {
          for (const it of items) {
            const before = finishedStockMap().get(it.product_id);
            const tid = db.insert('finished_txns', { product_id: it.product_id, date: o.shipped_date || today(), type: 'sale', qty: -it.qty, order_id: oid, notes: `Order ${o.order_no}`, is_demo: o.is_demo, created_at: now() });
            // value the issue from the replayed ledger (WAC or FIFO per settings)
            const line = valueStock(db.all('SELECT * FROM finished_txns WHERE voided = 0 AND product_id = ? ORDER BY date, id', it.product_id).map((t) => ({ id: t.id, qty: t.qty, unitCost: t.unit_cost })), getSettings().inventory.costingMethod).ledger.find((l) => l.id === tid);
            // Stock left on the shipping date; if nothing was on hand by then in the ledger, use the average cost.
            const uc = line && line.cost !== 0 ? -line.cost / it.qty : before.avgCost;
            db.update('finished_txns', tid, { unit_cost: round(uc, 4), total_cost: money(-uc * it.qty) });
            db.update('order_items', it.id, { unit_cost: round(uc, 4), cost_source: 'actual' });
            if (it.restocked && it.returned_qty) db.insert('finished_txns', {
              product_id: it.product_id, date: o.refund_date || today(), type: 'return', qty: it.returned_qty,
              unit_cost: uc, total_cost: money(uc * it.returned_qty), order_id: oid, notes: 'Reconciled return', created_at: now()
            });
          }
          db.update('orders', oid, { stock_deducted: 1 });
        } else {
          warnings.push('Not enough finished stock was recorded for this order, so stock was not deducted and cost of goods uses the cost-sheet estimate. Record the production batch to replace the estimate.');
        }
      }
      if (o.cancelled && o.stock_deducted) {
        for (const it of items) {
          const back = it.qty - it.returned_qty;
          if (back > 0) db.insert('finished_txns', { product_id: it.product_id, date: today(), type: 'return', qty: back, unit_cost: it.unit_cost, total_cost: money(it.unit_cost * back), order_id: oid, notes: `Cancelled ${o.order_no}`, is_demo: o.is_demo, created_at: now() });
        }
        db.update('orders', oid, { stock_deducted: 0 });
      }
      if (row.status === 'returned' && prev?.status !== 'returned' && !db.get('SELECT 1 FROM order_items WHERE order_id = ? AND returned_qty > 0', oid)) {
        throw bad('Record which items came back before marking the order as returned.', [{ field: 'status', message: 'Enter the returned quantity on at least one line.' }]);
      }
      if (RESERVING.includes(o.status) && !o.stock_deducted) {
        const modes = new Map(db.all('SELECT id,availability FROM products').map(p=>[p.id,p.availability]));
        if (items.some(i=>modes.get(i.product_id)==='off') && !RESERVING.includes(prev?.status)) throw bad('This product is unavailable.');
        const issue = shortage(items.filter(i=>modes.get(i.product_id)!=='made'), oid, priorHolds||reservedMap(oid));
        if (issue) throw issue;
      }
      const next = db.get('SELECT * FROM orders WHERE id = ?', oid);
      const calc = computeOrder(orderToCalc(next, db.all('SELECT * FROM order_items WHERE order_id = ?', oid)));
      if (!calc.valid) throw bad('Order amounts are inconsistent.', calc.issues.filter((i) => i.level === 'error'));
      const changes = prev ? diffValues(prev, next, { ignore: ['updated_at'] }) : null;
      audit('orders', oid, prev ? 'update' : 'create', changes, input._note || null);
      return { ...orderDetail(oid), warnings };
    });
  }
  function voidOrder(id, reason) {
    if (!reason) throw bad('Give a reason for voiding.', [{ field: 'reason', message: 'A reason is required.' }]);
    return db.tx(() => {
      const o = db.get('SELECT * FROM orders WHERE id = ?', id);
      if (!o) throw notFound('Order');
      if (o.voided) throw bad('Already voided.');
      db.run('UPDATE finished_txns SET voided = 1 WHERE order_id = ?', id);
      if (db.get('SELECT product_id FROM finished_txns WHERE voided=0 GROUP BY product_id HAVING SUM(qty)<0')) throw new HttpError(409, 'Voiding would cause negative inventory.');
      db.update('orders', id, { voided: 1, void_reason: reason, stock_deducted: 0, updated_at: now() });
      audit('orders', id, 'void', [{ field: 'voided', before: 0, after: 1 }], reason);
      return orderDetail(id);
    });
  }

  // ---------------- scenarios
  function runScenario({ product_id, channel_id, overrides = {} }) {
    const cur = currentSheet(product_id);
    if (!cur) throw bad('This product has no cost sheet yet.');
    const live = refreshSheet(cur.sheet);
    const ch = channel_id ? db.get('SELECT * FROM sales_channels WHERE id = ?', channel_id) : db.get('SELECT * FROM sales_channels WHERE archived = 0 ORDER BY sort_order, id LIMIT 1');
    const channel = ch ? channelToCalc(ch) : { taxMode: 'none' };
    const config = { ...(live.pricing?.config || {}) };
    if (channel.targetMarginPct !== null && channel.targetMarginPct !== undefined && config.targetType !== 'profit') config.marginPct = channel.targetMarginPct;
    const actual = ch ? live.pricing?.channels?.[ch.id]?.actualPrice ?? null : null;
    const res = compareScenario({ sheet: live, channel, config, actualPrice: actual, orderQty: num(overrides.orderQty, 1) || 1, overrides });
    return { ...res, channel: ch, base_sheet_id: cur.id };
  }
  function saveScenario({ product_id, channel_id, name, overrides, notes }, { demo = false } = {}) {
    if (!name) throw bad('Name the scenario.', [{ field: 'name', message: 'Required.' }]);
    const r = runScenario({ product_id, channel_id, overrides });
    const summary = {
      current: { cost: r.current.cost.totals.directPerUnit, price: r.current.pricing.actualPrice ?? r.current.pricing.recommendedPrice, profit: (r.current.pricing.atActual || r.current.pricing.atRecommended)?.netProfit, margin: (r.current.pricing.atActual || r.current.pricing.atRecommended)?.netMarginPct },
      proposed: { cost: r.proposed.cost.totals.directPerUnit, price: r.proposed.pricing.actualPrice ?? r.proposed.pricing.recommendedPrice, profit: (r.proposed.pricing.atActual || r.proposed.pricing.atRecommended)?.netProfit, margin: (r.proposed.pricing.atActual || r.proposed.pricing.atRecommended)?.netMarginPct },
    };
    const id = db.insert('scenarios', { product_id, name, channel_id: channel_id || null, base_sheet_id: r.base_sheet_id, overrides: JSON.stringify(overrides || {}), summary: JSON.stringify(summary), notes: notes || null, is_demo: demo ? 1 : 0, created_at: now() });
    audit('scenarios', id, 'create', null, name);
    return db.get('SELECT * FROM scenarios WHERE id = ?', id);
  }
  function listScenarios(productId) {
    return db.all(`SELECT s.*, p.name AS product_name, p.sku, c.name AS channel_name FROM scenarios s JOIN products p ON p.id = s.product_id LEFT JOIN sales_channels c ON c.id = s.channel_id ${productId ? 'WHERE s.product_id = ?' : ''} ORDER BY s.id DESC`, ...(productId ? [productId] : [])).map((s) => ({ ...s, overrides: parse(s.overrides, {}), summary: parse(s.summary, {}) }));
  }
  // Explicitly turn a scenario into a new saved cost-sheet version.
  function applyScenarioAsVersion(id, note) {
    const s = db.get('SELECT * FROM scenarios WHERE id = ?', id);
    if (!s) throw notFound('Scenario');
    const ov = parse(s.overrides, {});
    const r = runScenario({ product_id: s.product_id, channel_id: s.channel_id, overrides: ov });
    const sheet = r.proposedSheet;
    sheet.pricing = sheet.pricing || { config: {}, channels: {} };
    if (ov.marginPct !== undefined && ov.marginPct !== '') sheet.pricing.config = { ...sheet.pricing.config, marginPct: num(ov.marginPct), targetType: 'margin' };
    if (ov.markupPct !== undefined && ov.markupPct !== '') sheet.pricing.config = { ...sheet.pricing.config, markupPct: num(ov.markupPct) };
    if (s.channel_id && ov.sellingPrice !== undefined && ov.sellingPrice !== '') {
      sheet.pricing.channels = { ...(sheet.pricing.channels || {}), [s.channel_id]: { ...(sheet.pricing.channels?.[s.channel_id] || {}), enabled: true, actualPrice: num(ov.sellingPrice) } };
    }
    return db.tx(() => {
      const saved = saveSheet(s.product_id, { sheet, note: `Scenario "${s.name}" applied${note ? `: ${note}` : ''}` });
      db.update('scenarios', id, { applied_sheet_id: saved.id });
      return saved;
    });
  }

  // ---------------- printers
  function printerStats(from, to) {
    const printers = db.all('SELECT * FROM printers ORDER BY name');
    return printers.map((p) => {
      const all = db.get("SELECT COALESCE(SUM(actual_hours),0) AS h, COUNT(*) AS n FROM production_batches WHERE printer_id = ? AND status = 'completed'", p.id);
      const period = db.get(`SELECT COALESCE(SUM(actual_hours),0) AS h, COUNT(*) AS n FROM production_batches WHERE printer_id = ? AND status = 'completed' ${from ? 'AND date >= ?' : ''} ${to ? 'AND date <= ?' : ''}`, p.id, ...[from, to].filter(Boolean));
      const fails = db.get(`SELECT COALESCE(SUM(i.units_started),0) AS s, COALESCE(SUM(i.units_failed),0) AS f FROM batch_items i JOIN production_batches b ON b.id = i.batch_id WHERE b.printer_id = ? AND b.status = 'completed' ${from ? 'AND b.date >= ?' : ''} ${to ? 'AND b.date <= ?' : ''}`, p.id, ...[from, to].filter(Boolean));
      const ev = db.get(`SELECT COALESCE(SUM(cost),0) AS cost, COALESCE(SUM(downtime_hours),0) AS down FROM machine_events WHERE printer_id = ? AND voided = 0 ${from ? 'AND date >= ?' : ''} ${to ? 'AND date <= ?' : ''}`, p.id, ...[from, to].filter(Boolean));
      const lastMaint = db.get('SELECT date FROM machine_events WHERE printer_id = ? AND voided = 0 AND resets_maintenance = 1 ORDER BY date DESC, id DESC LIMIT 1', p.id);
      // with no service logged yet, count from when the printer was registered here
      const hoursAtMaint = num(p.opening_hours) + (lastMaint ? db.get("SELECT COALESCE(SUM(actual_hours),0) AS h FROM production_batches WHERE printer_id = ? AND status = 'completed' AND date <= ?", p.id, lastMaint.date).h : 0);
      const accumulated = num(p.opening_hours) + all.h;
      const sinceMaint = accumulated - hoursAtMaint;
      let calendarHours = null;
      if (from && to) calendarHours = ((Date.parse(to) - Date.parse(from)) / 86400000 + 1) * getSettings().utilization.availableHoursPerDay;
      return {
        ...p, accumulated_hours: round(accumulated, 2), batches: all.n, period_hours: round(period.h, 2), period_batches: period.n,
        calendar_hours: calendarHours, utilization_pct: calendarHours ? round((period.h / calendarHours) * 100, 1) : null,
        failure_rate_pct: fails.s > 0 ? round((fails.f / fails.s) * 100, 1) : null, maintenance_cost: money(ev.cost), downtime_hours: ev.down,
        depreciation_per_hour: p.useful_hours > 0 ? round((p.purchase_price - p.residual_value) / p.useful_hours, 4) : null,
        remaining_life_hours: p.useful_hours > 0 ? round(p.useful_hours - accumulated, 1) : null,
        last_maintenance: lastMaint?.date ?? null, hours_since_maintenance: round(sinceMaint, 1),
        maintenance_due_in: p.maintenance_interval_hours > 0 ? round(p.maintenance_interval_hours - sinceMaint, 1) : null,
      };
    });
  }

  return {
    db, audit, getSettings, saveSettings,
    listEntity, getEntity, createEntity, updateEntity, archiveEntity, deleteEntity, reorderCategories,
    listMaterials, getMaterial, createMaterial, updateMaterial, archiveMaterial, materialStockMap,
    recordFilamentPurchase, filamentOverview, seedFilamentLibrary, filamentMaterial,
    postInventoryTxn, voidInventoryTxn, listInventoryTxns,
    defaultSheet, refreshSheet, saveSheet, restoreSheet, liveCosting, currentSheet, getSheet, compareSheets, priceSheet, channelToCalc,
    listProducts, getProduct, createProduct, updateProduct, archiveProduct, duplicateProduct, deleteProduct, createRevision, compareRevisions,
    listBatches, batchDetail, previewBatch, saveBatch, completeBatch, voidBatch,
    finishedGoods, finishedStockMap, finishedTxns, adjustFinished, undoAdjustment, reservedMap, allocations,
    addProductImage, deleteProductImage, setMainImage, imageData, expenseReceipt,
    listOrders, orderDetail, saveOrder, voidOrder, orderToCalc, isRecognizedRow, listSales, saleDate,
    runScenario, saveScenario, listScenarios, applyScenarioAsVersion,
    printerStats,
  };
}
