// CSV / Excel (.xlsx) export, full JSON backup + restore, integrity checks.
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { writeFileSync, readdirSync, statSync, mkdirSync, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { TABLES, SCHEMA_VERSION, V1_TO_V2_SQL, now } from './db.js';
import { HttpError } from './services.js';

// ---------------------------------------------------------------- CSV

function csvCell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  // neutralise spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(columns, rows) {
  const head = columns.map((c) => csvCell(c.label ?? c.key)).join(',');
  const body = rows.map((r) => columns.map((c) => csvCell(r[c.key])).join(','));
  return `﻿${[head, ...body].join('\r\n')}\r\n`; // BOM so Excel reads UTF-8 (₹)
}

// ---------------------------------------------------------------- XLSX (minimal writer)

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const comp = deflateRawSync(data);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32); ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cdSize = centrals.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}
const xml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
function colName(i) { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
function sheetXml(columns, rows) {
  const cell = (v, ref, style = 0) => {
    if (v === null || v === undefined || v === '') return '';
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${style ? ` s="${style}"` : ''}><v>${v}</v></c>`;
    if (typeof v === 'boolean') return `<c r="${ref}" t="inlineStr"><is><t>${v ? 'yes' : 'no'}</t></is></c>`;
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${xml(s.slice(0, 32000))}</t></is></c>`;
  };
  const head = `<row r="1">${columns.map((c, i) => cell(c.label ?? c.key, `${colName(i)}1`, 1)).join('')}</row>`;
  const body = rows.map((r, ri) => `<row r="${ri + 2}">${columns.map((c, i) => cell(r[c.key], `${colName(i)}${ri + 2}`, c.type === 'money' ? 2 : 0)).join('')}</row>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData>${head}${body}</sheetData></worksheet>`;
}
/** sheets: [{ name, columns, rows }] */
export function toXlsx(sheets) {
  const safe = sheets.map((s, i) => ({ ...s, name: (s.name || `Sheet${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || `Sheet${i + 1}` }));
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${safe.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>` },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${safe.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${safe.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${safe.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;₹&quot;#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" applyFont="1"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>' },
    ...safe.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s.columns, s.rows) })),
  ];
  return zip(files);
}

export function tableColumns(db, table) {
  return db.columns(table).map((k) => ({ key: k, label: k }));
}

// ---------------------------------------------------------------- backup / restore

function checksum(tables) {
  return createHash('sha256').update(JSON.stringify(tables)).digest('hex');
}
export function makeBackup(db) {
  const tables = {};
  for (const t of TABLES) tables[t] = db.all(`SELECT * FROM ${t} ORDER BY rowid`);
  const counts = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length]));
  return { app: 'taksa-costing', schemaVersion: SCHEMA_VERSION, createdAt: now(), counts, checksum: checksum(tables), tables };
}
export function saveBackupFile(db, dir, kind = 'backup', note = null) {
  mkdirSync(dir, { recursive: true });
  const b = makeBackup(db);
  const file = join(dir, `taksa-backup-${b.createdAt.replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify(b));
  db.insert('backup_log', { ts: b.createdAt, kind, file: basename(file), checksum: b.checksum, counts: JSON.stringify(b.counts), note });
  return { file: basename(file), checksum: b.checksum, counts: b.counts, createdAt: b.createdAt };
}
export function listBackupFiles(dir) {
  try {
    return readdirSync(dir).filter((f) => /^taksa-backup-.*\.json$/.test(f)).map((f) => ({ file: f, size: statSync(join(dir, f)).size, modified: statSync(join(dir, f)).mtime.toISOString() })).sort((a, b) => b.modified.localeCompare(a.modified));
  } catch { return []; }
}
export function readBackupFile(dir, name) {
  if (!/^taksa-backup-[\w-]+\.json$/.test(name)) throw new HttpError(400, 'Invalid backup file name.');
  return JSON.parse(readFileSync(join(dir, name), 'utf8'));
}

export function verifyBackup(db, backup) {
  const problems = [];
  if (!backup || backup.app !== 'taksa-costing') problems.push('Not a Taksa Studios backup file.');
  else {
    if (backup.schemaVersion > SCHEMA_VERSION) problems.push(`Backup is from a newer version (schema ${backup.schemaVersion}).`);
    if (!backup.tables || typeof backup.tables !== 'object') problems.push('Backup has no tables.');
    else {
      if (checksum(backup.tables) !== backup.checksum) problems.push('Checksum mismatch — the file was modified or is corrupted.');
      for (const [t, rows] of Object.entries(backup.tables)) {
        if (!TABLES.includes(t)) { problems.push(`Unknown table "${t}".`); continue; }
        if (!Array.isArray(rows)) { problems.push(`Table "${t}" is not a list.`); continue; }
        const cols = new Set(db.columns(t));
        const extra = rows.length ? Object.keys(rows[0]).filter((k) => !cols.has(k)) : [];
        if (extra.length) problems.push(`Table "${t}" has unknown columns: ${extra.join(', ')}.`);
        if (backup.counts?.[t] !== undefined && backup.counts[t] !== rows.length) problems.push(`Table "${t}" row count does not match.`);
      }
    }
  }
  return problems;
}

export function restoreBackup(db, backup, backupDir) {
  const problems = verifyBackup(db, backup);
  if (problems.length) throw new HttpError(400, 'Backup failed verification. Nothing was changed.', { errors: problems.map((message) => ({ field: 'file', message })) });
  const safety = saveBackupFile(db, backupDir, 'auto-before-restore', 'Automatic backup taken before restore');
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.tx(() => {
      for (const t of [...TABLES].reverse()) db.run(`DELETE FROM ${t}`);
      for (const t of TABLES) for (const row of backup.tables[t] || []) db.insert(t, row);
      if ((backup.schemaVersion || 1) < 2) for (const sql of V1_TO_V2_SQL) db.exec(sql);
      const fk = db.raw.prepare('PRAGMA foreign_key_check').all();
      if (fk.length) throw new HttpError(400, `Backup has ${fk.length} broken references. Nothing was changed.`);
      db.insert('backup_log', { ts: now(), kind: 'restore', file: null, checksum: backup.checksum, counts: JSON.stringify(backup.counts), note: `Restored backup created ${backup.createdAt}. Safety copy: ${safety.file}` });
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  return { restored: true, counts: backup.counts, backupCreatedAt: backup.createdAt, safetyBackup: safety.file };
}

export function integrityCheck(db, svc) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  const ic = db.raw.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
  add('SQLite integrity', ic.length === 1 && ic[0] === 'ok', ic.join('; '));
  const fk = db.raw.prepare('PRAGMA foreign_key_check').all();
  add('References between records', fk.length === 0, fk.length ? `${fk.length} broken reference(s)` : 'All references valid');
  let bad = 0;
  for (const r of db.all('SELECT id, sheet, result, pricing FROM cost_sheets')) { try { JSON.parse(r.sheet); JSON.parse(r.result); JSON.parse(r.pricing); } catch { bad++; } }
  add('Cost sheet snapshots readable', bad === 0, bad ? `${bad} unreadable snapshot(s)` : `${db.get('SELECT COUNT(*) AS n FROM cost_sheets').n} snapshots OK`);
  const neg = svc.listMaterials({ includeArchived: true }).filter((m) => m.on_hand < -1e-6);
  add('No negative material stock', neg.length === 0, neg.length ? neg.map((m) => `${m.name}: ${m.on_hand}`).join(', ') : 'OK');
  const fgNeg = [...svc.finishedStockMap().entries()].filter(([, s]) => s.onHand < 0);
  add('No negative finished-goods stock', fgNeg.length === 0, fgNeg.length ? `${fgNeg.length} product(s) negative` : 'OK');
  const orphanProducts = db.all('SELECT id FROM products p WHERE NOT EXISTS (SELECT 1 FROM cost_sheets c WHERE c.product_id = p.id)');
  add('Every product has a cost sheet', orphanProducts.length === 0, orphanProducts.length ? `${orphanProducts.length} product(s) without a cost sheet` : 'OK');
  const mismatch = db.all("SELECT o.id FROM orders o WHERE o.stock_deducted = 1 AND o.voided = 0 AND NOT EXISTS (SELECT 1 FROM finished_txns f WHERE f.order_id = o.id AND f.type = 'sale' AND f.voided = 0)");
  add('Dispatched orders have stock movements', mismatch.length === 0, mismatch.length ? `${mismatch.length} order(s) inconsistent` : 'OK');
  const last = db.get("SELECT ts FROM backup_log WHERE kind IN ('backup','auto-before-restore') ORDER BY id DESC LIMIT 1");
  return { ok: checks.every((c) => c.ok), checks, lastBackup: last?.ts ?? null, checkedAt: now() };
}
