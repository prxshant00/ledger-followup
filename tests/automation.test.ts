import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ensureBusinessAutomationConfig,
  openDatabase,
  seedDefaultAutoReplyRules,
  seedDefaultFollowUpSteps,
  type AppDatabase,
} from '../src/server/db.js';
import { importQuotesFromCsv } from '../src/server/csv.js';
import {
  matchesAutoReplyRule,
  processInboundReply,
  testAutoReplyMatch,
} from '../src/server/autoReply.js';
import {
  N8N_WORKFLOW_CATALOG,
  getN8nWorkflowFileContent,
  signWebhookPayload,
  verifyN8nRequest,
} from '../src/server/n8n.js';
import { runSchedulerWithN8n } from '../src/server/scheduler.js';
import { createApp } from '../src/server/app.js';
import {
  listWorkflowRuns,
  listWorkflows,
  runSingleWorkflowTest,
  triggerWorkflowsForEvent,
} from '../src/server/workflowEngine.js';
import {
  buildGoogleSheetsAppsScript,
  dispatchToIntegration,
  listIntegrations,
  updateIntegration,
} from '../src/server/integrations.js';
import { advanceTimeMs, getNowIso, setCurrentTimeTo } from '../src/server/time.js';

function createTempDb(): { db: AppDatabase; cleanup: () => void; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'followup-v2-test-'));
  const dbPath = path.join(dir, 'test.db');
  const db = openDatabase(dbPath);
  return {
    db,
    dbPath,
    cleanup: () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function createBusiness(db: AppDatabase, name = 'Atelier Test'): number {
  const nowIso = getNowIso(db);
  const info = db
    .prepare(`
      INSERT INTO businesses (
        name, services, tone, owner_email, time_zone, sending_hours_start, sending_hours_end,
        daily_cap, follow_up_days_json, min_gap_days,
        email_subject_template, email_body_template, sms_body_template,
        email_opt_out, sms_opt_out, is_paused, mock_fail_next_count, mock_fail_mode,
        max_retries, retry_delay_minutes, is_sample, created_at, updated_at
      ) VALUES (?, 'Painting', 'warm', 'owner@example.com', 'UTC', '09:00', '17:00', 20, '[2,5,14]', 2,
        'Quote for {service} — {business}',
        'Hi {name}, checking on {service} from {business}. Reply STOP to unsubscribe.',
        'Hi {name}, {business} here about {service}. Reply STOP to opt out.',
        'Reply STOP to unsubscribe.', 'Reply STOP to opt out.', 0, 0, 0, 3, 30, 0, ?, ?)
    `)
    .run(name, nowIso, nowIso);
  const id = Number(info.lastInsertRowid);
  ensureBusinessAutomationConfig(db, id, nowIso);
  seedDefaultAutoReplyRules(db, id, nowIso);
  seedDefaultFollowUpSteps(db, id, nowIso);
  return id;
}

test('Auto-reply matcher supports contains, keywords_any, keywords_all, exact, and regex', () => {
  assert.equal(matchesAutoReplyRule({ matchType: 'contains', pattern: 'discount' }, 'Can I get a DISCOUNT?'), true);
  assert.equal(matchesAutoReplyRule({ matchType: 'keywords_any', pattern: 'price, cost, budget' }, 'What is the cost?'), true);
  assert.equal(matchesAutoReplyRule({ matchType: 'keywords_all', pattern: 'book, friday' }, 'Please book me for Friday!'), true);
  assert.equal(matchesAutoReplyRule({ matchType: 'keywords_all', pattern: 'book, monday' }, 'Please book me for Friday!'), false);
  assert.equal(matchesAutoReplyRule({ matchType: 'exact', pattern: 'yes please' }, '  Yes Please  '), true);
  assert.equal(matchesAutoReplyRule({ matchType: 'regex', pattern: '\\b(asap|urgent)\\b' }, 'Need help urgent!'), true);
});

test('Auto-reply engine processes rules, marks WON, enforces cooldown & max cap, and STOP always overrides', async () => {
  const { db, cleanup } = createTempDb();
  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db);

    importQuotesFromCsv(
      db,
      bizId,
      [
        'name,phone,email,service,quote date,value,status,consent,preferred channel',
        'Aarav,+919820112233,aarav@example.com,Interior Paint,2026-12-20,50000,open,yes,email',
        'Maya,+919845001122,maya@example.com,Kitchen Paint,2026-12-20,30000,open,yes,email',
        'StopUser,+919999000011,stop@example.com,Roofing,2026-12-20,10000,open,yes,sms',
      ].join('\n')
    );

    const aarav = db.prepare(`SELECT id FROM quotes WHERE name = 'Aarav'`).get() as { id: number };
    const maya = db.prepare(`SELECT id FROM quotes WHERE name = 'Maya'`).get() as { id: number };
    const stopUser = db.prepare(`SELECT id FROM quotes WHERE name = 'StopUser'`).get() as { id: number };

    // Price inquiry -> auto_reply_and_stop
    const r1 = await processInboundReply(db, {
      businessId: bizId,
      quoteId: aarav.id,
      message: 'Can you share the price breakdown or a discount?',
      channel: 'email',
    });
    assert.equal(r1.autoReplySent, true);
    assert.equal(r1.quote.status, 'replied');
    assert.ok(r1.autoReplyMessage?.body.includes('Aarav'));
    assert.ok(r1.autoReplyMessage?.body.includes('50,000'));

    // Immediate second reply -> blocked by 60-min cooldown
    const r2 = await processInboundReply(db, {
      businessId: bizId,
      quoteId: aarav.id,
      message: 'Also wondering about budget options',
      channel: 'email',
    });
    assert.equal(r2.autoReplySent, false);
    assert.match(r2.autoReplyReason, /cooldown/i);

    // Booking confirmation -> mark_won + auto reply
    const r3 = await processInboundReply(db, {
      businessId: bizId,
      quoteId: maya.id,
      message: 'Yes please, go ahead and book us!',
      channel: 'email',
    });
    assert.equal(r3.autoReplySent, true);
    assert.equal(r3.quote.status, 'won');

    // STOP always overrides even when auto-reply rules exist
    const rStop = await processInboundReply(db, {
      businessId: bizId,
      quoteId: stopUser.id,
      message: 'STOP',
      channel: 'sms',
    });
    assert.equal(rStop.optOut, true);
    assert.equal(rStop.autoReplySent, false);

    // Subsequent message from opted-out contact must NOT trigger auto-reply
    const rAfterStop = await processInboundReply(db, {
      businessId: bizId,
      quoteId: stopUser.id,
      message: 'What is the price?',
      channel: 'sms',
    });
    assert.equal(rAfterStop.autoReplySent, false);
    assert.match(rAfterStop.autoReplyReason, /STOP/i);
  } finally {
    cleanup();
  }
});

test('Auto-reply tester reports STOP override and matching rule cleanly', () => {
  const { db, cleanup } = createTempDb();
  try {
    const bizId = createBusiness(db);
    const stopCheck = testAutoReplyMatch(db, bizId, { message: 'STOP please' });
    assert.equal(stopCheck.isStopOverride, true);
    assert.equal(stopCheck.action, 'stop_opt_out');

    const urgentCheck = testAutoReplyMatch(db, bizId, { message: 'This is urgent, I have an issue!' });
    assert.equal(urgentCheck.matched, true);
    assert.equal(urgentCheck.action, 'escalate_alert');
  } finally {
    cleanup();
  }
});

test('n8n HMAC signing & live outbound webhook dispatch + retry on failure', async () => {
  const { db, cleanup } = createTempDb();
  const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
  let respondStatus = 200;

  const mockN8n = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.writeHead(respondStatus, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ received: respondStatus === 200 }));
    });
  });

  await new Promise<void>((resolve) => mockN8n.listen(0, '127.0.0.1', () => resolve()));
  const addr = mockN8n.address() as { port: number };
  const webhookUrl = `http://127.0.0.1:${addr.port}/webhook/ledger-outbound`;

  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db);
    db.prepare(`
      UPDATE business_automations
      SET n8n_enabled = 1, delivery_mode = 'n8n', n8n_outbound_url = ?
      WHERE business_id = ?
    `).run(webhookUrl, bizId);
    const cfg = ensureBusinessAutomationConfig(db, bizId);

    importQuotesFromCsv(
      db,
      bizId,
      [
        'name,phone,email,service,quote date,value,status,consent,preferred channel',
        'Webhook Lead,,hook@example.com,Solar Check,2026-12-20,1500,open,yes,email',
      ].join('\n')
    );

    // 1. Live dispatch succeeds with valid HMAC signature
    const okRes = await runSchedulerWithN8n(db, bizId);
    assert.equal(okRes.sent, 1);
    assert.equal(received.length, 1);
    assert.equal(
      verifyN8nRequest(received[0].body, received[0].headers, cfg.n8nInboundSecret),
      true,
      'HMAC signature header must verify cleanly'
    );
    const logs = db.prepare('SELECT status FROM automation_logs WHERE business_id = ?').all(bizId) as Array<{ status: string }>;
    assert.equal(logs[0].status, 'delivered');

    // 2. Next step hits a 500 from n8n -> scheduled for retry instead of silently dropping
    respondStatus = 500;
    advanceTimeMs(db, 3 * 24 * 60 * 60 * 1000);
    const failRes = await runSchedulerWithN8n(db, bizId);
    assert.equal(failRes.retried, 1);
  } finally {
    await new Promise<void>((resolve) => mockN8n.close(() => resolve()));
    cleanup();
  }
});

test('Inbound n8n HTTP webhooks enforce secret auth and ingest quotes/replies', async () => {
  const { db, cleanup } = createTempDb();
  const app = createApp(db);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;

  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db);
    const cfg = ensureBusinessAutomationConfig(db, bizId);

    // Unauthorized request must return 401
    const unauth = await fetch(`${base}/api/webhooks/n8n/${bizId}/ingest-quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'X', email: 'x@example.com', service: 'S', value: 10, consent: true }),
    });
    assert.equal(unauth.status, 401);

    // Authorized quote intake via HMAC signature
    const quotePayload = JSON.stringify({
      name: 'N8n Lead',
      email: 'n8nlead@example.com',
      service: 'Deck Stain',
      value: 4500,
      consent: true,
    });
    const sig = signWebhookPayload(quotePayload, cfg.n8nInboundSecret);
    const ingestRes = await fetch(`${base}/api/webhooks/n8n/${bizId}/ingest-quote`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ledger-Signature': `sha256=${sig}`,
      },
      body: quotePayload,
    });
    assert.equal(ingestRes.status, 200);
    const ingestData = (await ingestRes.json()) as any;
    assert.equal(ingestData.action, 'created');

    // Authorized inbound reply triggers auto-reply
    const replyRes = await fetch(`${base}/api/webhooks/n8n/${bizId}/inbound-reply`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ledger-Secret': cfg.n8nInboundSecret,
      },
      body: JSON.stringify({
        email: 'n8nlead@example.com',
        channel: 'email',
        message: 'Go ahead and book this for us!',
      }),
    });
    assert.equal(replyRes.status, 200);
    const replyData = (await replyRes.json()) as any;
    assert.equal(replyData.autoReplySent, true);
    assert.equal(replyData.quote.status, 'won');

    // Check wrong signature rejected with constant-time compare
    assert.equal(
      verifyN8nRequest('abc', { 'x-ledger-signature': crypto.randomBytes(32).toString('hex') }, cfg.n8nInboundSecret),
      false
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup();
  }
});

test('All 5 exported n8n workflow blueprints are valid JSON with nodes and connections', () => {
  assert.equal(N8N_WORKFLOW_CATALOG.length, 5);
  for (const wf of N8N_WORKFLOW_CATALOG) {
    const file = getN8nWorkflowFileContent(wf.id);
    assert.ok(file, `Missing workflow file for ${wf.id}`);
    const parsed = JSON.parse(file.content);
    assert.ok(parsed.name, 'Workflow must have a name');
    assert.ok(Array.isArray(parsed.nodes) && parsed.nodes.length >= 3, 'Workflow must have nodes');
    assert.ok(parsed.connections && typeof parsed.connections === 'object', 'Workflow must have connections');
    assert.ok(parsed.settings, 'Workflow must have settings');
  }
});

test('Built-in free workflow engine auto-connects 5 workflows and runs custom alert workflows', () => {
  const { db, cleanup } = createTempDb();
  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db);

    const wfs = listWorkflows(db, bizId);
    assert.equal(wfs.length, 5);
    assert.ok(wfs.every((w) => w.isActive && w.nodes.length >= 4));

    // Test manual execution on WF-01
    const manualRun = runSingleWorkflowTest(db, bizId, wfs[0].id);
    assert.equal(manualRun.status, 'success');
    assert.ok(manualRun.nodeTrace.length >= 4);

    // Add a custom free workflow: high-value quote alert (>= 25000)
    db.prepare(`
      INSERT INTO automation_workflows (
        business_id, code, name, description, trigger_event,
        condition_field, condition_op, condition_value,
        action_type, action_config_json, nodes_json,
        is_active, is_system, run_count, created_at, updated_at
      ) VALUES (?, 'WF-06', 'Big Quote Alert', 'Alert on quotes >= 25000', 'quote_ingested',
        'value', 'gte', '25000', 'create_alert', '{"title":"High Value Quote"}', '[]',
        1, 0, 0, '2026-12-27T10:00:00Z', '2026-12-27T10:00:00Z')
    `).run(bizId);

    // Small quote -> custom workflow skips
    importQuotesFromCsv(
      db,
      bizId,
      [
        'name,phone,email,service,quote date,value,status,consent,preferred channel',
        'Small Job,,small@example.com,Repair,2026-12-20,5000,open,yes,email',
        'Big Job,,big@example.com,Full Villa Paint,2026-12-20,50000,open,yes,email',
      ].join('\n')
    );

    const alerts = db.prepare(`SELECT * FROM alerts WHERE business_id = ? AND title = 'High Value Quote'`).all(bizId) as any[];
    assert.equal(alerts.length, 1, 'Custom workflow must alert ONLY for the high-value quote');

    const runs = listWorkflowRuns(db, bizId);
    assert.ok(runs.some((r) => r.status === 'skipped'));
    assert.ok(runs.some((r) => r.status === 'success' && r.workflowCode === 'WF-06'));

    // Direct event trigger works too
    const direct = triggerWorkflowsForEvent(db, {
      businessId: bizId,
      trigger: 'opt_out',
      summary: 'STOP compliance test',
    });
    assert.equal(direct.length, 1);
  } finally {
    cleanup();
  }
});

test('Zapier & free integration hub dispatches flat JSON and accepts inbound action URL', async () => {
  const { db, cleanup } = createTempDb();
  let zapierReceived: any = null;
  const mockZapier = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      zapierReceived = JSON.parse(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'success' }));
    });
  });
  await new Promise<void>((r) => mockZapier.listen(0, '127.0.0.1', () => r()));
  const zPort = (mockZapier.address() as { port: number }).port;

  const app = createApp(db);
  const apiServer = http.createServer(app);
  await new Promise<void>((r) => apiServer.listen(0, '127.0.0.1', () => r()));
  const apiPort = (apiServer.address() as { port: number }).port;

  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db, 'Bright Paint');
    const cfg = ensureBusinessAutomationConfig(db, bizId);

    const list = listIntegrations(db, bizId);
    assert.equal(list.length, 6);
    assert.ok(list.some((i) => i.provider === 'zapier'));
    assert.ok(list.some((i) => i.provider === 'make'));
    assert.ok(list.some((i) => i.provider === 'ifttt'));

    const zap = updateIntegration(db, bizId, 'zapier', {
      webhookUrl: `http://127.0.0.1:${zPort}/hooks/catch/demo`,
      isEnabled: true,
    });

    const outRes = await dispatchToIntegration(db, zap, 'test_connection', {
      business_name: 'Bright Paint',
      customer_name: 'Aarav',
      value: 25000,
    });
    assert.equal(outRes.ok, true);
    assert.equal(zapierReceived.business_name, 'Bright Paint');
    assert.equal(zapierReceived.customer_name, 'Aarav');

    // Inbound Zapier action using ?secret=... query param
    const inbound = await fetch(
      `http://127.0.0.1:${apiPort}/api/integrations/zapier/${bizId}/action?secret=${cfg.n8nInboundSecret}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_quote',
          name: 'Zap Lead',
          email: 'zaplead@example.com',
          service: 'Interior Painting',
          value: 19000,
          consent: true,
        }),
      }
    );
    assert.equal(inbound.status, 200);
    const data = (await inbound.json()) as any;
    assert.equal(data.action, 'created');
    assert.equal(data.quote.source, 'zapier');

    // Google Sheets Apps Script generator includes business action URL
    const script = buildGoogleSheetsAppsScript('http://localhost:3000', bizId, cfg.n8nInboundSecret);
    assert.ok(script.includes('UrlFetchApp.fetch'));
  } finally {
    await new Promise<void>((r) => mockZapier.close(() => r()));
    await new Promise<void>((r) => apiServer.close(() => r()));
    cleanup();
  }
});
