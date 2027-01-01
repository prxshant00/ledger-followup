import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openDatabase } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { encryptSecret, runPilotScheduler, stopDispatch } from '../src/server/pilot-core.js';
import { cleanupExpired, schedulerHealth, validateProduction, verifyStorage } from '../src/server/production.js';

const origin = 'https://ledger.example.test';
const production = {
  LEDGER_ALLOW_LIVE: '0', LEDGER_MASTER_KEY: Buffer.alloc(32, 4).toString('base64'),
  LEDGER_PUBLIC_URL: origin, LEDGER_ADMIN_PASSWORD: 'test-only-admin-password',
  LEDGER_DB_PATH: '/data/ledger.db', LEDGER_HOST: 'ledger.example.test',
  LEDGER_TRUST_PROXY: '0', PORT: '3000',
};
Object.assign(process.env, production);

test('production requires a durable path, credentials, exact HTTPS origin and usable live config', t => {
  const previous = process.env;
  t.after(() => { process.env = previous; });
  process.env = { ...production };
  validateProduction();
  for (const change of [
    { LEDGER_DB_PATH: ':memory:' }, { LEDGER_MASTER_KEY: 'bad-key' }, { LEDGER_ADMIN_PASSWORD: 'short' },
    { LEDGER_PUBLIC_URL: origin + '/other' }, { LEDGER_PUBLIC_URL: 'http://ledger.example.test' },
    { LEDGER_PUBLIC_URL: 'https://admin:password@ledger.example.test' }, { LEDGER_HOST: 'wrong.example.test' },
    { PORT: '65536' }, { LEDGER_ALLOW_LIVE: 'true' }, { LEDGER_ALLOW_LIVE: '1' },
  ]) {
    process.env = { ...production, ...change };
    assert.throws(validateProduction, /Invalid production configuration/);
  }
});

function database() {
  const db = openDatabase(':memory:');
  const app = createApp(db, { pilot: true });
  const zone = new Date().getUTCHours() === 23 ? 'Asia/Kolkata' : 'UTC';
  db.prepare(`INSERT INTO businesses(name,time_zone,sending_hours_start,sending_hours_end,
      follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at)
      VALUES ('Test',?,'00:00','23:59','[0]',0,'Quote for {service}','Hi {name}, about {service}','Hi {name}',datetime('now'),datetime('now'))`).run(zone);
  return { db, app };
}

test('readiness fails during startup, scheduler failure, stale cycles and database failure', async t => {
  const { app, db } = database();
  const state = schedulerHealth();
  app.locals.ready = state.ready;
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const health = () => fetch('http://127.0.0.1:' + address.port + '/api/health');
  assert.equal((await health()).status, 503);
  state.complete(true);
  const ready = await health();
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get('Cache-Control'), 'no-store');
  assert.equal(ready.headers.get('X-Powered-By'), null);
  const future = Date.now() + 301000;
  const time = t.mock.method(Date, 'now', () => future);
  assert.equal(state.ready(), false);
  time.mock.restore();
  state.complete(false);
  assert.equal((await health()).status, 503);
  state.complete(true);
  db.close();
  const failed = await health();
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { ok: false });
});

test('startup validates stored integration keys and maintenance removes only expired login state', t => {
  const { db } = database();
  t.after(() => db.close());
  db.prepare('INSERT INTO pilot_settings(business_id,hook_secret) VALUES(1,?)').run(encryptSecret('test-only'));
  verifyStorage(db);
  db.exec("UPDATE pilot_settings SET hook_secret='unreadable'");
  assert.throws(() => verifyStorage(db), /LEDGER_MASTER_KEY/);
  db.exec("INSERT INTO pilot_limits VALUES('old',2,1); INSERT INTO pilot_sessions VALUES('old',1)");
  db.prepare("INSERT INTO pilot_sessions VALUES('current',?)").run(Date.now() + 3600000);
  cleanupExpired(db);
  assert.equal(db.prepare('SELECT count(*) n FROM pilot_limits').get()?.n, 0);
  assert.deepEqual(db.prepare('SELECT hash FROM pilot_sessions').all().map(r => r.hash), ['current']);
});

for (const change of ['pause', 'recipient', 'shutdown']) {
  test('automatic follow-ups recheck ' + change + ' between provider calls', async t => {
    const previous = process.env;
    process.env = { ...production, LEDGER_ALLOW_LIVE: '1', RESEND_API_KEY: 'test-only',
      RESEND_FROM: 'owner@example.com', LEDGER_REPLY_DOMAIN: 'reply.example.com',
      RESEND_WEBHOOK_SECRET: 'whsec_' + Buffer.alloc(32, 3).toString('base64') };
    const { db } = database();
    t.after(() => { db.close(); process.env = previous; });
    db.exec('INSERT INTO pilot_settings(business_id,live) VALUES(1,1)');
    for (const name of ['First', 'Second']) {
      db.prepare(`INSERT INTO quotes(business_id,name,email,service,quote_date,status,consent,dedup_key,created_at,updated_at)
        VALUES (1,?,?,'Repair','2020-01-01','open',1,?,datetime('now'),datetime('now'))`).run(name,name+'@example.com',name);
    }
    const send = async () => {
      if (change === 'pause') db.exec('UPDATE businesses SET is_paused=1');
      if (change === 'recipient') db.exec("UPDATE quotes SET email='changed@example.com' WHERE id=2");
      if (change === 'shutdown') stopDispatch(db);
      return Response.json({ id: 'one' });
    };
    await runPilotScheduler(db, 1, send);
    assert.equal(db.prepare("UPDATE pilot_deliveries SET state='approved' WHERE state='awaiting_approval'").run().changes, 2);
    let calls = 0;
    const result = await runPilotScheduler(db, 1, async () => { calls++; return send(); });
    assert.equal(result.sent, 1);
    assert.equal(calls, 1);
    assert.equal(db.prepare("SELECT state FROM pilot_deliveries WHERE quote_id=2").get()?.state,
      change === 'recipient' ? 'awaiting_approval' : 'approved');
  });
}
