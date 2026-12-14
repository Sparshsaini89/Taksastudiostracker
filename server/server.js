// Entry point: `npm start`
// Environment: PORT (default 4317), HOST (default 127.0.0.1 — this machine only),
// TAKSA_DATA_DIR (default ./data), TAKSA_PASSWORD (sign-in password; required when HOST
// is not local), TRUST_PROXY=1 (behind an HTTPS proxy; automatic on Render),
// TURSO_DATABASE_URL + TURSO_AUTH_TOKEN (keep a cloud copy of the data; for hosts without a disk).
import { join, dirname, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { createCloudStore, restoreFromCloud, createCloudSync } from './cloudstore.js';
import { seedDemo, demoStatus } from './demo.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const dataDir = resolve(arg('data') || process.env.TAKSA_DATA_DIR || join(root, 'data'));
const port = Number(arg('port') || process.env.PORT || 4317);
const host = process.env.HOST || '127.0.0.1';
const password = process.env.TAKSA_PASSWORD || null;
// Render sets RENDER=true; its proxy terminates HTTPS and forwards the client address.
const trustProxy = process.env.RENDER === 'true' || process.env.TRUST_PROXY === '1';
const isLocal = host === '127.0.0.1' || host === 'localhost';

if (!isLocal && !process.argv.includes('--seed-demo-only')) {
  if (!password && process.env.TAKSA_ALLOW_NO_PASSWORD !== '1') {
    console.error('Refusing to start: HOST allows access from other computers but TAKSA_PASSWORD is not set.');
    process.exit(1);
  }
  if (password && password.length < 12) {
    console.error('Refusing to start: TAKSA_PASSWORD must be at least 12 characters when the app is reachable from other computers.');
    process.exit(1);
  }
}

let cloud = null;
try { cloud = createCloudStore(process.env.TURSO_DATABASE_URL, process.env.TURSO_AUTH_TOKEN); }
catch (e) { console.error('Refusing to start:', e.message); process.exit(1); }
// Render's free plan has no disk: without a cloud copy every record would vanish on the next restart.
if (process.env.RENDER === 'true' && !cloud && !process.env.TAKSA_DATA_DIR) {
  console.error('Refusing to start: on Render, set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (free plan) or TAKSA_DATA_DIR on a persistent disk.');
  process.exit(1);
}
let restored = null;
if (cloud) {
  try {
    mkdirSync(dataDir, { recursive: true });
    restored = await restoreFromCloud(cloud, join(dataDir, 'taksa.db'));
    console.log(restored ? `Loaded data from the cloud copy saved ${restored.savedAt}` : 'Cloud copy is empty; starting with local data.');
  } catch (e) {
    // Never start without the saved data: a later save would overwrite the good cloud copy.
    console.error('Refusing to start: could not load the cloud copy of the data.', e.message);
    process.exit(1);
  }
}
let sync = null;
const app = createApp({ dataDir, password, trustProxy, persistWebsite: cloud ? () => sync.flush() : null, onWrite: () => sync?.schedule(), cloudStatus: cloud ? () => sync.status() : null });
if (cloud) {
  sync = createCloudSync(app.db, cloud, dataDir);
  if (!restored) sync.schedule();
}

if (process.argv.includes('--seed-demo-only')) {
  if (!demoStatus(app.db).present) seedDemo(app.svc);
  console.log('Demo data loaded:', demoStatus(app.db).counts);
  if (sync) { sync.schedule(); await sync.flush(); }
  app.db.close();
  process.exit(0);
}

if (!isLocal && !password) {
  console.warn('WARNING: listening beyond this computer without TAKSA_PASSWORD. Anyone on the network can read and change your data.');
}
app.server.listen(port, host, () => {
  console.log(`Taksa Studios costing is running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  console.log(`Data folder: ${dataDir}`);
});
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  if (sync) {
    const saved = await Promise.race([sync.flush(), new Promise((r) => setTimeout(() => r(false), 25_000))]);
    if (!saved) console.error('Shutting down with changes that were not saved to the cloud.');
  }
  app.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
