import { useEffect, useState } from 'react';
import { Bot, CheckCircle2, ExternalLink, Play, RefreshCw, Save, Trash2, Zap } from 'lucide-react';

interface ZapierConfig {
  mcpConfigured: boolean;
  mcpEnabled: boolean;
  chatbotUrl: string;
  updatedAt: string | null;
}

interface McpTool {
  name: string;
  description: string;
}

export function ZapierStudioPanel({ businessId }: { businessId: number }) {
  const [config, setConfig] = useState<ZapierConfig | null>(null);
  const [mcpUrlInput, setMcpUrlInput] = useState('');
  const [chatbotUrlInput, setChatbotUrlInput] = useState('');
  const [tools, setTools] = useState<McpTool[]>([]);
  const [toolArgs, setToolArgs] = useState<Record<string, string>>({});
  const [toolResult, setToolResult] = useState<{ name: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const base = `/api/pilot/businesses/${businessId}/zapier`;

  const load = async () => {
    const r = await fetch(base);
    if (!r.ok) throw new Error('Unable to load Zapier integration.');
    const data = (await r.json()) as ZapierConfig;
    setConfig(data);
    setChatbotUrlInput(data.chatbotUrl || '');
  };

  useEffect(() => {
    setError('');
    setNotice('');
    setMcpUrlInput('');
    setTools([]);
    setToolResult(null);
    void load().catch((e) => setError(e instanceof Error ? e.message : 'Unable to load.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId]);

  const saveConfig = async (payload: { mcpUrl?: string; mcpEnabled?: boolean; chatbotUrl?: string }, msg: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await fetch(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Could not save Zapier config.');
      setConfig(data as ZapierConfig);
      setChatbotUrlInput(data.chatbotUrl || '');
      if (payload.mcpUrl !== undefined) setMcpUrlInput('');
      setNotice(msg);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save Zapier config.');
    } finally {
      setBusy(false);
    }
  };

  const fetchTools = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await fetch(`${base}/tools`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Could not load Zapier MCP tools.');
      setTools(Array.isArray(data.tools) ? data.tools : []);
      setNotice(`Loaded ${Array.isArray(data.tools) ? data.tools.length : 0} live Zapier MCP tool(s).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reach Zapier MCP.');
    } finally {
      setBusy(false);
    }
  };

  const runTool = async (name: string) => {
    if (!window.confirm('This action may change data in an external service. Confirm it is authorised and will not send customer follow-ups or share unapproved information.')) return;
    setBusy(true);
    setError('');
    setToolResult(null);
    try {
      const rawArgs = (toolArgs[name] || '{}').trim();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawArgs || '{}');
      } catch {
        throw new Error(`Invalid JSON arguments for ${name}.`);
      }
      const r = await fetch(`${base}/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, arguments: parsed, confirmExternalAction: true }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Tool execution failed.');
      setToolResult({ name, body: JSON.stringify(data.result, null, 2) });
      setNotice(`Executed Zapier tool "${name}".`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Tool execution failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-5" aria-label="Direct Zapier integration">
      {notice && (
        <p role="status" className="flex items-center gap-2 rounded-xl border border-[var(--brand)]/30 bg-[var(--brand-soft)] px-4 py-2.5 text-xs font-medium text-[var(--foreground)]">
          <CheckCircle2 size={14} className="text-[var(--success)]" aria-hidden="true" /> {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-4 py-2.5 text-xs font-medium text-[var(--danger)]">
          {error}
        </p>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* 1. Zapier MCP Server (Direct tool access to 10,000+ apps) */}
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand)]">
                  <Zap size={16} aria-hidden="true" />
                </span>
                <h2 className="text-base font-semibold">Zapier MCP Connection</h2>
              </div>
              <p className="mt-1 text-xs text-[var(--muted)]">
                Connect this client&apos;s Zapier MCP server URL (encrypted at rest) to discover tools. Execution requires an allowlisted non-customer-messaging action, live mode and explicit confirmation.
              </p>
            </div>
            <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${config?.mcpEnabled ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--card-elevated)] text-[var(--muted)]'}`}>
              {config?.mcpEnabled ? 'Connected' : 'Not connected'}
            </span>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveConfig({ mcpUrl: mcpUrlInput, mcpEnabled: true }, 'Zapier MCP Server URL saved (encrypted).');
            }}
            className="space-y-2.5 text-xs"
          >
            <label className="block font-medium">
              Zapier MCP Server URL
              <input
                type="password"
                autoComplete="off"
                value={mcpUrlInput}
                onChange={(e) => setMcpUrlInput(e.target.value)}
                placeholder={config?.mcpConfigured ? 'Saved (paste new URL to replace)' : 'https://mcp.zapier.com/api/mcp/s/...'}
                className="mt-1 h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--surface)] px-3 text-xs"
              />
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={busy || !mcpUrlInput.trim()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--brand)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--brand-hover)] disabled:opacity-50"
              >
                <Save size={13} aria-hidden="true" /> Save MCP URL
              </button>
              <button
                type="button"
                disabled={busy || !config?.mcpEnabled}
                onClick={() => void fetchTools()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-semibold hover:border-[var(--brand)] disabled:opacity-50"
              >
                <RefreshCw size={13} aria-hidden="true" /> Load Live Tools
              </button>
              {config?.mcpConfigured && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm('Disconnect Zapier MCP for this client?')) {
                      setTools([]);
                      void saveConfig({ mcpUrl: '', mcpEnabled: false }, 'Zapier MCP disconnected.');
                    }
                  }}
                  aria-label="Remove Zapier MCP URL"
                  className="inline-flex h-9 items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 text-xs text-[var(--danger)] hover:border-[var(--danger)]"
                >
                  <Trash2 size={13} aria-hidden="true" /> Disconnect
                </button>
              )}
              <a
                href="https://mcp.zapier.com"
                target="_blank"
                rel="noreferrer"
                className="ml-auto inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--brand)] hover:underline"
              >
                Get MCP URL <ExternalLink size={11} aria-hidden="true" />
              </a>
            </div>
          </form>

          {tools.length > 0 && (
            <div className="space-y-2 border-t border-[var(--border)] pt-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                Live Zapier Actions ({tools.length})
              </p>
              <div className="max-h-[260px] space-y-2 overflow-y-auto">
                {tools.map((tool) => (
                  <div key={tool.name} className="rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-3 text-xs space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono font-semibold">{tool.name}</p>
                        {tool.description && <p className="mt-0.5 text-[11px] text-[var(--muted)]">{tool.description}</p>}
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void runTool(tool.name)}
                        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-[var(--brand)] px-2.5 text-[11px] font-semibold text-white hover:bg-[var(--brand-hover)] disabled:opacity-50"
                      >
                        <Play size={11} aria-hidden="true" /> Run
                      </button>
                    </div>
                    <input
                      aria-label={`JSON arguments for ${tool.name}`}
                      value={toolArgs[tool.name] ?? '{}'}
                      onChange={(e) => setToolArgs((prev) => ({ ...prev, [tool.name]: e.target.value }))}
                      placeholder='{"key": "value"}'
                      className="h-8 w-full rounded-lg border border-[var(--field-border)] bg-[var(--card)] px-2.5 font-mono text-[11px]"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {toolResult && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-3 text-xs">
              <p className="font-semibold">Result from <code>{toolResult.name}</code></p>
              <pre className="mt-1.5 max-h-48 overflow-auto font-mono text-[11px]">{toolResult.body}</pre>
            </div>
          )}
        </div>

        {/* 2. Embedded Zapier Chatbot (Real Zapier Chat UI inside Ledger) */}
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand)]">
                  <Bot size={16} aria-hidden="true" />
                </span>
                <h2 className="text-base font-semibold">Embedded Zapier Chatbot</h2>
              </div>
              <p className="mt-1 text-xs text-[var(--muted)]">
                Paste your Zapier Chatbot URL (<code>https://your-bot.zapier.app</code>) to chat directly inside Ledger.
              </p>
            </div>
            <a
              href="https://zapier.com/app/chatbots"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--brand)] hover:underline"
            >
              Open Zapier Chatbots <ExternalLink size={11} aria-hidden="true" />
            </a>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveConfig({ chatbotUrl: chatbotUrlInput }, 'Zapier Chatbot embed URL saved.');
            }}
            className="flex flex-wrap gap-2"
          >
            <input
              type="url"
              value={chatbotUrlInput}
              onChange={(e) => setChatbotUrlInput(e.target.value)}
              placeholder="https://my-ledger-bot.zapier.app"
              className="h-10 min-w-[180px] flex-1 rounded-lg border border-[var(--field-border)] bg-[var(--surface)] px-3 text-xs"
            />
            <button
              type="submit"
              disabled={busy}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--brand)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--brand-hover)] disabled:opacity-50"
            >
              <Save size={13} aria-hidden="true" /> Save
            </button>
          </form>

          {config?.chatbotUrl ? (
            <iframe
              title="Embedded Zapier Chatbot"
              src={config.chatbotUrl}
              className="h-[460px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface)]"
              allow="clipboard-write"
            />
          ) : (
            <div className="flex h-[240px] flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--card-elevated)] p-6 text-center text-xs text-[var(--muted)]">
              <Bot size={26} className="text-[var(--brand)]" aria-hidden="true" />
              <p className="mt-2 font-semibold text-[var(--foreground)]">No Zapier Chatbot embedded yet</p>
              <p className="mt-1 max-w-xs">
                Create a free chatbot in Zapier, allow your Ledger domain under Share &amp; Embed, and paste its <code>*.zapier.app</code> URL above.
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
