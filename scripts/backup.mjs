import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, readdirSync, statSync, unlinkSync, renameSync, rmSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { readBackupKey, sealBackup } from './backup-crypto.mjs';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

process.umask(0o077);
const source = process.env.LEDGER_DB_PATH || path.resolve('data/followup.db');
const destination = process.env.LEDGER_BACKUP_DIR || path.resolve('backups');
const names = /^ledger-\d{4}-\d\d-\d\dT[\d-]+Z\.db(?:\.enc)?$/;
const key = readBackupKey();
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
  // Do not expose a plaintext database on a directory that may be synced off-host.
  const work = key ? mkdtempSync(path.join(tmpdir(), 'ledger-backup-')) : null;
  const temp = work ? path.join(work, 'snapshot.db') : sealed;
  try {
    const db = new DatabaseSync(source, { readOnly: true });
    try { await backup(db, temp); } finally { db.close(); }
    check(temp);
    if (key) await sealBackup(temp, sealed, key);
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
  console.log('Verified backup completed:', target);
}

if (process.argv.includes('--health')) {
  const recent = readdirSync(destination).some(name =>
    names.test(name) && (!key || name.endsWith('.enc')) && Date.now() - statSync(path.join(destination, name)).mtimeMs < 26 * 3600000);
  if (!recent) process.exitCode = 1;
} else if (process.argv.includes('--loop')) {
  for (;;) {
    try {
      await makeBackup();
      await sleep(day);
    } catch (e) {
      console.error('Backup failed. Retrying in five minutes.', e.code || e.name);
      await sleep(300000);
    }
  }
} else {
  await makeBackup();
}
