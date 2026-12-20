// SQLite access layer (Node's built-in node:sqlite — no native dependencies).
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const SCHEMA_VERSION = 4;

// Tables in dependency order (parents first). Used by backup/restore and demo removal.
export const TABLES = [
  'settings', 'suppliers', 'printers', 'machine_events', 'tariffs', 'filament_colours', 'materials', 'material_prices',
  'cost_categories', 'sales_channels', 'products', 'product_images', 'product_revisions', 'cost_sheets',
  'production_batches', 'batch_items', 'batch_materials', 'inventory_txns', 'orders', 'order_items',
  'finished_txns', 'expenses', 'scenarios', 'audit_log', 'backup_log', 'zoho_checkouts',
];

export const now = () => new Date().toISOString();
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

function clean(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return v;
}

// Columns added after version 1. Additive only: older code ignores them, so the change is
// reversible by restoring the pre-migration copy (or simply running the older version).
const ADDED_COLUMNS = {
  order_items: ['colour TEXT', 'variant TEXT'],
  products: ['mrp REAL', 'colours TEXT', 'variants TEXT', 'lead_days INTEGER', "availability TEXT NOT NULL DEFAULT 'ready'", 'website_id TEXT', 'selling_price REAL', 'min_stock INTEGER NOT NULL DEFAULT 0'],
  orders: ['hold_seq INTEGER', 'phone TEXT', 'address TEXT', 'pincode TEXT', 'courier TEXT', 'tracking TEXT', 'instructions TEXT', 'payment_method TEXT', 'is_test INTEGER NOT NULL DEFAULT 0', 'customer_contact TEXT', "status TEXT NOT NULL DEFAULT 'pending'", 'shipped_date TEXT', 'delivered_date TEXT', 'paid_date TEXT'],
  expenses: ['title TEXT', 'payment_method TEXT', 'receipt TEXT', 'receipt_name TEXT'],
  materials: ['colour_id INTEGER REFERENCES filament_colours(id) ON DELETE SET NULL'],
};

// Derive the single order status and milestone dates from the version-1 fields.
// Also run after restoring a version-1 backup.
export const V1_TO_V2_SQL = [
  `UPDATE orders SET status = CASE
     WHEN cancelled = 1 THEN 'cancelled'
     WHEN delivery_status = 'returned' THEN 'returned'
     WHEN delivery_status = 'delivered' THEN 'delivered'
     WHEN dispatch_status = 'dispatched' THEN 'shipped'
     ELSE 'pending' END`,
  "UPDATE orders SET shipped_date = date WHERE shipped_date IS NULL AND status IN ('shipped', 'delivered', 'returned')",
  "UPDATE orders SET delivered_date = date WHERE delivered_date IS NULL AND status IN ('delivered', 'returned')",
  "UPDATE orders SET paid_date = date WHERE paid_date IS NULL AND payment_status = 'paid'",
];

function migrate(db, file, ver) {
  const hasData = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'products'").get()
    && db.prepare('SELECT (SELECT COUNT(*) FROM products) + (SELECT COUNT(*) FROM orders) + (SELECT COUNT(*) FROM materials) + (SELECT COUNT(*) FROM expenses) AS n').get().n > 0;
  if (hasData && file !== ':memory:') {
    // Full copy of the database before anything changes.
    const dir = join(dirname(file), 'backups');
    mkdirSync(dir, { recursive: true });
    const copy = join(dir, `taksa-before-v${SCHEMA_VERSION}-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
    db.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    // New tables first (the schema file is idempotent), then the added columns.
    db.exec(readFileSync(join(here, 'schema.sql'), 'utf8').replace(/CREATE (UNIQUE )?INDEX[^;]*;/g, ''));
    for (const [table, cols] of Object.entries(ADDED_COLUMNS)) {
      const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
      for (const def of cols) if (!have.has(def.split(' ')[0])) db.exec(`ALTER TABLE ${table} ADD COLUMN ${def}`);
    }
    if (ver < 3) {
      // Existing storefront listings were sold as made to order.
      for (const [key,sku] of Object.entries({'fern-lamp':'FERN-LAMP-4IA','retro-lamp':'RETRO-LAMP-BRT',arc:'STAR-LAMP-IRG','flute-lamp':'FLUTE-LAMP-WQH',calendar:'PERPETUAL-CALENDER-FKY','moon-lamp':'moon-lamp','ram-lalla':'ram-lalla',cassette:'cassette',tripod:'tripod'})) {
        db.prepare("UPDATE products SET website_id=?,availability='made' WHERE sku=? AND is_demo=0 AND website_id IS NULL").run(key,sku);
      }
      db.exec("UPDATE orders SET is_test=1 WHERE order_no='WEB-5c0d3c7f0699fccb8f615f7609d6e0c5' AND status='pending' AND payment_status='unpaid' AND notes LIKE '%QA-1512-FERN%'");
    }
    if (ver < 2) for (const sql of V1_TO_V2_SQL) db.exec(sql);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  const ver = db.prepare('PRAGMA user_version').get().user_version;
  const existing = !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orders'").get();
  if (existing && ver < SCHEMA_VERSION) migrate(db, file, ver);
  db.exec(readFileSync(join(here, 'schema.sql'), 'utf8'));
  if (!existing) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  const cache = new Map();
  const stmt = (sql) => {
    let s = cache.get(sql);
    if (!s) { s = db.prepare(sql); cache.set(sql, s); }
    return s;
  };
  let depth = 0;
  const api = {
    raw: db,
    all: (sql, ...p) => stmt(sql).all(...p.map(clean)).map((r) => ({ ...r })),
    get: (sql, ...p) => { const r = stmt(sql).get(...p.map(clean)); return r ? { ...r } : undefined; },
    run: (sql, ...p) => stmt(sql).run(...p.map(clean)),
    exec: (sql) => db.exec(sql),
    // Run fn atomically. Nested calls join the outer transaction.
    tx(fn) {
      if (depth > 0) return fn();
      depth++;
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      } finally {
        depth--;
      }
    },
    insert(table, row) {
      const keys = Object.keys(row);
      const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
      return Number(stmt(sql).run(...keys.map((k) => clean(row[k]))).lastInsertRowid);
    },
    update(table, id, row) {
      const keys = Object.keys(row);
      if (!keys.length) return;
      const sql = `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`;
      stmt(sql).run(...keys.map((k) => clean(row[k])), id);
    },
    columns: (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name),
    close: () => db.close(),
  };
  return api;
}
