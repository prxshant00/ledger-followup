import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, readdirSync, statSync, lstatSync, unlinkSync, renameSync, rmSync, realpathSync, mkdtempSync, createReadStream, copyFileSync, constants, chmodSync, openSync, fsyncSync, closeSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { readBackupKey, encryptSnapshot, verifyEncryptedSnapshot, authenticateEncryptedSnapshot } from './backup-crypto.mjs';

process.umask(0o077);
const source = process.env.LEDGER_DB_PATH || path.resolve('data/followup.db');
const destination = process.env.LEDGER_BACKUP_DIR || path.resolve('backups');
const offhost = process.env.LEDGER_OFFHOST_BACKUP_DIR;
if (offhost && !path.isAbsolute(offhost)) throw new Error('LEDGER_OFFHOST_BACKUP_DIR must be absolute.');
const key = readBackupKey();
if (offhost && !key) throw new Error('LEDGER_BACKUP_KEY is required for off-host backups.');
if (offhost && path.resolve(offhost) === path.resolve(destination))
  throw new Error('Off-host and local backup directories must be different.');
const names = /^ledger-\d{4}-\d\d-\d\dT[\d-]+Z\.db(?:\.enc)?$/;
const day = 86400000;

function check(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get() ||
        !db.prepare('SELECT 1 FROM app_state LIMIT 1').get()) throw new Error('Snapshot verification failed');
    db.prepare('SELECT id FROM businesses LIMIT 1').get();
  } finally { db.close(); }
}

async function makeBackup() {
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  const target = path.join(destination, 'ledger-' + new Date().toISOString().replace(/[:.]/g, '-') + '.db' + (key ? '.enc' : ''));
  const sealed = path.join(destination, '.' + randomUUID() + '.partial');
  const work = key ? mkdtempSync(path.join(tmpdir(), 'ledger-backup-')) : null;
  const temp = work ? path.join(work, 'snapshot.db') : sealed;
  try {
    const db = new DatabaseSync(source, { readOnly: true });
    try { await backup(db, temp); } finally { db.close(); }
    check(temp);
    if (key) {
      await encryptSnapshot(temp, sealed, key);
      await verifyEncryptedSnapshot(temp, sealed, key);
    }
    renameSync(sealed, target);
  } finally {
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(temp + suffix, { force: true });
    rmSync(sealed, { force: true });
    if (work) rmSync(work, { recursive: true, force: true });
  }
  // Only prune completed snapshots after a new one has passed verification.
  for (const name of readdirSync(destination).filter(x => names.test(x))) {
    const file = path.join(destination, name);
    if (path.resolve(file) !== path.resolve(source) && Date.now() - statSync(file).mtimeMs > 14 * day)
      unlinkSync(file);
  }
  console.log('Verified local backup completed:', target);
  return target;
}
async function fileHash(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest();
}
async function replicateBackup(target) {
  if (!offhost) return;
  if (!statSync(offhost).isDirectory() || realpathSync(offhost) === realpathSync(destination))
    throw new Error('Backup directories must be different existing directories.');
  const sealed = path.join(offhost, '.' + randomUUID() + '.partial');
  try {
    // The local snapshot was authenticated against the original SQLite snapshot.
    // Copy ciphertext only; verify the remote bytes before atomically publishing.
    if (!target.endsWith('.enc')) throw new Error('Off-host backups must be encrypted.');
    copyFileSync(target, sealed, constants.COPYFILE_EXCL);
    chmodSync(sealed, 0o600);
    const fd = openSync(sealed, 'r+');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    if (!(await fileHash(target)).equals(await fileHash(sealed))) throw new Error('Encrypted backup copy verification failed.');
    // The local archive may have changed since an earlier failed replication.
    // Authenticate the exact copied archive before publishing it remotely.
    await authenticateEncryptedSnapshot(sealed, key);
    renameSync(sealed, path.join(offhost, path.basename(target)));
    console.log('Verified encrypted backup copied to configured remote destination.');
  } finally { rmSync(sealed, { force: true }); }
}

async function recentBackup(dir, encryptedOnly) {
  try {
    const now = Date.now();
    const latest = readdirSync(dir)
      .filter(name => names.test(name) && name.endsWith('.enc') === encryptedOnly)
      .map(name => ({ file: path.join(dir, name), stat: lstatSync(path.join(dir, name)) }))
      .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)[0];
    if (!latest || !latest.stat.isFile() || latest.stat.size === 0 ||
        latest.stat.mtimeMs > now + 5 * 60000 || now - latest.stat.mtimeMs >= 26 * 3600000) return false;
    if (encryptedOnly) await authenticateEncryptedSnapshot(latest.file, key);
    else check(latest.file);
    return true;
  } catch { return false; }
}
if (process.argv.includes('--health')) {
  let distinct = true;
  try { if (offhost) distinct = realpathSync(offhost) !== realpathSync(destination); }
  catch { distinct = false; }
  if (!distinct || !await recentBackup(destination, Boolean(key)) ||
      (offhost && !await recentBackup(offhost, true))) process.exitCode = 1;
} else if (process.argv.includes('--loop')) {
  let pending = null, nextLocalAt = 0;
  for (;;) {
    try {
      if (Date.now() >= nextLocalAt) {
        pending = await makeBackup();
        nextLocalAt = Date.now() + day;
      }
      if (pending) { await replicateBackup(pending); pending = null; }
      await sleep(Math.max(1000, nextLocalAt - Date.now()));
    } catch (e) {
      console.error('Backup failed. Retrying in five minutes.', e.code || e.name);
      await sleep(300000);
    }
  }
} else {
  await replicateBackup(await makeBackup());
}
