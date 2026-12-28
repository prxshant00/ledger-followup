import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Bot,
  CheckCircle2,
  GitBranch,
  KeyRound,
  Send,
  Sparkles,
  Trash2,
  User,
  Workflow,
  Zap,
} from 'lucide-react';

interface ToolTrace {
  tool: string;
  status: 'ok' | 'blocked' | 'info';
  summary: string;
  data?: Record<string, unknown>;
}

interface AgentMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  tools: ToolTrace[];
  createdAt: string;
}

interface AgentContext {
  business: { id: number; name: string; services: string; ownerEmail: string; timeZone: string };
  connectors: {
    hasApiKey: boolean;
    webhookUrl: string;
    zapierAllowlisted: boolean;
    liveMode: boolean;
    resendReady: boolean;
    aiConfigured: boolean;
    aiModel: string;
  };
  metrics: { leadsCount: number; openQuotes: number; wonValue: number; workflowCount: number };
}

const STARTER_CARDS = [
  {
    icon: Zap,
    title: 'Missed Call → Zapier',
    prompt: 'Build a missed call Zapier workflow',
    desc: 'Flag missed calls, draft AI reply, emit hot_lead',
  },
  {
    icon: Workflow,
    title: 'High-Value Quote Flow',
    prompt: 'Create a quote workflow over £750 for Zapier',
    desc: 'Branch on quote value and notify Zapier/n8n',
  },
  {
    icon: Activity,
    title: 'Dry-Run Simulator',
    prompt: 'Run a dry-run test on my workflow',
    desc: 'Trace every node safely without mutating data',
  },
  {
    icon: KeyRound,
    title: 'Check Connectors',
    prompt: 'Check my Zapier and n8n status',
    desc: 'Inspect API key, webhook URL, AI & Resend',
  },
];

function formatInline(text: string, isUser: boolean) {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**')) {
      return (
        <strong key={i} className="font-semibold">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith('`') && tok.endsWith('`')) {
      return (
        <code
          key={i}
          className={`rounded px-1 py-0.5 font-mono text-[11px] ${
            isUser
              ? 'bg-white/20 text-white'
              : 'border border-[var(--border)] bg-[var(--card)] text-[var(--foreground)]'
          }`}
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    return <span key={i}>{tok}</span>;
  });
}

function renderFormatted(text: string, isUser: boolean) {
  const lines = text.split('\n');
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];

  const flushList = (keyBase: number) => {
    if (!listItems.length) return;
    blocks.push(
      <ul key={`ul-${keyBase}`} className="my-1.5 space-y-1 pl-4">
        {listItems.map((item, idx) => (
          <li key={idx} className="list-disc">
            {formatInline(item, isUser)}
          </li>
        ))}
      </ul>
    );
    listItems = [];
  };

  lines.forEach((line, i) => {
    if (line.startsWith('- ')) {
      listItems.push(line.slice(2));
    } else {
      flushList(i);
      if (line.trim()) {
        blocks.push(
          <p key={`p-${i}`} className={blocks.length > 0 ? 'mt-1.5' : ''}>
            {formatInline(line, isUser)}
          </p>
        );
      }
    }
  });
  flushList(lines.length);
  return blocks;
}

export function AutomationAgentChat({
  businessId,
  onOpenBuilder,
}: {
  businessId: number;
  onOpenBuilder: () => void;
}) {
  const [context, setContext] = useState<AgentContext | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  const base = `/api/pilot/businesses/${businessId}/agent`;

  const load = async () => {
    const r = await fetch(base);
    if (!r.ok) throw new Error('Unable to load automation agent.');
    const data = (await r.json()) as { context: AgentContext; messages: AgentMessage[] };
    setContext(data.context);
    setMessages(data.messages);
  };

  useEffect(() => {
    setError('');
    void load().catch((e) => setError(e instanceof Error ? e.message : 'Unable to load.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, busy]);

  const send = async (text?: string) => {
    const msg = (text ?? input).trim();
    if (!msg || busy) return;
    setBusy(true);
    setError('');
    if (!text) setInput('');
    try {
      const r = await fetch(`${base}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msg }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Agent request failed.');
      setContext(data.context);
      setMessages(data.messages);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Agent request failed.');
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    if (!window.confirm('Clear this client’s automation chat history?')) return;
    await fetch(base, { method: 'DELETE' });
    setMessages([]);
  };

  const fmtTime = (iso: string) =>
    new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <section
      className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm"
      aria-label="Automation agent chat"
    >
      {/* Architectural header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-5 py-4">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--brand)] text-white shadow-xs">
            <Bot size={20} aria-hidden="true" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold leading-tight">
                Zapier &amp; n8n Automation Agent
              </h1>
              <span className="rounded-full bg-[var(--brand-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-[var(--brand)]">
                {context?.connectors.aiConfigured ? context.connectors.aiModel : 'Local · $0'}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[var(--muted)]">
              Scoped to <strong>{context?.business.name ?? 'this client'}</strong> ·{' '}
              {context?.metrics.leadsCount ?? 0} enquiries · {context?.metrics.openQuotes ?? 0} open quotes ·{' '}
              {context?.metrics.workflowCount ?? 0} workflows
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenBuilder}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--card)] px-3 text-xs font-semibold hover:border-[var(--brand)] hover:text-[var(--brand)]"
          >
            <GitBranch size={13} aria-hidden="true" /> Open Visual Builder
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => void clear()}
              aria-label="Clear chat history"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--muted)] hover:border-[var(--danger)] hover:text-[var(--danger)]"
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      {/* Live status ribbon */}
      {context && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--card-elevated)] px-5 py-2 text-[11px] font-medium">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--card)] px-2.5 py-0.5">
            <span className={`h-1.5 w-1.5 rounded-full ${context.connectors.zapierAllowlisted ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'}`} />
            Zapier {context.connectors.zapierAllowlisted ? 'Ready' : 'Unset'}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--card)] px-2.5 py-0.5">
            <span className={`h-1.5 w-1.5 rounded-full ${context.connectors.hasApiKey ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'}`} />
            API Key {context.connectors.hasApiKey ? 'Active' : 'Missing'}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--card)] px-2.5 py-0.5">
            <span className={`h-1.5 w-1.5 rounded-full ${context.connectors.webhookUrl ? 'bg-[var(--success)]' : 'bg-[var(--muted)]'}`} />
            Webhook {context.connectors.webhookUrl ? 'Connected' : 'Unset'}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--card)] px-2.5 py-0.5">
            <span className={`h-1.5 w-1.5 rounded-full ${context.connectors.liveMode ? 'bg-[var(--success)]' : 'bg-[var(--brand)]'}`} />
            {context.connectors.liveMode ? 'Live Delivery' : 'Safe Test Mode'}
          </span>
        </div>
      )}

      {/* Message stream */}
      <div className="max-h-[460px] min-h-[320px] space-y-4 overflow-y-auto p-5">
        {messages.length === 0 ? (
          <div className="py-4">
            <div className="mx-auto max-w-md text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)]">
                <Sparkles size={22} aria-hidden="true" />
              </div>
              <h2 className="mt-3 text-base font-semibold">Build &amp; run client automations by chatting</h2>
              <p className="mt-1 text-xs text-[var(--muted)]">
                Every workflow, dry-run, and Zapier/n8n event stays isolated to{' '}
                <strong>{context?.business.name ?? 'this client'}</strong>.
              </p>
            </div>
            <div className="mx-auto mt-5 grid max-w-2xl grid-cols-1 gap-2.5 sm:grid-cols-2">
              {STARTER_CARDS.map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.title}
                    type="button"
                    disabled={busy}
                    onClick={() => void send(card.prompt)}
                    className="group flex items-start gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-left transition hover:border-[var(--brand)] hover:bg-[var(--brand-soft)]/30"
                  >
                    <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand)]">
                      <Icon size={15} aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between text-xs font-semibold">
                        {card.title}
                        <ArrowRight size={12} className="text-[var(--muted)] transition group-hover:translate-x-0.5 group-hover:text-[var(--brand)]" aria-hidden="true" />
                      </span>
                      <span className="mt-0.5 block text-[11px] text-[var(--muted)]">{card.desc}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          messages.map((m) => {
            const isUser = m.role === 'user';
            const builtWorkflow = m.tools.some((t) => t.tool === 'create_workflow' && t.status === 'ok');
            const dryRunTool = m.tools.find((t) => t.tool === 'run_workflow_dry_run' && t.status === 'ok');
            const drySteps = Array.isArray(dryRunTool?.data?.steps)
              ? (dryRunTool!.data!.steps as Array<{ label: string; status: string }>)
              : [];

            return (
              <div key={m.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[88%] rounded-2xl border px-4 py-3 text-xs leading-relaxed ${
                    isUser
                      ? 'border-[var(--brand)] bg-[var(--brand)] text-white shadow-xs'
                      : 'border-[var(--border)] bg-[var(--card-elevated)] text-[var(--foreground)]'
                  }`}
                >
                  <div
                    className={`mb-1.5 flex items-center justify-between gap-4 text-[10px] font-semibold uppercase tracking-wider ${
                      isUser ? 'text-white/80' : 'text-[var(--muted)]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {isUser ? <User size={11} aria-hidden="true" /> : <Bot size={11} aria-hidden="true" />}
                      {isUser ? 'You' : 'Automation Agent'}
                    </span>
                    <span className="font-mono font-normal">{fmtTime(m.createdAt)}</span>
                  </div>

                  <div>{renderFormatted(m.content, isUser)}</div>

                  {/* Mini visual step flow for dry runs */}
                  {drySteps.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5">
                      {drySteps.map((s, idx) => (
                        <span key={idx} className="inline-flex items-center gap-1.5">
                          <span
                            className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                              s.status === 'blocked' || s.status === 'failed'
                                ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                : s.status === 'skipped'
                                ? 'bg-[var(--card-elevated)] text-[var(--muted)]'
                                : 'bg-[var(--success-soft)] text-[var(--success)]'
                            }`}
                          >
                            {s.label}
                          </span>
                          {idx < drySteps.length - 1 && (
                            <ArrowRight size={10} className="text-[var(--muted)]" aria-hidden="true" />
                          )}
                        </span>
                      ))}
                    </div>
                  )}

                  {m.tools.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[var(--border)] pt-2">
                      {m.tools.map((t, idx) => (
                        <span
                          key={idx}
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            t.status === 'ok'
                              ? 'bg-[var(--success-soft)] text-[var(--success)]'
                              : t.status === 'blocked'
                              ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                              : 'bg-[var(--card)] text-[var(--muted)]'
                          }`}
                        >
                          <CheckCircle2 size={10} aria-hidden="true" />
                          <span className="font-mono">{t.tool}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  {builtWorkflow && (
                    <button
                      type="button"
                      onClick={onOpenBuilder}
                      className="mt-2.5 inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--brand)] bg-[var(--card)] px-3 text-xs font-semibold text-[var(--brand)] hover:bg-[var(--brand-soft)]"
                    >
                      <GitBranch size={12} aria-hidden="true" /> Open in Visual Builder
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}

        {busy && (
          <div className="flex justify-start" role="status" aria-live="polite">
            <div className="inline-flex items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--card-elevated)] px-4 py-2.5 text-xs text-[var(--muted)]">
              <Bot size={13} className="text-[var(--brand)]" aria-hidden="true" />
              Running client-scoped tools…
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Input composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="space-y-2 border-t border-[var(--border)] bg-[var(--surface)] p-4"
      >
        {error && (
          <p role="alert" className="text-xs font-medium text-[var(--danger)]">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <input
            aria-label="Message the Zapier and n8n automation agent"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="e.g. Build a quote workflow over £600 for Zapier, or run a dry-run test..."
            className="h-11 flex-1 rounded-xl border border-[var(--field-border)] bg-[var(--card)] px-3.5 text-sm"
          />
          <button
            type="submit"
            disabled={busy || !input.trim()}
            className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-[var(--brand)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-hover)] disabled:opacity-50"
          >
            <Send size={15} aria-hidden="true" />
            {busy ? 'Running…' : 'Send'}
          </button>
        </div>
        <p className="text-[10px] text-[var(--muted)]">
          Press <kbd className="rounded border border-[var(--border)] bg-[var(--card)] px-1 font-mono">Enter</kbd> to send · All emails require human approval and test mode blocks live sends.
        </p>
      </form>
    </section>
  );
}
