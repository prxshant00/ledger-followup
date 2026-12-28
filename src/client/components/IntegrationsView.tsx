import { useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Play,
  Plus,
  Send,
  Trash2,
  Workflow,
  Zap,
} from 'lucide-react';
import type {
  AutomationWorkflow,
  Business,
  BusinessAutomationConfig,
  BusinessIntegration,
  IntegrationProvider,
  N8nWorkflowMeta,
  WorkflowRun,
} from '../../shared/types';
import { api } from '../lib/api';
import { SpotlightCard } from './SpotlightCard';

interface IntegrationsViewProps {
  business: Business;
  onRefreshDashboard: () => Promise<void>;
}

const PROVIDER_META: Record<
  IntegrationProvider,
  { name: string; badge: string; placeholder: string; hint: string; docsUrl: string }
> = {
  zapier: {
    name: 'Zapier',
    badge: 'Free: 100 tasks/mo',
    placeholder: 'https://hooks.zapier.com/hooks/catch/...',
    hint: 'In Zapier: Create Zap -> Webhooks by Zapier -> Catch Hook -> paste URL here.',
    docsUrl: 'https://zapier.com/apps/webhook/integrations',
  },
  make: {
    name: 'Make.com',
    badge: 'Free: 1,000 ops/mo',
    placeholder: 'https://hook.eu1.make.com/...',
    hint: 'In Make: Create Scenario -> Webhooks -> Custom Webhook -> paste URL here.',
    docsUrl: 'https://www.make.com/en/help/tools/webhooks',
  },
  n8n: {
    name: 'n8n',
    badge: 'Free self-hosted',
    placeholder: 'http://localhost:5678/webhook/ledger-outbound',
    hint: 'Download any of the 5 free n8n workflow templates below and paste your webhook URL.',
    docsUrl: 'https://n8n.io/',
  },
  ifttt: {
    name: 'IFTTT',
    badge: 'Free tier',
    placeholder: 'https://maker.ifttt.com/trigger/ledger_event/with/key/...',
    hint: 'Use Webhooks "Receive a web request" to connect Gmail, SMS, or Google Sheets.',
    docsUrl: 'https://ifttt.com/maker_webhooks',
  },
  pipedream: {
    name: 'Pipedream',
    badge: 'Free monthly credits',
    placeholder: 'https://eo12345.m.pipedream.net',
    hint: 'Create a free HTTP / Webhook trigger workflow and paste its endpoint here.',
    docsUrl: 'https://pipedream.com/',
  },
  webhook: {
    name: 'Google Sheets & Any Webhook',
    badge: '100% Free',
    placeholder: 'https://script.google.com/macros/s/.../exec',
    hint: 'Works with Google Apps Script, Slack, Discord, Pabbly, Activepieces, or custom apps.',
    docsUrl: 'https://developers.google.com/apps-script',
  },
};

export function IntegrationsView({ business, onRefreshDashboard }: IntegrationsViewProps) {
  const [subTab, setSubTab] = useState<'tools' | 'workflows' | 'sheets'>('tools');
  const [integrations, setIntegrations] = useState<BusinessIntegration[]>([]);
  const [draftUrls, setDraftUrls] = useState<Record<string, string>>({});
  const [workflows, setWorkflows] = useState<AutomationWorkflow[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [n8nBlueprints, setN8nBlueprints] = useState<N8nWorkflowMeta[]>([]);
  const [config, setConfig] = useState<BusinessAutomationConfig | null>(null);
  const [sheetsScript, setSheetsScript] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busyKey, setBusyKey] = useState('');

  const [showAddWf, setShowAddWf] = useState(false);
  const [newWf, setNewWf] = useState({
    name: '',
    trigger: 'quote_ingested',
    conditionField: 'value',
    conditionOp: 'gte',
    conditionValue: '10000',
    actionType: 'create_alert',
    actionTitle: 'High-value quote received',
  });

  const loadAll = async () => {
    setLoadError('');
    const [ints, wfs, wrs, bps, cfg, scriptRes] = await Promise.all([
      api.getIntegrations(business.id),
      api.getWorkflows(business.id),
      api.getWorkflowRuns(business.id),
      api.getN8nWorkflows(),
      api.getAutomationConfig(business.id),
      api.getGoogleSheetsScript(business.id),
    ]);
    setIntegrations(ints);
    const urls: Record<string, string> = {};
    ints.forEach((i) => {
      urls[i.provider] = i.webhookUrl;
    });
    setDraftUrls(urls);
    setWorkflows(wfs);
    setRuns(wrs);
    setN8nBlueprints(bps);
    setConfig(cfg);
    setSheetsScript(scriptRes.script);
  };

  useEffect(() => {
    loadAll().catch((err: unknown) => setLoadError(err instanceof Error ? err.message : 'Unable to load integrations.'));
  }, [business.id]);

  const copyText = (text: string, label: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setNotice(`Copied ${label} to clipboard.`);
  };

  const handleSaveIntegration = async (integ: BusinessIntegration, enableState?: boolean) => {
    setBusyKey(integ.provider);
    setError('');
    setNotice('');
    try {
      const nextUrl = (draftUrls[integ.provider] ?? '').trim();
      const nextEnabled = enableState !== undefined ? enableState : integ.isEnabled;
      await api.saveIntegration(business.id, integ.provider, {
        webhookUrl: nextUrl,
        isEnabled: nextEnabled,
      });
      setNotice(`${PROVIDER_META[integ.provider].name} saved${nextEnabled ? ' and turned ON' : ''}.`);
      await loadAll();
      await onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save integration.');
    } finally {
      setBusyKey('');
    }
  };

  const handleTestIntegration = async (integ: BusinessIntegration) => {
    const url = (draftUrls[integ.provider] ?? '').trim();
    if (!url) {
      setError(`Paste a ${PROVIDER_META[integ.provider].name} webhook URL first.`);
      return;
    }
    setBusyKey(`test-${integ.provider}`);
    setError('');
    setNotice('');
    try {
      const res = await api.testIntegration(business.id, integ.provider, url);
      if (res.ok) {
        setNotice(`Test event delivered to ${PROVIDER_META[integ.provider].name} (${res.latencyMs}ms).`);
      } else {
        setError(`Could not reach ${PROVIDER_META[integ.provider].name}: ${res.error ?? 'Unknown error'}`);
      }
      await loadAll();
    } finally {
      setBusyKey('');
    }
  };

  const handleRunWf = async (wf: AutomationWorkflow) => {
    setBusyKey(`wf-${wf.id}`);
    try {
      const run = await api.runWorkflowTest(business.id, wf.id);
      setNotice(`"${wf.name}" ran cleanly (${run.nodeTrace.length} steps in ${run.durationMs}ms).`);
      await loadAll();
    } finally {
      setBusyKey('');
    }
  };

  const handleCreateWf = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.createWorkflow(business.id, newWf);
    setShowAddWf(false);
    setNewWf({ ...newWf, name: '' });
    setNotice('Custom free workflow created and turned ON.');
    await loadAll();
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const zapierInboundUrl = config
    ? `${origin}/api/integrations/zapier/${business.id}/action?secret=${config.n8nInboundSecret}`
    : '';

  const connectedToolsCount = integrations.filter((i) => i.isEnabled && i.webhookUrl.trim()).length;
  const activeWfCount = workflows.filter((w) => w.isActive).length;

  return (
    <div className="reveal-panel space-y-6">
      {loadError && (
        <div role="alert" className="rounded-xl border border-[var(--danger)] p-4 text-sm">
          Could not load all automation settings. {loadError}{' '}
          <button type="button" className="font-medium underline" onClick={() => {
            void loadAll().catch((err: unknown) => setLoadError(err instanceof Error ? err.message : 'Unable to load integrations.'));
          }}>Retry</button>
        </div>
      )}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold sm:text-3xl">Integrations & Automations</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            {activeWfCount} built-in workflows active for free · {connectedToolsCount} external tool(s) connected.
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-[var(--border)] bg-[var(--card)] p-1">
          {[
            { id: 'tools', label: 'Free Tools & Zapier' },
            { id: 'workflows', label: `Built-In Workflows (${activeWfCount})` },
            { id: 'sheets', label: 'Google Sheets & Templates' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as typeof subTab)}
              className={`min-h-[40px] rounded-lg px-4 text-sm font-medium ${
                subTab === t.id
                  ? 'bg-[var(--brand)] text-white'
                  : 'text-[var(--muted)] hover:text-[var(--foreground)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {notice && (
        <div role="status" aria-live="polite" className="rounded-xl border border-[var(--success)]/30 bg-[var(--success-soft)] px-4 py-3 text-sm text-[var(--success)]">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-4 py-3 text-sm text-[var(--danger)]">
          {error}
        </div>
      )}

      {/* TAB 1: Free Automation Tools (Zapier, Make, n8n, IFTTT, Pipedream, Webhook) */}
      {subTab === 'tools' && (
        <div className="space-y-5">
          {/* Quick inbound URL card for Zapier / Make / IFTTT */}
          {config && (
            <SpotlightCard className="border-[var(--brand)]/25 bg-[var(--brand-soft)]/50 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold text-[var(--foreground)]">
                    <Zap className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
                    Send Quotes or Replies INTO Ledger (Zapier / Make / IFTTT)
                  </div>
                  <p className="mt-1 text-xs text-[var(--muted)]">
                    Use this single private URL in Zapier Webhooks (POST) to add quotes, log replies, mark Won/Lost, or apply STOP.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => copyText(zapierInboundUrl, 'Inbound Webhook URL')}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[var(--brand)] bg-[var(--card)] px-3.5 text-xs font-medium text-[var(--brand)] hover:bg-[var(--brand)] hover:text-white"
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy URL
                </button>
              </div>
              <p className="mt-3 break-all rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 font-mono text-xs text-[var(--foreground)]">
                {zapierInboundUrl}
              </p>
            </SpotlightCard>
          )}

          {/* Tool cards */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {integrations.map((integ) => {
              const meta = PROVIDER_META[integ.provider];
              const isConnected = integ.isEnabled && Boolean(integ.webhookUrl.trim());
              return (
                <SpotlightCard key={integ.provider} className="flex flex-col justify-between p-5">
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-base font-semibold">{meta.name}</h2>
                          <span className="rounded-full bg-[var(--card-elevated)] px-2.5 py-0.5 text-xs font-medium text-[var(--muted)]">
                            {meta.badge}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[var(--muted)]">{meta.hint}</p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${
                          isConnected
                            ? 'bg-[var(--success-soft)] text-[var(--success)]'
                            : 'bg-[var(--card-elevated)] text-[var(--muted)]'
                        }`}
                      >
                        {isConnected ? 'Connected' : 'Not set up'}
                      </span>
                    </div>

                    <label className="mt-4 block text-xs font-medium text-[var(--muted)]" htmlFor={`url-${integ.provider}`}>
                      Webhook URL
                    </label>
                    <input
                      id={`url-${integ.provider}`}
                      type="url"
                      value={draftUrls[integ.provider] ?? ''}
                      onChange={(e) =>
                        setDraftUrls((prev) => ({ ...prev, [integ.provider]: e.target.value }))
                      }
                      placeholder={meta.placeholder}
                      className="mt-1 min-h-[42px] w-full rounded-lg border border-[var(--field-border)] bg-[var(--card)] px-3 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)]/60"
                    />

                    {integ.lastTriggeredAt && (
                      <p className={`mt-2 text-xs ${integ.lastStatus === 'failed' ? 'text-[var(--danger)]' : 'text-[var(--success)]'}`}>
                        Last event: {integ.lastStatus} · {new Date(integ.lastTriggeredAt).toLocaleString()}
                        {integ.lastError ? ` (${integ.lastError})` : ''}
                      </p>
                    )}
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busyKey === integ.provider}
                        onClick={() => handleSaveIntegration(integ, true)}
                        className="min-h-[40px] rounded-lg bg-[var(--brand)] px-4 text-xs font-medium text-white hover:bg-[var(--brand-hover)]"
                      >
                        {isConnected ? 'Update' : 'Connect'}
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `test-${integ.provider}`}
                        onClick={() => handleTestIntegration(integ)}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 text-xs font-medium text-[var(--foreground)] hover:border-[var(--brand)]"
                      >
                        <Send className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" />
                        Send Test
                      </button>
                      {integ.isEnabled && (
                        <button
                          type="button"
                          onClick={() => handleSaveIntegration(integ, false)}
                          className="min-h-[40px] rounded-lg border border-[var(--border)] px-3 text-xs text-[var(--muted)] hover:text-[var(--danger)]"
                        >
                          Turn Off
                        </button>
                      )}
                    </div>
                    <a
                      href={meta.docsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-[var(--brand)] hover:underline"
                    >
                      Guide
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </div>
                </SpotlightCard>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 2: Built-In Free Workflows (Always On, Zero Setup) */}
      {subTab === 'workflows' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-[var(--muted)]">
              These workflows run automatically inside Ledger for free — no external service needed.
            </p>
            <button
              type="button"
              onClick={() => setShowAddWf((v) => !v)}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[var(--brand)] px-4 text-xs font-medium text-white hover:bg-[var(--brand-hover)]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              New Custom Workflow
            </button>
          </div>

          {showAddWf && (
            <SpotlightCard className="p-5">
              <form onSubmit={handleCreateWf} className="grid grid-cols-1 gap-3 md:grid-cols-4">
                <input
                  required
                  placeholder="Workflow name"
                  value={newWf.name}
                  onChange={(e) => setNewWf({ ...newWf, name: e.target.value })}
                  className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm"
                />
                <select
                  value={newWf.trigger}
                  onChange={(e) => setNewWf({ ...newWf, trigger: e.target.value })}
                  className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm"
                >
                  <option value="quote_ingested">When quote arrives</option>
                  <option value="schedule_tick">When follow-up sends</option>
                  <option value="inbound_reply">When customer replies</option>
                  <option value="quote_won">When quote is won</option>
                </select>
                <input
                  placeholder="Minimum value (optional)"
                  value={newWf.conditionValue}
                  onChange={(e) => setNewWf({ ...newWf, conditionValue: e.target.value })}
                  className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm"
                />
                <button
                  type="submit"
                  className="min-h-[42px] rounded-lg bg-[var(--brand)] px-4 text-sm font-medium text-white"
                >
                  Create Workflow
                </button>
              </form>
            </SpotlightCard>
          )}

          {workflows.map((wf) => (
            <SpotlightCard key={wf.id} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold">{wf.name}</h2>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                        wf.isActive
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : 'bg-[var(--card-elevated)] text-[var(--muted)]'
                      }`}
                    >
                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      {wf.isActive ? 'On' : 'Paused'}
                    </span>
                    <span className="text-xs text-[var(--muted)]">{wf.runCount} run(s)</span>
                  </div>
                  <p className="mt-1 text-sm text-[var(--muted)]">{wf.description}</p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyKey === `wf-${wf.id}`}
                    onClick={() => handleRunWf(wf)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[var(--border)] px-3.5 text-xs font-medium hover:border-[var(--brand)]"
                  >
                    <Play className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" />
                    Test Run
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.toggleWorkflow(business.id, wf.id, !wf.isActive);
                      await loadAll();
                    }}
                    className="min-h-[40px] rounded-lg border border-[var(--border)] px-3 text-xs font-medium"
                  >
                    {wf.isActive ? 'Pause' : 'Turn On'}
                  </button>
                  {!wf.isSystem && (
                    <button
                      type="button"
                      aria-label={`Delete ${wf.name}`}
                      onClick={async () => {
                        await api.deleteWorkflow(business.id, wf.id);
                        await loadAll();
                      }}
                      className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--border)] px-2.5 text-[var(--danger)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                {wf.nodes.map((node, i) => (
                  <div key={node.id} className="flex items-center gap-2">
                    <span className="rounded-lg border border-[var(--border)] bg-[var(--card-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)]">
                      {node.label}
                    </span>
                    {i < wf.nodes.length - 1 && (
                      <ArrowRight className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                    )}
                  </div>
                ))}
              </div>
            </SpotlightCard>
          ))}

          {runs.length > 0 && (
            <SpotlightCard className="p-5">
              <div className="flex items-center gap-2 border-b border-[var(--border)] pb-3 text-sm font-semibold">
                <Workflow className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
                Recent Workflow Activity ({runs.length})
              </div>
              <ul className="mt-2 divide-y divide-[var(--border)] text-sm">
                {runs.slice(0, 12).map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div>
                      <span className="font-medium">{r.workflowName}</span>
                      <span className="ml-2 text-xs text-[var(--muted)]">{r.summary}</span>
                    </div>
                    <span className="text-xs text-[var(--muted)]">
                      {r.status} · {new Date(r.createdAt).toLocaleTimeString()}
                    </span>
                  </li>
                ))}
              </ul>
            </SpotlightCard>
          )}
        </div>
      )}

      {/* TAB 3: Free Google Sheets Script & n8n Downloadable Templates */}
      {subTab === 'sheets' && (
        <div className="space-y-6">
          <SpotlightCard className="p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">Free Google Sheets Sync</h2>
                <p className="mt-1 text-sm text-[var(--muted)]">
                  Copy this free Apps Script into Google Sheets (**Extensions → Apps Script**) to send rows straight into Ledger with one click.
                </p>
              </div>
              <button
                type="button"
                onClick={() => copyText(sheetsScript, 'Google Sheets script')}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[var(--brand)] px-4 text-xs font-medium text-white hover:bg-[var(--brand-hover)]"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                Copy Script
              </button>
            </div>
            <pre className="mt-4 max-h-60 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--card-elevated)] p-4 font-mono text-xs text-[var(--foreground)]">
              {sheetsScript}
            </pre>
          </SpotlightCard>

          <SpotlightCard className="p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
              <div>
                <h2 className="text-lg font-semibold">Downloadable n8n Workflow Templates</h2>
                <p className="mt-1 text-sm text-[var(--muted)]">
                  Optional free self-hosted workflows — run <span className="font-mono">docker compose up -d</span> anytime and import these files into n8n.
                </p>
              </div>
              <a
                href="/api/n8n/docker-compose"
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[var(--border)] px-3.5 text-xs font-medium hover:border-[var(--brand)]"
              >
                <Download className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" />
                docker-compose.yml
              </a>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {n8nBlueprints.map((wf) => (
                <div key={wf.id} className="flex flex-col justify-between rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-4">
                  <div>
                    <h3 className="text-sm font-semibold">{wf.name}</h3>
                    <p className="mt-1 text-xs text-[var(--muted)]">{wf.description}</p>
                  </div>
                  <a
                    href={`/api/n8n/workflows/${wf.id}/download`}
                    className="mt-4 inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] text-xs font-medium hover:border-[var(--brand)]"
                  >
                    <Download className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" />
                    Download JSON
                  </a>
                </div>
              ))}
            </div>
          </SpotlightCard>
        </div>
      )}
    </div>
  );
}
