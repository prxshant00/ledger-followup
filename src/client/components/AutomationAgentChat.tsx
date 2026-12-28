import { useEffect, useRef, useState } from 'react';
import { Bot, CheckCircle2, GitBranch, Send, Sparkles, Trash2, User, Zap } from 'lucide-react';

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

const QUICK_PROMPTS = [
  'Check my Zapier and n8n status',
  'Build a missed call Zapier workflow',
  'Create a quote workflow over £750 for Zapier',
  'Run a dry-run test on my workflow',
  'Send a test hot_lead event to Zapier',
  'Show client summary',
];

function renderLines(text: string) {
  return text.split('\n').map((line, i) => {
    const clean = line.replaceAll('**', '').replaceAll('`', '');
    if (clean.startsWith('- ')) {
      return (
        <li key={i} className="ml-4 list-disc">
          {clean.slice(2)}
        </li>
      );
    }
    return clean ? (
      <p key={i} className={i > 0 ? 'mt-1.5' : ''}>
        {clean}
      </p>
    ) : null;
  });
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
  }, [messages.length]);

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

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm overflow-hidden" aria-label="Automation agent chat">
      {/* Header with exact client context */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-5 py-4">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]">
            <Bot size={20} aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-lg font-semibold leading-tight">
              Zapier &amp; n8n Automation Agent
            </h1>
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
            <GitBranch size={13} aria-hidden="true" /> Visual Builder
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

      {/* Connector status strip */}
      {context && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--card-elevated)] px-5 py-2.5 text-[11px] font-medium">
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--card)] px-2.5 py-0.5">
            <Zap size={11} className="text-[var(--brand)]" aria-hidden="true" />
            Zapier: {context.connectors.zapierAllowlisted ? 'Allowlisted' : 'Not set'}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--card)] px-2.5 py-0.5">
            Key: {context.connectors.hasApiKey ? 'Active' : 'Missing'}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--card)] px-2.5 py-0.5">
            Webhook: {context.connectors.webhookUrl ? 'Connected' : 'Unset'}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--card)] px-2.5 py-0.5">
            AI: {context.connectors.aiConfigured ? context.connectors.aiModel : 'Local Agent ($0)'}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--card)] px-2.5 py-0.5">
            Mode: {context.connectors.liveMode ? 'Live' : 'Test / Safe'}
          </span>
        </div>
      )}

      {/* Conversation area */}
      <div className="max-h-[440px] min-h-[300px] overflow-y-auto p-5 space-y-4">
        {messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <Sparkles size={28} className="text-[var(--brand)]" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold">Build &amp; run automations by chatting</h2>
            <p className="mt-1 max-w-md text-xs text-[var(--muted)]">
              Create Zapier/n8n workflows tied directly to <strong>{context?.business.name ?? 'this client'}</strong>, dry-run them safely, check connector readiness, or emit test events — all without leaving Ledger.
            </p>
            <div className="mt-5 flex max-w-2xl flex-wrap justify-center gap-2">
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={busy}
                  onClick={() => void send(prompt)}
                  className="rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium hover:border-[var(--brand)] hover:text-[var(--brand)]"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) => {
            const isUser = m.role === 'user';
            const builtWorkflow = m.tools.some((t) => t.tool === 'create_workflow' && t.status === 'ok');
            return (
              <div key={m.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[85%] rounded-2xl border px-4 py-3 text-sm ${
                    isUser
                      ? 'border-[var(--brand)] bg-[var(--brand)] text-white'
                      : 'border-[var(--border)] bg-[var(--card-elevated)] text-[var(--foreground)]'
                  }`}
                >
                  <div className={`mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider ${isUser ? 'text-white/80' : 'text-[var(--muted)]'}`}>
                    {isUser ? <User size={11} aria-hidden="true" /> : <Bot size={11} aria-hidden="true" />}
                    {isUser ? 'You' : 'Automation Agent'}
                  </div>
                  <div className="text-xs leading-relaxed">{renderLines(m.content)}</div>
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
                          <CheckCircle2 size={10} aria-hidden="true" /> {t.tool}: {t.summary}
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
        <div ref={endRef} />
      </div>

      {/* Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="border-t border-[var(--border)] bg-[var(--surface)] p-4 space-y-2"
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
            placeholder="Ask the agent to build a workflow, run a dry-run, check Zapier/n8n, or emit a test event..."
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
      </form>
    </section>
  );
}
