import { useEffect, useState } from 'react';
import { ArrowRight, Copy, Download, ExternalLink, Pencil, Workflow, Zap } from 'lucide-react';

interface MiniNode {
  id: string;
  type: string;
  label: string;
  x: number;
  y: number;
}

interface MiniEdge {
  from: string;
  to: string;
  branch?: 'true' | 'false';
}

interface MiniWorkflow {
  id: number;
  name: string;
  enabled: boolean;
  nodes: MiniNode[];
  edges: MiniEdge[];
  updatedAt: string;
}

interface ZapierSummary {
  mcpConfigured: boolean;
  mcpEnabled: boolean;
  chatbotUrl: string;
}

interface ConnectorSummary {
  webhookUrl: string;
  ready: boolean;
  aiConfigured?: boolean;
  aiModel?: string;
}

function orderNodes(wf: MiniWorkflow): MiniNode[] {
  return [...wf.nodes].sort((a, b) => a.x - b.x || a.y - b.y);
}

export function ClientVisualMap({
  businessId,
  workflows,
  activeWorkflowId,
  onEditWorkflow,
}: {
  businessId: number;
  workflows: MiniWorkflow[];
  activeWorkflowId: number | null;
  onEditWorkflow: (workflowId: number) => void;
}) {
  const [zapier, setZapier] = useState<ZapierSummary | null>(null);
  const [conn, setConn] = useState<ConnectorSummary | null>(null);
  const [copied, setCopied] = useState('');

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:4317';
  const base = `/api/pilot/businesses/${businessId}`;

  useEffect(() => {
    let alive = true;
    Promise.all([
      fetch(`${base}/zapier`).then((r) => (r.ok ? r.json() : null)),
      fetch(base).then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([z, c]) => {
        if (!alive) return;
        setZapier(z);
        setConn(c);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [base]);

  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied(''), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <section
      aria-label="Visual summary of client workflows and project links"
      className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-sm space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
        <div>
          <p className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--brand)]">
            Client Visual Overview
          </p>
          <h2 className="mt-0.5 text-base font-semibold">
            What&apos;s built for this client ({workflows.length} workflow{workflows.length === 1 ? '' : 's'})
          </h2>
        </div>
        <span className="text-[11px] text-[var(--muted)]">
          Edit any workflow below &amp; click <strong>Save</strong> to update this map live.
        </span>
      </div>

      {/* Live Visual Flow Rows */}
      {workflows.length === 0 ? (
        <p className="rounded-xl bg-[var(--card-elevated)] p-4 text-xs text-[var(--muted)]">
          No workflows built for this client yet. Pick a starter template below to create one.
        </p>
      ) : (
        <div className="space-y-2.5">
          {workflows.map((wf) => {
            const ordered = orderNodes(wf);
            const isActive = wf.id === activeWorkflowId;
            return (
              <div
                key={wf.id}
                className={`rounded-xl border p-3.5 transition ${
                  isActive
                    ? 'border-[var(--brand)] bg-[var(--brand-soft)]/30'
                    : 'border-[var(--border)] bg-[var(--card-elevated)]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Workflow size={14} className="text-[var(--brand)]" aria-hidden="true" />
                    <span className="text-sm font-semibold">{wf.name}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        wf.enabled
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : 'bg-[var(--card)] text-[var(--muted)]'
                      }`}
                    >
                      {wf.enabled ? 'Active' : 'Draft'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void copy(`wf-${wf.id}`, JSON.stringify({ name: wf.name, enabled: wf.enabled, nodes: wf.nodes, edges: wf.edges }, null, 2))}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-medium hover:border-[var(--brand)]"
                    >
                      <Copy size={11} aria-hidden="true" /> {copied === `wf-${wf.id}` ? 'Copied' : 'Copy JSON'}
                    </button>
                    <a
                      href="https://zapier.com/app/zaps"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--brand)] px-2.5 text-xs font-semibold text-white hover:bg-[var(--brand-hover)]"
                    >
                      <Zap size={11} aria-hidden="true" /> Open in Zapier <ExternalLink size={10} aria-hidden="true" />
                    </a>
                    <button
                      type="button"
                      onClick={() => onEditWorkflow(wf.id)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--card)] px-3 text-xs font-semibold hover:border-[var(--brand)] hover:text-[var(--brand)]"
                    >
                      <Pencil size={12} aria-hidden="true" /> {isActive ? 'Editing below' : 'Edit'}
                    </button>
                  </div>
                </div>

                {/* Horizontal Step Chain */}
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  {ordered.map((node, idx) => (
                    <span key={node.id} className="inline-flex items-center gap-1.5">
                      <span className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-medium">
                        {node.label}
                      </span>
                      {idx < ordered.length - 1 && (
                        <ArrowRight size={12} className="text-[var(--brand)]" aria-hidden="true" />
                      )}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Direct Project & Integration Links Below */}
      <div className="space-y-2 border-t border-[var(--border)] pt-3.5 text-xs">
        <p className="font-semibold text-[var(--foreground)]">Project &amp; edit links</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
            <span className="truncate">
              <strong className="text-[var(--muted)]">Leads API:</strong>{' '}
              <code className="font-mono">{origin}/api/v1/leads</code>
            </span>
            <button type="button" onClick={() => void copy('leads', `${origin}/api/v1/leads`)} className="shrink-0 font-semibold text-[var(--brand)] hover:underline">
              {copied === 'leads' ? 'Copied' : <Copy size={12} aria-label="Copy Leads API URL" />}
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
            <span className="truncate">
              <strong className="text-[var(--muted)]">Quotes API:</strong>{' '}
              <code className="font-mono">{origin}/api/v1/quotes</code>
            </span>
            <button type="button" onClick={() => void copy('quotes', `${origin}/api/v1/quotes`)} className="shrink-0 font-semibold text-[var(--brand)] hover:underline">
              {copied === 'quotes' ? 'Copied' : <Copy size={12} aria-label="Copy Quotes API URL" />}
            </button>
          </div>

          <a
            href="https://github.com/prxshant00/ledger-followup"
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-medium hover:border-[var(--brand)] hover:text-[var(--brand)]"
          >
            <span className="truncate">GitHub Repository</span>
            <ExternalLink size={12} aria-hidden="true" />
          </a>

          {conn?.webhookUrl && (
            <a
              href={conn.webhookUrl}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-medium hover:border-[var(--brand)] hover:text-[var(--brand)]"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <Zap size={12} className="text-[var(--brand)]" aria-hidden="true" /> Connected Webhook URL
              </span>
              <ExternalLink size={12} aria-hidden="true" />
            </a>
          )}

          {zapier?.chatbotUrl && (
            <a
              href={zapier.chatbotUrl}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-medium hover:border-[var(--brand)] hover:text-[var(--brand)]"
            >
              <span className="truncate">Zapier Chatbot Link</span>
              <ExternalLink size={12} aria-hidden="true" />
            </a>
          )}

          <a
            href={`${base}/blueprints/n8n-missed-call`}
            className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-medium hover:border-[var(--brand)] hover:text-[var(--brand)]"
          >
            <span className="truncate">n8n Missed Call Blueprint</span>
            <Download size={12} aria-hidden="true" />
          </a>

          <a
            href={`${base}/onboarding-pack?download=1`}
            className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-medium hover:border-[var(--brand)] hover:text-[var(--brand)]"
          >
            <span className="truncate">Export Client Pack (.json)</span>
            <Download size={12} aria-hidden="true" />
          </a>
        </div>
      </div>
    </section>
  );
}
