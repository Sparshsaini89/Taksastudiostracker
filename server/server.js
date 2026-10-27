// Entry point: `npm start`
// Environment: PORT (default 4317), HOST (default 127.0.0.1 — this machine only),
// TAKSA_DATA_DIR (default ./data), TAKSA_PASSWORD (optional sign-in password).
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { seedDemo, demoStatus } from './demo.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const dataDir = resolve(arg('data') || process.env.TAKSA_DATA_DIR || join(root, 'data'));
const port = Number(arg('port') || process.env.PORT || 4317);
const host = process.env.HOST || '127.0.0.1';
const password = process.env.TAKSA_PASSWORD || null;

const app = createApp({ dataDir, password });

if (process.argv.includes('--seed-demo-only')) {
  if (!demoStatus(app.db).present) seedDemo(app.svc);
  console.log('Demo data loaded:', demoStatus(app.db).counts);
  app.db.close();
  process.exit(0);
}

if (host !== '127.0.0.1' && host !== 'localhost' && !password) {
  console.warn('WARNING: listening beyond this computer without TAKSA_PASSWORD. Anyone on the network can read and change your data.');
}
app.server.listen(port, host, () => {
  console.log(`Taksa Studios costing is running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  console.log(`Data folder: ${dataDir}`);
});
const stop = () => { app.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
