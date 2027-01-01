import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  GitBranch,
  LayoutGrid,
  Link2,
  Play,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Unlink,
  Zap,
} from 'lucide-react';
import { ClientVisualMap } from './ClientVisualMap';
import './workflow-builder.css';

type Category = 'trigger' | 'condition' | 'action';
type NodeType =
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

interface WorkflowNode {
  id: string;
  type: NodeType;
  label: string;
  x: number;
  y: number;
  config: Record<string, string | number | boolean>;
}

interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  branch?: 'true' | 'false';
}

interface WorkflowRecord {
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

interface StepTrace {
  nodeId: string;
  nodeType: NodeType;
  label: string;
  status: 'matched' | 'executed' | 'skipped' | 'blocked' | 'failed';
  message: string;
}

interface WorkflowRun {
  id: number;
  workflowId: number;
  triggerType: string;
  mode: 'dry_run' | 'live';
  status: 'completed' | 'stopped' | 'failed';
  steps: StepTrace[];
  error: string | null;
  createdAt: string;
}

interface CatalogItem {
  type: NodeType;
  category: Category;
  label: string;
  description: string;
  defaultConfig: Record<string, string | number | boolean>;
}

const NODE_W = 224;
const NODE_H = 114;

const TEMPLATES: Array<{
  name: string;
  description: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}> = [
  {
    name: 'Missed Call Triage',
    description: 'Flag missed calls, notify the owner, and prepare a PII-redacted AI draft.',
    nodes: [
      { id: 't1', type: 'lead_created', label: 'New Enquiry', x: 40, y: 180, config: {} },
      { id: 'c1', type: 'condition', label: 'Source is Missed call', x: 320, y: 180, config: { field: 'source', operator: 'contains', value: 'missed call' } },
      { id: 'a1', type: 'set_hot', label: 'Mark Priority', x: 620, y: 70, config: { hot: true } },
      { id: 'a2', type: 'ai_draft', label: 'AI Draft (Review Only)', x: 620, y: 210, config: { mode: 'note_only' } },
      { id: 'a3', type: 'create_alert', label: 'Alert Owner', x: 620, y: 350, config: { title: 'Missed call callback needed', message: 'Call this enquiry back today.' } },
    ],
    edges: [
      { id: 'e1', from: 't1', to: 'c1' },
      { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
      { id: 'e3', from: 'a1', to: 'a2' },
      { id: 'e4', from: 'a2', to: 'a3' },
    ],
  },
  {
    name: 'High-Value Quote → Zapier',
    description: 'Emit a signed hot_lead event when a quote is £500 or more.',
    nodes: [
      { id: 't1', type: 'quote_created', label: 'New Quote', x: 40, y: 170, config: {} },
      { id: 'c1', type: 'condition', label: 'Value ≥ £500', x: 330, y: 170, config: { field: 'value', operator: 'gte', value: '500' } },
      { id: 'a1', type: 'set_hot', label: 'Mark Priority', x: 630, y: 80, config: { hot: true } },
      { id: 'a2', type: 'emit_event', label: 'Send to Zapier / n8n', x: 630, y: 250, config: { eventType: 'hot_lead' } },
    ],
    edges: [
      { id: 'e1', from: 't1', to: 'c1' },
      { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
      { id: 'e3', from: 'a1', to: 'a2' },
    ],
  },
  {
    name: 'Consent-Gated Follow-Up',
    description: 'Queue follow-ups for human approval only when consent is recorded.',
    nodes: [
      { id: 't1', type: 'follow_up_due', label: 'Follow-Up Due', x: 40, y: 170, config: {} },
      { id: 'c1', type: 'condition', label: 'Consent Recorded', x: 330, y: 170, config: { field: 'consent', operator: 'is_true', value: 'true' } },
      { id: 'a1', type: 'queue_approval', label: 'Queue for Approval', x: 630, y: 90, config: { subject: 'Checking in on your quote' } },
      { id: 'a2', type: 'add_note', label: 'Manual Callback Note', x: 630, y: 260, config: { note: 'No email consent — follow up by phone only.' } },
    ],
    edges: [
      { id: 'e1', from: 't1', to: 'c1' },
      { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
      { id: 'e3', from: 'c1', to: 'a2', branch: 'false' },
    ],
  },
  {
    name: 'Won Job → Google Review',
    description: 'Queue a polite, consent-checked Google review request after a job is won.',
    nodes: [
      { id: 't1', type: 'quote_won', label: 'Quote Won', x: 40, y: 170, config: {} },
      { id: 'c1', type: 'condition', label: 'Consent Recorded', x: 330, y: 170, config: { field: 'consent', operator: 'is_true', value: 'true' } },
      { id: 'a1', type: 'review_request', label: 'Google Review Request', x: 630, y: 100, config: { reviewUrl: 'https://g.page/r/YOUR-BUSINESS/review', delayHours: 2 } },
      { id: 'a2', type: 'emit_event', label: 'Notify Zapier / n8n', x: 630, y: 260, config: { eventType: 'won' } },
    ],
    edges: [
      { id: 'e1', from: 't1', to: 'c1' },
      { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
      { id: 'e3', from: 'a1', to: 'a2' },
    ],
  },
];

async function apiJson<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed.');
  return data as T;
}

function categoryOf(type: NodeType): Category {
  if (type === 'condition') return 'condition';
  if (['lead_created', 'quote_created', 'reply_received', 'quote_won', 'follow_up_due'].includes(type)) return 'trigger';
  return 'action';
}

function NodeIcon({ type }: { type: NodeType }) {
  const cat = categoryOf(type);
  if (cat === 'trigger') return <Zap size={13} className="text-[var(--brand)]" aria-hidden="true" />;
  if (cat === 'condition') return <GitBranch size={13} className="text-[var(--warning)]" aria-hidden="true" />;
  if (type === 'ai_draft') return <Bot size={13} className="text-[var(--success)]" aria-hidden="true" />;
  return <Sparkles size={13} className="text-[var(--success)]" aria-hidden="true" />;
}

export function WorkflowBuilderView({ businessId }: { businessId: number }) {
  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);

  const [draftName, setDraftName] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftEnabled, setDraftEnabled] = useState(false);
  const [draftZapierUrl, setDraftZapierUrl] = useState('');
  const [nodes, setNodes] = useState<WorkflowNode[]>([]);
  const [edges, setEdges] = useState<WorkflowEdge[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [linkingFrom, setLinkingFrom] = useState<{ id: string; branch?: 'true' | 'false' } | null>(null);
  const [addType, setAddType] = useState<NodeType>('add_note');
  const [showTemplates, setShowTemplates] = useState(false);

  const [simName, setSimName] = useState('Jamie Carter');
  const [simService, setSimService] = useState('Boiler repair');
  const [simSource, setSimSource] = useState('Missed call');
  const [simValue, setSimValue] = useState('650');
  const [simConsent, setSimConsent] = useState(true);
  const [lastRun, setLastRun] = useState<WorkflowRun | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const dragRef = useRef<{ id: string; offsetX: number; offsetY: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  const base = `/api/pilot/businesses/${businessId}/visual-workflows`;

  const loadAll = useCallback(
    async (keepId?: number | null) => {
      const data = await apiJson<{ workflows: WorkflowRecord[]; runs: WorkflowRun[]; catalog: CatalogItem[] }>(base);
      setWorkflows(data.workflows);
      setRuns(data.runs);
      setCatalog(data.catalog);
      const targetId = keepId !== undefined ? keepId : activeId;
      const chosen = data.workflows.find((w) => w.id === targetId) ?? data.workflows[0] ?? null;
      if (chosen) {
        setActiveId(chosen.id);
        setDraftName(chosen.name);
        setDraftDesc(chosen.description);
        setDraftEnabled(chosen.enabled);
        setDraftZapierUrl(chosen.zapierUrl || '');
        setNodes(chosen.nodes);
        setEdges(chosen.edges);
        setSelectedNodeId(chosen.nodes[0]?.id ?? null);
      } else {
        setActiveId(null);
        setNodes([]);
        setEdges([]);
        setSelectedNodeId(null);
      }
    },
    [base, activeId]
  );

  useEffect(() => {
    setLoading(true);
    setError('');
    setNotice('');
    setLastRun(null);
    loadAll(null)
      .catch((e) => setError(e instanceof Error ? e.message : 'Unable to load workflows.'))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId]);

  const selectWorkflow = (wf: WorkflowRecord) => {
    setActiveId(wf.id);
    setDraftName(wf.name);
    setDraftDesc(wf.description);
    setDraftEnabled(wf.enabled);
    setDraftZapierUrl(wf.zapierUrl || '');
    setNodes(wf.nodes);
    setEdges(wf.edges);
    setSelectedNodeId(wf.nodes[0]?.id ?? null);
    setLinkingFrom(null);
    setLastRun(runs.find((r) => r.workflowId === wf.id) ?? null);
    setError('');
    setNotice('');
  };

  const createFromTemplate = async (tpl: (typeof TEMPLATES)[number]) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const created = await apiJson<WorkflowRecord>(base, 'POST', {
        name: tpl.name,
        description: tpl.description,
        enabled: false,
        nodes: tpl.nodes,
        edges: tpl.edges,
      });
      await loadAll(created.id);
      setLastRun(null);
      setNotice(`Created "${created.name}". Edit nodes and run a dry-run test.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create workflow.');
    } finally {
      setBusy(false);
    }
  };

  const saveWorkflow = async () => {
    if (!activeId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiJson<WorkflowRecord>(`${base}/${activeId}`, 'PATCH', {
        name: draftName,
        description: draftDesc,
        enabled: draftEnabled,
        zapierUrl: draftZapierUrl,
        nodes,
        edges,
      });
      await loadAll(activeId);
      setNotice('Workflow saved.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save workflow.');
    } finally {
      setBusy(false);
    }
  };

  const removeWorkflow = async () => {
    if (!activeId || !window.confirm('Delete this workflow and its run history?')) return;
    setBusy(true);
    setError('');
    try {
      await apiJson(`${base}/${activeId}`, 'DELETE');
      setLastRun(null);
      await loadAll(null);
      setNotice('Workflow deleted.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete workflow.');
    } finally {
      setBusy(false);
    }
  };

  const runDryTest = async () => {
    if (!activeId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      // Save unsaved graph changes first so the dry run tests what's on screen
      await apiJson<WorkflowRecord>(`${base}/${activeId}`, 'PATCH', {
        name: draftName,
        description: draftDesc,
        enabled: draftEnabled,
        zapierUrl: draftZapierUrl,
        nodes,
        edges,
      });
      const result = await apiJson<WorkflowRun>(`${base}/${activeId}/test`, 'POST', {
        payload: {
          name: simName,
          service: simService,
          source: simSource,
          value: Number(simValue) || 0,
          consent: simConsent,
        },
      });
      setLastRun(result);
      setRuns((prev) => [result, ...prev].slice(0, 25));
      setNotice(`Dry run ${result.status} — ${result.steps.length} step(s) traced (no customer data modified).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Dry run failed.');
    } finally {
      setBusy(false);
    }
  };

  const addNode = () => {
    const meta = catalog.find((c) => c.type === addType);
    if (!meta) return;
    const id = `n_${Date.now().toString(36)}`;
    const nextX = 80 + (nodes.length % 3) * 260;
    const nextY = 80 + Math.floor(nodes.length / 3) * 150;
    const newNode: WorkflowNode = {
      id,
      type: meta.type,
      label: meta.label,
      x: Math.min(nextX, 680),
      y: Math.min(nextY, 400),
      config: { ...meta.defaultConfig },
    };
    setNodes((prev) => [...prev, newNode]);
    setSelectedNodeId(id);
  };

  const deleteNode = (id: string) => {
    setNodes((prev) => prev.filter((n) => n.id !== id));
    setEdges((prev) => prev.filter((e) => e.from !== id && e.to !== id));
    if (selectedNodeId === id) setSelectedNodeId(null);
    if (linkingFrom?.id === id) setLinkingFrom(null);
  };

  const completeLink = (targetId: string) => {
    if (!linkingFrom || linkingFrom.id === targetId) {
      setLinkingFrom(null);
      return;
    }
    const exists = edges.some((e) => e.from === linkingFrom.id && e.to === targetId && e.branch === linkingFrom.branch);
    if (!exists) {
      setEdges((prev) => [
        ...prev,
        { id: `e_${Date.now().toString(36)}`, from: linkingFrom.id, to: targetId, branch: linkingFrom.branch },
      ]);
    }
    setLinkingFrom(null);
  };

  const onNodePointerDown = (e: React.PointerEvent, node: WorkflowNode) => {
    if ((e.target as HTMLElement).closest('button')) return;
    if (linkingFrom) {
      completeLink(node.id);
      return;
    }
    setSelectedNodeId(node.id);
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = {
      id: node.id,
      offsetX: e.clientX - rect.left - node.x,
      offsetY: e.clientY - rect.top - node.y,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onCanvasPointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = Math.max(12, Math.min(960 - NODE_W - 12, Math.round(e.clientX - rect.left - dragRef.current.offsetX)));
    const y = Math.max(12, Math.min(560 - NODE_H - 12, Math.round(e.clientY - rect.top - dragRef.current.offsetY)));
    const dragId = dragRef.current.id;
    setNodes((prev) => prev.map((n) => (n.id === dragId ? { ...n, x, y } : n)));
  };

  const onCanvasPointerUp = () => {
    dragRef.current = null;
  };

  const selectedNode = useMemo(() => nodes.find((n) => n.id === selectedNodeId) ?? null, [nodes, selectedNodeId]);
  const traceByNode = useMemo(() => {
    const map = new Map<string, StepTrace>();
    for (const s of lastRun?.steps || []) map.set(s.nodeId, s);
    return map;
  }, [lastRun]);
  const activeSaved = useMemo(() => workflows.find((w) => w.id === activeId) ?? null, [workflows, activeId]);
  const isDirty = useMemo(() => {
    if (!activeSaved) return false;
    return (
      draftName !== activeSaved.name ||
      draftDesc !== activeSaved.description ||
      draftEnabled !== activeSaved.enabled ||
      draftZapierUrl !== (activeSaved.zapierUrl || '') ||
      JSON.stringify(nodes) !== JSON.stringify(activeSaved.nodes) ||
      JSON.stringify(edges) !== JSON.stringify(activeSaved.edges)
    );
  }, [activeSaved, draftName, draftDesc, draftEnabled, draftZapierUrl, nodes, edges]);

  const autoLayout = () => {
    if (nodes.length === 0) return;
    const colOf = new Map<string, number>();
    const triggers = nodes.filter((n) => categoryOf(n.type) === 'trigger');
    const conds = nodes.filter((n) => categoryOf(n.type) === 'condition');
    for (const n of triggers) colOf.set(n.id, 0);
    for (const n of conds) colOf.set(n.id, 1);
    for (const n of nodes) if (!colOf.has(n.id)) colOf.set(n.id, 2);
    const cols: WorkflowNode[][] = [[], [], []];
    for (const n of nodes) cols[colOf.get(n.id) ?? 2].push(n);
    const nextPos = new Map<string, { x: number; y: number }>();
    const colX = [40, 355, 675];
    cols.forEach((group, ci) => {
      const gap = 148;
      const totalH = group.length * NODE_H + Math.max(0, group.length - 1) * (gap - NODE_H);
      const startY = Math.max(30, Math.round((560 - totalH) / 2));
      group.forEach((n, idx) => {
        nextPos.set(n.id, { x: colX[ci], y: Math.min(560 - NODE_H - 16, startY + idx * gap) });
      });
    });
    setNodes((prev) => prev.map((n) => ({ ...n, ...(nextPos.get(n.id) ?? {}) })));
    setNotice('Nodes arranged cleanly.');
  };

  const updateSelectedConfig = (key: string, value: string | number | boolean) => {
    if (!selectedNode) return;
    setNodes((prev) =>
      prev.map((n) => (n.id === selectedNode.id ? { ...n, config: { ...n.config, [key]: value } } : n))
    );
  };

  if (loading) {
    return (
      <section className="wf-panel p-8 text-center text-sm text-[var(--muted)]" role="status">
        Loading visual workflow builder…
      </section>
    );
  }

  return (
    <section className="wf-shell" aria-label="Visual workflow builder">
      <div className="wf-header">
        <div>
          <p className="font-mono text-[11px] font-semibold uppercase tracking-widest text-[var(--brand)]">
            Automation Studio
          </p>
          <h1 className="mt-1 text-2xl font-semibold">Visual Workflow Builder</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Drag nodes, branch on rules, and dry-run safely. Emails always require human approval.
          </p>
        </div>
        {activeId && (
          <div className="flex flex-wrap items-center gap-2">
            {isDirty && <span className="wf-dirty-badge">Unsaved changes</span>}
            <button type="button" className="wf-btn" onClick={autoLayout} title="Arrange nodes cleanly">
              <LayoutGrid size={14} aria-hidden="true" /> Auto-Layout
            </button>
            <button type="button" className="wf-btn" disabled={busy} onClick={runDryTest}>
              <Play size={14} aria-hidden="true" /> Test Run
            </button>
            <button type="button" className="wf-btn wf-btn-primary" disabled={busy} onClick={saveWorkflow}>
              <Save size={14} aria-hidden="true" /> Save
            </button>
            <button type="button" className="wf-btn wf-btn-danger" disabled={busy} onClick={removeWorkflow} aria-label="Delete workflow">
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {notice && (
        <div role="status" className="rounded-xl border border-[var(--brand)]/30 bg-[var(--brand-soft)] px-4 py-2.5 text-sm text-[var(--foreground)]">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-4 py-2.5 text-sm text-[var(--danger)]">
          <AlertTriangle size={15} aria-hidden="true" /> {error}
        </div>
      )}

      <ClientVisualMap
        businessId={businessId}
        workflows={workflows.map((wf) => (wf.id === activeId ? { ...wf, name: draftName, enabled: draftEnabled, zapierUrl: draftZapierUrl, nodes, edges } : wf))}
        activeWorkflowId={activeId}
        onEditWorkflow={(id) => {
          const found = workflows.find((w) => w.id === id);
          if (found) {
            selectWorkflow(found);
            canvasRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }}
        onSaveZapierUrl={async (workflowId, url) => {
          await apiJson<WorkflowRecord>(`${base}/${workflowId}`, 'PATCH', { zapierUrl: url });
          setWorkflows((prev) => prev.map((w) => (w.id === workflowId ? { ...w, zapierUrl: url } : w)));
          if (workflowId === activeId) setDraftZapierUrl(url);
          setNotice(url ? 'Zapier workflow link saved.' : 'Zapier workflow link cleared.');
        }}
      />

      {/* Full-width Workflow Switcher Bar (frees ~260px horizontally for the canvas) */}
      <div className="wf-panel wf-switcher">
        <div className="wf-switcher-row">
          <div className="wf-pill-list">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)]">
              Workflows ({workflows.length})
            </span>
            {workflows.length === 0 ? (
              <span className="text-xs text-[var(--muted)]">None yet — pick a template.</span>
            ) : (
              workflows.map((wf) => (
                <button
                  key={wf.id}
                  type="button"
                  onClick={() => selectWorkflow(wf)}
                  className={`wf-pill ${wf.id === activeId ? 'wf-pill-active' : ''}`}
                >
                  <span className="truncate">{wf.name}</span>
                  <span
                    className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                      wf.enabled
                        ? 'bg-[var(--success-soft)] text-[var(--success)]'
                        : 'bg-[var(--card-elevated)] text-[var(--muted)]'
                    }`}
                  >
                    {wf.enabled ? 'On' : 'Draft'}
                  </span>
                </button>
              ))
            )}
          </div>
          <button
            type="button"
            className="wf-btn"
            onClick={() => setShowTemplates((v) => !v)}
          >
            <Plus size={13} aria-hidden="true" /> {showTemplates || workflows.length === 0 ? 'Hide Templates' : 'New from Template'}
          </button>
        </div>
        {(showTemplates || workflows.length === 0) && (
          <div className="wf-tpl-grid">
            {TEMPLATES.map((tpl) => (
              <button
                key={tpl.name}
                type="button"
                disabled={busy}
                onClick={async () => {
                  await createFromTemplate(tpl);
                  setShowTemplates(false);
                }}
                className="wf-tpl-card"
              >
                <span className="flex items-center gap-1.5 text-xs font-semibold">
                  <Plus size={12} className="shrink-0 text-[var(--brand)]" aria-hidden="true" />
                  {tpl.name}
                </span>
                <span className="text-[11px] text-[var(--muted)]">{tpl.description}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="wf-layout">
        {/* Center Full-Width Canvas */}
        <div className="wf-panel">
          <div className="wf-panel-head">
            {activeId ? (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
                <input
                  aria-label="Workflow name"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  className="wf-field max-w-[260px] font-semibold"
                />
                <label className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-[var(--muted)]">
                  <input
                    type="checkbox"
                    checked={draftEnabled}
                    onChange={(e) => setDraftEnabled(e.target.checked)}
                    className="h-4 w-4 accent-[var(--brand)]"
                  />
                  Enabled
                </label>
              </div>
            ) : (
              <h2>Canvas</h2>
            )}
            {activeId && (
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  aria-label="Step type to add"
                  className="wf-field w-auto max-w-[230px]"
                  value={addType}
                  onChange={(e) => setAddType(e.target.value as NodeType)}
                >
                  {catalog.map((c) => (
                    <option key={c.type} value={c.type}>
                      {c.category.toUpperCase()}: {c.label}
                    </option>
                  ))}
                </select>
                <button type="button" className="wf-btn" onClick={addNode}>
                  <Plus size={14} aria-hidden="true" /> Add Step
                </button>
              </div>
            )}
          </div>

          {linkingFrom && (
            <div className="flex items-center justify-between border-b border-[var(--brand)]/30 bg-[var(--brand-soft)] px-4 py-2 text-xs font-medium text-[var(--brand)]">
              <span>
                Click a target node to connect{linkingFrom.branch ? ` (${linkingFrom.branch.toUpperCase()} branch)` : ''}.
              </span>
              <button type="button" className="underline" onClick={() => setLinkingFrom(null)}>
                Cancel
              </button>
            </div>
          )}

          {!activeId ? (
            <div className="flex min-h-[460px] flex-col items-center justify-center gap-3 p-8 text-center">
              <GitBranch size={32} className="text-[var(--brand)]" aria-hidden="true" />
              <h2 className="text-lg font-semibold">Build your first automation flow</h2>
              <p className="max-w-sm text-sm text-[var(--muted)]">
                Choose a starter template above to load a working multi-step graph you can drag, customize, and test-run safely.
              </p>
              <button type="button" className="wf-btn wf-btn-primary" disabled={busy} onClick={() => void createFromTemplate(TEMPLATES[0])}>
                <Plus size={14} aria-hidden="true" /> Start with Missed Call Triage
              </button>
            </div>
          ) : (
            <div
              className="wf-canvas-wrap"
              onPointerMove={onCanvasPointerMove}
              onPointerUp={onCanvasPointerUp}
              onPointerCancel={onCanvasPointerUp}
            >
              <div ref={canvasRef} className="wf-canvas">
                <svg className="wf-edges" viewBox="0 0 960 560" width="960" height="560" aria-hidden="true">
                  <defs>
                    <marker id="wf-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                      <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--brand)" />
                    </marker>
                    <marker id="wf-arrow-muted" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                      <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--muted)" />
                    </marker>
                  </defs>
                  {edges.map((edge) => {
                    const from = nodes.find((n) => n.id === edge.from);
                    const to = nodes.find((n) => n.id === edge.to);
                    if (!from || !to) return null;
                    const x1 = from.x + NODE_W;
                    const y1 = from.y + 57;
                    const x2 = to.x;
                    const y2 = to.y + 57;
                    const dx = Math.max(52, Math.abs(x2 - x1) * 0.45);
                    const path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
                    const midX = (x1 + x2) / 2;
                    const midY = (y1 + y2) / 2;
                    const isFalse = edge.branch === 'false';
                    return (
                      <g key={edge.id}>
                        <path
                          d={path}
                          fill="none"
                          stroke={isFalse ? 'var(--muted)' : 'var(--brand)'}
                          strokeWidth="2"
                          strokeDasharray={isFalse ? '5 4' : undefined}
                          markerEnd={isFalse ? 'url(#wf-arrow-muted)' : 'url(#wf-arrow)'}
                        />
                        {edge.branch && (
                          <g transform={`translate(${midX}, ${midY})`}>
                            <rect x="-22" y="-9" width="44" height="18" rx="9" fill="var(--surface)" stroke={isFalse ? 'var(--border-strong)' : 'var(--brand)'} strokeWidth="1" />
                            <text y="3.5" textAnchor="middle" fontSize="9.5" fontWeight="700" fill={isFalse ? 'var(--muted)' : 'var(--brand)'}>
                              {edge.branch.toUpperCase()}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  })}
                </svg>

                {nodes.map((node) => {
                  const cat = categoryOf(node.type);
                  const trace = traceByNode.get(node.id);
                  const isSelected = node.id === selectedNodeId;
                  return (
                    <div
                      key={node.id}
                      tabIndex={0}
                      aria-label={`${cat} step: ${node.label}`}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          if (linkingFrom) completeLink(node.id);
                          else setSelectedNodeId(node.id);
                        }
                      }}
                      onPointerDown={(e) => onNodePointerDown(e, node)}
                      style={{ left: node.x, top: node.y }}
                      className={`wf-node wf-node-${cat} ${isSelected ? 'wf-node-selected' : ''} ${
                        linkingFrom && linkingFrom.id !== node.id ? 'wf-node-linking' : ''
                      } ${trace ? `wf-node-trace-${trace.status}` : ''}`}
                    >
                      {cat !== 'trigger' && <span className="wf-port wf-port-in" aria-hidden="true" />}
                      <span className="wf-port wf-port-out" aria-hidden="true" />
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="wf-node-badge">
                            <NodeIcon type={node.type} />
                            {cat}
                          </span>
                          {trace && <span className={`wf-trace-chip wf-trace-${trace.status}`}>{trace.status}</span>}
                        </div>
                        <p className="wf-node-title">{node.label}</p>
                        <p className="wf-node-meta">
                          {node.type === 'condition'
                            ? `${String(node.config.field || '')} ${String(node.config.operator || '')} ${String(node.config.value ?? '')}`
                            : node.type.replaceAll('_', ' ')}
                        </p>
                      </div>
                      <div className="wf-node-actions">
                        {cat === 'condition' ? (
                          <div className="flex gap-1">
                            <button
                              type="button"
                              onClick={() => setLinkingFrom({ id: node.id, branch: 'true' })}
                              className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--success)] hover:border-[var(--success)]"
                            >
                              + True
                            </button>
                            <button
                              type="button"
                              onClick={() => setLinkingFrom({ id: node.id, branch: 'false' })}
                              className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--muted)] hover:border-[var(--foreground)]"
                            >
                              + False
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setLinkingFrom({ id: node.id })}
                            className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--brand)] hover:border-[var(--brand)]"
                          >
                            <Link2 size={10} aria-hidden="true" /> Connect
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`Remove ${node.label}`}
                          onClick={() => deleteNode(node.id)}
                          className="text-[var(--muted)] hover:text-[var(--danger)]"
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right Panel: Node Inspector & Dry-Run Payload */}
        <aside className="space-y-4">
          <div className="wf-panel">
            <div className="wf-panel-head">
              <h3>Step Inspector</h3>
            </div>
            {!selectedNode ? (
              <p className="p-4 text-xs text-[var(--muted)]">Select a node on the canvas to configure it.</p>
            ) : (
              <div className="space-y-3 p-4 text-xs">
                <label className="block font-medium">
                  Label
                  <input
                    className="wf-field mt-1"
                    value={selectedNode.label}
                    onChange={(e) =>
                      setNodes((prev) => prev.map((n) => (n.id === selectedNode.id ? { ...n, label: e.target.value } : n)))
                    }
                  />
                </label>

                {selectedNode.type === 'condition' && (
                  <>
                    <label className="block font-medium">
                      Field
                      <select
                        className="wf-field mt-1"
                        value={String(selectedNode.config.field || 'value')}
                        onChange={(e) => updateSelectedConfig('field', e.target.value)}
                      >
                        <option value="value">Quote value (£)</option>
                        <option value="source">Source</option>
                        <option value="service">Service</option>
                        <option value="stage">Stage</option>
                        <option value="consent">Email consent</option>
                        <option value="hot">Priority (hot)</option>
                      </select>
                    </label>
                    <label className="block font-medium">
                      Operator
                      <select
                        className="wf-field mt-1"
                        value={String(selectedNode.config.operator || 'equals')}
                        onChange={(e) => updateSelectedConfig('operator', e.target.value)}
                      >
                        <option value="equals">equals</option>
                        <option value="contains">contains</option>
                        <option value="gte">greater or equal (≥)</option>
                        <option value="is_true">is true</option>
                      </select>
                    </label>
                    {selectedNode.config.operator !== 'is_true' && (
                      <label className="block font-medium">
                        Value
                        <input
                          className="wf-field mt-1"
                          value={String(selectedNode.config.value ?? '')}
                          onChange={(e) => updateSelectedConfig('value', e.target.value)}
                        />
                      </label>
                    )}
                  </>
                )}

                {selectedNode.type === 'set_stage' && (
                  <label className="block font-medium">
                    Stage
                    <select
                      className="wf-field mt-1"
                      value={String(selectedNode.config.stage || 'follow_up_required')}
                      onChange={(e) => updateSelectedConfig('stage', e.target.value)}
                    >
                      <option value="new">New</option>
                      <option value="contacted">Contacted</option>
                      <option value="follow_up_required">Follow-up required</option>
                      <option value="won">Won</option>
                      <option value="lost">Lost</option>
                    </select>
                  </label>
                )}

                {selectedNode.type === 'add_note' && (
                  <label className="block font-medium">
                    Note text
                    <textarea
                      rows={3}
                      className="wf-field mt-1"
                      value={String(selectedNode.config.note || '')}
                      onChange={(e) => updateSelectedConfig('note', e.target.value)}
                    />
                  </label>
                )}

                {selectedNode.type === 'create_alert' && (
                  <>
                    <label className="block font-medium">
                      Alert title
                      <input
                        className="wf-field mt-1"
                        value={String(selectedNode.config.title || '')}
                        onChange={(e) => updateSelectedConfig('title', e.target.value)}
                      />
                    </label>
                    <label className="block font-medium">
                      Message
                      <textarea
                        rows={2}
                        className="wf-field mt-1"
                        value={String(selectedNode.config.message || '')}
                        onChange={(e) => updateSelectedConfig('message', e.target.value)}
                      />
                    </label>
                  </>
                )}

                {selectedNode.type === 'emit_event' && (
                  <label className="block font-medium">
                    Signed event type
                    <select
                      className="wf-field mt-1"
                      value={String(selectedNode.config.eventType || 'hot_lead')}
                      onChange={(e) => updateSelectedConfig('eventType', e.target.value)}
                    >
                      <option value="hot_lead">hot_lead</option>
                      <option value="reply">reply</option>
                      <option value="won">won</option>
                      <option value="follow_up_due">follow_up_due</option>
                    </select>
                  </label>
                )}

                {selectedNode.type === 'queue_approval' && (
                  <>
                    <label className="block font-medium">
                      Draft subject (human approval required)
                      <input className="wf-field mt-1" maxLength={200}
                        value={String(selectedNode.config.subject || '')}
                        onChange={(e) => updateSelectedConfig('subject', e.target.value)} />
                    </label>
                    <label className="block font-medium">
                      Draft message (optional)
                      <textarea className="wf-field mt-1" rows={3} maxLength={5000}
                        placeholder="Leave blank for a standard follow-up"
                        value={String(selectedNode.config.body || '')}
                        onChange={(e) => updateSelectedConfig('body', e.target.value)} />
                    </label>
                  </>
                )}

                {selectedNode.type === 'review_request' && (
                  <>
                    <label className="block font-medium">
                      Google Review Link
                      <input
                        className="wf-field mt-1"
                        type="url"
                        placeholder="https://g.page/r/..."
                        value={String(selectedNode.config.reviewUrl || '')}
                        onChange={(e) => updateSelectedConfig('reviewUrl', e.target.value)}
                      />
                    </label>
                    <label className="block font-medium">
                      Delay after won job (hours)
                      <input
                        className="wf-field mt-1"
                        type="number"
                        min="0"
                        max="168"
                        value={String(selectedNode.config.delayHours ?? 2)}
                        onChange={(e) => updateSelectedConfig('delayHours', Number(e.target.value) || 0)}
                      />
                    </label>
                  </>
                )}

                {selectedNode.type === 'appointment_reminder' && (
                  <label className="block font-medium">
                    Hours before visit
                    <input
                      className="wf-field mt-1"
                      type="number"
                      min="1"
                      max="168"
                      value={String(selectedNode.config.hoursBefore ?? 24)}
                      onChange={(e) => updateSelectedConfig('hoursBefore', Number(e.target.value) || 24)}
                    />
                  </label>
                )}

                {selectedNode.type === 'invoice_reminder' && (
                  <label className="block font-medium">
                    Days after won job
                    <input
                      className="wf-field mt-1"
                      type="number"
                      min="1"
                      max="90"
                      value={String(selectedNode.config.daysAfterWon ?? 7)}
                      onChange={(e) => updateSelectedConfig('daysAfterWon', Number(e.target.value) || 7)}
                    />
                  </label>
                )}

                {/* Outgoing Connections */}
                {edges.some((e) => e.from === selectedNode.id) && (
                  <div className="border-t border-[var(--border)] pt-3">
                    <p className="mb-1.5 font-semibold text-[var(--muted)]">Connections</p>
                    <ul className="space-y-1">
                      {edges
                        .filter((e) => e.from === selectedNode.id)
                        .map((edge) => {
                          const target = nodes.find((n) => n.id === edge.to);
                          return (
                            <li key={edge.id} className="flex items-center justify-between gap-2 rounded border border-[var(--border)] px-2 py-1">
                              <span className="truncate">
                                {edge.branch ? `[${edge.branch.toUpperCase()}] ` : ''}→ {target?.label ?? edge.to}
                              </span>
                              <button
                                type="button"
                                aria-label="Remove connection"
                                onClick={() => setEdges((prev) => prev.filter((x) => x.id !== edge.id))}
                                className="text-[var(--muted)] hover:text-[var(--danger)]"
                              >
                                <Unlink size={12} aria-hidden="true" />
                              </button>
                            </li>
                          );
                        })}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Dry-Run Simulator */}
          {activeId && (
            <div className="wf-panel">
              <div className="wf-panel-head">
                <h3>Dry-Run Simulator</h3>
              </div>
              <div className="space-y-2.5 p-4 text-xs">
                <input className="wf-field" aria-label="Sample name" placeholder="Name" value={simName} onChange={(e) => setSimName(e.target.value)} />
                <input className="wf-field" aria-label="Sample service" placeholder="Service" value={simService} onChange={(e) => setSimService(e.target.value)} />
                <div className="grid grid-cols-2 gap-2">
                  <input className="wf-field" aria-label="Sample source" placeholder="Source" value={simSource} onChange={(e) => setSimSource(e.target.value)} />
                  <input className="wf-field" aria-label="Sample value" type="number" placeholder="£ value" value={simValue} onChange={(e) => setSimValue(e.target.value)} />
                </div>
                <label className="flex items-center gap-2 font-medium">
                  <input type="checkbox" checked={simConsent} onChange={(e) => setSimConsent(e.target.checked)} className="h-4 w-4 accent-[var(--brand)]" />
                  Customer granted email consent
                </label>
                <button type="button" className="wf-btn wf-btn-primary w-full" disabled={busy} onClick={runDryTest}>
                  <Play size={13} aria-hidden="true" /> Run Dry Simulation
                </button>
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* Execution Trace Panel */}
      {lastRun && (
        <div className="wf-panel">
          <div className="wf-panel-head">
            <h3>Latest Run Trace ({lastRun.mode.replace('_', ' ')} · {lastRun.status})</h3>
            <span className="text-[11px] text-[var(--muted)]">{new Date(lastRun.createdAt).toLocaleString()}</span>
          </div>
          <ol className="divide-y divide-[var(--border)] px-4 text-xs">
            {lastRun.steps.map((step, i) => (
              <li key={`${step.nodeId}-${i}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="flex items-center gap-2">
                  <span className="font-mono text-[var(--muted)]">{String(i + 1).padStart(2, '0')}</span>
                  <strong>{step.label}</strong>
                  <span className="text-[var(--muted)]">{step.message}</span>
                </span>
                <span className={`wf-trace-chip wf-trace-${step.status}`}>{step.status}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
