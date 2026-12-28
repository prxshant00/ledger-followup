import crypto from 'node:crypto';
import fs from 'node:fs';
import { openDatabase } from '../src/server/db.js';
import {
  digest,
  emitPilotEvent,
  initPilot,
  iso,
  randomToken,
  recordReply,
} from '../src/server/pilot-core.js';
import { createLead } from '../src/server/pilot-leads.js';
import {
  createVisualWorkflow,
  initVisualWorkflows,
  triggerVisualWorkflowsForEvent,
} from '../src/server/pilot-workflows.js';
import { initPilotAgent, runAutomationAgent } from '../src/server/pilot-agent.js';

if (fs.existsSync('.env.pilot.local')) process.loadEnvFile('.env.pilot.local');

const db = openDatabase(process.env.LEDGER_DB_PATH);
initPilot(db);
initVisualWorkflows(db);
initPilotAgent(db);

const DEMO_NAME = 'Thames Plumbing & Heating (Demo)';
const now = iso();
const today = now.slice(0, 10);

let biz = db.prepare('SELECT id FROM businesses WHERE name=?').get(DEMO_NAME) as { id: number } | undefined;
if (biz) {
  console.log(`Demo business "${DEMO_NAME}" already exists (ID #${biz.id}). Refreshing links only.`);
} else {
  const inserted = db
    .prepare(
      "INSERT INTO businesses(name,services,tone,owner_email,time_zone,sending_hours_start,sending_hours_end,daily_cap,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    )
    .run(
      DEMO_NAME,
      'Boiler repair, annual servicing, emergency leaks',
      'friendly',
      'owner@thames-demo.local',
      'Europe/London',
      '09:00',
      '18:00',
      25,
      '[2,5,14]',
      2,
      'Quick check-in on your {service} quote',
      'Hi {name}, just checking if you had any questions about your {service} quote from {businessName}. Reply anytime if you would like to go ahead.',
      'Hi {name}, quick check-in on your {service} quote from {businessName}.',
      now,
      now
    );
  biz = { id: Number(inserted.lastInsertRowid) };
  console.log(`Created demo business "${DEMO_NAME}" (ID #${biz.id}).`);
}

const b = biz.id;

// Ensure safe test mode settings
db.prepare(
  'INSERT INTO pilot_settings(business_id,live,notify_new,notify_due) VALUES (?,0,1,1) ON CONFLICT(business_id) DO NOTHING'
).run(b);

// Ensure an active client-scoped API key exists
let demoKey = '';
const existingKey = db.prepare('SELECT id FROM pilot_keys WHERE business_id=? AND revoked=0 LIMIT 1').get(b);
if (!existingKey) {
  demoKey = 'ldg_' + randomToken();
  db.prepare('INSERT INTO pilot_keys(business_id,hash,created_at) VALUES (?,?,?)').run(b, digest(demoKey), now);
}

// Seed 3 enabled Visual Workflows if none exist
const existingWfCount = (db.prepare('SELECT COUNT(*) AS c FROM pilot_visual_workflows WHERE business_id=?').get(b) as { c: number }).c;
if (existingWfCount === 0) {
  createVisualWorkflow(db, b, {
    name: 'Missed Call Triage → Zapier',
    description: 'Flags missed calls, drafts a PII-redacted AI reply, and emits a hot_lead event.',
    enabled: true,
    nodes: [
      { id: 't1', type: 'lead_created', label: 'New Enquiry', x: 40, y: 170, config: {} },
      { id: 'c1', type: 'condition', label: 'Source is Missed call', x: 320, y: 170, config: { field: 'source', operator: 'contains', value: 'missed call' } },
      { id: 'a1', type: 'set_hot', label: 'Mark Priority', x: 610, y: 50, config: { hot: true } },
      { id: 'a2', type: 'ai_draft', label: 'AI Draft (Review Only)', x: 610, y: 190, config: { mode: 'note_only' } },
      { id: 'a3', type: 'emit_event', label: 'Emit to Zapier / n8n', x: 610, y: 330, config: { eventType: 'hot_lead' } },
    ],
    edges: [
      { id: 'e1', from: 't1', to: 'c1' },
      { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
      { id: 'e3', from: 'a1', to: 'a2' },
      { id: 'e4', from: 'a2', to: 'a3' },
    ],
  });
  createVisualWorkflow(db, b, {
    name: 'High-Value Quote → Zapier/n8n',
    description: 'Flags quotes >= £500 and emits a signed hot_lead event.',
    enabled: true,
    nodes: [
      { id: 't1', type: 'quote_created', label: 'New Quote', x: 40, y: 170, config: {} },
      { id: 'c1', type: 'condition', label: 'Value ≥ £500', x: 320, y: 170, config: { field: 'value', operator: 'gte', value: '500' } },
      { id: 'a1', type: 'set_hot', label: 'Mark Priority', x: 610, y: 80, config: { hot: true } },
      { id: 'a2', type: 'emit_event', label: 'Send to Zapier / n8n', x: 610, y: 240, config: { eventType: 'hot_lead' } },
    ],
    edges: [
      { id: 'e1', from: 't1', to: 'c1' },
      { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
      { id: 'e3', from: 'a1', to: 'a2' },
    ],
  });
  createVisualWorkflow(db, b, {
    name: 'Consent-Gated Follow-Up',
    description: 'Queues approval drafts only when email consent is recorded.',
    enabled: true,
    nodes: [
      { id: 't1', type: 'follow_up_due', label: 'Follow-Up Due', x: 40, y: 170, config: {} },
      { id: 'c1', type: 'condition', label: 'Consent Recorded', x: 320, y: 170, config: { field: 'consent', operator: 'is_true', value: 'true' } },
      { id: 'a1', type: 'queue_approval', label: 'Queue for Approval', x: 610, y: 80, config: { subject: 'Quick check-in on your quote' } },
      { id: 'a2', type: 'add_note', label: 'Manual Callback Note', x: 610, y: 250, config: { note: 'No email consent — call back manually.' } },
    ],
    edges: [
      { id: 'e1', from: 't1', to: 'c1' },
      { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
      { id: 'e3', from: 'c1', to: 'a2', branch: 'false' },
    ],
  });
  console.log('Seeded 3 enabled Visual Workflows.');
}

// Seed Enquiries (idempotent by externalId)
const lead1 = createLead(db, b, {
  name: 'Claire Bennett (Demo)',
  phone: '07700900111',
  service: 'Emergency boiler leak',
  source: 'Missed call',
  details: 'Missed call at 09:15 — water dripping from pipe under boiler.',
  location: 'SW15',
  externalId: 'demo-missed-call-1',
  consent: false,
  hot: true,
});
if (lead1.status === 201) {
  triggerVisualWorkflowsForEvent(db, b, 'lead_created', {
    quoteId: (lead1.body as { id: number }).id,
    name: 'Claire Bennett (Demo)',
    service: 'Emergency boiler leak',
    source: 'Missed call',
    value: 0,
    consent: false,
  });
}

const lead2 = createLead(db, b, {
  name: 'Daniel Brooks (Demo)',
  email: 'daniel.demo@example.com',
  phone: '07700900222',
  service: 'Annual boiler service',
  source: 'Website form',
  details: 'Requested next-week morning appointment.',
  location: 'E14',
  externalId: 'demo-web-lead-1',
  consent: true,
});
if (lead2.status === 201) {
  triggerVisualWorkflowsForEvent(db, b, 'lead_created', {
    quoteId: (lead2.body as { id: number }).id,
    name: 'Daniel Brooks (Demo)',
    service: 'Annual boiler service',
    source: 'Website form',
    value: 140,
    consent: true,
  });
}

// Seed 2 Quotes (idempotent by dedup_key)
const q1Dedup = `demo-quote-high-${today}`;
let q1 = db.prepare('SELECT id FROM quotes WHERE business_id=? AND dedup_key=?').get(b, q1Dedup) as { id: number } | undefined;
if (!q1) {
  const ins = db
    .prepare(
      "INSERT INTO quotes(business_id,name,email,phone,service,quote_date,value,status,consent,preferred_channel,dedup_key,notes,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'open',1,'email',?,?,?,?,?)"
    )
    .run(b, 'Hannah Patel (Demo)', 'hannah.demo@example.com', '07700900333', 'Combi boiler replacement', today, 850, q1Dedup, 'High-value quote — awaiting approval.', 'n8n', now, now);
  q1 = { id: Number(ins.lastInsertRowid) };
  triggerVisualWorkflowsForEvent(db, b, 'quote_created', {
    quoteId: q1.id,
    name: 'Hannah Patel (Demo)',
    service: 'Combi boiler replacement',
    source: 'n8n',
    value: 850,
    consent: true,
  });
  // Add a simulated approval preview so Approvals tab is populated
  db.prepare(
    "INSERT OR IGNORE INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,created_at,updated_at) VALUES (?,?,1,'simulated',?,?,?,?)"
  ).run(
    b,
    q1.id,
    crypto.randomBytes(24).toString('base64url'),
    JSON.stringify({
      to: 'hannah.demo@example.com',
      subject: 'Quick check-in on your Combi boiler replacement quote',
      body: 'Hi Hannah, just checking if you had any questions about your Combi boiler replacement quote from Thames Plumbing & Heating (Demo). Reply anytime if you would like to go ahead.',
    }),
    now,
    now
  );
}

const q2Dedup = `demo-quote-replied-${today}`;
let q2 = db.prepare('SELECT id FROM quotes WHERE business_id=? AND dedup_key=?').get(b, q2Dedup) as { id: number } | undefined;
if (!q2) {
  const ins = db
    .prepare(
      "INSERT INTO quotes(business_id,name,email,phone,service,quote_date,value,status,consent,preferred_channel,dedup_key,notes,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'open',1,'email',?,?,?,?,?)"
    )
    .run(b, 'Oliver Grant (Demo)', 'oliver.demo@example.com', '07700900444', 'Radiator flush & valve fix', today, 220, q2Dedup, 'Sent quote via Zapier.', 'Zapier', now, now);
  q2 = { id: Number(ins.lastInsertRowid) };
  recordReply(db, b, q2.id, 'Hi! Thanks for the quote. Can you confirm if Thursday morning works?');
  emitPilotEvent(db, b, 'reply', { quoteId: q2.id, source: 'demo' });
}

// Seed initial Agent Chat messages if empty
const existingChat = (db.prepare('SELECT COUNT(*) AS c FROM pilot_agent_messages WHERE business_id=?').get(b) as { c: number }).c;
if (existingChat === 0) {
  runAutomationAgent(db, b, 'Check my Zapier and n8n status');
  runAutomationAgent(db, b, 'Show client summary');
}

db.close();

console.log('\nDemo environment configured safely in TEST MODE (LEDGER_ALLOW_LIVE=0).');
console.log(`Business: ${DEMO_NAME} (ID #${b})`);
if (demoKey) console.log(`Demo client API key (save now): ${demoKey}`);
console.log('Open http://localhost:4317 and select "Thames Plumbing & Heating (Demo)".');
console.log('Check: Home, Enquiries, Quotes & Inbox, Approvals, and Automations (Agent Chat + Visual Workflows).\n');
