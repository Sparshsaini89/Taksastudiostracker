// Cloud copy (Turso) used on hosts without a disk. A small stand-in for Turso's HTTP API
// (POST /v2/pipeline, Hrana JSON) runs on node:sqlite so the full save → restart → load
// cycle can be checked without a network.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createApp } from '../server/app.js';
import { createCloudStore, restoreFromCloud, createCloudSync } from '../server/cloudstore.js';

const TOKEN = 'test-token';
let fake, url, remote, failAfter = Infinity, requests = 0;
let servedPaths = ['/v3/pipeline', '/v2/pipeline'];

function toArg(v) {
  if (v.type === 'null') return null;
  if (v.type === 'integer') return BigInt(v.value);
  if (v.type === 'blob') return Buffer.from(v.base64, 'base64');
  return v.value;
}
function toValue(v) {
  if (v === null) return { type: 'null' };
  if (typeof v === 'bigint' || Number.isInteger(v)) return { type: 'integer', value: String(v) };
  if (v instanceof Uint8Array) return { type: 'blob', base64: Buffer.from(v).toString('base64').replace(/=+$/, '') };
  if (typeof v === 'number') return { type: 'float', value: v };
  return { type: 'text', value: v };
}
function run(stmt) {
  const s = remote.prepare(stmt.sql);
  const args = (stmt.args || []).map(toArg);
  if (s.columns().length) {
    s.setReturnArrays(true);
    const rows = s.all(...args);
    return { cols: s.columns().map((c) => ({ name: c.name, decltype: null })), rows: rows.map((r) => r.map(toValue)), affected_row_count: 0, last_insert_rowid: null };
  }
  const r = s.run(...args);
  return { cols: [], rows: [], affected_row_count: Number(r.changes), last_insert_rowid: String(r.lastInsertRowid) };
}
function cond(c, ok, err) {
  if (!c) return true;
  if (c.type === 'ok') return ok[c.step] === true;
  if (c.type === 'error') return err[c.step] === true;
  if (c.type === 'not') return !cond(c.cond, ok, err);
  if (c.type === 'and') return c.conds.every((x) => cond(x, ok, err));
  throw new Error('unsupported condition');
}
function handle(req) {
  if (req.type === 'close') return { type: 'close' };
  if (req.type === 'execute') return { type: 'execute', result: run(req.stmt) };
  if (req.type === 'batch') {
    const ok = [], err = [], step_results = [], step_errors = [];
    for (const step of req.batch.steps) {
      if (!cond(step.condition, ok, err)) { step_results.push(null); step_errors.push(null); ok.push(false); err.push(false); continue; }
      try { step_results.push(run(step.stmt)); step_errors.push(null); ok.push(true); err.push(false); }
      catch (e) { step_results.push(null); step_errors.push({ message: e.message }); ok.push(false); err.push(true); }
    }
    return { type: 'batch', result: { step_results, step_errors } };
  }
  throw new Error('unsupported request');
}

before(async () => {
  remote = new DatabaseSync(':memory:');
  fake = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401); return res.end('unauthorized'); }
      if (req.method !== 'POST' || !servedPaths.includes(req.url)) { res.writeHead(404); return res.end(`{"error":"route not found"}`); }
      if (++requests > failAfter) { res.writeHead(503); return res.end('unavailable'); }
      const results = JSON.parse(body).requests.map((r) => {
        try { return { type: 'ok', response: handle(r) }; } catch (e) { return { type: 'error', error: { message: e.message } }; }
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ baton: null, base_url: null, results }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${fake.address().port}`;
});
after(() => { fake.close(); remote.close(); });

const chunkGens = () => remote.prepare('SELECT DISTINCT gen FROM taksa_snapshot_chunks').all().map((r) => r.gen);

test('a multi-chunk snapshot round-trips byte for byte', async () => {
  const cloud = createCloudStore(url, TOKEN);
  assert.equal(await cloud.load(), null);
  const data = randomBytes(1_300_000);
  const info = await cloud.save(data);
  assert.equal(info.chunks, 5);
  const back = await cloud.load();
  assert.ok(back.data.equals(data));
});

test('a failed upload keeps the last good copy; old copies are cleaned up', async () => {
  const cloud = createCloudStore(url, TOKEN);
  const good = randomBytes(600_000);
  await cloud.save(good);
  requests = 0; failAfter = 1;
  await assert.rejects(cloud.save(randomBytes(900_000)), /503/);
  failAfter = Infinity;
  assert.ok((await cloud.load()).data.equals(good), 'still the last good copy');
  const latest = randomBytes(10_000);
  await cloud.save(latest);
  assert.ok((await cloud.load()).data.equals(latest));
  assert.equal(chunkGens().length, 2, 'only current and previous remain');
});

test('a damaged copy falls back to the previous one', async () => {
  const cloud = createCloudStore(url, TOKEN);
  const first = randomBytes(5000), second = randomBytes(5000);
  await cloud.save(first);
  const info = await cloud.save(second);
  remote.prepare('DELETE FROM taksa_snapshot_chunks WHERE gen = ?').run(info.gen);
  assert.ok((await cloud.load()).data.equals(first));
});

test('unreachable or unauthorised cloud stops start-up instead of starting empty', async () => {
  await assert.rejects(createCloudStore(url, 'wrong-token').load(), /401/);
  await assert.rejects(createCloudStore('https://127.0.0.1:1', TOKEN).load());
});

test('app data survives a restart with an empty disk (Render free plan)', async () => {
  remote.exec('DELETE FROM taksa_snapshot_chunks; DELETE FROM taksa_snapshot_meta;');
  const cloud = createCloudStore(url, TOKEN);

  // First boot: nothing in the cloud yet.
  const dir1 = mkdtempSync(join(tmpdir(), 'taksa-cloud-'));
  assert.equal(await restoreFromCloud(cloud, join(dir1, 'taksa.db')), null);
  let sync;
  const app1 = createApp({ dataDir: dir1, onWrite: () => sync.schedule(), cloudStatus: () => sync.status() });
  sync = createCloudSync(app1.db, cloud, dir1, { delayMs: 10 });
  await new Promise((r) => app1.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app1.server.address().port}`;
  const res = await fetch(`${base}/api/products`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'taksa' }, body: JSON.stringify({ sku: 'CLOUD-1', name: 'Cloud lamp', category: 'Lamps' }) });
  assert.equal(res.status, 200);
  assert.equal(sync.status().pending, true);
  assert.equal(await sync.flush(), true);
  const meta = await (await fetch(`${base}/api/meta`)).json();
  assert.ok(meta.cloud.lastSavedAt);
  assert.equal(meta.cloud.lastError, null);
  await new Promise((r) => app1.server.close(r)); app1.db.close();
  rmSync(dir1, { recursive: true, force: true });

  // Second boot on a fresh, empty disk.
  const dir2 = mkdtempSync(join(tmpdir(), 'taksa-cloud-'));
  assert.ok(await restoreFromCloud(cloud, join(dir2, 'taksa.db')));
  const app2 = createApp({ dataDir: dir2 });
  const products = app2.svc.listProducts ? app2.svc.listProducts() : app2.db.all('SELECT sku, name FROM products');
  assert.ok(products.some((p) => p.sku === 'CLOUD-1'));
  assert.ok(!existsSync(join(dir2, '.cloud-snapshot')));
  app2.db.close();
  rmSync(dir2, { recursive: true, force: true });
});

test('works with databases that serve only the v3 or only the v2 API', async () => {
  for (const only of ['/v3/pipeline', '/v2/pipeline']) {
    servedPaths = [only];
    const cloud = createCloudStore(`libsql://${url.slice('http://'.length)}/anything-pasted-after`.replace('libsql://', 'http://'), TOKEN);
    const data = randomBytes(3000);
    await cloud.save(data);
    assert.ok((await cloud.load()).data.equals(data), only);
  }
  servedPaths = ['/v3/pipeline', '/v2/pipeline'];
});

test('a wrong address names the host and an invalid one is rejected clearly', async () => {
  servedPaths = [];
  await assert.rejects(createCloudStore(url, TOKEN).load(), (e) => e.message.includes(url) && e.message.includes('404'));
  servedPaths = ['/v3/pipeline', '/v2/pipeline'];
  assert.throws(() => createCloudStore('not a url', TOKEN), /TURSO_DATABASE_URL is not a valid address/);
});
