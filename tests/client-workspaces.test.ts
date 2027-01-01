import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server/app.js';
import { openDatabase } from '../src/server/db.js';
import { initPilot, iso, randomToken, runPilotScheduler } from '../src/server/pilot-core.js';

const origin = 'https://workspace.example.com';
const email = 'member@example.com';
const password = 'client-test-password';
process.env.LEDGER_ADMIN_PASSWORD = 'test-admin-password';
process.env.LEDGER_PUBLIC_URL = origin;
process.env.LEDGER_ALLOW_LIVE = '0';
process.env.LEDGER_MASTER_KEY = Buffer.alloc(32, 7).toString('base64');

async function fixture(t: TestContext) {
  const db = openDatabase(':memory:');
  const app = createApp(db, { pilot: true });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  function request(path: string, cookie = '', method = 'GET', body?: unknown, requestOrigin = origin) {
    return fetch(url + path, {
      method,
      headers: { Cookie: cookie, Origin: requestOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  const admin = cookieOf(
    await request('/api/pilot/login', '', 'POST', { password: process.env.LEDGER_ADMIN_PASSWORD })
  );
  async function create(name: string) {
    const r = await request('/api/businesses', admin, 'POST', {
      name,
      sendingHoursStart: '00:00',
      sendingHoursEnd: '23:59',
    });
    assert.equal(r.status, 201);
    return Number(((await r.json()) as any).id);
  }
  const a = await create('First'),
    b = await create('Second');
  const base = '/api/pilot/businesses/' + a;
  const other = '/api/pilot/businesses/' + b;
  const members = base + '/members';
  async function invite(address = email) {
    const r = await request(members, admin, 'POST', { email: address });
    assert.equal(r.status, 201);
    return (await r.json()) as { id: number; token: string; expiresAt: number };
  }
  const activate = (token: string) => request('/api/client/activate', '', 'POST', { email, password, token });
  const login = (value = password) => request('/api/client/login', '', 'POST', { email, password: value });
  return { db, admin, a, b, base, other, members, request, invite, activate, login };
}
function cookieOf(response: Response) {
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie')!;
  for (const property of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(cookie.includes(property));
  return cookie.split(';')[0];
}
const lead = { name: 'Sam', email: 'sam@example.com', service: 'Repair', source: 'Referral', consent: true };

test('invitations expire, are email-bound and can only be consumed once', async (t) => {
  const f = await fixture(t);
  const invite = await f.invite('Member@Example.com');
  assert.equal((await f.request(f.members, f.admin, 'POST', { email })).status, 409);
  assert.equal((await f.request(f.members, f.admin, 'POST', { email: 'invalid' })).status, 400);
  assert.equal(
    (
      await f.request(
        '/api/client/activate',
        '',
        'POST',
        { email, password, token: invite.token },
        'https://invalid.example'
      )
    ).status,
    403
  );
  assert.equal(
    (
      await f.request('/api/client/activate', '', 'POST', {
        email: 'other@example.com',
        password,
        token: invite.token,
      })
    ).status,
    400
  );
  assert.equal(
    (await f.request('/api/client/activate', '', 'POST', { email, password: 'short', token: invite.token }))
      .status,
    400
  );
  assert.notEqual(
    f.db.prepare('SELECT invitation_hash FROM client_members').get()?.invitation_hash,
    invite.token
  );
  f.db.prepare('UPDATE client_members SET invitation_expires=0').run();
  assert.equal((await f.activate(invite.token)).status, 400);
  const reset = await f.request(f.members + '/' + invite.id + '/reset', f.admin, 'POST', {});
  const { token } = (await reset.json()) as { token: string };
  assert.equal((await f.activate(invite.token)).status, 400);
  const pair = await Promise.all([f.activate(token), f.activate(token)]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 400]);
  const session = cookieOf(pair.find((r) => r.ok)!);
  const view = (await (await f.request('/api/pilot/session', session)).json()) as any;
  assert.equal(view.role, 'client');
  assert.equal(view.client.businessName, 'First');
  const stored = f.db.prepare('SELECT * FROM client_members').get()!;
  assert.equal(stored.invitation_hash, null);
  assert.notEqual(stored.password_hash, password);
  const list = await (await f.request(f.members, f.admin)).text();
  assert.doesNotMatch(list, /token|password|hash/i);
  assert.equal(JSON.parse(list)[0].state, 'active');
});

test('clients see only their own data and cannot run, approve or configure delivery', async (t) => {
  const f = await fixture(t);
  const { token } = await f.invite();
  const client = cookieOf(await f.activate(token));
  const otherLead = (await (
    await f.request(f.other + '/leads', f.admin, 'POST', { ...lead, name: 'Private customer' })
  ).json()) as any;
  const paths = [
    '/api/overview',
    '/api/businesses',
    '/api/state',
    f.members,
    f.base,
    f.other + '/leads',
    f.other + '/lead-report?format=csv',
    f.other + '/recovery-desk',
    f.other + '/recovery-desk?format=csv',
    f.other + '/recovery-sprints',
    f.other + '/recovery-sprints/1?format=csv',
    f.other + '/approvals',
    '/api/businesses/' + f.b + '/quotes',
    '/api/businesses/' + f.b + '/report',
    f.base + '/onboarding-pack',
    f.base + '/zapier',
  ];
  for (const path of paths) assert.equal((await f.request(path, client)).status, 403, path);
  for (const path of [
    f.base + '/key',
    f.base + '/live',
    f.base + '/approvals/1',
    f.base + '/webhook',
    f.members,
    '/api/scheduler/run',
    '/api/pilot/run',
    f.other + '/leads',
  ]) {
    assert.equal((await f.request(path, client, 'POST', { ...lead, approve: true })).status, 403, path);
  }
  assert.equal((await f.request('/api/v1/leads', client)).status, 401);
  assert.equal(
    (await f.request(f.base + '/leads', client, 'POST', lead, 'https://wrong.example')).status,
    403
  );
  assert.equal(
    (await f.request(f.base + '/leads/' + otherLead.id, client, 'PATCH', { owner: 'Wrong' })).status,
    404
  );
  assert.equal((await f.request(f.base + '/leads/' + otherLead.id + '/timeline', client)).status, 404);
  assert.equal(
    (await f.request(f.base + '/leads/' + otherLead.id + '/reply', client, 'POST', { body: 'hi' })).status,
    404
  );
  const report = await f.request(f.base + '/lead-report?format=csv', client);
  assert.equal(report.status, 200);
  assert.doesNotMatch(await report.text(), /Private customer/);
  assert.deepEqual(await (await f.request(f.base + '/leads', client)).json(), []);
  const desk = await f.request(f.base + '/recovery-desk',client);
  assert.equal(desk.status,200);
  assert.equal(desk.headers.get('cache-control'),'no-store');
  assert.deepEqual((await desk.json() as any).items,[]);
  assert.equal((await f.request(f.base + '/recovery-desk')).status,401);
  assert.equal((await f.request(f.base + '/recovery-desk?format=csv',client)).status,200);
  assert.equal((await f.request(f.base + '/recovery-desk',client,'POST',{})).status,403);
  assert.equal((await f.request(f.base + '/recovery-sprints',client)).status,200);
  assert.equal((await f.request(f.base + '/recovery-sprints',client,'POST',{confirm:true})).status,403);
  assert.equal((await f.request(f.base + '/recovery-sprints/1/finish',client,'POST',{confirm:true})).status,403);
  assert.equal((await f.request(f.base + '/recovery-sprints')).status,401);

});

test('clients can schedule, convert, record a reply and win a quote shared with their administrator', async (t) => {
  const f = await fixture(t);
  const client = cookieOf(await f.activate((await f.invite()).token));
  const created = await f.request(f.base + '/leads', client, 'POST', {
    ...lead,
    dueAt: '2026-01-01T10:00:00Z',
  });
  assert.equal(created.status, 201);
  const { id } = (await created.json()) as { id: number };
  const path = f.base + '/leads/' + id;
  const quote = '/api/businesses/' + f.a + '/quotes/' + id;
  assert.equal((await f.request(quote + '/status', client, 'POST', { status: 'won' })).status, 404);
  assert.equal((await f.request(path + '/note', client, 'POST', { body: 'Visit Tuesday' })).status, 200);
  assert.equal((await f.request(path, client, 'PATCH', { stage: 'quoted', quoteValue: 785.5 })).status, 200);
  const quotes = (await (await f.request('/api/businesses/' + f.a + '/quotes', f.admin)).json()) as any[];
  assert.equal(quotes[0].value, 785.5);
  assert.equal(
    (await f.request(f.base + '/quotes/' + id + '/reply', client, 'POST', { body: 'Looks good' })).status,
    200
  );
  assert.match(await (await f.request(quote + '/messages', client)).text(), /Looks good/);
  assert.match(await (await f.request(path + '/timeline', client)).text(), /Looks good/);
  assert.equal((await f.request(quote + '/status', client, 'POST', { status: 'open' })).status, 403);
  assert.equal((await f.request(quote + '/status', client, 'POST', { status: 'won' })).status, 200);
  const report = (await (await f.request('/api/businesses/' + f.a + '/report', client)).json()) as any;
  assert.equal(report.replies, 1);
  assert.equal(report.jobsWon, 1);
  assert.equal(report.valueWon, 785.5);
  const enquiries = (await (await f.request(f.base + '/leads', f.admin)).json()) as any[];
  assert.equal(enquiries[0].stage, 'won');
  assert.equal(enquiries[0].dueAt, null);
});

test('changing a password rotates sessions, resets revoke access and removal invalidates all sessions', async (t) => {
  const f = await fixture(t);
  const invite = await f.invite();
  const client = cookieOf(await f.activate(invite.token));
  const second = cookieOf(await f.login());
  const changed = cookieOf(
    await f.request('/api/client/password', client, 'POST', {
      currentPassword: password,
      password: password + '2',
    })
  );
  const status = async (cookie: string) => (await f.request(f.base + '/leads', cookie)).status;
  assert.equal(await status(client), 401);
  assert.equal(await status(second), 401);
  assert.equal(await status(changed), 200);
  assert.equal((await f.login()).status, 401);
  const signedIn = cookieOf(await f.login(password + '2'));
  assert.equal((await f.request('/api/pilot/logout', signedIn, 'POST', {})).status, 200);
  assert.equal(await status(signedIn), 401);
  const path = f.members + '/' + invite.id;
  assert.equal((await f.request(f.other + '/members/' + invite.id, f.admin, 'DELETE')).status, 404);
  const reset = await f.request(path + '/reset', f.admin, 'POST', {});
  assert.equal(await status(changed), 401);
  assert.equal((await f.login(password + '2')).status, 401);
  const restored = cookieOf(await f.activate(((await reset.json()) as any).token));
  assert.equal(await status(restored), 200);
  assert.equal((await f.request(path, f.admin, 'DELETE')).status, 200);
  assert.equal(await status(restored), 401);
  assert.equal(f.db.prepare('SELECT count(*) n FROM client_sessions').get()?.n, 0);
});

test('opt-outs stop pending work across enquiries for one address and are counted once', async (t) => {
  const f = await fixture(t);
  const client = cookieOf(await f.activate((await f.invite()).token));
  for (const service of ['Heating', 'Plumbing']) {
    await f.request(f.base + '/leads', client, 'POST', { ...lead, service, dueAt: '2026-01-01T10:00:00Z' });
  }
  for (let i = 0; i < 2; i++)
    assert.equal((await f.request(f.base + '/leads/1/opt-out', client, 'POST', {})).status, 200);
  const rows = (await (await f.request(f.base + '/leads', client)).json()) as any[];
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.suppressed && row.dueAt === null));
  const report = (await (await f.request('/api/businesses/' + f.a + '/report', client)).json()) as any;
  assert.equal(report.optOuts, 1);
  const changed = (await (
    await f.request(f.base + '/leads/1', client, 'PATCH', { email: 'new@example.com' })
  ).json()) as any;
  assert.equal(changed.consent, false);
  assert.equal(changed.suppressed, false);
});

test('restarting retains accounts and business deletion removes member access', async (t) => {
  const f = await fixture(t);
  const client = cookieOf(await f.activate((await f.invite()).token));
  createApp(f.db, { pilot: true });
  assert.equal((await f.request(f.base + '/leads', client)).status, 200);
  f.db.prepare('UPDATE client_sessions SET expires=0').run();
  assert.equal((await f.request(f.base + '/leads', client)).status, 401);
  const second = cookieOf(await f.login());
  f.db.prepare('DELETE FROM businesses WHERE id=?').run(f.a);
  assert.equal((await f.request(f.base + '/leads', second)).status, 401);
  assert.equal(f.db.prepare('SELECT count(*) n FROM client_members').get()?.n, 0);
});

test('closing a quote or withdrawing consent removes pending approvals', async (t) => {
  const f = await fixture(t);
  const client = cookieOf(await f.activate((await f.invite()).token));
  const { id } = (await (await f.request(f.base + '/leads', client, 'POST', lead)).json()) as any;
  const path = f.base + '/leads/' + id;
  await f.request(path, client, 'PATCH', { stage: 'quoted', quoteValue: 125 });
  const queue = (step: number) =>
    f.db
      .prepare(
        `INSERT INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,created_at,updated_at)
    VALUES (?,?,?,'awaiting_approval',?,'{}',?,?)`
      )
      .run(f.a, id, step, randomToken(), iso(), iso());
  queue(1);
  await f.request('/api/businesses/' + f.a + '/quotes/' + id + '/status', client, 'POST', { status: 'lost' });
  assert.equal(f.db.prepare('SELECT state FROM pilot_deliveries WHERE step=1').get()?.state, 'blocked');
  queue(2);
  await f.request(path, client, 'PATCH', { consent: false });
  assert.equal(f.db.prepare('SELECT state FROM pilot_deliveries WHERE step=2').get()?.state, 'blocked');
  assert.deepEqual(await (await f.request(f.base + '/approvals', client)).json(), []);
});

test('old draft retries expire and repeated manual messages respect the minimum gap', async (t) => {
  const f = await fixture(t);
  const before = { ...process.env };
  t.after(() => {
    process.env = before;
  });
  Object.assign(process.env, {
    LEDGER_ALLOW_LIVE: '1',
    LEDGER_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
    LEDGER_REPLY_DOMAIN: 'reply.example.com',
    RESEND_API_KEY: 'test-only',
    RESEND_FROM: 'test@example.com',
    RESEND_WEBHOOK_SECRET: 'whsec_' + Buffer.alloc(32, 9).toString('base64'),
  });
  const { id } = (await (await f.request(f.base + '/leads', f.admin, 'POST', lead)).json()) as any;
  f.db.prepare('INSERT INTO pilot_settings(business_id,live) VALUES (?,1)').run(f.a);
  f.db
    .prepare('UPDATE businesses SET time_zone=?, min_gap_days=1 WHERE id=?')
    .run(new Date().getUTCHours() === 23 ? 'Asia/Kolkata' : 'UTC', f.a);
  const payload = JSON.stringify({ to: lead.email, subject: 'Quote', body: 'Hello' });
  for (const step of [100, 101, 102]) {
    f.db
      .prepare(
        `INSERT INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,first_attempt,created_at,updated_at)
       VALUES (?,?,?,'approved',?,?,?,?,?)`
      )
      .run(f.a, id, step, randomToken(), payload, step === 100 ? '2020-01-01T00:00:00Z' : null, iso(), iso());
  }
  let calls = 0;
  const mockSend = async () => {
    calls++;
    return Response.json({ id: 'test-' + calls });
  };
  const result = await runPilotScheduler(f.db, f.a, mockSend);
  assert.equal(calls, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.sent, 1);
  assert.equal(f.db.prepare('SELECT state FROM pilot_deliveries WHERE step=100').get()?.state, 'failed');
  assert.equal(f.db.prepare('SELECT state FROM pilot_deliveries WHERE step=102').get()?.state, 'approved');
  delete process.env.RESEND_API_KEY;
  process.env.SMTP_USER = 'test@example.com';
  process.env.SMTP_PASS = 'test-only';
  f.db.prepare("UPDATE pilot_deliveries SET state='sending' WHERE step=102").run();
  initPilot(f.db);
  assert.equal(f.db.prepare('SELECT state FROM pilot_deliveries WHERE step=102').get()?.state, 'failed');
});


test('five independent client accounts stay scoped across two businesses and reset only revokes one account', async (t) => {
  const f = await fixture(t);
  const clients = [];
  for (let i = 0; i < 5; i++) {
    const address = 'member-' + i + '@example.test';
    const base = i % 2 ? f.other : f.base;
    const other = i % 2 ? f.base : f.other;
    const businessId = i % 2 ? f.b : f.a;
    const invitation = await f.request(base + '/members', f.admin, 'POST', { email: address });
    assert.equal(invitation.status, 201);
    const { id, token } = (await invitation.json()) as { id: number; token: string };
    const cookie = cookieOf(await f.request('/api/client/activate', '', 'POST', {
      email: address, password: 'synthetic-client-password-' + i, token,
    }));
    const view = (await (await f.request('/api/pilot/session', cookie)).json()) as any;
    assert.equal(view.client.businessId, businessId);
    clients.push({ base, other, id, cookie });
  }
  for (const { base, other, cookie } of clients) {
    assert.equal((await f.request(base + '/leads', cookie)).status, 200);
    assert.equal((await f.request(other + '/leads', cookie)).status, 403);
    assert.equal((await f.request(base + '/members', cookie)).status, 403);
    assert.equal((await f.request(base + '/approvals/1', cookie, 'POST', { approve: true })).status, 403);
    assert.equal((await f.request(base + '/live', cookie, 'POST', { live: true })).status, 403);
  }
  const [revoked, ...remaining] = clients;
  assert.equal((await f.request(revoked.base + '/members/' + revoked.id + '/reset', f.admin, 'POST', {})).status, 200);
  assert.equal((await f.request(revoked.base + '/leads', revoked.cookie)).status, 401);
  for (const { base, cookie } of remaining) {
    assert.equal((await f.request(base + '/leads', cookie)).status, 200);
  }
});

test('administrator password rotation rejects the old password and its existing sessions without revoking client access', async (t) => {
  const f = await fixture(t);
  const oldPassword = process.env.LEDGER_ADMIN_PASSWORD!;
  t.after(() => { process.env.LEDGER_ADMIN_PASSWORD = oldPassword; });
  const client = cookieOf(await f.activate((await f.invite()).token));
  const rotatedPassword = 'new-synthetic-administrator-password';
  process.env.LEDGER_ADMIN_PASSWORD = rotatedPassword;
  assert.equal((await f.request('/api/businesses', f.admin)).status, 401);
  assert.equal((await f.request('/api/pilot/login', '', 'POST', { password: oldPassword })).status, 401);
  assert.equal((await f.request(f.base + '/leads', client)).status, 200);
  const fresh = cookieOf(await f.request('/api/pilot/login', '', 'POST', { password: rotatedPassword }));
  assert.equal((await f.request('/api/businesses', fresh)).status, 200);

  // An unchanged credential survives app restart, but a different one
  // permanently revokes sessions even when an older password is reused.
  createApp(f.db, { pilot: true });
  assert.equal((await f.request('/api/businesses', fresh)).status, 200);
  process.env.LEDGER_ADMIN_PASSWORD = oldPassword;
  createApp(f.db, { pilot: true });
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM pilot_sessions').get()?.n, 0);
  assert.equal((await f.request('/api/businesses', f.admin)).status, 401);
  assert.equal((await f.request('/api/businesses', fresh)).status, 401);
  assert.equal((await f.request(f.base + '/leads', client)).status, 200);
  const newest = cookieOf(await f.request('/api/pilot/login', '', 'POST', { password: oldPassword }));
  assert.equal((await f.request('/api/businesses', newest)).status, 200);
  assert.equal((await f.request('/api/pilot/logout', newest, 'POST', {})).status, 200);
  assert.equal((await f.request('/api/businesses', newest)).status, 401);
});

test('credential tracking migration revokes old administrator sessions but retains client sessions', async (t) => {
  const f = await fixture(t);
  const client = cookieOf(await f.activate((await f.invite()).token));
  f.db.exec('DROP TABLE pilot_admin_credential');
  createApp(f.db, { pilot: true });
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM pilot_sessions').get()?.n, 0);
  assert.equal((await f.request('/api/businesses', f.admin)).status, 401);
  assert.equal((await f.request(f.base + '/leads', client)).status, 200);
});

test('portfolio excludes demo values and keeps real currencies separate; recovery pilot routes enforce admin/tenant scope',async(t)=>{
  const f=await fixture(t);
  const aLead=(await(await f.request(f.base+'/leads',f.admin,'POST',{...lead,name:'Cohort fixture',dueAt:'2020-01-01T00:00:00Z'})).json()) as any;
  assert.ok(aLead.id);
  assert.equal((await f.request(f.base+'/recovery-sprints',f.admin,'POST',{})).status,400);
  const initial=await f.request(f.base+'/recovery-sprints',f.admin,'POST',{confirm:true});
  assert.equal(initial.status,201);const sprint=(await initial.json()) as any;
  assert.equal(sprint.baseline.records,1);
  assert.equal((await f.request(f.base+'/recovery-sprints',f.admin,'POST',{confirm:true})).status,409);
  const client=cookieOf(await f.activate((await f.invite()).token));
  assert.equal((await f.request(f.base+'/recovery-sprints/'+sprint.id+'?format=csv',client)).status,200);
  assert.equal((await f.request(f.other+'/recovery-sprints/'+sprint.id,client)).status,403);
  assert.equal((await f.request(f.other+'/recovery-sprints/'+sprint.id,f.admin)).status,404);
  assert.equal((await f.request(f.base+'/recovery-sprints/'+sprint.id+'/finish',client,'POST',{confirm:true})).status,403);
  assert.equal((await f.request(f.base+'/recovery-sprints/'+sprint.id+'/finish',f.admin,'POST',{confirm:true},'https://wrong.example')).status,403);
  assert.equal((await f.request(f.base+'/recovery-sprints/'+sprint.id+'/finish',f.admin,'POST',{confirm:true})).status,200);
  const demo=(await(await f.request('/api/pilot/provision',f.admin,'POST',{name:'Demo-only fixture',blueprintId:'plumbing_heating',includeSampleData:true})).json()) as any;
  assert.equal((await f.request('/api/pilot/businesses/'+demo.businessId+'/live',f.admin,'POST',{live:true})).status,409);
  f.db.prepare("UPDATE businesses SET time_zone='Europe/London' WHERE id=?").run(f.a);
  f.db.prepare("UPDATE businesses SET time_zone='Asia/Kolkata' WHERE id=?").run(f.b);
  const add=f.db.prepare(`INSERT INTO quotes(business_id,name,email,service,quote_date,value,status,consent,preferred_channel,dedup_key,created_at,updated_at)
    VALUES(?,'Test','test@example.test','Private','2020-01-01',?,'won',0,'email',?,?,?)`);
  const at=iso();
  add.run(f.a,100,'test-a',at,at);add.run(f.b,200,'test-b',at,at);add.run(demo.businessId,99999,'test-demo',at,at);
  const overview=(await(await f.request('/api/overview',f.admin)).json()) as any;
  assert.equal(overview.totals.businesses,2);assert.equal(overview.totals.sampleBusinesses,1);
  assert.equal(overview.totals.wonValue,null);
  assert.deepEqual(overview.totals.wonByCurrency,[{currency:'GBP',value:100},{currency:'INR',value:200}]);
  assert.equal(overview.businesses.find((x:any)=>x.id===demo.businessId).isSample,true);
});

test('quote intake template is available, preview never persists or runs workflows, and re-import does not grant stale permission',async(t)=>{
  const f=await fixture(t);
  f.db.prepare("UPDATE businesses SET time_zone='Europe/London' WHERE id=?").run(f.a);
  const url='/api/businesses/'+f.a+'/quotes/import';
  const sample=await f.request('/api/businesses/'+f.a+'/quotes/sample-csv',f.admin);
  assert.equal(sample.status,200);
  const header=(await sample.text()).trim();assert.equal(header,'name,phone,email,service,quote date,value,status,consent,preferred channel');
  const csv=header+'\nImport fixture,,quote@example.test,Roof repair,2026-01-01,"£1,250.50",open,no,email\nWrong currency,,wrong@example.test,Boiler,2026-01-01,$100,open,no,email';
  const before=f.db.prepare('SELECT COUNT(*) n FROM quotes WHERE business_id=?').get(f.a)?.n;
  const preview=await f.request(url,f.admin,'POST',{csvText:csv,preview:true});
  assert.equal(preview.status,200);assert.deepEqual(await preview.json(),{totalRows:2,inserted:1,updated:0,rejected:1,errors:[{row:3,name:'Wrong currency',reasons:['Invalid quote value "$100" (use GBP with a decimal point, maximum 100,000,000; no currency conversion).']}]});
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM quotes WHERE business_id=?').get(f.a)?.n,before);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM quote_events WHERE business_id=?').get(f.a)?.n,0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM pilot_deliveries WHERE business_id=?').get(f.a)?.n,0);
  const committed=await f.request(url,f.admin,'POST',{csvText:csv,preview:false});
  assert.equal(committed.status,200);assert.equal((await committed.json() as any).inserted,1);
  const q=f.db.prepare('SELECT id,value,consent FROM quotes WHERE business_id=?').get(f.a)!;assert.equal(q.value,1250.5);assert.equal(q.consent,0);
  const stale=header+'\nImport fixture,,quote@example.test,Roof repair,2026-01-01,1400,open,yes,email';
  const update=(await(await f.request(url,f.admin,'POST',{csvText:stale,preview:false})).json()) as any;
  assert.equal(update.updated,1);assert.match(update.warnings[0].reasons[0],/Email permission kept off/);
  const updated=f.db.prepare('SELECT consent,value FROM quotes WHERE id=?').get(q.id!);
  assert.equal(updated?.consent,0);assert.equal(updated?.value,1400);
  const invalid=header+'\nPhone only,07700900999,,Repair,2026-01-02,100,open,yes,email';
  assert.equal((await(await f.request(url,f.admin,'POST',{csvText:invalid,preview:true})).json() as any).rejected,1);
  assert.equal((await f.request(url,f.admin,'POST',{csvText:stale,preview:'true'})).status,400);
  const client=cookieOf(await f.activate((await f.invite()).token));
  assert.equal((await f.request(url,client,'POST',{csvText:csv,preview:true})).status,403);
});

test('internal quote review plan writes are scoped, CSRF-protected and do not change delivery permissions',async(t)=>{
  const f=await fixture(t);
  const one=(await(await f.request(f.base+'/leads',f.admin,'POST',{...lead,name:'Quote plan fixture'})).json()) as any;
  assert.equal((await f.request(f.base+'/leads/'+one.id,f.admin,'PATCH',{stage:'quoted',quoteValue:450})).status,200);
  const other=(await(await f.request(f.other+'/leads',f.admin,'POST',{...lead,name:'Other workspace quote'})).json()) as any;
  assert.equal((await f.request(f.other+'/leads/'+other.id,f.admin,'PATCH',{stage:'quoted',quoteValue:900})).status,200);
  const url=f.base+'/quotes/'+one.id+'/review-plan',foreign=f.other+'/quotes/'+other.id+'/review-plan';
  assert.equal((await f.request(url)).status,401);
  const client=cookieOf(await f.activate((await f.invite()).token));
  assert.equal((await f.request(foreign,client)).status,403);
  assert.equal((await f.request(foreign,client,'POST',{action:'save'})).status,403);
  assert.equal((await f.request(f.base+'/quotes/'+other.id+'/review-plan',client)).status,404);
  const state=(await(await f.request(url,client)).json()) as any;
  const payload={action:'save',version:state.version,owner:'Office',reviewDate:state.today};
  assert.equal((await f.request(url,client,'POST',payload,'https://wrong.example')).status,403);
  assert.equal((await f.request(url,client,'POST',payload)).status,200);
  assert.equal((await f.request(url,client,'POST',payload)).status,409);
  const actual=f.db.prepare('SELECT status,consent FROM quotes WHERE id=?').get(one.id);
  assert.equal(actual?.status,'open');assert.equal(actual?.consent,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM outbox_messages WHERE quote_id=?').get(one.id)?.n,0);
});
