import type { AppDatabase } from './db.js';
import { createAlert, logQuoteEvent } from './db.js';
import { emitPilotEvent, iso, queuePilotDraft } from './pilot-core.js';

export type WorkflowNodeCategory = 'trigger' | 'condition' | 'action';

export type WorkflowNodeType =
  | 'lead_created'
  | 'quote_created'
  | 'reply_received'
  | 'quote_won'
  | 'follow_up_due'
  | 'condition'
  | 'set_hot'
  | 'set_stage'
  | 'add_note'
  | 'create_alert'
  | 'ai_draft'
  | 'emit_event'
  | 'queue_approval'
  | 'review_request'
  | 'appointment_reminder'
  | 'invoice_reminder';

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  label: string;
  x: number;
  y: number;
  config: Record<string, string | number | boolean>;
}

export interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  branch?: 'true' | 'false';
}

export interface WorkflowRecord {
  id: number;
  businessId: number;
  name: string;
  description: string;
  enabled: boolean;
  zapierUrl: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  createdAt: string;
  updatedAt: string;
}

export function isValidZapierWorkflowUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      (host === 'zapier.com' || host.endsWith('.zapier.com') || host.endsWith('.zapier.app'))
    );
  } catch {
    return false;
  }
}

export interface WorkflowStepTrace {
  nodeId: string;
  nodeType: WorkflowNodeType;
  label: string;
  status: 'matched' | 'executed' | 'skipped' | 'blocked' | 'failed';
  message: string;
}

export interface WorkflowRunResult {
  id: number;
  workflowId: number;
  triggerType: string;
  mode: 'dry_run' | 'live';
  status: 'completed' | 'stopped' | 'failed';
  steps: WorkflowStepTrace[];
  error: string | null;
  createdAt: string;
}

export interface NodeCatalogItem {
  type: WorkflowNodeType;
  category: WorkflowNodeCategory;
  label: string;
  description: string;
  defaultConfig: Record<string, string | number | boolean>;
}

export const MAX_WORKFLOW_STEPS = 16;
export const MAX_WORKFLOW_NODES = 20;

export const NODE_CATALOG: NodeCatalogItem[] = [
  { type: 'lead_created', category: 'trigger', label: 'New Enquiry', description: 'Starts when a missed call or website lead arrives.', defaultConfig: {} },
  { type: 'quote_created', category: 'trigger', label: 'New Quote', description: 'Starts when a quote is created or imported.', defaultConfig: {} },
  { type: 'reply_received', category: 'trigger', label: 'Customer Replied', description: 'Starts when a customer replies by email or manually.', defaultConfig: {} },
  { type: 'quote_won', category: 'trigger', label: 'Quote Won', description: 'Starts when a quote is marked won.', defaultConfig: {} },
  { type: 'follow_up_due', category: 'trigger', label: 'Follow-Up Due', description: 'Starts when a scheduled follow-up becomes due.', defaultConfig: {} },
  {
    type: 'condition',
    category: 'condition',
    label: 'If / Else Rule',
    description: 'Branch on service, source, value, stage, consent, or priority.',
    defaultConfig: { field: 'value', operator: 'gte', value: '500' },
  },
  { type: 'set_hot', category: 'action', label: 'Mark Priority', description: 'Flags the enquiry or quote as hot/priority.', defaultConfig: { hot: true } },
  { type: 'set_stage', category: 'action', label: 'Update Stage', description: 'Moves an enquiry to a pipeline stage.', defaultConfig: { stage: 'follow_up_required' } },
  { type: 'add_note', category: 'action', label: 'Add Internal Note', description: 'Records a note in the activity timeline.', defaultConfig: { note: 'Reviewed by workflow automation.' } },
  { type: 'create_alert', category: 'action', label: 'Owner Alert', description: 'Creates an in-app alert needing attention.', defaultConfig: { title: 'Priority item needs review', message: 'Check this enquiry or quote in Ledger.' } },
  { type: 'ai_draft', category: 'action', label: 'AI Draft (Review Only)', description: 'Creates an internal task for an operator to generate and review an optional AI suggestion.', defaultConfig: { mode: 'note_only' } },
  { type: 'emit_event', category: 'action', label: 'Send Signed Event', description: 'Dispatches a signed event to Zapier / n8n webhooks.', defaultConfig: { eventType: 'hot_lead' } },
  { type: 'queue_approval', category: 'action', label: 'Queue for Approval', description: 'Places a follow-up in Approvals for human review. Never auto-sends.', defaultConfig: { subject: 'Following up on your enquiry' } },
  { type: 'review_request', category: 'action', label: 'Google Review Request', description: 'Creates an internal task to review a possible post-job review request. Does not schedule or send email.', defaultConfig: { reviewUrl: 'https://g.page/r/YOUR-BUSINESS/review', delayHours: 2 } },
  { type: 'appointment_reminder', category: 'action', label: 'Appointment Reminder', description: 'Creates an internal task to review and schedule a visit reminder manually.', defaultConfig: { hoursBefore: 24, message: 'Quick reminder about your upcoming appointment.' } },
  { type: 'invoice_reminder', category: 'action', label: 'Invoice Reminder', description: 'Creates an internal task to review and schedule an invoice reminder manually.', defaultConfig: { daysAfterWon: 7, message: 'Gentle reminder regarding your recent invoice.' } },
];

const VALID_TYPES = new Set<string>(NODE_CATALOG.map((n) => n.type));
const TRIGGER_TYPES = new Set<string>(NODE_CATALOG.filter((n) => n.category === 'trigger').map((n) => n.type));
const VALID_STAGES = new Set(['new', 'contacted', 'follow_up_required', 'won', 'lost']);

export function initVisualWorkflows(db: AppDatabase) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS pilot_visual_workflows (' +
      'id INTEGER PRIMARY KEY, ' +
      'business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, ' +
      'name TEXT NOT NULL, ' +
      "description TEXT NOT NULL DEFAULT '', " +
      'enabled INTEGER NOT NULL DEFAULT 0, ' +
      'nodes_json TEXT NOT NULL, ' +
      'edges_json TEXT NOT NULL, ' +
      'created_at TEXT NOT NULL, ' +
      'updated_at TEXT NOT NULL);' +
      'CREATE INDEX IF NOT EXISTS idx_visual_wf_business ON pilot_visual_workflows(business_id);' +
      'CREATE TABLE IF NOT EXISTS pilot_visual_workflow_runs (' +
      'id INTEGER PRIMARY KEY, ' +
      'business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, ' +
      'workflow_id INTEGER NOT NULL REFERENCES pilot_visual_workflows(id) ON DELETE CASCADE, ' +
      'trigger_type TEXT NOT NULL, ' +
      'mode TEXT NOT NULL, ' +
      'status TEXT NOT NULL, ' +
      'steps_json TEXT NOT NULL, ' +
      'error TEXT, ' +
      'created_at TEXT NOT NULL);' +
      'CREATE INDEX IF NOT EXISTS idx_visual_wf_runs ON pilot_visual_workflow_runs(business_id,workflow_id,id DESC);'
  );
  db.exec(`CREATE TABLE IF NOT EXISTS pilot_visual_trigger_events (
    business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    trigger_type TEXT NOT NULL, event_key TEXT NOT NULL,
    PRIMARY KEY(business_id,trigger_type,event_key))`);
  const cols = db.prepare('PRAGMA table_info(pilot_visual_workflows)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'zapier_url')) {
    db.exec("ALTER TABLE pilot_visual_workflows ADD COLUMN zapier_url TEXT NOT NULL DEFAULT ''");
  }
}

function mapWorkflow(row: any): WorkflowRecord {
  return {
    id: row.id,
    businessId: row.business_id,
    name: row.name,
    description: row.description,
    enabled: Boolean(row.enabled),
    zapierUrl: row.zapier_url || '',
    nodes: JSON.parse(row.nodes_json),
    edges: JSON.parse(row.edges_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRun(row: any): WorkflowRunResult {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    triggerType: row.trigger_type,
    mode: row.mode,
    status: row.status,
    steps: JSON.parse(row.steps_json),
    error: row.error || null,
    createdAt: row.created_at,
  };
}

export function validateWorkflowGraph(nodes: unknown, edges: unknown): string | null {
  if (!Array.isArray(nodes) || nodes.length === 0) return 'At least one node is required.';
  if (nodes.length > MAX_WORKFLOW_NODES) return `Maximum ${MAX_WORKFLOW_NODES} nodes allowed per workflow.`;
  if (!Array.isArray(edges)) return 'Edges must be an array.';

  const ids = new Set<string>();
  let triggers = 0;
  const triggerTypes = new Set<string>();
  for (const raw of nodes) {
    if (!raw || typeof raw !== 'object') return 'Invalid node entry.';
    const n = raw as any;
    if (typeof n.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(n.id)) return 'Invalid node ID.';
    if (ids.has(n.id)) return `Duplicate node ID: ${n.id}.`;
    ids.add(n.id);
    if (!VALID_TYPES.has(n.type)) return `Unsupported node type: ${String(n.type)}.`;
    if (TRIGGER_TYPES.has(n.type)) {
      if (triggerTypes.has(n.type)) return `Duplicate trigger type: ${n.type}.`;
      triggerTypes.add(n.type);
      triggers++;
    }
    if (typeof n.label !== 'string' || !n.label.trim() || n.label.length > 80) return 'Invalid node label.';
    if (typeof n.x !== 'number' || typeof n.y !== 'number' || !Number.isFinite(n.x) || !Number.isFinite(n.y)) {
      return 'Invalid node position.';
    }
    if (!n.config || typeof n.config !== 'object' || Array.isArray(n.config)) return 'Invalid node config.';
  }
  if (triggers === 0) return 'Workflow must include at least one trigger node.';

  const edgeIds = new Set<string>();
  for (const raw of edges) {
    if (!raw || typeof raw !== 'object') return 'Invalid edge entry.';
    const e = raw as any;
    if (typeof e.id !== 'string' || !e.id.trim() || e.id.length > 80) return 'Invalid edge ID.';
    if (edgeIds.has(e.id)) return `Duplicate edge ID: ${e.id}.`;
    edgeIds.add(e.id);
    if (!ids.has(e.from) || !ids.has(e.to)) return 'Edge references a missing node.';
    if (e.from === e.to) return 'Self-loop edges are not allowed.';
    if (e.branch !== undefined && e.branch !== 'true' && e.branch !== 'false') return 'Invalid edge branch.';
  }
  return null;
}

export function listVisualWorkflows(db: AppDatabase, businessId: number) {
  initVisualWorkflows(db);
  const workflows = (
    db.prepare('SELECT * FROM pilot_visual_workflows WHERE business_id=? ORDER BY id DESC').all(businessId) as any[]
  ).map(mapWorkflow);
  const runs = (
    db
      .prepare('SELECT * FROM pilot_visual_workflow_runs WHERE business_id=? ORDER BY id DESC LIMIT 25')
      .all(businessId) as any[]
  ).map(mapRun);
  return { workflows, runs, catalog: NODE_CATALOG };
}

export function createVisualWorkflow(db: AppDatabase, businessId: number, body: any) {
  initVisualWorkflows(db);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const description = typeof body?.description === 'string' ? body.description.trim().slice(0, 300) : '';
  const zapierUrl = typeof body?.zapierUrl === 'string' ? body.zapierUrl.trim().slice(0, 500) : '';
  if (!name || name.length > 100) return { status: 400, body: { error: 'Workflow name is required (max 100 chars).' } };
  if (!isValidZapierWorkflowUrl(zapierUrl)) return { status: 400, body: { error: 'Zapier link must be an HTTPS URL on zapier.com or zapier.app.' } };
  const graphError = validateWorkflowGraph(body?.nodes, body?.edges);
  if (graphError) return { status: 400, body: { error: graphError } };

  const now = iso();
  const inserted = db
    .prepare(
      'INSERT INTO pilot_visual_workflows(business_id,name,description,enabled,zapier_url,nodes_json,edges_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)'
    )
    .run(businessId, name, description, body?.enabled ? 1 : 0, zapierUrl, JSON.stringify(body.nodes), JSON.stringify(body.edges), now, now);
  const row = db.prepare('SELECT * FROM pilot_visual_workflows WHERE id=? AND business_id=?').get(Number(inserted.lastInsertRowid), businessId);
  return { status: 201, body: mapWorkflow(row) };
}

export function updateVisualWorkflow(db: AppDatabase, businessId: number, workflowId: number, body: any) {
  initVisualWorkflows(db);
  const existing = db
    .prepare('SELECT * FROM pilot_visual_workflows WHERE id=? AND business_id=?')
    .get(workflowId, businessId) as any;
  if (!existing) return { status: 404, body: { error: 'Workflow not found.' } };

  const name = 'name' in body ? String(body.name || '').trim() : existing.name;
  const description = 'description' in body ? String(body.description || '').trim().slice(0, 300) : existing.description;
  const enabled = 'enabled' in body ? (body.enabled ? 1 : 0) : existing.enabled;
  const zapierUrl = 'zapierUrl' in body ? String(body.zapierUrl || '').trim().slice(0, 500) : (existing.zapier_url || '');
  const nodes = 'nodes' in body ? body.nodes : JSON.parse(existing.nodes_json);
  const edges = 'edges' in body ? body.edges : JSON.parse(existing.edges_json);

  if (!name || name.length > 100) return { status: 400, body: { error: 'Workflow name is required (max 100 chars).' } };
  if (!isValidZapierWorkflowUrl(zapierUrl)) return { status: 400, body: { error: 'Zapier link must be an HTTPS URL on zapier.com or zapier.app.' } };
  const graphError = validateWorkflowGraph(nodes, edges);
  if (graphError) return { status: 400, body: { error: graphError } };

  const now = iso();
  db.prepare(
    'UPDATE pilot_visual_workflows SET name=?,description=?,enabled=?,zapier_url=?,nodes_json=?,edges_json=?,updated_at=? WHERE id=? AND business_id=?'
  ).run(name, description, enabled, zapierUrl, JSON.stringify(nodes), JSON.stringify(edges), now, workflowId, businessId);
  const row = db.prepare('SELECT * FROM pilot_visual_workflows WHERE id=? AND business_id=?').get(workflowId, businessId);
  return { status: 200, body: mapWorkflow(row) };
}

export function deleteVisualWorkflow(db: AppDatabase, businessId: number, workflowId: number) {
  initVisualWorkflows(db);
  const res = db
    .prepare('DELETE FROM pilot_visual_workflows WHERE id=? AND business_id=?')
    .run(workflowId, businessId);
  return res.changes ? { status: 200, body: { ok: true } } : { status: 404, body: { error: 'Workflow not found.' } };
}

function evaluateCondition(node: WorkflowNode, context: Record<string, any>): boolean {
  const field = String(node.config.field || 'value');
  const operator = String(node.config.operator || 'equals');
  const expected = node.config.value;
  const actual = context[field];

  if (operator === 'is_true') return Boolean(actual) === true;
  if (operator === 'gte') return Number(actual || 0) >= Number(expected || 0);
  if (operator === 'contains') return String(actual || '').toLowerCase().includes(String(expected || '').toLowerCase());
  return String(actual ?? '').toLowerCase() === String(expected ?? '').toLowerCase();
}

export function executeVisualWorkflow(
  db: AppDatabase,
  businessId: number,
  workflowId: number,
  samplePayload: Record<string, any>,
  mode: 'dry_run' | 'live' = 'dry_run',
  actualTrigger?: 'lead_created' | 'quote_created' | 'reply_received' | 'quote_won' | 'follow_up_due'
): { status: number; body: WorkflowRunResult | { error: string } } {
  initVisualWorkflows(db);
  const row = db
    .prepare('SELECT * FROM pilot_visual_workflows WHERE id=? AND business_id=?')
    .get(workflowId, businessId) as any;
  if (!row) return { status: 404, body: { error: 'Workflow not found.' } };

  const wf = mapWorkflow(row);
  // A stored graph can have distinct trigger entry points. Real events must
  // enter the matching trigger, not the first node in the stored graph.
  const candidates = wf.nodes.filter((n) => TRIGGER_TYPES.has(n.type) && (!actualTrigger || n.type === actualTrigger));
  const trigger = candidates[0];
  if (!trigger || (mode==='live' && (!actualTrigger || candidates.length!==1)))
    return { status: 400, body: { error: 'Workflow has no unique matching trigger node.' } };

  const nodeById = new Map(wf.nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, WorkflowEdge[]>();
  for (const edge of wf.edges) {
    const list = outgoing.get(edge.from) || [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }

  const context: Record<string, any> = {
    name: String(samplePayload?.name || 'Sample Customer'),
    service: String(samplePayload?.service || 'Boiler repair'),
    source: String(samplePayload?.source || 'Missed call'),
    stage: String(samplePayload?.stage || 'new'),
    value: Number(samplePayload?.value ?? 650),
    consent: Boolean(samplePayload?.consent ?? false),
    hot: Boolean(samplePayload?.hot ?? false),
    hasEmail: Boolean(samplePayload?.email || samplePayload?.hasEmail),
    quoteId: samplePayload?.quoteId ? Number(samplePayload.quoteId) : null,
  };

  const steps: WorkflowStepTrace[] = [];
  const queue: string[] = [trigger.id];
  const visited = new Set<string>();
  let status: 'completed' | 'stopped' | 'failed' = 'completed';
  let error: string | null = null;

  while (queue.length > 0) {
    if (steps.length >= MAX_WORKFLOW_STEPS) {
      status = 'stopped';
      error = `Execution stopped at safety limit (${MAX_WORKFLOW_STEPS} steps).`;
      break;
    }

    const currentId = queue.shift()!;
    if (visited.has(currentId)) continue;
    visited.add(currentId);

    const node = nodeById.get(currentId);
    if (!node) continue;

    if (TRIGGER_TYPES.has(node.type)) {
      // Do not cross into an unrelated trigger's branch via a graph edge.
      if (node.id!==trigger.id) continue;
      steps.push({
        nodeId: node.id,
        nodeType: node.type,
        label: node.label,
        status: 'matched',
        message: `Triggered by ${node.label} for "${context.name}" (${context.service}).`,
      });
      for (const e of outgoing.get(node.id) || []) queue.push(e.to);
      continue;
    }

    if (node.type === 'condition') {
      const passed = evaluateCondition(node, context);
      steps.push({
        nodeId: node.id,
        nodeType: node.type,
        label: node.label,
        status: passed ? 'matched' : 'skipped',
        message: `${String(node.config.field || 'value')} ${String(node.config.operator || 'equals')} ${String(node.config.value ?? '')} -> ${passed ? 'TRUE' : 'FALSE'}`,
      });
      const edges = outgoing.get(node.id) || [];
      const matchingEdges = edges.filter((e) => !e.branch || e.branch === (passed ? 'true' : 'false'));
      for (const e of matchingEdges) queue.push(e.to);
      continue;
    }

    // Actions — strict safety: dry_run never mutates DB; live mode never sends email directly
    try {
      const quoteId = context.quoteId;
      let msg = '';
      let stepStatus: WorkflowStepTrace['status'] = 'executed';

      if (node.type === 'set_hot') {
        if (mode === 'live' && quoteId) {
          db.prepare('INSERT INTO pilot_quote_flags(business_id,quote_id,hot) VALUES (?,?,1) ON CONFLICT(business_id,quote_id) DO UPDATE SET hot=1').run(businessId, quoteId);
          db.prepare('UPDATE pilot_leads SET hot=1,updated_at=? WHERE business_id=? AND quote_id=?').run(iso(), businessId, quoteId);
        }
        context.hot = true;
        msg = mode === 'dry_run' ? 'Would flag record as priority.' : 'Marked record as priority.';
      } else if (node.type === 'set_stage') {
        const nextStage = String(node.config.stage || 'follow_up_required');
        if (!VALID_STAGES.has(nextStage)) throw new Error('Invalid stage.');
        if (mode === 'live' && quoteId) {
          const lead=db.prepare(`SELECT l.stage,q.status FROM pilot_leads l JOIN quotes q ON q.id=l.quote_id AND q.business_id=l.business_id
            WHERE l.business_id=? AND l.quote_id=? AND l.converted=0`).get(businessId,quoteId) as any;
          if (!lead || ['won','lost'].includes(lead.status)) {
            steps.push({nodeId:node.id,nodeType:node.type,label:node.label,status:'blocked',message:'Record is not an active enquiry.'});
            continue;
          }
          const at=iso(), terminal=['won','lost'].includes(nextStage);
          db.prepare('UPDATE pilot_leads SET stage=?,due_at=CASE WHEN ? THEN NULL ELSE due_at END,updated_at=? WHERE business_id=? AND quote_id=?')
            .run(nextStage,Number(terminal),at,businessId,quoteId);
          if (terminal) {
            db.prepare('UPDATE quotes SET status=?,updated_at=? WHERE business_id=? AND id=?').run(nextStage,at,businessId,quoteId);
            if (nextStage==='won') emitPilotEvent(db,businessId,'won',{leadId:quoteId,source:'visual_workflow'});
          }
          logQuoteEvent(db,businessId,quoteId,'status_changed','Workflow moved enquiry to '+nextStage,at);
        }
        context.stage = nextStage;
        msg = mode === 'dry_run' ? `Would set stage to "${nextStage}".` : `Updated stage to "${nextStage}".`;
      } else if (node.type === 'add_note') {
        const note = String(node.config.note || 'Workflow note').slice(0, 500);
        if (mode === 'live' && quoteId) logQuoteEvent(db, businessId, quoteId, 'updated', 'Workflow note', iso(), note);
        msg = mode === 'dry_run' ? `Would add note: "${note}".` : `Added note: "${note}".`;
      } else if (node.type === 'create_alert') {
        const title = String(node.config.title || 'Workflow alert').slice(0, 120);
        const body = String(node.config.message || 'Review in Ledger.').slice(0, 300);
        if (mode === 'live') createAlert(db, businessId, quoteId, 'new_enquiry', title, body, iso());
        msg = mode === 'dry_run' ? `Would raise owner alert: "${title}".` : `Created owner alert: "${title}".`;
      } else if (node.type === 'ai_draft') {
        if (mode === 'live' && quoteId)
          createAlert(db,businessId,quoteId,'new_enquiry','AI suggestion needs review','Open the enquiry and generate a suggestion only after confirming data sharing.',iso());
        msg = mode==='dry_run'?'Would create a task for optional, operator-approved AI assistance.':'Created an internal AI review task. No model was called and no email was sent.';
      } else if (node.type === 'emit_event') {
        const eventType = String(node.config.eventType || 'hot_lead');
        if (mode === 'live') emitPilotEvent(db, businessId, eventType, { quoteId, source: 'visual_workflow' });
        msg = mode === 'dry_run' ? `Would emit signed "${eventType}" event to Zapier/n8n.` : `Emitted signed "${eventType}" event.`;
      } else if (node.type === 'queue_approval') {
        stepStatus=context.consent && (mode==='dry_run' || context.hasEmail)?'executed':'blocked';
        msg=stepStatus==='blocked'?'Blocked: a valid email and permission are required.':'Would queue a draft for human review.';
        if (mode==='live' && stepStatus!=='blocked' && quoteId) {
          const pending=db.prepare(`SELECT id FROM pilot_deliveries WHERE business_id=? AND quote_id=?
            AND state IN ('queued','simulated','awaiting_approval','approved','retry','sending')`).get(businessId,quoteId);
          if (pending) msg='A follow-up is already queued; review it in Approvals or delivery history.';
          else {
            const business=db.prepare('SELECT name FROM businesses WHERE id=?').get(businessId) as any;
            const subject=String(node.config.subject || 'Following up on your enquiry');
            const body=String(node.config.body || `Hi ${context.name},\n\nWe are following up on your ${context.service} enquiry. Please reply if you have any questions or would like to discuss the next steps.\n\nKind regards,\n${business.name}`);
            const queued=queuePilotDraft(db,businessId,quoteId,subject,body);
            if (queued.status!==201) {
              stepStatus='blocked'; msg=String((queued.body as any).error);
            } else msg='Draft added to Approvals. Test previews cannot be approved; live drafts require human review.';
          }
        }
      } else if (['review_request','appointment_reminder','invoice_reminder'].includes(node.type)) {
        stepStatus=context.consent?'executed':'blocked';
        const task=node.type==='review_request'?'Review request':node.type==='appointment_reminder'?'Appointment reminder':'Invoice reminder';
        msg=stepStatus==='blocked'?'Blocked: customer has not granted email permission.':
          mode==='dry_run'?`Would create an internal task for ${task.toLowerCase()}.`:`Created an internal ${task.toLowerCase()} task; no email is scheduled or sent.`;
        if (mode==='live' && stepStatus!=='blocked' && quoteId)
          createAlert(db,businessId,quoteId,'new_enquiry',task+' needs review','Verify the customer context and timing before manually preparing communication.',iso());
      }

      steps.push({ nodeId: node.id, nodeType: node.type, label: node.label, status: stepStatus, message: msg });
      if (stepStatus !== 'blocked') {
        for (const e of outgoing.get(node.id) || []) queue.push(e.to);
      }
    } catch (err) {
      status = 'failed';
      error = err instanceof Error ? err.message : 'Action failed.';
      steps.push({ nodeId: node.id, nodeType: node.type, label: node.label, status: 'failed', message: error });
      break;
    }
  }

  const now = iso();
  const inserted = db
    .prepare(
      'INSERT INTO pilot_visual_workflow_runs(business_id,workflow_id,trigger_type,mode,status,steps_json,error,created_at) VALUES (?,?,?,?,?,?,?,?)'
    )
    .run(businessId, workflowId, trigger.type, mode, status, JSON.stringify(steps), error, now);
  const runRow = db
    .prepare('SELECT * FROM pilot_visual_workflow_runs WHERE id=? AND business_id=?')
    .get(Number(inserted.lastInsertRowid), businessId);
  return { status: 200, body: mapRun(runRow) };
}

/**
 * Executes all enabled visual workflows for a business matching the given trigger type.
 * Safe by design: never sends customer email directly; errors never break intake.
 */
export function triggerVisualWorkflowsForEvent(
  db: AppDatabase,
  businessId: number,
  triggerType: 'lead_created' | 'quote_created' | 'reply_received' | 'quote_won' | 'follow_up_due',
  payload: Record<string, any>
): WorkflowRunResult[] {
  initVisualWorkflows(db);
  const rows = db
    .prepare('SELECT id, nodes_json FROM pilot_visual_workflows WHERE business_id=? AND enabled=1 ORDER BY id')
    .all(businessId) as Array<{ id: number; nodes_json: string }>;

  const results: WorkflowRunResult[] = [];
  for (const row of rows) {
    try {
      const nodes = JSON.parse(row.nodes_json) as WorkflowNode[];
      if (!nodes.some((n) => n.type === triggerType)) continue;
      const run = executeVisualWorkflow(db, businessId, row.id, payload, 'live', triggerType);
      if (run.status === 200) results.push(run.body as WorkflowRunResult);
    } catch {
      // Never block intake if a single workflow fails
    }
  }
  return results;
}

// Use the same database-backed context for manual, imported and API records.
// A durable identity prevents a recurring scheduler tick from repeating a due event.
export function fireQuoteWorkflow(
  db:AppDatabase,businessId:number,quoteId:number,
  trigger:'lead_created'|'quote_created'|'reply_received'|'quote_won'|'follow_up_due',eventKey?:string
) {
  initVisualWorkflows(db);
  const q=db.prepare(`SELECT q.*,l.stage AS lead_stage,COALESCE(l.hot,f.hot,0) AS hot
    FROM quotes q LEFT JOIN pilot_leads l ON l.quote_id=q.id AND l.business_id=q.business_id
    LEFT JOIN pilot_quote_flags f ON f.quote_id=q.id AND f.business_id=q.business_id
    WHERE q.business_id=? AND q.id=?`).get(businessId,quoteId) as any;
  if (!q) return;
  if (eventKey && !db.prepare('INSERT OR IGNORE INTO pilot_visual_trigger_events VALUES (?,?,?)').run(businessId,trigger,eventKey).changes) return;
  return triggerVisualWorkflowsForEvent(db,businessId,trigger,{
    quoteId,name:q.name,service:q.service,source:q.source,value:q.value,
    stage:q.lead_stage || q.status,consent:Boolean(q.consent),hot:Boolean(q.hot),email:q.email,
  });
}
