import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { spawnSync } from 'node:child_process';

const envFile = path.resolve('.env.pilot.local');

function readEnvMap() {
  const map = new Map();
  if (!fs.existsSync(envFile)) return map;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    if (!line || line.trim().startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) map.set(line.slice(0, i).trim(), line.slice(i + 1));
  }
  return map;
}

function writeEnvMap(map) {
  const lines = [];
  for (const [k, v] of map.entries()) lines.push(`${k}=${v}`);
  fs.writeFileSync(envFile, lines.join('\n') + '\n', { mode: 0o600 });
}

const rl = readline.createInterface({ input, output });
const env = readEnvMap();

async function askOptional(key, label, validate) {
  const existing = env.get(key) || '';
  const hint = existing ? '(already set — press Enter to keep)' : '(press Enter to skip)';
  while (true) {
    const raw = (await rl.question(`${label} ${hint}: `)).trim();
    if (!raw) return;
    if (validate) {
      const err = validate(raw);
      if (err) {
        console.log(`  ! ${err}`);
        continue;
      }
    }
    env.set(key, raw);
    return;
  }
}

console.log('\nLedger Unified Integration Setup (.env.pilot.local)');
console.log('Press Enter on any prompt to keep its existing value or skip it.\n');

try {
  console.log('[1/4] Public Host (HTTPS)');
  await askOptional('LEDGER_PUBLIC_URL', 'LEDGER_PUBLIC_URL (e.g. https://ledger.example.com)', (v) => {
    try {
      const u = new URL(v);
      return u.protocol === 'https:' ? null : 'Must start with https://';
    } catch {
      return 'Invalid URL';
    }
  });

  console.log('\n[2/4] Resend (Free Tier — email, replies, webhooks)');
  await askOptional('LEDGER_REPLY_DOMAIN', 'LEDGER_REPLY_DOMAIN (e.g. reply.example.com)', (v) =>
    /^[a-z0-9.-]+$/i.test(v) ? null : 'Use a bare hostname with no https:// or path'
  );
  await askOptional('RESEND_API_KEY', 'RESEND_API_KEY (re_...)');
  await askOptional('RESEND_FROM', 'RESEND_FROM (e.g. Ledger <followups@example.com>)');
  await askOptional('RESEND_WEBHOOK_SECRET', 'RESEND_WEBHOOK_SECRET (whsec_...)', (v) =>
    v.startsWith('whsec_') ? null : 'Must begin with whsec_'
  );
  await askOptional('LEDGER_ALERT_EMAIL', 'LEDGER_ALERT_EMAIL (admin failure alerts)', (v) =>
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : 'Invalid email format'
  );

  console.log('\n[3/4] Zapier / Outgoing Webhook Hosts');
  if (!env.get('LEDGER_WEBHOOK_HOSTS')) env.set('LEDGER_WEBHOOK_HOSTS', 'hooks.zapier.com');
  await askOptional('LEDGER_WEBHOOK_HOSTS', `LEDGER_WEBHOOK_HOSTS (current: ${env.get('LEDGER_WEBHOOK_HOSTS')})`, (v) => {
    const hosts = v.split(',').map((x) => x.trim()).filter(Boolean);
    return hosts.every((h) => /^[a-z0-9.-]+$/i.test(h)) ? null : 'Comma-separated bare hostnames only';
  });

  console.log('\n[4/4] Low-Cost OpenAI (Optional enquiry summary/draft)');
  if (!env.get('OPENAI_MODEL')) env.set('OPENAI_MODEL', 'gpt-4.1-nano');
  await askOptional('OPENAI_MODEL', `OPENAI_MODEL (current: ${env.get('OPENAI_MODEL')}; low-cost: gpt-4.1-nano, gpt-4.1-mini)`);
  await askOptional('OPENAI_API_KEY', 'OPENAI_API_KEY (sk-...)');

  if (!env.has('LEDGER_ALLOW_LIVE')) env.set('LEDGER_ALLOW_LIVE', '0');

  writeEnvMap(env);
  console.log('\nSaved .env.pilot.local (file mode 0600). Live mode was NOT auto-enabled.\n');
} finally {
  rl.close();
}

spawnSync(process.execPath, ['scripts/check-config.mjs'], { stdio: 'inherit' });
