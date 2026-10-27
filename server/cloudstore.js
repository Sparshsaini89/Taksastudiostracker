// Cloud copy of the database for hosts without a persistent disk (Render free plan).
// The app keeps working on a local SQLite file. A few seconds after each change, a
// consistent snapshot of that file is uploaded to a Turso database over its HTTP API;
// on start-up the latest snapshot is downloaded before the database is opened.
//
// Turso layout: taksa_snapshot_chunks(gen, idx, data) holds each snapshot in 256 KB pieces.
// taksa_snapshot_meta has 'current' and 'previous' ({gen, chunks, size, sha256, savedAt}).
// A new snapshot is uploaded under a new gen first; only then does 'current' switch to it,
// so a failed upload never damages the last good copy.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const CHUNK = 256 * 1024;
const CHUNKS_PER_REQUEST = 4;

const SETUP = [
  'CREATE TABLE IF NOT EXISTS taksa_snapshot_chunks (gen TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (gen, idx))',
  'CREATE TABLE IF NOT EXISTS taksa_snapshot_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
];

const text = (value) => ({ type: 'text', value: String(value) });
const int = (value) => ({ type: 'integer', value: String(value) });
const blob = (buf) => ({ type: 'blob', base64: buf.toString('base64') });
const stmt = (sql, args = []) => ({ sql, args });

function decode(v) {
  if (!v || v.type === 'null') return null;
  if (v.type === 'blob') return Buffer.from(v.base64, 'base64');
  if (v.type === 'integer') return Number(v.value);
  return v.value;
}

// url: libsql://name-org.turso.io (or https://…); token: database auth token.
export function createCloudStore(url, token) {
  if (!url || !token) return null;
  // Only the scheme and host matter; anything pasted after the host is ignored.
  let origin;
  try { origin = new URL(url.trim().replace(/^(libsql|turso|wss?):\/\//i, 'https://')).origin; }
  catch { throw new Error(`TURSO_DATABASE_URL is not a valid address (expected libsql://<db>-<org>.turso.io)`); }
  // Hrana over HTTP: newer databases serve /v3/pipeline, older ones /v2/pipeline. Same JSON shape.
  let version = null;

  async function post(path, requests) {
    return fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ baton: null, requests: [...requests, { type: 'close' }] }),
      signal: AbortSignal.timeout(20_000),
    });
  }
  async function pipeline(requests) {
    let res;
    if (version) res = await post(`/${version}/pipeline`, requests);
    else {
      for (const v of ['v3', 'v2']) {
        res = await post(`/${v}/pipeline`, requests);
        if (res.status !== 404) { if (res.ok) version = v; break; }
      }
    }
    if (!res.ok) throw new Error(`Turso at ${origin} responded ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const out = await res.json();
    return out.results.slice(0, requests.length).map((r) => {
      if (r.type !== 'ok') throw new Error(`Turso error: ${r.error?.message || 'unknown'}`);
      return r.response;
    });
  }
  const execute = async (...stmts) => (await pipeline(stmts.map((s) => ({ type: 'execute', stmt: s })))).map((r) => r.result);
  const rows = (result) => result.rows.map((row) => row.map(decode));

  let ready = false;
  const setup = async () => { if (!ready) { await execute(...SETUP.map((s) => stmt(s))); ready = true; } };

  async function readSnapshot(meta) {
    const parts = [];
    for (let from = 0; from < meta.chunks; from += CHUNKS_PER_REQUEST) {
      const [r] = await execute(stmt('SELECT idx, data FROM taksa_snapshot_chunks WHERE gen = ? AND idx >= ? AND idx < ? ORDER BY idx', [text(meta.gen), int(from), int(from + CHUNKS_PER_REQUEST)]));
      for (const [idx, data] of rows(r)) parts[idx] = data;
    }
    const buf = Buffer.concat(parts.filter(Boolean));
    if (parts.filter(Boolean).length !== meta.chunks || buf.length !== meta.size || createHash('sha256').update(buf).digest('hex') !== meta.sha256) {
      throw new Error(`Cloud snapshot ${meta.gen} is incomplete or damaged`);
    }
    return buf;
  }

  return {
    // Latest snapshot as a Buffer plus its info, or null when nothing has been saved yet.
    async load() {
      await setup();
      const [r] = await execute(stmt("SELECT k, v FROM taksa_snapshot_meta WHERE k IN ('current', 'previous')"));
      const meta = Object.fromEntries(rows(r).map(([k, v]) => [k, JSON.parse(v)]));
      if (!meta.current) return null;
      try {
        return { data: await readSnapshot(meta.current), info: meta.current };
      } catch (e) {
        if (!meta.previous) throw e;
        console.error(`${e.message}. Using the previous snapshot instead.`);
        return { data: await readSnapshot(meta.previous), info: meta.previous };
      }
    },

    async save(buf) {
      await setup();
      const gen = `${Date.now()}-${randomBytes(4).toString('hex')}`;
      const chunks = Math.max(1, Math.ceil(buf.length / CHUNK));
      for (let from = 0; from < chunks; from += CHUNKS_PER_REQUEST) {
        const batch = [];
        for (let i = from; i < Math.min(chunks, from + CHUNKS_PER_REQUEST); i++) {
          batch.push(stmt('INSERT INTO taksa_snapshot_chunks (gen, idx, data) VALUES (?, ?, ?)', [text(gen), int(i), blob(buf.subarray(i * CHUNK, (i + 1) * CHUNK))]));
        }
        await execute(...batch);
      }
      const info = { gen, chunks, size: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), savedAt: new Date().toISOString() };
      // Switch 'current' only if the 'previous' step succeeded; then drop every other generation.
      const [res] = await pipeline([{ type: 'batch', batch: { steps: [
        { stmt: stmt("INSERT INTO taksa_snapshot_meta (k, v) SELECT 'previous', v FROM taksa_snapshot_meta WHERE k = 'current' ON CONFLICT (k) DO UPDATE SET v = excluded.v") },
        { condition: { type: 'ok', step: 0 }, stmt: stmt("INSERT INTO taksa_snapshot_meta (k, v) VALUES ('current', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", [text(JSON.stringify(info))]) },
        { condition: { type: 'ok', step: 1 }, stmt: stmt("DELETE FROM taksa_snapshot_chunks WHERE gen NOT IN (SELECT json_extract(v, '$.gen') FROM taksa_snapshot_meta)") },
      ] } }]);
      const err = res.result.step_errors.find(Boolean);
      if (err || !res.result.step_results[1]) throw new Error(`Turso error while switching snapshot: ${err?.message || 'step skipped'}`);
      return info;
    },
  };
}

// Before the database opens: replace the local file with the cloud copy.
// Returns the snapshot info, or null when the cloud is empty (the local file, if any, is kept
// and will be uploaded). Throws if the cloud can't be read, so the app never starts empty
// and overwrites good data.
export async function restoreFromCloud(cloud, dbFile) {
  const snap = await cloud.load();
  if (!snap) return null;
  if (existsSync(dbFile)) renameSync(dbFile, `${dbFile}.before-cloud-${Date.now()}`);
  for (const ext of ['-wal', '-shm']) rmSync(dbFile + ext, { force: true });
  writeFileSync(dbFile, snap.data);
  return snap.info;
}

// Uploads a snapshot a few seconds after the last change. One upload at a time; changes made
// during an upload trigger another. Failed uploads retry every 30 seconds.
export function createCloudSync(db, cloud, dataDir, { delayMs = 3000, retryMs = 30_000 } = {}) {
  let timer = null, running = null, dirty = false;
  const status = { lastSavedAt: null, lastError: null, pending: false, size: null };

  async function upload() {
    dirty = false;
    const tmp = join(dataDir, `.cloud-snapshot-${Date.now()}.db`);
    try {
      db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
      const info = await cloud.save(readFileSync(tmp));
      Object.assign(status, { lastSavedAt: info.savedAt, lastError: null, size: info.size });
    } catch (e) {
      dirty = true;
      status.lastError = e.message;
      console.error('Cloud save failed:', e.message);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  function run() {
    timer = null;
    if (running) return;
    running = upload().finally(() => {
      running = null;
      status.pending = dirty;
      if (dirty && !timer) timer = setTimeout(run, status.lastError ? retryMs : delayMs);
    });
  }
  return {
    status: () => ({ ...status }),
    schedule() {
      dirty = true; status.pending = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(run, delayMs);
    },
    // Upload now if anything is unsaved (used on shutdown).
    async flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      if (running) await running;
      if (dirty) { run(); await running; }
      status.pending = dirty;
      return !dirty;
    },
  };
}
