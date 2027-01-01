import { DatabaseSync, backup } from 'node:sqlite';
import { existsSync, linkSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readBackupKey, openBackup } from './backup-crypto.mjs';

process.umask(0o077);
const [, , source, target] = process.argv;
if (!source || !target) throw new Error('Usage: node scripts/restore.mjs SNAPSHOT NEW_DATABASE');
const suffixes = ['', '-wal', '-shm', '-journal'];
if (suffixes.some(s => existsSync(target + s))) throw new Error('Choose a new database path.');
const temp = path.join(path.dirname(target), '.' + randomUUID() + '.partial');
const decrypted = temp + '.decrypted';
try {
  if (source.endsWith('.enc')) await openBackup(source, decrypted, readBackupKey());
  const original = new DatabaseSync(source.endsWith('.enc') ? decrypted : source, { readOnly: true });
  try { await backup(original, temp); } finally { original.close(); }
  const db = new DatabaseSync(temp);
  try {
    db.exec('PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE');
    // Older snapshots can predate client accounts. Never restore an active login or resend work.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='client_members'").get()) {
      db.exec(`DELETE FROM client_sessions;
        UPDATE client_members SET password_hash=NULL, invitation_hash=NULL, invitation_expires=NULL;`);
    }
    db.exec(`DELETE FROM pilot_sessions;
      UPDATE pilot_keys SET revoked=1;
      UPDATE pilot_settings SET live=0;
      UPDATE pilot_deliveries SET state='blocked',error='Restored snapshot. Reconcile with provider before resending.'
        WHERE state IN ('approved','retry','sending','queued','awaiting_approval');
      UPDATE pilot_events SET state='blocked' WHERE state IN ('pending','sending','retry');
      UPDATE pilot_notices SET state='blocked' WHERE state='pending';
      UPDATE pilot_alert_mail SET state='blocked' WHERE state='pending';
      UPDATE pilot_zapier_config SET mcp_enabled=0;
      COMMIT;`);
    if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get() ||
        !db.prepare('SELECT 1 FROM app_state LIMIT 1').get()) throw new Error('Restore verification failed');
  } finally { db.close(); }
  linkSync(temp, target); // Publish atomically without replacing any existing database.
  console.log('Restored in test mode. Review contacts, integrations, access and deliveries before going live.');
} finally {
  for (const suffix of suffixes) {
    rmSync(temp + suffix, { force: true });
    rmSync(decrypted + suffix, { force: true });
  }
}
