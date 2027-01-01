import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, readdirSync, statSync, unlinkSync, renameSync, rmSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { backupKey, encryptSnapshot, verifyEncryptedSnapshot } from './backup-crypto.mjs';

process.umask(0o077);
const source = process.env.LEDGER_DB_PATH || path.resolve('data/followup.db');
const destination = process.env.LEDGER_BACKUP_DIR || path.resolve('backups');
const offhost = process.env.LEDGER_OFFHOST_BACKUP_DIR;
if (offhost && (!path.isAbsolute(offhost) || !statSync(offhost).isDirectory()))
  throw new Error('LEDGER_OFFHOST_BACKUP_DIR must be an existing absolute directory.');
const key = offhost ? backupKey() : null;
if (offhost && path.resolve(offhost) === path.resolve(destination))
  throw new Error('Off-host and local backup directories must be different.');
const names = /^ledger-\d{4}-\d\d-\d\dT[\d-]+Z\.db$/;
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
  const target = path.join(destination, 'ledger-' + new Date().toISOString().replace(/[:.]/g, '-') + '.db');
  const temp = path.join(destination, '.' + randomUUID() + '.partial');
  try {
    const db = new DatabaseSync(source, { readOnly: true });
    try { await backup(db, temp); } finally { db.close(); }
    check(temp);
    renameSync(temp, target);
  } finally {
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(temp + suffix, { force: true });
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
async function replicateBackup(target) {
  if (!offhost) return;
  if (realpathSync(offhost) === realpathSync(destination)) throw new Error('Backup directories must be different.');
  const sealed = path.join(offhost, '.' + randomUUID() + '.partial');
  try {
    await encryptSnapshot(target, sealed, key);
    await verifyEncryptedSnapshot(target, sealed, key);
    renameSync(sealed, path.join(offhost, path.basename(target) + '.enc'));
    console.log('Verified encrypted backup copied to configured remote destination.');
  } finally { rmSync(sealed, { force: true }); }
}

if (process.argv.includes('--health')) {
  const recent = readdirSync(destination).some(name =>
    names.test(name) && Date.now() - statSync(path.join(destination, name)).mtimeMs < 26 * 3600000);
  const remoteRecent = !offhost || readdirSync(offhost).some(name =>
    name.endsWith('.enc') && names.test(name.slice(0,-4)) &&
    Date.now() - statSync(path.join(offhost, name)).mtimeMs < 26 * 3600000);
  if (!recent || !remoteRecent) process.exitCode = 1;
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
