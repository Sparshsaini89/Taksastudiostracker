// Password protection as used when hosted (Render): sign-in, secure cookie, lockout, sign-out.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

const dataDir = mkdtempSync(join(tmpdir(), 'taksa-auth-'));
const PASSWORD = 'correct horse battery';
let app, base;

before(async () => {
  app = createApp({ dataDir, password: PASSWORD, trustProxy: true });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(async () => { await new Promise((r) => app.server.close(r)); app.db.close(); rmSync(dataDir, { recursive: true, force: true }); });

const login = (password, ip = '203.0.113.1') => fetch(base + '/api/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'taksa', 'X-Forwarded-For': ip, 'X-Forwarded-Proto': 'https' },
  body: JSON.stringify({ password }),
});

test('health check is public, data is not', async () => {
  assert.equal((await fetch(base + '/healthz')).status, 200);
  assert.equal((await fetch(base + '/api/products')).status, 401);
});

test('correct password gives a Secure HttpOnly cookie that works, sign-out ends it', async () => {
  const res = await login(PASSWORD);
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  const session = cookie.split(';')[0];
  assert.equal((await fetch(base + '/api/products', { headers: { cookie: session } })).status, 200);
  const out = await fetch(base + '/api/logout', { method: 'POST', headers: { cookie: session, 'X-Requested-With': 'taksa' } });
  assert.equal(out.status, 200);
  assert.equal((await fetch(base + '/api/products', { headers: { cookie: session } })).status, 401);
});

test('10 wrong passwords lock that client out, others can still sign in', async () => {
  const ip = '198.51.100.7';
  const wrong = await Promise.all(Array.from({ length: 10 }, () => login('nope', ip)));
  assert.ok(wrong.every((r) => r.status === 401));
  assert.equal((await login(PASSWORD, ip)).status, 429);
  assert.equal((await login(PASSWORD, '198.51.100.8')).status, 200);
});
