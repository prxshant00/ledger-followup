import fs from 'node:fs';
import path from 'node:path';
import { readBackupKey } from './backup-crypto.mjs';

const envPath = path.resolve('.env.pilot.local');
if (fs.existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

const strict = process.argv.includes('--strict');
const asJson = process.argv.includes('--json');

const LOW_COST_MODELS = ['gpt-4.1-nano', 'gpt-4.1-mini', 'gpt-4o-mini', 'gpt-5-nano', 'gpt-5-mini'];

const results = [];
function add(section, key, status, detail) {
  results.push({ section, key, status, detail });
}

// Core
const adminPw = process.env.LEDGER_ADMIN_PASSWORD || '';
if (adminPw.length >= 12) add('Core', 'LEDGER_ADMIN_PASSWORD', 'OK', 'Configured (>= 12 chars)');
else if (adminPw.length > 0) add('Core', 'LEDGER_ADMIN_PASSWORD', 'FAIL', 'Must be at least 12 characters');
else add('Core', 'LEDGER_ADMIN_PASSWORD', 'MISSING', 'Run: npm run pilot:setup');

const masterKey = process.env.LEDGER_MASTER_KEY || '';
const masterBytes = masterKey ? Buffer.from(masterKey, 'base64').length : 0;
if (masterBytes === 32) add('Core', 'LEDGER_MASTER_KEY', 'OK', 'Valid 32-byte base64 key');
else if (masterKey) add('Core', 'LEDGER_MASTER_KEY', 'FAIL', `Decoded to ${masterBytes} bytes (expected 32)`);
else add('Core', 'LEDGER_MASTER_KEY', 'MISSING', 'Run: npm run pilot:setup');

try {
  const backupKey = readBackupKey();
  const reused = backupKey && masterBytes === 32 && backupKey.equals(Buffer.from(masterKey,'base64'));
  add('Recovery', 'LEDGER_BACKUP_KEY', reused ? 'FAIL' : backupKey ? 'OK' : 'MISSING',
    reused ? 'Must differ from LEDGER_MASTER_KEY' : backupKey ? 'Configured (hidden)' : 'Required for encrypted pilot backups; generate an independent 32-byte base64 key');
} catch { add('Recovery', 'LEDGER_BACKUP_KEY', 'FAIL', 'Must be a 32-byte random key in base64'); }

const allowLive = process.env.LEDGER_ALLOW_LIVE === '1';
add('Core', 'LEDGER_ALLOW_LIVE', allowLive ? 'OK' : 'WARN', allowLive ? 'Live delivery ENABLED (1)' : 'Test mode (0) — safe default');

const publicUrl = process.env.LEDGER_PUBLIC_URL || '';
if (!publicUrl) {
  add('Core', 'LEDGER_PUBLIC_URL', 'MISSING', 'Required for live mode (https://your-domain)');
} else {
  try {
    const u = new URL(publicUrl);
    if (u.protocol !== 'https:') add('Core', 'LEDGER_PUBLIC_URL', 'FAIL', 'Must use https://');
    else if (u.pathname !== '/' && u.pathname !== '') add('Core', 'LEDGER_PUBLIC_URL', 'WARN', 'Remove trailing path; use origin only');
    else add('Core', 'LEDGER_PUBLIC_URL', 'OK', u.origin);
  } catch {
    add('Core', 'LEDGER_PUBLIC_URL', 'FAIL', 'Not a valid URL');
  }
}

// Resend (email delivery & inbound replies)
const replyDomain = process.env.LEDGER_REPLY_DOMAIN || '';
if (!replyDomain) add('Resend', 'LEDGER_REPLY_DOMAIN', 'MISSING', 'Verified receiving domain (e.g. reply.example.com)');
else if (/^[a-z0-9.-]+$/i.test(replyDomain)) add('Resend', 'LEDGER_REPLY_DOMAIN', 'OK', replyDomain);
else add('Resend', 'LEDGER_REPLY_DOMAIN', 'FAIL', 'Use a bare hostname with no protocol or path');

const resendKey = process.env.RESEND_API_KEY || '';
add('Resend', 'RESEND_API_KEY', resendKey ? 'OK' : 'MISSING', resendKey ? 'Configured (hidden)' : 'Required for live email');

const resendFrom = process.env.RESEND_FROM || '';
add('Resend', 'RESEND_FROM', resendFrom ? 'OK' : 'MISSING', resendFrom ? resendFrom : 'Example: Ledger <followups@example.com>');

const resendWebhook = process.env.RESEND_WEBHOOK_SECRET || '';
if (!resendWebhook) {
  add('Resend', 'RESEND_WEBHOOK_SECRET', 'MISSING', 'Must begin with whsec_');
} else if (!resendWebhook.startsWith('whsec_') || Buffer.from(resendWebhook.slice(6), 'base64').length < 16) {
  add('Resend', 'RESEND_WEBHOOK_SECRET', 'FAIL', 'Must start with whsec_ and decode to >= 16 bytes');
} else {
  add('Resend', 'RESEND_WEBHOOK_SECRET', 'OK', 'Valid format (hidden)');
}

const alertEmail = process.env.LEDGER_ALERT_EMAIL || '';
if (!alertEmail) add('Resend', 'LEDGER_ALERT_EMAIL', 'WARN', 'Recommended for operational failure alerts');
else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alertEmail)) add('Resend', 'LEDGER_ALERT_EMAIL', 'OK', alertEmail);
else add('Resend', 'LEDGER_ALERT_EMAIL', 'FAIL', 'Invalid email format');

// Zapier / Outgoing Webhooks
const rawHosts = (process.env.LEDGER_WEBHOOK_HOSTS || '')
  .split(',')
  .map((x) => x.trim().toLowerCase())
  .filter(Boolean);
if (rawHosts.length === 0) {
  add('Zapier / Webhooks', 'LEDGER_WEBHOOK_HOSTS', 'MISSING', 'Add hooks.zapier.com for Zapier outgoing events');
} else {
  const invalid = rawHosts.filter((h) => !/^[a-z0-9.-]+$/i.test(h) || /^\d+(?:\.\d+)*$/.test(h));
  if (invalid.length > 0) {
    add('Zapier / Webhooks', 'LEDGER_WEBHOOK_HOSTS', 'FAIL', `Use exact hostnames only (no protocol/port/path): ${invalid.join(', ')}`);
  } else {
    const hasZapier = rawHosts.includes('hooks.zapier.com');
    add(
      'Zapier / Webhooks',
      'LEDGER_WEBHOOK_HOSTS',
      hasZapier ? 'OK' : 'WARN',
      hasZapier
        ? `Allowlisted: ${rawHosts.join(', ')}`
        : `Allowlisted: ${rawHosts.join(', ')} (add hooks.zapier.com to enable Zapier Catch Raw Hook)`
    );
  }
}

// Low-cost OpenAI / Free local AI (Optional enquiry suggestions)
const openaiKey = process.env.OPENAI_API_KEY || '';
const openaiModel = process.env.OPENAI_MODEL || '';
const freeAi = process.env.LEDGER_FREE_AI === '1';
if (openaiKey && openaiModel) {
  add('AI Suggestions', 'OPENAI_API_KEY', 'OK', 'Configured (hidden)');
  const isLowCost = LOW_COST_MODELS.some((m) => openaiModel.toLowerCase().startsWith(m));
  add(
    'AI Suggestions',
    'OPENAI_MODEL',
    isLowCost ? 'OK' : 'WARN',
    isLowCost
      ? `${openaiModel} (low-cost tier)`
      : `${openaiModel} (consider gpt-4.1-nano or gpt-4.1-mini to keep costs low)`
  );
} else if (freeAi) {
  add('AI Suggestions', 'LEDGER_FREE_AI', 'OK', 'local-free enabled ($0 built-in triage, no API key required)');
} else {
  add('AI Suggestions', 'LEDGER_FREE_AI / OPENAI_API_KEY', 'OPTIONAL', 'Disabled. Set LEDGER_FREE_AI=1 or add OPENAI_API_KEY');
}

const smtpUser = process.env.SMTP_USER || '';
const smtpPass = process.env.SMTP_PASS || '';
const smtpConfigured = Boolean(smtpUser.trim() && smtpPass.trim());
if (smtpConfigured) {
  add('SMTP Relay (optional)', 'SMTP_USER', 'OK', `${smtpUser} (${process.env.SMTP_HOST || 'smtp.gmail.com'}:${process.env.SMTP_PORT || '465'})`);
  add('SMTP Relay (optional)', 'SMTP_PASS', 'OK', 'Configured (hidden)');
} else {
  add('SMTP Relay (optional)', 'SMTP_USER / SMTP_PASS', 'OPTIONAL', 'Alternative to Resend for live testing via Gmail App Password');
}

const resendReady = Boolean(
  resendKey &&
  resendFrom &&
  resendWebhook.startsWith('whsec_') &&
  Buffer.from(resendWebhook.slice(6), 'base64').length >= 16 &&
  /^[a-z0-9.-]+$/i.test(replyDomain)
);
const liveReady =
  allowLive &&
  (resendReady || smtpConfigured) &&
  publicUrl.startsWith('https://') &&
  adminPw.length >= 12 &&
  masterBytes === 32;

const hasFail = results.some((r) => r.status === 'FAIL');
const hasMissing = results.some((r) => r.status === 'MISSING');

if (asJson) {
  console.log(JSON.stringify({ envFilePresent: fs.existsSync(envPath), liveReady, checks: results }, null, 2));
} else {
  console.log(`\nLedger Configuration Check (${fs.existsSync(envPath) ? '.env.pilot.local loaded' : 'no .env.pilot.local found'})`);
  console.log('='.repeat(70));
  let currentSection = '';
  for (const r of results) {
    if (r.section !== currentSection) {
      currentSection = r.section;
      console.log(`\n[${currentSection}]`);
    }
    const pad = r.status.padEnd(8);
    console.log(`  ${pad} ${r.key} — ${r.detail}`);
  }
  console.log('\n' + '-'.repeat(70));
  console.log(`Live email ready: ${liveReady ? `YES (${resendReady ? 'Resend' : 'SMTP relay'})` : 'NO (running safely in test mode)'}`);
  console.log(`Zapier outgoing ready: ${rawHosts.includes('hooks.zapier.com') ? 'YES (hooks.zapier.com allowlisted)' : 'NO (add hooks.zapier.com to LEDGER_WEBHOOK_HOSTS)'}`);
  console.log(`AI suggestions enabled: ${openaiKey && openaiModel ? `YES (${openaiModel})` : freeAi ? 'YES (local-free · $0)' : 'NO'}`);
  console.log('');
}

if (hasFail || (strict && (!liveReady || hasMissing))) {
  process.exit(1);
}
