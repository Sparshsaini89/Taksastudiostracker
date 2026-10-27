// SQLite access layer (Node's built-in node:sqlite — no native dependencies).
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const SCHEMA_VERSION = 1;

// Tables in dependency order (parents first). Used by backup/restore and demo removal.
export const TABLES = [
  'settings', 'suppliers', 'printers', 'machine_events', 'tariffs', 'materials', 'material_prices',
  'cost_categories', 'sales_channels', 'products', 'product_revisions', 'cost_sheets',
  'production_batches', 'batch_items', 'batch_materials', 'inventory_txns', 'orders', 'order_items',
  'finished_txns', 'expenses', 'scenarios', 'audit_log', 'backup_log',
];

export const now = () => new Date().toISOString();
export const today = () => new Date().toISOString().slice(0, 10);

function clean(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return v;
}

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(readFileSync(join(here, 'schema.sql'), 'utf8'));
  const ver = db.prepare('PRAGMA user_version').get().user_version;
  if (ver < SCHEMA_VERSION) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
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
