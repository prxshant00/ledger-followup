import assert from 'node:assert/strict';
import { randomBytes, createCipheriv } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync, symlinkSync, statSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const dir = mkdtempSync(join(tmpdir(), 'ledger-smoke-'));
const origin = 'https://workspace.example.test';
const database = join(dir, 'ledger.db');
const restored = join(dir, 'restored.db');
const backupDir = join(dir, 'backups');
const offhost = join(dir, 'simulated-remote');
mkdirSync(offhost);
const env = {
  NODE_ENV: 'production', LEDGER_PUBLIC_URL: origin, LEDGER_ALLOW_LIVE: '0',
  LEDGER_ADMIN_PASSWORD: randomBytes(24).toString('base64url'),
  LEDGER_MASTER_KEY: randomBytes(32).toString('base64'),
  LEDGER_DB_PATH: database, LEDGER_BACKUP_DIR: backupDir,
  LEDGER_BACKUP_KEY: randomBytes(32).toString('base64'), LEDGER_OFFHOST_BACKUP_DIR: offhost,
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
  const backupKey=env.LEDGER_BACKUP_KEY;
  // Standalone legacy local snapshot remains restorable, but must not satisfy encrypted health.
  delete env.LEDGER_BACKUP_KEY; delete env.LEDGER_OFFHOST_BACKUP_DIR;
  run('backup.mjs');
  const legacy=join(backupDir,readdirSync(backupDir).find(name=>name.endsWith('.db')));
  env.LEDGER_BACKUP_KEY=backupKey; env.LEDGER_OFFHOST_BACKUP_DIR=offhost;
  assert.throws(()=>run('backup.mjs','--health'));
  run('backup.mjs');
  run('backup.mjs', '--health');
  const snapshots = readdirSync(backupDir).filter(name => name.endsWith('.db.enc'));
  assert.equal(snapshots.length, 1);
  const snapshot = join(backupDir, snapshots[0]);
  assert.equal(statSync(snapshot).mode & 0o077, 0);
  const copies = readdirSync(offhost);
  assert.equal(copies.length, 1);
  const sealed = join(offhost, copies[0]);
  assert.ok(sealed.endsWith('.db.enc'));
  assert.equal(statSync(sealed).mode & 0o077, 0);
  assert.deepEqual(readFileSync(sealed),readFileSync(snapshot));
  assert.notEqual(readFileSync(sealed).subarray(0,16).toString(), 'SQLite format 3\0');
  const broken=join(dir,'corrupt.db.enc'), failed=join(dir,'failed.db');
  const ciphertext=readFileSync(sealed); ciphertext[ciphertext.length-1]^=1;
  writeFileSync(broken,ciphertext);
  assert.throws(()=>run('restore.mjs',broken,failed));
  assert.equal(existsSync(failed),false);
  assert.throws(()=>execFileSync(process.execPath,[resolve('scripts','restore.mjs'),sealed,failed],
    {...opts,env:{...env,LEDGER_BACKUP_KEY:randomBytes(32).toString('base64')}}));
  assert.equal(existsSync(failed),false);
  // Health must reject named-but-empty, corrupted, wrong-key and symlinked archives.
  const invalidLocal=join(dir,'invalid-local'), invalidRemote=join(dir,'invalid-remote');
  mkdirSync(invalidLocal); mkdirSync(invalidRemote);
  const fakeName=snapshots[0];
  writeFileSync(join(invalidLocal,fakeName),'');
  writeFileSync(join(invalidRemote,fakeName),readFileSync(sealed));
  const health=(overrides)=>execFileSync(process.execPath,[resolve('scripts','backup.mjs'),'--health'],
    {...opts,env:{...env,...overrides}});
  assert.throws(()=>health({LEDGER_BACKUP_DIR:invalidLocal,LEDGER_OFFHOST_BACKUP_DIR:invalidRemote}));
  writeFileSync(join(invalidLocal,fakeName),ciphertext);
  assert.throws(()=>health({LEDGER_BACKUP_DIR:invalidLocal,LEDGER_OFFHOST_BACKUP_DIR:invalidRemote}));
  writeFileSync(join(invalidLocal,fakeName),readFileSync(snapshot));
  writeFileSync(join(invalidRemote,fakeName),ciphertext);
  assert.throws(()=>health({LEDGER_BACKUP_DIR:invalidLocal,LEDGER_OFFHOST_BACKUP_DIR:invalidRemote}));
  assert.throws(()=>health({LEDGER_BACKUP_KEY:randomBytes(32).toString('base64')}));
  const alias=join(dir,'local-alias');
  symlinkSync(backupDir,alias,'junction');
  assert.throws(()=>health({LEDGER_OFFHOST_BACKUP_DIR:alias}));
  rmSync(join(invalidLocal,fakeName));
  symlinkSync(snapshot,join(invalidLocal,fakeName));
  assert.throws(()=>health({LEDGER_BACKUP_DIR:invalidLocal,LEDGER_OFFHOST_BACKUP_DIR:''}));

  // Losing the remote directory must not prevent a local encrypted backup. Once it
  // returns, the next run must publish matching valid ciphertext and report healthy.
  const outageLocal=join(dir,'outage-local'), outageRemote=join(dir,'outage-remote');
  const outageEnv={...env,LEDGER_BACKUP_DIR:outageLocal,LEDGER_OFFHOST_BACKUP_DIR:outageRemote};
  const outageBackup=()=>execFileSync(process.execPath,[resolve('scripts','backup.mjs')],{...opts,env:outageEnv});
  assert.throws(outageBackup);
  const outageArchives=readdirSync(outageLocal).filter(name=>name.endsWith('.db.enc'));
  assert.equal(outageArchives.length,1);
  health({LEDGER_BACKUP_DIR:outageLocal,LEDGER_OFFHOST_BACKUP_DIR:''});
  assert.throws(()=>health({LEDGER_BACKUP_DIR:outageLocal,LEDGER_OFFHOST_BACKUP_DIR:outageRemote}));
  mkdirSync(outageRemote);
  outageBackup();
  const recoveredCopies=readdirSync(outageRemote);
  assert.equal(recoveredCopies.length,1);
  assert.deepEqual(readFileSync(join(outageRemote,recoveredCopies[0])),readFileSync(join(outageLocal,recoveredCopies[0])));
  health({LEDGER_BACKUP_DIR:outageLocal,LEDGER_OFFHOST_BACKUP_DIR:outageRemote});
  await stop();
  run('restore.mjs', sealed, restored);
  // Restore the authenticated envelope used by the other draft as well.
  const legacyHeader=Buffer.concat([Buffer.from('LDGRBK01'),randomBytes(12)]);
  const legacyCipher=createCipheriv('aes-256-gcm',Buffer.from(backupKey,'base64'),legacyHeader.subarray(8));
  legacyCipher.setAAD(legacyHeader);
  const legacyEnvelope=join(dir,'legacy-envelope.db.enc');
  writeFileSync(legacyEnvelope,Buffer.concat([legacyHeader,legacyCipher.update(readFileSync(legacy)),legacyCipher.final(),legacyCipher.getAuthTag()]),{mode:0o600});
  const oldEncryptedRestore=join(dir,'legacy-encrypted-restored.db');
  run('restore.mjs',legacyEnvelope,oldEncryptedRestore);
  assert.ok(existsSync(oldEncryptedRestore));
  const legacyRestored=join(dir,'legacy-restored.db');
  run('restore.mjs',legacy,legacyRestored);
  assert.ok(existsSync(legacyRestored));
  assert.throws(() => run('restore.mjs', snapshot, restored), /new database path/);
  await start(restored);
  await api('/businesses', undefined, 401);
  await api('/v1/leads', undefined, 401, auth);
  await api('/client/activate', { email: 'member@example.com', token: invite.token, password: 'test-only-password' }, 400);
  await login();
  const leads = await api(base + '/leads');
  assert.equal(leads.length, 1);
  assert.equal(leads[0].name, lead.name);
  await stop();
  console.log('Production smoke passed including local/encrypted backup, tamper and wrong-key rejection, restore, access revocation and shutdown.');
} finally {
  if (child && child.exitCode === null) { child.kill('SIGKILL'); await exit; }
  rmSync(dir, { recursive: true, force: true });
}
