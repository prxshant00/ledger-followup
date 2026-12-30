import { useEffect, useState } from 'react';
import { ArrowRight, Check, Copy, Download, ExternalLink, Link2, Pencil, Workflow, Zap } from 'lucide-react';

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
  description?: string;
  enabled: boolean;
  zapierUrl?: string;
  nodes: MiniNode[];
  edges: MiniEdge[];
  updatedAt: string;
}

function orderNodes(wf: MiniWorkflow): MiniNode[] {
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const n of wf.nodes) {
    incoming.set(n.id, 0);
    outgoing.set(n.id, []);
  }
  for (const e of wf.edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    incoming.set(e.to, (incoming.get(e.to) ?? 0) + 1);
    outgoing.get(e.from)?.push(e.to);
  }
  const roots = wf.nodes
    .filter((n) => (incoming.get(n.id) ?? 0) === 0)
    .sort((a, b) => a.x - b.x || a.y - b.y);
  const visited = new Set<string>();
  const ordered: MiniNode[] = [];
  const queue = [...roots];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (visited.has(curr.id)) continue;
    visited.add(curr.id);
    ordered.push(curr);
    for (const nextId of outgoing.get(curr.id) ?? []) {
      const next = byId.get(nextId);
      if (next && !visited.has(next.id)) queue.push(next);
    }
  }
  for (const n of [...wf.nodes].sort((a, b) => a.x - b.x || a.y - b.y)) {
    if (!visited.has(n.id)) ordered.push(n);
  }
  return ordered;
}

export function ClientVisualMap({
  businessId,
  workflows,
  activeWorkflowId,
  onEditWorkflow,
  onSaveZapierUrl,
}: {
  businessId: number;
  workflows: MiniWorkflow[];
  activeWorkflowId: number | null;
  onEditWorkflow: (workflowId: number) => void;
  onSaveZapierUrl: (workflowId: number, url: string) => Promise<void>;
}) {
  const [editingLinkId, setEditingLinkId] = useState<number | null>(null);
  const [linkDraft, setLinkDraft] = useState('');
  const [savingId, setSavingId] = useState<number | null>(null);
  const [linkError, setLinkError] = useState('');
  const [copied, setCopied] = useState('');

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:4317';
  const base = `/api/pilot/businesses/${businessId}`;

  useEffect(() => {
    setEditingLinkId(null);
    setLinkError('');
  }, [businessId]);

  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied(''), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const commitLink = async (workflowId: number) => {
    setSavingId(workflowId);
    setLinkError('');
    try {
      await onSaveZapierUrl(workflowId, linkDraft.trim());
      setEditingLinkId(null);
      setLinkDraft('');
    } catch (e) {
      setLinkError(e instanceof Error ? e.message : 'Could not save Zapier link.');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <section
      aria-label="Client Zapier workflow visuals and links"
      className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
        <div>
          <p className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--brand)]">
            Client Service Map (Zapier)
          </p>
          <h2 className="mt-0.5 text-base font-semibold">
            Visual of each Zapier workflow delivered to this client ({workflows.length})
          </h2>
        </div>
        <a
          href="https://zapier.com/app/zaps"
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-semibold hover:border-[var(--brand)] hover:text-[var(--brand)]"
        >
          <Zap size={12} className="text-[var(--brand)]" aria-hidden="true" /> Open Zapier Dashboard <ExternalLink size={11} aria-hidden="true" />
        </a>
      </div>

      {linkError && (
        <p role="alert" className="rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-xs font-medium text-[var(--danger)]">
          {linkError}
        </p>
      )}

      {workflows.length === 0 ? (
        <p className="rounded-xl bg-[var(--card-elevated)] p-4 text-xs text-[var(--muted)]">
          No workflows linked for this client yet. Pick a starter template below to create a visual map and attach its Zapier URL.
        </p>
      ) : (
        <div className="space-y-3">
          {workflows.map((wf) => {
            const ordered = orderNodes(wf);
            const isActive = wf.id === activeWorkflowId;
            const isEditingLink = editingLinkId === wf.id;

            return (
              <article
                key={wf.id}
                className={`rounded-xl border p-4 transition ${
                  isActive
                    ? 'border-[var(--brand)] bg-[var(--brand-soft)]/25'
                    : 'border-[var(--border)] bg-[var(--card-elevated)]'
                }`}
              >
                {/* Header */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Workflow size={15} className="shrink-0 text-[var(--brand)]" aria-hidden="true" />
                    <span className="truncate text-sm font-semibold">{wf.name}</span>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        wf.enabled
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : 'bg-[var(--card)] text-[var(--muted)]'
                      }`}
                    >
                      {wf.enabled ? 'Active' : 'Draft'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        void copy(`wf-${wf.id}`, JSON.stringify({ name: wf.name, zapierUrl: wf.zapierUrl || '', nodes: wf.nodes, edges: wf.edges }, null, 2))
                      }
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-medium hover:border-[var(--brand)]"
                    >
                      <Copy size={11} aria-hidden="true" /> {copied === `wf-${wf.id}` ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onEditWorkflow(wf.id)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--card)] px-3 text-xs font-semibold hover:border-[var(--brand)] hover:text-[var(--brand)]"
                    >
                      <Pencil size={12} aria-hidden="true" /> {isActive ? 'Editing Visual' : 'Edit Visual'}
                    </button>
                  </div>
                </div>

                {/* Visual Representation of the Zapier Workflow */}
                <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] p-3">
                  {ordered.map((node, idx) => (
                    <span key={node.id} className="inline-flex items-center gap-1.5">
                      <span className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium">
                        {node.label}
                      </span>
                      {idx < ordered.length - 1 && (
                        <ArrowRight size={13} className="text-[var(--brand)]" aria-hidden="true" />
                      )}
                    </span>
                  ))}
                </div>

                {/* Zapier Workflow Link DIRECTLY BELOW the visual representation */}
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  {isEditingLink ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void commitLink(wf.id);
                      }}
                      className="flex w-full flex-wrap items-center gap-2"
                    >
                      <input
                        type="url"
                        autoFocus
                        value={linkDraft}
                        onChange={(e) => setLinkDraft(e.target.value)}
                        placeholder="https://zapier.com/editor/..."
                        className="h-9 min-w-[220px] flex-1 rounded-lg border border-[var(--field-border)] bg-[var(--card)] px-3 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={savingId === wf.id}
                        className="inline-flex h-9 items-center gap-1 rounded-lg bg-[var(--brand)] px-3 text-xs font-semibold text-white hover:bg-[var(--brand-hover)] disabled:opacity-50"
                      >
                        <Check size={12} aria-hidden="true" /> Save Link
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLinkId(null);
                          setLinkError('');
                        }}
                        className="h-9 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs text-[var(--muted)]"
                      >
                        Cancel
                      </button>
                    </form>
                  ) : wf.zapierUrl ? (
                    <>
                      <a
                        href={wf.zapierUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-[var(--brand)] hover:underline"
                      >
                        <Zap size={13} className="shrink-0" aria-hidden="true" />
                        <span className="truncate">Zapier Workflow: {wf.zapierUrl}</span>
                        <ExternalLink size={12} className="shrink-0" aria-hidden="true" />
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLinkId(wf.id);
                          setLinkDraft(wf.zapierUrl || '');
                          setLinkError('');
                        }}
                        className="shrink-0 text-[11px] font-medium text-[var(--muted)] hover:text-[var(--foreground)] hover:underline"
                      >
                        Change link
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="inline-flex items-center gap-1.5 text-[var(--muted)]">
                        <Link2 size={13} aria-hidden="true" />
                        No Zapier workflow link attached yet.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLinkId(wf.id);
                          setLinkDraft('');
                          setLinkError('');
                        }}
                        className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--brand)] px-3 text-xs font-semibold text-white hover:bg-[var(--brand-hover)]"
                      >
                        <Link2 size={11} aria-hidden="true" /> Attach Zapier Link
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Compact client intake & pack links */}
      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3 text-[11px] text-[var(--muted)]">
        <button
          type="button"
          onClick={() => void copy('leads', `${origin}/api/v1/leads`)}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 hover:border-[var(--brand)]"
        >
          <Copy size={11} aria-hidden="true" /> {copied === 'leads' ? 'Copied Leads URL' : 'Copy Leads API'}
        </button>
        <button
          type="button"
          onClick={() => void copy('quotes', `${origin}/api/v1/quotes`)}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 hover:border-[var(--brand)]"
        >
          <Copy size={11} aria-hidden="true" /> {copied === 'quotes' ? 'Copied Quotes URL' : 'Copy Quotes API'}
        </button>
        <a
          href={`${base}/onboarding-pack?download=1`}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 hover:border-[var(--brand)]"
        >
          <Download size={11} aria-hidden="true" /> Export Client Pack
        </a>
        <a
          href="https://github.com/prxshant00/ledger-followup"
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 hover:border-[var(--brand)]"
        >
          <ExternalLink size={11} aria-hidden="true" /> GitHub Repo
        </a>
      </div>
    </section>
  );
}
