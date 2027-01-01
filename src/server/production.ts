import path from 'node:path';
import type { AppDatabase } from './db.js';
import { decryptSecret, liveReady, resendConfigured } from './pilot-core.js';

export function validateProduction() {
  const env = process.env;
  const invalid = new Set<string>();
  const password = env.LEDGER_ADMIN_PASSWORD || '';
  if (password.trim().length < 12 || password.length > 1024) invalid.add('LEDGER_ADMIN_PASSWORD');
  const key = env.LEDGER_MASTER_KEY || '';
  const decoded = Buffer.from(key, 'base64');
  if (decoded.length !== 32 || decoded.toString('base64').replace(/=+$/, '') !== key.replace(/=$/, ''))
    invalid.add('LEDGER_MASTER_KEY');
  const raw = env.LEDGER_PUBLIC_URL || '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || (raw !== url.origin && raw !== url.origin + '/'))
      invalid.add('LEDGER_PUBLIC_URL');
    if (env.LEDGER_HOST && url.host !== env.LEDGER_HOST.toLowerCase()) invalid.add('LEDGER_HOST');
  } catch { invalid.add('LEDGER_PUBLIC_URL'); }
  if (!path.isAbsolute(env.LEDGER_DB_PATH || '')) invalid.add('LEDGER_DB_PATH');
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) invalid.add('PORT');
  for (const flag of ['LEDGER_ALLOW_LIVE', 'LEDGER_TRUST_PROXY']) {
    if (env[flag] !== undefined && !['0', '1'].includes(env[flag]!)) invalid.add(flag);
  }
  if (env.LEDGER_ALLOW_LIVE === '1') {
    if (!liveReady()) invalid.add('live delivery configuration');
    if (resendConfigured()) {
      if (!env.RESEND_API_KEY?.trim() || !env.RESEND_FROM?.trim()) invalid.add('Resend credentials');
    } else {
      const smtpPort = Number(env.SMTP_PORT || 465);
      if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) invalid.add('SMTP_PORT');
    }
  }
  if (invalid.size) throw new Error('Invalid production configuration: ' + [...invalid].join(', '));
}

export function verifyStorage(db: AppDatabase) {
  if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok')
    throw new Error('Database integrity check failed');
  try {
    const secrets = db.prepare(`SELECT hook_secret AS value FROM pilot_settings WHERE hook_secret IS NOT NULL
      UNION ALL SELECT mcp_url_enc FROM pilot_zapier_config WHERE mcp_url_enc IS NOT NULL`);
    for (const row of secrets.iterate()) decryptSecret(String(row.value));
  } catch {
    throw new Error('Cannot decrypt stored integrations. Check LEDGER_MASTER_KEY before restarting.');
  }
}

export function cleanupExpired(db: AppDatabase) {
  const now = Date.now();
  db.prepare('DELETE FROM pilot_sessions WHERE expires<=?').run(now);
  db.prepare('DELETE FROM client_sessions WHERE expires<=?').run(now);
  db.prepare('DELETE FROM pilot_limits WHERE expires<=?').run(Math.floor(now / 1000));
  // Keep a small tombstone so old retries cannot recreate or reapply an action.
  // Full cached responses may include personal information.
  db.prepare(`UPDATE pilot_requests SET status=410,body='{"error":"Idempotency replay window expired."}'
    WHERE status<>410 AND created_at<=?`).run(new Date(now-30*86400000).toISOString());
}

// Readiness remains false until the first successful cycle and after a failed cycle.
export function schedulerHealth() {
  let lastSuccess = 0;
  return {
    complete(ok: boolean) { lastSuccess = ok ? Date.now() : 0; },
    ready() { return lastSuccess > 0 && Date.now() - lastSuccess < 5 * 60_000; },
  };
}
