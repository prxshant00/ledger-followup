import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AlertType, BusinessAutomationConfig } from '../shared/types.js';

export type AppDatabase = DatabaseSync;

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  services TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT 'warm and concise',
  owner_email TEXT NOT NULL DEFAULT '',
  time_zone TEXT NOT NULL DEFAULT 'UTC',
  sending_hours_start TEXT NOT NULL DEFAULT '09:00',
  sending_hours_end TEXT NOT NULL DEFAULT '17:00',
  daily_cap INTEGER NOT NULL DEFAULT 20,
  follow_up_days_json TEXT NOT NULL DEFAULT '[2,5,14]',
  min_gap_days INTEGER NOT NULL DEFAULT 2,
  email_subject_template TEXT NOT NULL,
  email_body_template TEXT NOT NULL,
  sms_body_template TEXT NOT NULL,
  email_opt_out TEXT NOT NULL DEFAULT 'Reply STOP to unsubscribe from future follow-ups.',
  sms_opt_out TEXT NOT NULL DEFAULT 'Reply STOP to opt out.',
  is_paused INTEGER NOT NULL DEFAULT 0,
  mock_fail_next_count INTEGER NOT NULL DEFAULT 0,
  mock_fail_mode INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  retry_delay_minutes INTEGER NOT NULL DEFAULT 30,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  service TEXT NOT NULL,
  quote_date TEXT NOT NULL,
  value REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('open', 'replied', 'won', 'lost')),
  consent INTEGER NOT NULL DEFAULT 0,
  preferred_channel TEXT NOT NULL CHECK(preferred_channel IN ('email', 'sms', 'auto')) DEFAULT 'auto',
  dedup_key TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  external_id TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  last_sent_at TEXT,
  last_sent_step INTEGER,
  last_reply_at TEXT,
  auto_replies_sent INTEGER NOT NULL DEFAULT 0,
  last_auto_reply_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(business_id, dedup_key)
);

CREATE INDEX IF NOT EXISTS idx_quotes_business_status ON quotes(business_id, status);

CREATE TABLE IF NOT EXISTS outbox_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  step_number INTEGER NOT NULL,
  delivery_mode TEXT NOT NULL DEFAULT 'mock',
  channel TEXT NOT NULL CHECK(channel IN ('email', 'sms')),
  recipient TEXT NOT NULL,
  subject TEXT,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('sent', 'failed', 'retrying', 'blocked')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_retry_at TEXT,
  error_reason TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(business_id, quote_id, step_number)
);

CREATE INDEX IF NOT EXISTS idx_outbox_business_status ON outbox_messages(business_id, status);
CREATE INDEX IF NOT EXISTS idx_outbox_business_sent_at ON outbox_messages(business_id, sent_at);

CREATE TABLE IF NOT EXISTS suppressions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  contact_type TEXT NOT NULL CHECK(contact_type IN ('email', 'phone')),
  contact_value TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'STOP requested',
  created_at TEXT NOT NULL,
  UNIQUE(business_id, contact_type, contact_value)
);

CREATE TABLE IF NOT EXISTS quote_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_quote_events_quote ON quote_events(quote_id, created_at);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_resolved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_alerts_business_resolved ON alerts(business_id, is_resolved);

CREATE TABLE IF NOT EXISTS business_automations (
  business_id INTEGER PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  n8n_enabled INTEGER NOT NULL DEFAULT 0,
  delivery_mode TEXT NOT NULL DEFAULT 'mock' CHECK(delivery_mode IN ('mock', 'n8n')),
  n8n_outbound_url TEXT NOT NULL DEFAULT '',
  n8n_alert_url TEXT NOT NULL DEFAULT '',
  n8n_auto_reply_url TEXT NOT NULL DEFAULT '',
  n8n_inbound_secret TEXT NOT NULL,
  n8n_timeout_ms INTEGER NOT NULL DEFAULT 5000,
  auto_reply_enabled INTEGER NOT NULL DEFAULT 1,
  auto_reply_cooldown_minutes INTEGER NOT NULL DEFAULT 60,
  auto_reply_max_per_quote INTEGER NOT NULL DEFAULT 3,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auto_reply_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 10,
  match_type TEXT NOT NULL CHECK(match_type IN ('contains', 'keywords_any', 'keywords_all', 'exact', 'regex')),
  pattern TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('auto_reply_and_stop', 'auto_reply_keep_open', 'mark_won', 'mark_lost', 'stop_opt_out', 'escalate_alert')),
  reply_subject TEXT NOT NULL DEFAULT 'Re: Your {service} quote — {business}',
  reply_template TEXT NOT NULL DEFAULT '',
  channel_mode TEXT NOT NULL DEFAULT 'same' CHECK(channel_mode IN ('same', 'preferred', 'email', 'sms')),
  is_active INTEGER NOT NULL DEFAULT 1,
  hit_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auto_reply_rules_biz ON auto_reply_rules(business_id, is_active, priority);

CREATE TABLE IF NOT EXISTS conversation_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK(direction IN ('outbound_followup', 'inbound_reply', 'outbound_auto_reply', 'outbound_manual')),
  channel TEXT NOT NULL CHECK(channel IN ('email', 'sms')),
  sender TEXT NOT NULL,
  recipient TEXT NOT NULL,
  subject TEXT,
  body TEXT NOT NULL,
  matched_rule_id INTEGER REFERENCES auto_reply_rules(id) ON DELETE SET NULL,
  delivery_mode TEXT NOT NULL DEFAULT 'mock',
  status TEXT NOT NULL CHECK(status IN ('sent', 'received', 'failed', 'blocked')) DEFAULT 'sent',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_conv_biz_quote ON conversation_messages(business_id, quote_id, id);

CREATE TABLE IF NOT EXISTS automation_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
  direction TEXT NOT NULL CHECK(direction IN ('outbound', 'inbound')),
  event_type TEXT NOT NULL,
  target_url TEXT,
  request_payload_json TEXT NOT NULL,
  response_status INTEGER,
  response_body TEXT,
  latency_ms INTEGER,
  status TEXT NOT NULL CHECK(status IN ('delivered', 'failed', 'simulated', 'rejected')),
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_automation_logs_biz ON automation_logs(business_id, id DESC);

CREATE TABLE IF NOT EXISTS follow_up_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  step_number INTEGER NOT NULL,
  delay_days INTEGER NOT NULL,
  email_subject TEXT NOT NULL DEFAULT '',
  email_body TEXT NOT NULL DEFAULT '',
  sms_body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(business_id, step_number)
);

CREATE TABLE IF NOT EXISTS automation_workflows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  trigger_event TEXT NOT NULL,
  condition_field TEXT,
  condition_op TEXT NOT NULL DEFAULT 'any',
  condition_value TEXT,
  action_type TEXT NOT NULL DEFAULT 'builtin_pipeline',
  action_config_json TEXT NOT NULL DEFAULT '{}',
  nodes_json TEXT NOT NULL DEFAULT '[]',
  is_active INTEGER NOT NULL DEFAULT 1,
  is_system INTEGER NOT NULL DEFAULT 0,
  run_count INTEGER NOT NULL DEFAULT 0,
  last_run_at TEXT,
  last_status TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(business_id, code)
);

CREATE INDEX IF NOT EXISTS idx_wf_biz_trigger ON automation_workflows(business_id, trigger_event, is_active);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  workflow_id INTEGER NOT NULL REFERENCES automation_workflows(id) ON DELETE CASCADE,
  quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
  trigger_event TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('success', 'skipped', 'failed')),
  summary TEXT NOT NULL,
  node_trace_json TEXT NOT NULL DEFAULT '[]',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wf_runs_biz ON workflow_runs(business_id, id DESC);

CREATE TABLE IF NOT EXISTS business_integrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('zapier', 'make', 'n8n', 'ifttt', 'pipedream', 'webhook')),
  label TEXT NOT NULL,
  webhook_url TEXT NOT NULL DEFAULT '',
  is_enabled INTEGER NOT NULL DEFAULT 0,
  events_json TEXT NOT NULL DEFAULT '["followup_sent","auto_reply_sent","inbound_reply","quote_won","quote_created","send_failed","opt_out"]',
  last_triggered_at TEXT,
  last_status TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(business_id, provider)
);
`;

function ensureColumn(db: AppDatabase, table: string, column: string, definitionSql: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definitionSql}`);
  }
}

function runAdditiveMigrations(db: AppDatabase): void {
  ensureColumn(db, 'quotes', 'notes', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'quotes', 'external_id', 'TEXT');
  ensureColumn(db, 'quotes', 'source', "TEXT NOT NULL DEFAULT 'manual'");
  ensureColumn(db, 'quotes', 'last_reply_at', 'TEXT');
  ensureColumn(db, 'quotes', 'auto_replies_sent', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'quotes', 'last_auto_reply_at', 'TEXT');
  ensureColumn(db, 'outbox_messages', 'delivery_mode', "TEXT NOT NULL DEFAULT 'mock'");

  // Ensure older databases that had a CHECK constraint on alerts.type still allow 'escalation'
  const alertSchema = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'alerts'`)
    .get() as { sql: string } | undefined;
  if (alertSchema && alertSchema.sql.includes('CHECK(type IN')) {
    db.exec(`
      BEGIN;
      CREATE TABLE alerts_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        is_resolved INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      INSERT INTO alerts_v2 SELECT id, business_id, quote_id, type, title, message, is_resolved, created_at, resolved_at FROM alerts;
      DROP TABLE alerts;
      ALTER TABLE alerts_v2 RENAME TO alerts;
      CREATE INDEX IF NOT EXISTS idx_alerts_business_resolved ON alerts(business_id, is_resolved);
      COMMIT;
    `);
  }
}

export function generateWebhookSecret(): string {
  return `ldg_${crypto.randomBytes(20).toString('hex')}`;
}

export function openDatabase(dbPath?: string): AppDatabase {
  const resolvedPath = dbPath ?? path.resolve(process.cwd(), 'data', 'followup.db');
  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }
  const db = new DatabaseSync(resolvedPath);
  db.exec(SCHEMA_SQL);
  runAdditiveMigrations(db);
  ensureDefaultState(db);
  ensureExistingBusinessesHaveDefaults(db);
  return db;
}

function ensureDefaultState(db: AppDatabase): void {
  const insert = db.prepare('INSERT OR IGNORE INTO app_state (key, value) VALUES (?, ?)');
  insert.run('test_mode', 'false');
  insert.run('virtual_offset_ms', '0');
  insert.run('last_scheduler_run_at', '');
}

function ensureExistingBusinessesHaveDefaults(db: AppDatabase): void {
  const bizRows = db.prepare('SELECT id, created_at FROM businesses').all() as Array<{ id: number; created_at: string }>;
  for (const row of bizRows) {
    ensureBusinessAutomationConfig(db, row.id, row.created_at);
    seedDefaultWorkflows(db, row.id, row.created_at);
    ensureDefaultIntegrations(db, row.id, row.created_at);
  }
}

export function ensureDefaultIntegrations(db: AppDatabase, businessId: number, nowIso: string): void {
  const defaults = [
    { provider: 'zapier', label: 'Zapier (Free: 100 tasks/mo)' },
    { provider: 'make', label: 'Make.com (Free: 1,000 ops/mo)' },
    { provider: 'n8n', label: 'n8n (Free Self-Hosted)' },
    { provider: 'ifttt', label: 'IFTTT Webhooks (Free Tier)' },
    { provider: 'pipedream', label: 'Pipedream HTTP (Free Tier)' },
    { provider: 'webhook', label: 'Custom Webhook / Google Sheets' },
  ];
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO business_integrations (
      business_id, provider, label, webhook_url, is_enabled, created_at, updated_at
    ) VALUES (?, ?, ?, '', 0, ?, ?)
  `);
  for (const d of defaults) {
    stmt.run(businessId, d.provider, d.label, nowIso, nowIso);
  }
}

export function seedDefaultWorkflows(db: AppDatabase, businessId: number, nowIso: string): void {
  const defaults = [
    {
      code: 'WF-01',
      name: 'Auto Follow-Up Dispatcher',
      description: 'Runs on schedule, enforces sending hours, daily caps, consent, STOP list, deduplication, and retries.',
      trigger: 'schedule_tick',
      actionType: 'builtin_pipeline',
      nodes: [
        { id: 'n1', label: 'Schedule Trigger', kind: 'trigger', detail: 'Every 30s + manual / clock move' },
        { id: 'n2', label: 'Hours & Cap Guard', kind: 'condition', detail: 'Business TZ + daily cap' },
        { id: 'n3', label: 'Consent & STOP Filter', kind: 'condition', detail: 'No consent = no send' },
        { id: 'n4', label: 'Render & Dispatch', kind: 'action', detail: 'Per-step template + retry' },
        { id: 'n5', label: 'Log Outbox & Inbox', kind: 'notify', detail: 'Unique step lock in SQLite' },
      ],
    },
    {
      code: 'WF-02',
      name: 'Inbound Reply & Auto-Responder',
      description: 'Captures incoming email/SMS replies, evaluates priority rules, sends auto-reply, and alerts the owner.',
      trigger: 'inbound_reply',
      actionType: 'builtin_pipeline',
      nodes: [
        { id: 'n1', label: 'Reply Received', kind: 'trigger', detail: 'Email / SMS / Webhook' },
        { id: 'n2', label: 'STOP Override Check', kind: 'condition', detail: 'STOP always runs first' },
        { id: 'n3', label: 'Match Rule Engine', kind: 'condition', detail: 'Keywords / regex / priority' },
        { id: 'n4', label: 'Auto-Reply & Status', kind: 'action', detail: 'Cooldown & max cap guard' },
        { id: 'n5', label: 'Raise Owner Alert', kind: 'notify', detail: 'Dashboard + thread update' },
      ],
    },
    {
      code: 'WF-03',
      name: 'STOP Opt-Out Compliance Guard',
      description: 'Immediately blocks all future messages from this business to that person and cancels pending retries.',
      trigger: 'opt_out',
      actionType: 'builtin_pipeline',
      nodes: [
        { id: 'n1', label: 'STOP Detected', kind: 'trigger', detail: 'Keyword or manual STOP' },
        { id: 'n2', label: 'Add Suppression', kind: 'action', detail: 'Business-scoped email & phone' },
        { id: 'n3', label: 'Stop Open Quotes', kind: 'action', detail: 'Halts retries & follow-ups' },
        { id: 'n4', label: 'Compliance Alert', kind: 'notify', detail: 'Other businesses unaffected' },
      ],
    },
    {
      code: 'WF-04',
      name: 'Quote Intake & Deduplicator',
      description: 'Validates new CSV, manual, or webhook quotes and upserts without duplicating or restarting sent follow-ups.',
      trigger: 'quote_ingested',
      actionType: 'builtin_pipeline',
      nodes: [
        { id: 'n1', label: 'Quote Received', kind: 'trigger', detail: 'CSV / Manual / Webhook' },
        { id: 'n2', label: 'Validate Fields', kind: 'condition', detail: 'Contact, date, value, status' },
        { id: 'n3', label: 'Deduplicate Upsert', kind: 'action', detail: 'Preserves follow-up step' },
        { id: 'n4', label: 'Queue History Log', kind: 'notify', detail: 'Ready for next tick' },
      ],
    },
    {
      code: 'WF-05',
      name: 'Owner Alert & Failure Escalator',
      description: 'Routes replies needing action, urgent escalations, and exhausted retry failures into your action queue.',
      trigger: 'alert_created',
      actionType: 'builtin_pipeline',
      nodes: [
        { id: 'n1', label: 'Alert Event', kind: 'trigger', detail: 'Reply / Fail / Escalation' },
        { id: 'n2', label: 'Classify Severity', kind: 'condition', detail: 'Urgent vs normal queue' },
        { id: 'n3', label: 'Record Digest', kind: 'action', detail: 'Saved to Alerts + Logs' },
        { id: 'n4', label: 'Optional n8n Sync', kind: 'notify', detail: 'Forwards if n8n enabled' },
      ],
    },
  ];

  const stmt = db.prepare(`
    INSERT OR IGNORE INTO automation_workflows (
      business_id, code, name, description, trigger_event,
      condition_field, condition_op, condition_value,
      action_type, action_config_json, nodes_json,
      is_active, is_system, run_count, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, 'any', NULL, ?, '{}', ?, 1, 1, 0, ?, ?)
  `);

  for (const wf of defaults) {
    stmt.run(
      businessId,
      wf.code,
      wf.name,
      wf.description,
      wf.trigger,
      wf.actionType,
      JSON.stringify(wf.nodes),
      nowIso,
      nowIso
    );
  }
}

export function ensureBusinessAutomationConfig(
  db: AppDatabase,
  businessId: number,
  nowIso?: string
): BusinessAutomationConfig {
  const existing = db
    .prepare('SELECT * FROM business_automations WHERE business_id = ?')
    .get(businessId) as any;
  if (existing) {
    return mapAutomationConfigRow(existing);
  }
  const ts = nowIso ?? new Date().toISOString();
  const secret = generateWebhookSecret();
  db.prepare(`
    INSERT OR IGNORE INTO business_automations (
      business_id, n8n_enabled, delivery_mode, n8n_outbound_url, n8n_alert_url,
      n8n_auto_reply_url, n8n_inbound_secret, n8n_timeout_ms,
      auto_reply_enabled, auto_reply_cooldown_minutes, auto_reply_max_per_quote, updated_at
    ) VALUES (?, 0, 'mock', 'http://localhost:5678/webhook/ledger-outbound', 'http://localhost:5678/webhook/ledger-alert', 'http://localhost:5678/webhook/ledger-auto-reply', ?, 5000, 1, 60, 3, ?)
  `).run(businessId, secret, ts);
  return mapAutomationConfigRow(
    db.prepare('SELECT * FROM business_automations WHERE business_id = ?').get(businessId)
  );
}

export function mapAutomationConfigRow(row: any): BusinessAutomationConfig {
  return {
    businessId: row.business_id,
    n8nEnabled: row.n8n_enabled === 1,
    deliveryMode: row.delivery_mode === 'n8n' ? 'n8n' : 'mock',
    n8nOutboundUrl: row.n8n_outbound_url,
    n8nAlertUrl: row.n8n_alert_url,
    n8nAutoReplyUrl: row.n8n_auto_reply_url,
    n8nInboundSecret: row.n8n_inbound_secret,
    n8nTimeoutMs: row.n8n_timeout_ms,
    autoReplyEnabled: row.auto_reply_enabled === 1,
    autoReplyCooldownMinutes: row.auto_reply_cooldown_minutes,
    autoReplyMaxPerQuote: row.auto_reply_max_per_quote,
    updatedAt: row.updated_at,
  };
}

export function seedDefaultAutoReplyRules(db: AppDatabase, businessId: number, nowIso: string): void {
  const count = (
    db.prepare('SELECT COUNT(*) AS c FROM auto_reply_rules WHERE business_id = ?').get(businessId) as { c: number }
  ).c;
  if (count > 0) return;

  const insert = db.prepare(`
    INSERT INTO auto_reply_rules (
      business_id, name, priority, match_type, pattern, action,
      reply_subject, reply_template, channel_mode, is_active, hit_count, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)
  `);

  const defaults = [
    {
      name: 'Ready to book / approve',
      priority: 10,
      matchType: 'keywords_any',
      pattern: 'book, approved, go ahead, proceed, confirm, yes please, let us do it',
      action: 'mark_won',
      subject: 'Confirmed: {service} with {business}',
      template:
        'Thank you, {name}! We are thrilled to confirm your {service} booking with {business}. Our team will follow up shortly with exact scheduling details. Reply STOP to opt out.',
      channelMode: 'same',
    },
    {
      name: 'Pricing or discount inquiry',
      priority: 20,
      matchType: 'keywords_any',
      pattern: 'price, cost, discount, cheaper, quote breakdown, budget, expensive',
      action: 'auto_reply_and_stop',
      subject: 'Re: Your {service} quote details — {business}',
      template:
        'Hi {name}, happy to walk through the {service} quote ({value}) and see if we can adjust scope or options to fit your budget. Someone from {business} will reach out shortly. Reply STOP to opt out.',
      channelMode: 'same',
    },
    {
      name: 'Call back / reschedule',
      priority: 30,
      matchType: 'keywords_any',
      pattern: 'call me, call back, tomorrow, next week, reschedule, later, friday, monday',
      action: 'auto_reply_and_stop',
      subject: 'Re: Scheduling your {service} call — {business}',
      template:
        'Thanks for letting us know, {name}! We have paused automated reminders for your {service} quote and flagged your preferred timing for our team at {business}. Reply STOP to opt out.',
      channelMode: 'same',
    },
    {
      name: 'Not interested / went elsewhere',
      priority: 40,
      matchType: 'keywords_any',
      pattern: 'not interested, already hired, went with someone, cancel, no thanks, no thank you',
      action: 'mark_lost',
      subject: 'Closing your {service} quote — {business}',
      template:
        'Understood, {name}. Thanks for letting us know! We have closed your {service} quote and stopped future reminders from {business}. Feel free to reach out anytime. Reply STOP to opt out.',
      channelMode: 'same',
    },
    {
      name: 'Complaint / urgent escalation',
      priority: 5,
      matchType: 'keywords_any',
      pattern: 'urgent, complaint, angry, issue, problem, speak to owner, manager',
      action: 'escalate_alert',
      subject: 'Priority follow-up from {business}',
      template:
        'Hi {name}, thank you for flagging this. We have alerted the owner of {business} directly so you receive a personal reply as soon as possible. Reply STOP to opt out.',
      channelMode: 'same',
    },
  ];

  for (const r of defaults) {
    insert.run(
      businessId,
      r.name,
      r.priority,
      r.matchType,
      r.pattern,
      r.action,
      r.subject,
      r.template,
      r.channelMode,
      nowIso,
      nowIso
    );
  }
}

export function seedDefaultFollowUpSteps(db: AppDatabase, businessId: number, nowIso: string): void {
  const count = (
    db.prepare('SELECT COUNT(*) AS c FROM follow_up_steps WHERE business_id = ?').get(businessId) as { c: number }
  ).c;
  if (count > 0) return;

  const insert = db.prepare(`
    INSERT INTO follow_up_steps (
      business_id, step_number, delay_days, email_subject, email_body, sms_body, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const defaults = [
    {
      step: 1,
      days: 2,
      subject: 'Checking in on your {service} quote — {business}',
      emailBody:
        'Hi {name}, just wanted to make sure our quote for {service} came through clearly. Happy to answer any questions or tweak the scope. Reply STOP to unsubscribe.',
      smsBody:
        'Hi {name}, quick check-in from {business} on your {service} quote. Any questions? Reply STOP to opt out.',
    },
    {
      step: 2,
      days: 5,
      subject: 'Still planning your {service}? — {business}',
      emailBody:
        'Hi {name}, we have upcoming availability for {service} and wanted to check if you would like us to reserve a slot or send an updated estimate. Reply STOP to unsubscribe.',
      smsBody:
        'Hi {name}, {business} here—we have upcoming openings for {service}. Want us to hold a slot? Reply STOP to opt out.',
    },
    {
      step: 3,
      days: 14,
      subject: 'Final check-in on your {service} quote — {business}',
      emailBody:
        'Hi {name}, we will close out your {service} quote soon so we do not bother you. If you still want to move ahead with {business}, just reply here anytime. Reply STOP to unsubscribe.',
      smsBody:
        'Hi {name}, last check-in from {business} on your {service} quote before we close it out. Reply anytime if still interested. Reply STOP to opt out.',
    },
  ];

  for (const s of defaults) {
    insert.run(businessId, s.step, s.days, s.subject, s.emailBody, s.smsBody, nowIso, nowIso);
  }
}

export function getAppStateRaw(db: AppDatabase, key: string): string {
  const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : '';
}

export function setAppStateRaw(db: AppDatabase, key: string, value: string): void {
  db.prepare(`
    INSERT INTO app_state (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, value);
}

export function logQuoteEvent(
  db: AppDatabase,
  businessId: number,
  quoteId: number,
  eventType: string,
  summary: string,
  createdAt: string,
  details?: string | null
): void {
  db.prepare(`
    INSERT INTO quote_events (business_id, quote_id, event_type, summary, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(businessId, quoteId, eventType, summary, details ?? null, createdAt);
}

export function createAlert(
  db: AppDatabase,
  businessId: number,
  quoteId: number | null,
  type: AlertType,
  title: string,
  message: string,
  createdAt: string
): number {
  const info = db
    .prepare(`
      INSERT INTO alerts (business_id, quote_id, type, title, message, is_resolved, created_at)
      VALUES (?, ?, ?, ?, ?, 0, ?)
    `)
    .run(businessId, quoteId, type, title, message, createdAt);
  return Number(info.lastInsertRowid);
}

export function logConversationMessage(
  db: AppDatabase,
  params: {
    businessId: number;
    quoteId: number;
    direction: 'outbound_followup' | 'inbound_reply' | 'outbound_auto_reply' | 'outbound_manual';
    channel: 'email' | 'sms';
    sender: string;
    recipient: string;
    subject: string | null;
    body: string;
    matchedRuleId?: number | null;
    deliveryMode?: string;
    status?: 'sent' | 'received' | 'failed' | 'blocked';
    createdAt: string;
  }
): number {
  const info = db
    .prepare(`
      INSERT INTO conversation_messages (
        business_id, quote_id, direction, channel, sender, recipient,
        subject, body, matched_rule_id, delivery_mode, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      params.businessId,
      params.quoteId,
      params.direction,
      params.channel,
      params.sender,
      params.recipient,
      params.subject,
      params.body,
      params.matchedRuleId ?? null,
      params.deliveryMode ?? 'mock',
      params.status ?? (params.direction === 'inbound_reply' ? 'received' : 'sent'),
      params.createdAt
    );
  return Number(info.lastInsertRowid);
}

export function logAutomationEvent(
  db: AppDatabase,
  params: {
    businessId: number;
    quoteId?: number | null;
    direction: 'outbound' | 'inbound';
    eventType: string;
    targetUrl?: string | null;
    requestPayload: unknown;
    responseStatus?: number | null;
    responseBody?: string | null;
    latencyMs?: number | null;
    status: 'delivered' | 'failed' | 'simulated' | 'rejected';
    errorMessage?: string | null;
    createdAt: string;
  }
): number {
  const info = db
    .prepare(`
      INSERT INTO automation_logs (
        business_id, quote_id, direction, event_type, target_url,
        request_payload_json, response_status, response_body, latency_ms,
        status, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      params.businessId,
      params.quoteId ?? null,
      params.direction,
      params.eventType,
      params.targetUrl ?? null,
      typeof params.requestPayload === 'string'
        ? params.requestPayload
        : JSON.stringify(params.requestPayload, null, 2),
      params.responseStatus ?? null,
      params.responseBody ?? null,
      params.latencyMs ?? null,
      params.status,
      params.errorMessage ?? null,
      params.createdAt
    );
  return Number(info.lastInsertRowid);
}
