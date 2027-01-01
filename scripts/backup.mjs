import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, readdirSync, statSync, unlinkSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

process.umask(0o077);
const source = process.env.LEDGER_DB_PATH || path.resolve('data/followup.db');
const destination = process.env.LEDGER_BACKUP_DIR || path.resolve('backups');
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
  console.log('Verified backup completed:', target);
}

if (process.argv.includes('--health')) {
  const recent = readdirSync(destination).some(name =>
    names.test(name) && Date.now() - statSync(path.join(destination, name)).mtimeMs < 26 * 3600000);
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
