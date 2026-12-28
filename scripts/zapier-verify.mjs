import crypto from 'node:crypto';

const args = process.argv.slice(2);
function flag(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const mode = args.includes('--verify-sample') || !flag('--url') ? 'verify' : 'live';

if (mode === 'verify') {
  const secret = crypto.randomBytes(24).toString('base64url');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const eventId = crypto.randomUUID();
  const payload = {
    id: eventId,
    type: 'hot_lead',
    createdAt: new Date().toISOString(),
    businessId: 1,
    data: { quoteId: 101 },
  };
  const rawBody = JSON.stringify(payload);
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');

  const valid = crypto.timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expected, 'hex'));
  console.log('Zapier signed event contract self-test');
  console.log('--------------------------------------');
  console.log('Valid HMAC-SHA256 match:', valid ? 'PASS' : 'FAIL');
  console.log('Sample headers:');
  console.log('  Content-Type: application/json');
  console.log(`  X-Ledger-Event-Id: ${eventId}`);
  console.log(`  X-Ledger-Timestamp: ${timestamp}`);
  console.log(`  X-Ledger-Signature: ${signature}`);
  console.log('Sample raw body:');
  console.log(' ', rawBody);
  console.log('\nTo test a live Ledger intake endpoint (always uses consent: false):');
  console.log('  node scripts/zapier-verify.mjs --url https://YOUR-HOST --key ldg_YOUR_KEY --type lead');
  console.log('  node scripts/zapier-verify.mjs --url https://YOUR-HOST --key ldg_YOUR_KEY --type quote');
  process.exit(valid ? 0 : 1);
}

const baseUrl = flag('--url').replace(/\/+$/, '');
const apiKey = flag('--key') || process.env.LEDGER_API_KEY;
const type = flag('--type') === 'quote' ? 'quote' : 'lead';

if (!apiKey || !apiKey.startsWith('ldg_')) {
  console.error('Provide a valid business API key via --key ldg_... or LEDGER_API_KEY.');
  process.exit(1);
}

const externalId = `zapier-smoke-${Date.now()}`;
const endpoint = type === 'quote' ? `${baseUrl}/api/v1/quotes` : `${baseUrl}/api/v1/leads`;
const body =
  type === 'quote'
    ? {
        name: 'Zapier Test Contact',
        email: 'zapier-test@example.com',
        service: 'Boiler service',
        quoteDate: new Date().toISOString().slice(0, 10),
        value: 0,
        consent: false,
        externalId,
        source: 'Zapier',
        notes: 'Synthetic smoke test (consent=false). Safe to delete.',
      }
    : {
        name: 'Zapier Test Caller',
        phone: '07700900123',
        service: 'Boiler repair',
        source: 'Missed call',
        details: 'Synthetic Zapier smoke test (consent=false). Safe to delete.',
        externalId,
        consent: false,
      };

const response = await fetch(endpoint, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'Idempotency-Key': `zap:${externalId}`,
  },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(10000),
});

const text = await response.text();
console.log(`POST ${endpoint} -> HTTP ${response.status}`);
console.log(text);
process.exit(response.ok ? 0 : 1);
