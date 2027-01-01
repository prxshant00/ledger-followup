import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync, symlinkSync, statSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const dir = mkdtempSync(join(tmpdir(), 'ledger-smoke-'));
const origin = 'https://workspace.example.test';
const database = join(dir, 'ledger.db');
const restored = join(dir, 'restored.db');
const backupDir = join(dir, 'backups');
const env = {
  NODE_ENV: 'production', LEDGER_PUBLIC_URL: origin, LEDGER_ALLOW_LIVE: '0',
  LEDGER_ADMIN_PASSWORD: randomBytes(24).toString('base64url'),
  LEDGER_MASTER_KEY: randomBytes(32).toString('base64'),
  LEDGER_DB_PATH: database, LEDGER_BACKUP_DIR: backupDir,
};
const opts = { env, cwd: dir, timeout: 20000, stdio: 'pipe' };
const run = (name, ...args) => execFileSync(process.execPath, [resolve('scripts',name), ...args], opts);
let url, child, exit, cookie = '';
async function start(file) {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = String(socket.address().port);
  await new Promise(resolve => socket.close(resolve));
  url = 'http://127.0.0.1:' + port;
  child = spawn(process.execPath, [resolve('dist/server/server/index.js')], {
    cwd: dir, env: { ...env, PORT: port, LEDGER_DB_PATH: file }, stdio: 'inherit',
  });
  exit = once(child, 'exit');
  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    const ready = await fetch(url + '/api/health', {signal: AbortSignal.timeout(1500)}).catch(() => null);
    if (ready?.ok && (await ready.json()).ok) return;
    await sleep(100);
  }
  throw new Error('Server did not become ready');
}
async function stop() {
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
  try { assert.deepEqual(await exit, [0, null]); } finally { clearTimeout(timer); }
  child = undefined;
}
async function api(path, data, status = 200, headers = {}) {
  const r = await fetch(url + '/api' + path, {
    method: data ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie, ...headers },
    body: JSON.stringify(data), signal: AbortSignal.timeout(5000),
  });
  assert.equal(r.status, status, path);
  if (path === '/pilot/login') {
    const session = r.headers.get('set-cookie');
    for (const flag of ['Secure', 'HttpOnly', 'SameSite=Strict']) assert.ok(session.includes(flag));
    cookie = session.split(';')[0];
  }
  return r.json();
}
const login = () => api('/pilot/login', { password: env.LEDGER_ADMIN_PASSWORD });
try {
  // Expose only the built assets and blueprints. Never load a developer's private .env file.
  for (const name of ['dist', 'n8n']) symlinkSync(resolve(name), join(dir, name), 'junction');
  await start(database);
  const home = await fetch(url);
  assert.match(await home.text(), /\/assets\/.*\.js/);
  assert.ok(home.headers.has('content-security-policy'));
  await api('/businesses', undefined, 401);
  await login();
  const { id } = await api('/businesses', { name: 'Restore check' }, 201);
  const base = '/pilot/businesses/' + id;
  await api(base + '/live', { live: true }, 503);
  await api(base + '/blueprints/n8n-quote');
  const { key } = await api(base + '/key', {}, 201);
  const auth = { Authorization: 'Bearer ' + key, 'Idempotency-Key': 'fixture-lead-01' };
  const lead = { name: 'Example', email: 'test@example.com', service: 'Repair', source: 'smoke', consent: false };
  await api('/v1/leads', lead, 201, auth);
  await api('/v1/leads', lead, 201, auth);
  const invite = await api(base + '/members', { email: 'member@example.com' }, 201);
  run('backup.mjs');
  run('backup.mjs', '--health');
  const snapshots = readdirSync(backupDir).filter(name => name.endsWith('.db'));
  assert.equal(snapshots.length, 1);
  const snapshot = join(backupDir, snapshots[0]);
  assert.equal(statSync(snapshot).mode & 0o077, 0);
  const backupKey=randomBytes(32).toString('base64');
  env.LEDGER_BACKUP_KEY=backupKey;
  assert.throws(() => run('backup.mjs','--health')); // plaintext is insufficient when encryption is configured
  run('backup.mjs');
  run('backup.mjs','--health');
  const encryptedSnapshots=readdirSync(backupDir).filter(name=>name.endsWith('.db.enc'));
  assert.equal(encryptedSnapshots.length,1);
  const sealed=join(backupDir,encryptedSnapshots[0]);
  assert.equal(statSync(sealed).mode & 0o077,0);
  assert.equal(readFileSync(sealed).subarray(0,8).toString(),'LDGRBK01');
  const damaged=join(dir,'damaged.db.enc');
  const bytes=readFileSync(sealed);
  bytes[bytes.length-1]^=1;
  writeFileSync(damaged,bytes,{mode:0o600});
  assert.throws(()=>run('restore.mjs',damaged,restored),/authentication failed/);
  assert.equal(existsSync(restored),false);
  env.LEDGER_BACKUP_KEY=randomBytes(32).toString('base64');
  assert.throws(()=>run('restore.mjs',sealed,restored),/authentication failed/);
  assert.equal(existsSync(restored),false);
  env.LEDGER_BACKUP_KEY=backupKey;

  await stop();
  run('restore.mjs', sealed, restored);
  assert.throws(() => run('restore.mjs', snapshot, restored), /new database path/);
  const legacy=join(dir,'legacy-restored.db');
  run('restore.mjs',snapshot,legacy);
  assert.ok(existsSync(legacy));
  await start(restored);
  await api('/businesses', undefined, 401);
  await api('/v1/leads', undefined, 401, auth);
  await api('/client/activate', { email: 'member@example.com', token: invite.token, password: 'test-only-password' }, 400);
  await login();
  const leads = await api(base + '/leads');
  assert.equal(leads.length, 1);
  assert.equal(leads[0].name, lead.name);
  await stop();
  console.log('Production smoke passed including encrypted and legacy backup, tampering and wrong-key rejection, restore, access revocation and shutdown.');
} finally {
  if (child && child.exitCode === null) { child.kill('SIGKILL'); await exit; }
  rmSync(dir, { recursive: true, force: true });
}
