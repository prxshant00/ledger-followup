import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Copy,
  Download,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Webhook,
  Workflow,
  Zap,
} from 'lucide-react';
import type {
  AutomationLogItem,
  AutomationWorkflow,
  Business,
  BusinessAutomationConfig,
  N8nWorkflowMeta,
  WorkflowRun,
} from '../../shared/types';
import { api } from '../lib/api';
import { SpotlightCard } from './SpotlightCard';

interface N8nViewProps {
  business: Business;
  onRefreshDashboard: () => Promise<void>;
}

export function N8nView({ business, onRefreshDashboard }: N8nViewProps) {
  const [workflowsLocal, setWorkflowsLocal] = useState<AutomationWorkflow[]>([]);
  const [wfRuns, setWfRuns] = useState<WorkflowRun[]>([]);
  const [expandedRunId, setExpandedRunId] = useState<number | null>(null);
  const [showAddWf, setShowAddWf] = useState(false);
  const [newWf, setNewWf] = useState({
    name: '',
    trigger: 'quote_ingested',
    conditionField: 'value',
    conditionOp: 'gte',
    conditionValue: '10000',
    actionType: 'create_alert',
    actionTitle: 'High-value quote received',
    actionNote: 'Flagged by custom local automation workflow.',
  });

  // Optional external n8n config
  const [showExternalN8n, setShowExternalN8n] = useState(false);
  const [config, setConfig] = useState<BusinessAutomationConfig | null>(null);
  const [n8nBlueprints, setN8nBlueprints] = useState<N8nWorkflowMeta[]>([]);
  const [logs, setLogs] = useState<AutomationLogItem[]>([]);
  const [expandedLogId, setExpandedLogId] = useState<number | null>(null);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [pingResult, setPingResult] = useState('');
  const [busy, setBusy] = useState(false);

  const loadAll = async () => {
    const [wfList, runs, cfg, bps, lg] = await Promise.all([
      api.getWorkflows(business.id),
      api.getWorkflowRuns(business.id),
      api.getAutomationConfig(business.id),
      api.getN8nWorkflows(),
      api.getAutomationLogs(business.id),
    ]);
    setWorkflowsLocal(wfList);
    setWfRuns(runs);
    setConfig(cfg);
    setN8nBlueprints(bps);
    setLogs(lg);
  };

  useEffect(() => {
    loadAll().catch(() => {});
  }, [business.id]);

  const handleToggleWf = async (wf: AutomationWorkflow) => {
    await api.toggleWorkflow(business.id, wf.id, !wf.isActive);
    setStatusMsg(`${wf.name} ${wf.isActive ? 'paused' : 'activated'}.`);
    await loadAll();
  };

  const handleRunWfTest = async (wf: AutomationWorkflow) => {
    setBusy(true);
    try {
      const run = await api.runWorkflowTest(business.id, wf.id);
      setStatusMsg(`${wf.code} executed cleanly (${run.nodeTrace.length} nodes, ${run.durationMs}ms).`);
      await loadAll();
      setExpandedRunId(run.id);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteWf = async (wf: AutomationWorkflow) => {
    await api.deleteWorkflow(business.id, wf.id);
    setStatusMsg(`Deleted custom workflow "${wf.name}".`);
    await loadAll();
  };

  const handleCreateWf = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      await api.createWorkflow(business.id, newWf);
      setShowAddWf(false);
      setNewWf({ ...newWf, name: '' });
      setStatusMsg('Custom free workflow created and connected automatically.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create workflow.');
    }
  };

  const handleSaveN8n = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    setBusy(true);
    setStatusMsg('');
    setErrorMsg('');
    try {
      const updated = await api.updateAutomationConfig(business.id, config);
      setConfig(updated);
      setStatusMsg('External n8n configuration saved.');
      await onRefreshDashboard();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRotate = async () => {
    const updated = await api.rotateWebhookSecret(business.id);
    setConfig(updated);
    setStatusMsg('Webhook secret rotated.');
  };

  const handleTestPing = async () => {
    if (!config) return;
    setBusy(true);
    setPingResult('');
    try {
      const res = await api.testWebhookPing(business.id, config.n8nOutboundUrl);
      setPingResult(
        res.ok
          ? `Ping delivered (HTTP ${res.httpStatus}) in ${res.latencyMs}ms.`
          : `Ping failed: ${res.errorMessage ?? 'unreachable'}`
      );
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const copy = (value: string, label: string) => {
    navigator.clipboard?.writeText(value).catch(() => {});
    setStatusMsg(`Copied ${label}.`);
  };

  const baseOrigin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const inboundEndpoints = [
    { label: 'Scheduler Tick', url: `${baseOrigin}/api/webhooks/n8n/scheduler-tick` },
    { label: 'Inbound Customer Reply', url: `${baseOrigin}/api/webhooks/n8n/${business.id}/inbound-reply` },
    { label: 'Delivery Status Callback', url: `${baseOrigin}/api/webhooks/n8n/${business.id}/delivery-status` },
    { label: 'Quote Intake Sync', url: `${baseOrigin}/api/webhooks/n8n/${business.id}/ingest-quote` },
  ];

  const activeCount = workflowsLocal.filter((w) => w.isActive).length;

  return (
    <div className="reveal-panel space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border)] pb-5">
        <div>
          <p className="font-mono text-[11px] tracking-widest text-[var(--brand)] uppercase">
            NO. 05 // BUILT-IN FREE AUTOMATION WORKFLOWS
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-[var(--foreground)]">Automations</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            <strong className="text-[var(--success)]">{activeCount}/{workflowsLocal.length} workflows connected and running locally for free</strong> — no Docker, no n8n account, and no paid tools required.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAddWf((v) => !v)}
            className="inline-flex min-h-[44px] items-center gap-2 border border-[var(--brand)] bg-[var(--brand)] px-4 text-xs font-semibold uppercase tracking-wider text-[var(--background)] hover:opacity-90"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New Custom Workflow
          </button>
          <button
            type="button"
            onClick={() => setShowExternalN8n((v) => !v)}
            className="inline-flex min-h-[44px] items-center gap-2 border border-[var(--border)] bg-[var(--card)] px-4 text-xs font-medium text-[var(--foreground)] hover:border-[var(--brand)]"
          >
            <Webhook className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
            {showExternalN8n ? 'Hide External n8n Bridge' : 'Optional: External n8n'}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div role="status" aria-live="polite" className="border border-[var(--success)]/40 bg-[var(--success-soft)] px-4 py-3 text-sm text-[var(--success)]">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div role="alert" className="border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-4 py-3 text-sm text-[var(--danger)]">
          {errorMsg}
        </div>
      )}

      {/* Custom workflow creator */}
      {showAddWf && (
        <SpotlightCard crosshairs className="p-6">
          <form onSubmit={handleCreateWf} className="space-y-4">
            <h2 className="font-mono text-[11px] tracking-widest text-[var(--brand)] uppercase">
              Create Free Custom Automation Workflow
            </h2>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <input
                required
                placeholder="Workflow Name (e.g. Alert on Big Quotes)"
                value={newWf.name}
                onChange={(e) => setNewWf({ ...newWf, name: e.target.value })}
                className="min-h-[42px] border border-[var(--field-border)] bg-[var(--background)] px-3 text-sm text-[var(--foreground)]"
              />
              <select
                value={newWf.trigger}
                onChange={(e) => setNewWf({ ...newWf, trigger: e.target.value })}
                className="min-h-[42px] border border-[var(--field-border)] bg-[var(--background)] px-3 text-sm text-[var(--foreground)]"
              >
                <option value="quote_ingested">Trigger: Quote Imported / Created</option>
                <option value="schedule_tick">Trigger: Follow-Up Sent</option>
                <option value="inbound_reply">Trigger: Customer Reply</option>
                <option value="quote_won">Trigger: Quote Won</option>
                <option value="opt_out">Trigger: STOP Opt-Out</option>
                <option value="alert_created">Trigger: Alert Raised</option>
              </select>
              <select
                value={newWf.actionType}
                onChange={(e) => setNewWf({ ...newWf, actionType: e.target.value })}
                className="min-h-[42px] border border-[var(--field-border)] bg-[var(--background)] px-3 text-sm text-[var(--foreground)]"
              >
                <option value="create_alert">Action: Create Owner Alert</option>
                <option value="log_event">Action: Log Event to History</option>
                <option value="mark_status">Action: Update Quote Status</option>
              </select>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
              <select
                value={newWf.conditionField}
                onChange={(e) => setNewWf({ ...newWf, conditionField: e.target.value })}
                className="min-h-[42px] border border-[var(--field-border)] bg-[var(--background)] px-3 text-sm text-[var(--foreground)]"
              >
                <option value="value">If field: value</option>
                <option value="service">If field: service</option>
                <option value="status">If field: status</option>
                <option value="">No filter (run always)</option>
              </select>
              <select
                value={newWf.conditionOp}
                onChange={(e) => setNewWf({ ...newWf, conditionOp: e.target.value })}
                className="min-h-[42px] border border-[var(--field-border)] bg-[var(--background)] px-3 font-mono text-xs text-[var(--foreground)]"
              >
                <option value="gte">&gt;= (at least)</option>
                <option value="lte">&lt;= (at most)</option>
                <option value="contains">contains</option>
                <option value="equals">equals</option>
                <option value="any">any value</option>
              </select>
              <input
                placeholder="Value (e.g. 10000)"
                value={newWf.conditionValue}
                onChange={(e) => setNewWf({ ...newWf, conditionValue: e.target.value })}
                className="min-h-[42px] border border-[var(--field-border)] bg-[var(--background)] px-3 font-mono text-sm text-[var(--foreground)]"
              />
              <input
                placeholder="Alert Title / Note"
                value={newWf.actionTitle}
                onChange={(e) => setNewWf({ ...newWf, actionTitle: e.target.value })}
                className="min-h-[42px] border border-[var(--field-border)] bg-[var(--background)] px-3 text-sm text-[var(--foreground)]"
              />
            </div>
            <button
              type="submit"
              className="min-h-[42px] border border-[var(--brand)] bg-[var(--brand)] px-6 text-xs font-semibold uppercase tracking-wider text-[var(--background)]"
            >
              Save & Connect Workflow
            </button>
          </form>
        </SpotlightCard>
      )}

      {/* Visual Node-to-Node Connected Workflows */}
      <div className="space-y-4">
        {workflowsLocal.map((wf) => (
          <SpotlightCard key={wf.id} crosshairs className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="border border-[var(--brand)]/40 bg-[var(--brand-soft)] px-2 py-0.5 font-mono text-[10px] text-[var(--brand)]">
                    {wf.code}
                  </span>
                  <h2 className="text-base font-semibold text-[var(--foreground)]">{wf.name}</h2>
                  <span
                    className={`inline-flex items-center gap-1 border px-2 py-0.5 font-mono text-[10px] uppercase ${
                      wf.isActive
                        ? 'border-[var(--success)]/40 bg-[var(--success-soft)] text-[var(--success)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]'
                    }`}
                  >
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    {wf.isActive ? 'Connected & Active' : 'Paused'}
                  </span>
                  <span className="font-mono text-[10px] text-[var(--muted)]">
                    {wf.runCount} run(s)
                  </span>
                </div>
                <p className="mt-1 text-xs text-[var(--muted)]">{wf.description}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleRunWfTest(wf)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--foreground)] hover:border-[var(--brand)]"
                >
                  <Play className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" />
                  Test Run
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleWf(wf)}
                  className="min-h-[38px] border border-[var(--border)] bg-[var(--surface)] px-3 font-mono text-[10px] uppercase text-[var(--foreground)] hover:border-[var(--brand)]"
                >
                  {wf.isActive ? 'Pause' : 'Enable'}
                </button>
                {!wf.isSystem && (
                  <button
                    type="button"
                    aria-label={`Delete workflow ${wf.name}`}
                    onClick={() => handleDeleteWf(wf)}
                    className="inline-flex min-h-[38px] items-center border border-[var(--border)] px-2.5 text-[var(--danger)] hover:border-[var(--danger)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            {/* Connected node chain */}
            <div className="mt-4 flex flex-wrap items-center gap-2 overflow-x-auto pb-1">
              {wf.nodes.map((node, idx) => {
                const nodeTone =
                  node.kind === 'trigger'
                    ? 'border-[var(--brand)]/50 bg-[var(--brand-soft)]'
                    : node.kind === 'notify'
                    ? 'border-[var(--success)]/40 bg-[var(--success-soft)]'
                    : 'border-[var(--border)] bg-[var(--surface)]';
                return (
                  <div key={node.id} className="flex items-center gap-2">
                    <div className={`min-w-[140px] border px-3 py-2 ${nodeTone}`}>
                      <p className="font-mono text-[9px] uppercase text-[var(--muted)]">{node.kind}</p>
                      <p className="text-xs font-medium text-[var(--foreground)]">{node.label}</p>
                      <p className="text-[10px] text-[var(--muted)]">{node.detail}</p>
                    </div>
                    {idx < wf.nodes.length - 1 && (
                      <ArrowRight className="h-4 w-4 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                    )}
                  </div>
                );
              })}
            </div>
          </SpotlightCard>
        ))}
      </div>

      {/* Built-in Workflow Run History */}
      <SpotlightCard className="p-6">
        <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
          <div className="flex items-center gap-2">
            <Workflow className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[var(--foreground)]">
              Workflow Execution History ({wfRuns.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={() => loadAll().catch(() => {})}
            className="min-h-[36px] border border-[var(--border)] px-3 font-mono text-[10px] uppercase text-[var(--foreground)] hover:border-[var(--brand)]"
          >
            Refresh
          </button>
        </div>

        {wfRuns.length === 0 ? (
          <p className="py-6 text-xs text-[var(--muted)]">
            Click &quot;Test Run&quot; on any workflow above, import a CSV, run the scheduler, or simulate a reply to watch live node execution traces here.
          </p>
        ) : (
          <div className="mt-3 divide-y divide-[var(--border)]">
            {wfRuns.map((run) => {
              const expanded = expandedRunId === run.id;
              const badge =
                run.status === 'success'
                  ? 'border-[var(--success)]/40 bg-[var(--success-soft)] text-[var(--success)]'
                  : run.status === 'skipped'
                  ? 'border-[var(--warning)]/40 bg-[var(--warning-soft)] text-[var(--warning)]'
                  : 'border-[var(--danger)]/40 bg-[var(--danger-soft)] text-[var(--danger)]';
              return (
                <div key={run.id} className="py-3 text-xs">
                  <button
                    type="button"
                    onClick={() => setExpandedRunId(expanded ? null : run.id)}
                    className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`border px-1.5 py-0.5 font-mono text-[10px] uppercase ${badge}`}>
                        {run.status}
                      </span>
                      <span className="font-mono text-[10px] text-[var(--brand)]">{run.workflowCode}</span>
                      <span className="font-medium text-[var(--foreground)]">{run.workflowName}</span>
                      <span className="text-[var(--muted)]">— {run.summary}</span>
                    </div>
                    <span className="font-mono text-[10px] text-[var(--muted)]">
                      {run.durationMs}ms · {new Date(run.createdAt).toLocaleString()}
                    </span>
                  </button>
                  {expanded && (
                    <div className="mt-3 grid grid-cols-1 gap-2 border-l-2 border-[var(--brand)]/40 pl-4 md:grid-cols-2">
                      {run.nodeTrace.map((t) => (
                        <div key={t.nodeId} className="border border-[var(--border)] bg-[var(--surface)] p-2.5">
                          <div className="flex items-center justify-between font-mono text-[10px] uppercase">
                            <span className="text-[var(--foreground)]">{t.label}</span>
                            <span className={t.status === 'passed' ? 'text-[var(--success)]' : t.status === 'skipped' ? 'text-[var(--warning)]' : 'text-[var(--danger)]'}>
                              {t.status} ({t.durationMs}ms)
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] text-[var(--muted)]">{t.output}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SpotlightCard>

      {/* Optional External n8n Bridge */}
      {showExternalN8n && config && (
        <div className="space-y-6 border-t border-[var(--border)] pt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-mono text-[11px] tracking-widest text-[var(--muted)] uppercase">
                OPTIONAL // EXTERNAL N8N WEBHOOK BRIDGE
              </p>
              <p className="mt-1 text-xs text-[var(--muted)]">
                If you later run n8n via Docker (`docker compose up -d`), connect it here with signed HMAC webhooks.
              </p>
            </div>
            <a
              href="/api/n8n/docker-compose"
              className="inline-flex min-h-[40px] items-center gap-2 border border-[var(--border)] bg-[var(--card)] px-3 text-xs text-[var(--foreground)] hover:border-[var(--brand)]"
            >
              <Download className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" />
              docker-compose.yml
            </a>
          </div>

          <form onSubmit={handleSaveN8n} className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <SpotlightCard className="space-y-4 p-6">
              <label className="flex cursor-pointer items-center gap-3 border border-[var(--border)] bg-[var(--surface)] p-3 text-xs text-[var(--foreground)]">
                <input
                  type="checkbox"
                  checked={config.n8nEnabled}
                  onChange={(e) => setConfig({ ...config, n8nEnabled: e.target.checked })}
                  className="h-4 w-4 accent-[var(--brand)]"
                />
                Forward events to external n8n instance
              </label>
              <select
                value={config.deliveryMode}
                onChange={(e) => setConfig({ ...config, deliveryMode: e.target.value as 'mock' | 'n8n' })}
                className="min-h-[42px] w-full border border-[var(--field-border)] bg-[var(--background)] px-3 text-sm text-[var(--foreground)]"
              >
                <option value="mock">Built-In Free Engine / Local Mock</option>
                <option value="n8n">External n8n Webhook URL</option>
              </select>
              <input
                value={config.n8nOutboundUrl}
                onChange={(e) => setConfig({ ...config, n8nOutboundUrl: e.target.value })}
                placeholder="Outbound webhook URL"
                className="min-h-[42px] w-full border border-[var(--field-border)] bg-[var(--background)] px-3 font-mono text-xs text-[var(--foreground)]"
              />
              <input
                value={config.n8nAlertUrl}
                onChange={(e) => setConfig({ ...config, n8nAlertUrl: e.target.value })}
                placeholder="Alerts webhook URL"
                className="min-h-[42px] w-full border border-[var(--field-border)] bg-[var(--background)] px-3 font-mono text-xs text-[var(--foreground)]"
              />
              <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={busy} className="inline-flex min-h-[42px] items-center gap-2 border border-[var(--brand)] bg-[var(--brand)] px-4 text-xs font-semibold uppercase text-[var(--background)]">
                  <Save className="h-3.5 w-3.5" aria-hidden="true" /> Save
                </button>
                <button type="button" disabled={busy} onClick={handleTestPing} className="inline-flex min-h-[42px] items-center gap-2 border border-[var(--border)] bg-[var(--surface)] px-4 text-xs text-[var(--foreground)]">
                  <Zap className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" /> Test Ping
                </button>
              </div>
              {pingResult && <p className="font-mono text-xs text-[var(--brand)]">{pingResult}</p>}
            </SpotlightCard>

            <SpotlightCard className="space-y-3 p-6">
              <div className="flex items-center justify-between font-mono text-[10px] uppercase text-[var(--muted)]">
                <span>X-Ledger-Secret</span>
                <div className="flex gap-2">
                  <button type="button" onClick={() => copy(config.n8nInboundSecret, 'secret')} className="inline-flex items-center gap-1 text-[var(--brand)]">
                    <Copy className="h-3 w-3" aria-hidden="true" /> Copy
                  </button>
                  <button type="button" onClick={handleRotate} className="inline-flex items-center gap-1 text-[var(--muted)]">
                    <RefreshCw className="h-3 w-3" aria-hidden="true" /> Rotate
                  </button>
                </div>
              </div>
              <p className="break-all border border-[var(--border)] bg-[var(--surface)] p-2.5 font-mono text-xs text-[var(--foreground)]">
                {config.n8nInboundSecret}
              </p>
              {inboundEndpoints.map((ep) => (
                <div key={ep.url} className="flex items-center justify-between gap-2 border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[11px]">
                  <span className="truncate font-mono text-[var(--foreground)]">{ep.label}</span>
                  <button type="button" onClick={() => copy(ep.url, ep.label)} className="shrink-0 font-mono text-[10px] text-[var(--brand)]">
                    Copy
                  </button>
                </div>
              ))}
            </SpotlightCard>
          </form>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {n8nBlueprints.map((wf) => (
              <div key={wf.id} className="flex flex-col justify-between border border-[var(--border)] bg-[var(--surface)] p-4">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--foreground)]">{wf.name}</h3>
                  <p className="mt-1 text-xs text-[var(--muted)]">{wf.description}</p>
                </div>
                <a href={`/api/n8n/workflows/${wf.id}/download`} className="mt-3 inline-flex min-h-[38px] items-center justify-center gap-1.5 border border-[var(--border)] bg-[var(--card)] text-xs text-[var(--foreground)] hover:border-[var(--brand)]">
                  <Download className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" />
                  Download JSON
                </a>
              </div>
            ))}
          </div>

          {logs.length > 0 && (
            <SpotlightCard className="p-5">
              <div className="flex items-center gap-2 border-b border-[var(--border)] pb-2 text-sm font-semibold text-[var(--foreground)]">
                <Activity className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
                External Webhook Log ({logs.length})
              </div>
              <div className="mt-2 divide-y divide-[var(--border)]">
                {logs.map((log) => (
                  <div key={log.id} className="py-2 text-xs">
                    <button type="button" onClick={() => setExpandedLogId(expandedLogId === log.id ? null : log.id)} className="flex w-full justify-between text-left">
                      <span className="font-mono">{log.status.toUpperCase()} · {log.eventType}</span>
                      <span className="font-mono text-[10px] text-[var(--muted)]">{new Date(log.createdAt).toLocaleString()}</span>
                    </button>
                    {expandedLogId === log.id && (
                      <pre className="mt-2 max-h-48 overflow-auto bg-[var(--background)] p-2 font-mono text-[10px] text-[var(--foreground)]">
                        {log.requestPayloadJson}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            </SpotlightCard>
          )}
        </div>
      )}
    </div>
  );
}
