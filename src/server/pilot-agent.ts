import type { AppDatabase } from './db.js';
import { activeAiModel, aiConfigured } from './pilot-ai.js';
import { emitPilotEvent, iso, liveReady } from './pilot-core.js';
import {
  createVisualWorkflow,
  executeVisualWorkflow,
  initVisualWorkflows,
  listVisualWorkflows,
  type WorkflowEdge,
  type WorkflowNode,
} from './pilot-workflows.js';

export interface AgentToolTrace {
  tool: string;
  status: 'ok' | 'blocked' | 'info';
  summary: string;
  data?: Record<string, unknown>;
}

export interface AgentMessage {
  id: number;
  businessId: number;
  role: 'user' | 'assistant';
  content: string;
  tools: AgentToolTrace[];
  createdAt: string;
}

export function initPilotAgent(db: AppDatabase) {
  initVisualWorkflows(db);
  db.exec(
    'CREATE TABLE IF NOT EXISTS pilot_agent_messages (' +
      'id INTEGER PRIMARY KEY, ' +
      'business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, ' +
      'role TEXT NOT NULL, ' +
      'content TEXT NOT NULL, ' +
      "tools_json TEXT NOT NULL DEFAULT '[]', " +
      'created_at TEXT NOT NULL);' +
      'CREATE INDEX IF NOT EXISTS idx_pilot_agent_biz ON pilot_agent_messages(business_id,id);'
  );
}

export function getAgentContext(db: AppDatabase, businessId: number) {
  initPilotAgent(db);
  const biz = db.prepare('SELECT id,name,services,owner_email,time_zone FROM businesses WHERE id=?').get(businessId) as any;
  const settings = db.prepare('SELECT live,hook_url FROM pilot_settings WHERE business_id=?').get(businessId) as any;
  const activeKey = Boolean(db.prepare('SELECT 1 FROM pilot_keys WHERE business_id=? AND revoked=0 LIMIT 1').get(businessId));
  const leadsCount = Number((db.prepare('SELECT COUNT(*) AS c FROM pilot_leads WHERE business_id=?').get(businessId) as any)?.c || 0);
  const openQuotes = Number((db.prepare("SELECT COUNT(*) AS c FROM pilot_visible_quotes WHERE business_id=? AND status='open'").get(businessId) as any)?.c || 0);
  const wonValue = Number((db.prepare("SELECT COALESCE(SUM(value),0) AS s FROM quotes WHERE business_id=? AND status='won'").get(businessId) as any)?.s || 0);
  const wfCount = Number((db.prepare('SELECT COUNT(*) AS c FROM pilot_visual_workflows WHERE business_id=?').get(businessId) as any)?.c || 0);
  const webhookHosts = (process.env.LEDGER_WEBHOOK_HOSTS || '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

  return {
    business: {
      id: biz?.id ?? businessId,
      name: biz?.name ?? 'Business',
      services: biz?.services ?? '',
      ownerEmail: biz?.owner_email ?? '',
      timeZone: biz?.time_zone ?? 'Europe/London',
    },
    connectors: {
      hasApiKey: activeKey,
      webhookUrl: settings?.hook_url || '',
      zapierAllowlisted: webhookHosts.includes('hooks.zapier.com'),
      webhookHosts,
      liveMode: Boolean(settings?.live) && liveReady(),
      resendReady: liveReady(),
      aiConfigured: aiConfigured(),
      aiModel: activeAiModel(),
    },
    metrics: { leadsCount, openQuotes, wonValue, workflowCount: wfCount },
  };
}

export function listAgentMessages(db: AppDatabase, businessId: number): AgentMessage[] {
  initPilotAgent(db);
  const rows = db
    .prepare('SELECT * FROM (SELECT * FROM pilot_agent_messages WHERE business_id=? ORDER BY id DESC LIMIT 80) ORDER BY id ASC')
    .all(businessId) as any[];
  return rows.map((r) => ({
    id: r.id,
    businessId: r.business_id,
    role: r.role,
    content: r.content,
    tools: JSON.parse(r.tools_json || '[]'),
    createdAt: r.created_at,
  }));
}

export function clearAgentMessages(db: AppDatabase, businessId: number) {
  initPilotAgent(db);
  db.prepare('DELETE FROM pilot_agent_messages WHERE business_id=?').run(businessId);
}

function saveMessage(db: AppDatabase, businessId: number, role: 'user' | 'assistant', content: string, tools: AgentToolTrace[] = []) {
  const now = iso();
  db.prepare('INSERT INTO pilot_agent_messages(business_id,role,content,tools_json,created_at) VALUES (?,?,?,?,?)').run(
    businessId,
    role,
    content,
    JSON.stringify(tools),
    now
  );
}

function extractAmount(text: string): number {
  const match = text.match(/[£$]?\s*(\d{2,6})/);
  return match ? Number(match[1]) : 500;
}

export function runAutomationAgent(db: AppDatabase, businessId: number, rawMessage: string) {
  initPilotAgent(db);
  const message = String(rawMessage || '').trim().slice(0, 2000);
  if (!message) return { status: 400, body: { error: 'Enter a message for the automation agent.' } };

  const ctx = getAgentContext(db, businessId);
  saveMessage(db, businessId, 'user', message);

  const lower = message.toLowerCase();
  // Natural-language commands are deliberately conservative: an explicit
  // negation must not create a draft, run a simulation or emit an event.
  const denies = (verbs: string) => new RegExp('\\b(?:do not|don\'t|never|not to)\\s+(?:\\w+\\s+){0,2}(?:' + verbs + ')\\b').test(lower);
  const tools: AgentToolTrace[] = [];
  const replies: string[] = [];
  let createdWorkflowId: number | null = null;

  // Tool 1: Create a visual workflow connected to Zapier/n8n & client details
  if (/(build|create|make|set up|setup|generate).*(workflow|automation|flow|agent|bot|zap)/.test(lower) &&
      !denies('build|create|make|set up|setup|generate')) {
    const isQuote = /quote/.test(lower);
    const isConsent = /consent|email|follow[- ]?up|approval/.test(lower);
    const isZapOrN8n = /zapier|n8n|webhook|event/.test(lower);
    const threshold = extractAmount(message);

    let name = `${ctx.business.name} — Missed Call Triage`;
    let description = `Auto-generated for ${ctx.business.name}. Flags missed calls, prepares a PII-redacted AI draft, and notifies the owner.`;
    let nodes: WorkflowNode[];
    let edges: WorkflowEdge[];

    if (isQuote && isZapOrN8n) {
      name = `${ctx.business.name} — High-Value Quote → Zapier/n8n`;
      description = `For quotes >= £${threshold}, marks priority and emits a signed hot_lead event to Zapier/n8n.`;
      nodes = [
        { id: 't1', type: 'quote_created', label: 'New Quote', x: 40, y: 170, config: {} },
        { id: 'c1', type: 'condition', label: `Value ≥ £${threshold}`, x: 320, y: 170, config: { field: 'value', operator: 'gte', value: String(threshold) } },
        { id: 'a1', type: 'set_hot', label: 'Mark Priority', x: 610, y: 70, config: { hot: true } },
        { id: 'a2', type: 'emit_event', label: 'Send to Zapier / n8n', x: 610, y: 240, config: { eventType: 'hot_lead' } },
      ];
      edges = [
        { id: 'e1', from: 't1', to: 'c1' },
        { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
        { id: 'e3', from: 'a1', to: 'a2' },
      ];
    } else if (isConsent) {
      name = `${ctx.business.name} — Consent-Gated Follow-Up`;
      description = `Checks email consent before queuing a follow-up for human approval. Phone-only leads get a manual note.`;
      nodes = [
        { id: 't1', type: 'follow_up_due', label: 'Follow-Up Due', x: 40, y: 170, config: {} },
        { id: 'c1', type: 'condition', label: 'Consent Recorded', x: 320, y: 170, config: { field: 'consent', operator: 'is_true', value: 'true' } },
        { id: 'a1', type: 'queue_approval', label: 'Queue for Approval', x: 610, y: 70, config: { subject: `Following up from ${ctx.business.name}` } },
        { id: 'a2', type: 'add_note', label: 'Manual Callback Note', x: 610, y: 250, config: { note: 'No email consent — call back manually.' } },
      ];
      edges = [
        { id: 'e1', from: 't1', to: 'c1' },
        { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
        { id: 'e3', from: 'c1', to: 'a2', branch: 'false' },
      ];
    } else {
      nodes = [
        { id: 't1', type: 'lead_created', label: 'New Enquiry', x: 40, y: 170, config: {} },
        { id: 'c1', type: 'condition', label: 'Source is Missed call', x: 320, y: 170, config: { field: 'source', operator: 'contains', value: 'missed call' } },
        { id: 'a1', type: 'set_hot', label: 'Mark Priority', x: 610, y: 50, config: { hot: true } },
        { id: 'a2', type: 'ai_draft', label: 'AI Draft (Review Only)', x: 610, y: 190, config: { mode: 'note_only' } },
        { id: 'a3', type: 'emit_event', label: 'Emit to Zapier / n8n', x: 610, y: 330, config: { eventType: 'hot_lead' } },
      ];
      edges = [
        { id: 'e1', from: 't1', to: 'c1' },
        { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
        { id: 'e3', from: 'a1', to: 'a2' },
        { id: 'e4', from: 'a2', to: 'a3' },
      ];
    }

    const created = createVisualWorkflow(db, businessId, { name, description, enabled: false, nodes, edges });
    if (created.status === 201) {
      const wf = created.body as { id: number; name: string };
      createdWorkflowId = wf.id;
      tools.push({
        tool: 'create_workflow',
        status: 'ok',
        summary: `Created workflow "${wf.name}" (#${wf.id}) with ${nodes.length} nodes.`,
        data: { workflowId: wf.id, name: wf.name },
      });
      replies.push(
        `I built **"${wf.name}"** inside Visual Workflows for **${ctx.business.name}** (${nodes.length} nodes, saved as Draft so nothing fires before you review it). Click **Open in Visual Builder** to drag nodes, customize rules, or run a dry-run test.`
      );
    }
  }

  // Tool 2: Run a dry-run simulation on latest (or just-created) workflow
  if (/(run|test|simulate|dry[- ]?run)/.test(lower) && !/(test event|emit|send event)/.test(lower) &&
      !denies('run|test|simulate|dry[- ]?run')) {
    const wfList = listVisualWorkflows(db, businessId).workflows;
    const targetId = createdWorkflowId ?? wfList[0]?.id;
    if (!targetId) {
      tools.push({ tool: 'run_workflow_dry_run', status: 'blocked', summary: 'No workflow exists yet for this client.' });
      replies.push(`**${ctx.business.name}** does not have a workflow yet. Ask me to *"build a missed call workflow"* first.`);
    } else {
      const val = extractAmount(message);
      const consent = /with consent|consent true|consented/.test(lower) ? true : !/no consent|without consent/.test(lower);
      const run = executeVisualWorkflow(
        db,
        businessId,
        targetId,
        {
          name: `${ctx.business.name} Test Lead`,
          service: ctx.business.services || 'Boiler repair',
          source: /quote/.test(lower) ? 'Website form' : 'Missed call',
          value: val,
          consent,
        },
        'dry_run'
      );
      if (run.status === 200) {
        const r = run.body as { id: number; status: string; steps: Array<{ label: string; status: string }> };
        tools.push({
          tool: 'run_workflow_dry_run',
          status: 'ok',
          summary: `Dry-run #${r.id} ${r.status} across ${r.steps.length} step(s).`,
          data: { workflowId: targetId, runId: r.id, steps: r.steps },
        });
        replies.push(
          `Dry-run completed (**${r.status}**, no customer data modified): ${r.steps.map((s) => `${s.label} [${s.status}]`).join(' → ')}.`
        );
      }
    }
  }

  // Tool 3: Emit a safe test webhook event to Zapier / n8n
  if (/(send|emit|trigger|fire).*(event|zapier|n8n|webhook|hot_lead|hot lead|won|reply)/.test(lower) &&
      !/\b(?:do not|don't|never|not to|no)\b/.test(lower)) {
    const eventType = /won/.test(lower)
      ? 'won'
      : /reply/.test(lower)
      ? 'reply'
      : /due/.test(lower)
      ? 'follow_up_due'
      : 'hot_lead';
    emitPilotEvent(db, businessId, eventType, {
      source: 'automation_agent',
      businessName: ctx.business.name,
      note: 'Simulated from Automation Agent Chat',
      simulated: true,
    }, true);
    const modeLabel = 'recorded as simulated (no external delivery)';
    tools.push({
      tool: 'emit_event',
      status: 'ok',
      summary: `Event "${eventType}" ${modeLabel}.`,
      data: { eventType, liveMode: ctx.connectors.liveMode, simulated: true },
    });
    replies.push(
      `Simulated signed event **\`${eventType}\`** for **${ctx.business.name}** (${modeLabel}). Check **API & Webhooks → Recent events** to inspect it.`
    );
  }

  // Tool 4: Check Zapier / n8n / AI / Resend connector status
  if (/(status|check|connect|zapier|n8n|resend|webhook|key|ready|health)/.test(lower) && tools.length === 0) {
    tools.push({
      tool: 'check_connectors',
      status: 'info',
      summary: `Key: ${ctx.connectors.hasApiKey ? 'active' : 'missing'} · Zapier host: ${ctx.connectors.zapierAllowlisted ? 'allowlisted' : 'missing'} · Webhook: ${ctx.connectors.webhookUrl ? 'configured' : 'unset'} · AI: ${ctx.connectors.aiConfigured ? ctx.connectors.aiModel : 'disabled'}`,
      data: ctx.connectors,
    });
    replies.push(
      [
        `**Connector status for ${ctx.business.name}:**`,
        `- **Client API key**: ${ctx.connectors.hasApiKey ? 'Active (scoped to this client)' : 'Not generated yet — click **Generate client API key** in Visual Workflows'}`,
        `- **Zapier host allowlist**: ${ctx.connectors.zapierAllowlisted ? 'Ready (`hooks.zapier.com`)' : 'Missing `hooks.zapier.com` in `LEDGER_WEBHOOK_HOSTS`'}`,
        `- **Outgoing webhook URL**: ${ctx.connectors.webhookUrl ? ctx.connectors.webhookUrl : 'Not set yet (paste your Zapier Catch Raw Hook or n8n Webhook URL)'}`,
        `- **Resend email delivery**: ${ctx.connectors.resendReady ? 'Configured' : 'Test mode (add Resend keys in `.env.pilot.local`)'}`,
        `- **Low-cost AI drafts**: ${ctx.connectors.aiConfigured ? `Enabled (${ctx.connectors.aiModel})` : 'Disabled (add `OPENAI_API_KEY` to `.env.pilot.local`)'}`,
      ].join('\n')
    );
  }

  // Tool 5: Client summary / list workflows / default helpful guide
  if (tools.length === 0 || /(summary|stats|overview|pipeline|leads|quotes|list)/.test(lower)) {
    const wfList = listVisualWorkflows(db, businessId).workflows;
    tools.push({
      tool: 'get_client_summary',
      status: 'info',
      summary: `${ctx.metrics.leadsCount} enquiries · ${ctx.metrics.openQuotes} open quotes · £${ctx.metrics.wonValue} won · ${wfList.length} workflows`,
    });
    replies.push(
      [
        `**${ctx.business.name}** snapshot: **${ctx.metrics.leadsCount}** enquiries, **${ctx.metrics.openQuotes}** open quotes, **£${ctx.metrics.wonValue.toLocaleString()}** won, and **${wfList.length}** visual workflow(s).`,
        wfList.length ? `Saved flows: ${wfList.map((w) => `"${w.name}" (${w.enabled ? 'On' : 'Draft'})`).join(', ')}.` : '',
        `Try asking me to:\n- *"Build a missed call Zapier workflow"*\n- *"Create a quote workflow over £750 for Zapier"*\n- *"Run a dry-run test on my workflow"*\n- *"Send a test hot_lead event to Zapier"*\n- *"Check my Zapier and n8n status"*`,
      ]
        .filter(Boolean)
        .join('\n\n')
    );
  }

  const assistantText = replies.join('\n\n');
  saveMessage(db, businessId, 'assistant', assistantText, tools);

  return {
    status: 200,
    body: {
      reply: assistantText,
      tools,
      createdWorkflowId,
      context: getAgentContext(db, businessId),
      messages: listAgentMessages(db, businessId),
    },
  };
}
