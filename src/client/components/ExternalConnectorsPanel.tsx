import { useEffect, useState } from 'react';
import { Bot, CheckCircle2, Copy, Download, ExternalLink, KeyRound, Webhook, Workflow, Zap } from 'lucide-react';

interface PilotStatus {
  aiConfigured?: boolean;
  aiModel?: string;
  webhookHosts?: string[];
  live: boolean;
  ready: boolean;
  webhookUrl: string;
  keys: Array<{ id: number; revoked: number }>;
  events: Array<{ id: string; type: string; state: string }>;
}

export function ExternalConnectorsPanel({ businessId }: { businessId: number }) {
  const [status, setStatus] = useState<PilotStatus | null>(null);
  const [open, setOpen] = useState<'zapier' | 'n8n' | null>(null);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const base = `/api/pilot/businesses/${businessId}`;
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://YOUR-LEDGER-DOMAIN';

  const load = async () => {
    const r = await fetch(base);
    if (!r.ok) throw new Error('Unable to load connector status.');
    const data = (await r.json()) as PilotStatus;
    setStatus(data);
    setWebhookUrl(data.webhookUrl || '');
  };

  useEffect(() => {
    setSecret('');
    setNotice('');
    setError('');
    void load().catch((e) => setError(e instanceof Error ? e.message : 'Unable to load.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId]);

  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(`Copied ${label}.`);
      setError('');
    } catch {
      setError('Could not copy to clipboard.');
    }
  };

  const generateKey = async () => {
    if (!window.confirm('Generate a new API key for this client? Previous keys will stop working immediately.')) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await fetch(`${base}/key`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Could not generate key.');
      setSecret(data.key);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not generate key.');
    } finally {
      setBusy(false);
    }
  };

  const saveWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await fetch(`${base}/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: webhookUrl }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Could not save webhook.');
      setSecret(data.secret || '');
      setNotice('Outgoing webhook saved for this client.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save webhook.');
    } finally {
      setBusy(false);
    }
  };

  const hasKey = Boolean(status?.keys.some((k) => !k.revoked));
  const zapierAllowed = Boolean(status?.webhookHosts?.includes('hooks.zapier.com'));
  const zapierConnected = Boolean(status?.webhookUrl && status.webhookUrl.includes('zapier.com'));
  const n8nConnected = Boolean(status?.webhookUrl && !status.webhookUrl.includes('zapier.com'));

  const leadPayloadSample = JSON.stringify(
    {
      name: 'Pilot Test',
      phone: '07700900123',
      service: 'Boiler repair',
      source: 'Missed call',
      details: 'Callback requested',
      externalId: '{{source_record_id}}',
      consent: false,
    },
    null,
    2
  );

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 shadow-sm space-y-3" aria-label="External automation connectors">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--brand)]">
            Client Connectors
          </p>
          <p className="text-xs text-[var(--muted)]">
            Each client business keeps its own API key, outgoing webhook, and workflow graphs.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={`${base}/onboarding-pack?download=1`}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-semibold hover:border-[var(--brand)] hover:text-[var(--brand)]"
          >
            <Download size={13} aria-hidden="true" /> Export Client Pack
          </a>
          <button
            type="button"
            disabled={busy}
            onClick={() => void generateKey()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-semibold hover:border-[var(--brand)] hover:text-[var(--brand)]"
          >
            <KeyRound size={13} aria-hidden="true" />
            {hasKey ? 'Rotate client API key' : 'Generate client API key'}
          </button>
        </div>
      </div>

      {/* Visual Connector Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => setOpen((v) => (v === 'zapier' ? null : 'zapier'))}
          className={`flex flex-col rounded-xl border p-3.5 text-left transition ${
            open === 'zapier'
              ? 'border-[var(--brand)] bg-[var(--brand-soft)]/50'
              : 'border-[var(--border)] bg-[var(--card-elevated)] hover:border-[var(--brand)]'
          }`}
        >
          <span className="flex w-full items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
              <Zap size={15} className="text-[var(--brand)]" aria-hidden="true" /> Zapier
            </span>
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${zapierConnected ? 'bg-[var(--success-soft)] text-[var(--success)]' : zapierAllowed ? 'bg-[var(--brand-soft)] text-[var(--brand)]' : 'bg-[var(--warning-soft)] text-[var(--warning)]'}`}>
              {zapierConnected ? 'Connected' : zapierAllowed ? 'Ready' : 'Host missing'}
            </span>
          </span>
          <span className="mt-1 text-[11px] text-[var(--muted)]">
            {open === 'zapier' ? 'Hide visual setup' : 'Open intake & webhook setup'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setOpen((v) => (v === 'n8n' ? null : 'n8n'))}
          className={`flex flex-col rounded-xl border p-3.5 text-left transition ${
            open === 'n8n'
              ? 'border-[var(--brand)] bg-[var(--brand-soft)]/50'
              : 'border-[var(--border)] bg-[var(--card-elevated)] hover:border-[var(--brand)]'
          }`}
        >
          <span className="flex w-full items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
              <Workflow size={15} className="text-[var(--brand)]" aria-hidden="true" /> n8n
            </span>
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${n8nConnected ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--brand-soft)] text-[var(--brand)]'}`}>
              {n8nConnected ? 'Connected' : 'Blueprints'}
            </span>
          </span>
          <span className="mt-1 text-[11px] text-[var(--muted)]">
            {open === 'n8n' ? 'Hide blueprints' : 'Download workflows & connect'}
          </span>
        </button>

        <div className="flex flex-col rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-3.5">
          <span className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
              <KeyRound size={15} className="text-[var(--brand)]" aria-hidden="true" /> Client Key
            </span>
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${hasKey ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--warning-soft)] text-[var(--warning)]'}`}>
              {hasKey ? 'Active' : 'Missing'}
            </span>
          </span>
          <span className="mt-1 text-[11px] text-[var(--muted)]">Scoped strictly to this business</span>
        </div>

        <div className="flex flex-col rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-3.5">
          <span className="flex items-center justify-between gap-2">
            <span className="inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold">
              <Bot size={15} className="text-[var(--brand)]" aria-hidden="true" /> AI Drafts
            </span>
            <span
              title={status?.aiConfigured ? status.aiModel || 'On' : 'Off'}
              className={`max-w-[140px] truncate rounded-full px-2 py-0.5 text-[10px] font-semibold ${status?.aiConfigured ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--card)] text-[var(--muted)]'}`}
            >
              {status?.aiConfigured ? status.aiModel || 'On' : 'Off'}
            </span>
          </span>
          <span className="mt-1 text-[11px] text-[var(--muted)]">
            {status?.aiConfigured ? 'PII-redacted, review-only' : 'Add OPENAI_API_KEY to enable'}
          </span>
        </div>
      </div>

      {notice && (
        <p role="status" className="flex items-center gap-1.5 rounded-lg bg-[var(--brand-soft)] px-3 py-2 text-xs font-medium text-[var(--foreground)]">
          <CheckCircle2 size={13} className="text-[var(--success)]" aria-hidden="true" /> {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-xs font-medium text-[var(--danger)]">
          {error}
        </p>
      )}
      {secret && (
        <div className="break-all rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-3 text-xs">
          <strong>Copy this secret now — it will not be shown again:</strong>
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <code className="font-mono text-[var(--foreground)]">{secret}</code>
            <button
              type="button"
              onClick={() => void copy('secret', secret)}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--card)] px-2 py-1 text-[11px] font-semibold"
            >
              <Copy size={11} aria-hidden="true" /> Copy
            </button>
          </div>
        </div>
      )}

      {/* Expandable Zapier Panel */}
      {open === 'zapier' && (
        <div className="grid grid-cols-1 gap-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:grid-cols-2">
          <div className="space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">1. Send Leads / Quotes into Ledger</h3>
              <a
                href="https://zapier.com/app/zaps"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--brand)] hover:underline"
              >
                Open Zapier <ExternalLink size={11} aria-hidden="true" />
              </a>
            </div>
            <p className="text-[var(--muted)]">
              Use <strong>Webhooks by Zapier → Custom Request</strong> (method <code>POST</code>) with <code>Authorization: Bearer ldg_YOUR_KEY</code> and <code>Idempotency-Key: zap:{'{{id}}'}</code>.
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void copy('Leads URL', `${origin}/api/v1/leads`)} className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 font-semibold hover:border-[var(--brand)]">
                <Copy size={11} aria-hidden="true" /> Copy Leads URL
              </button>
              <button type="button" onClick={() => void copy('Quotes URL', `${origin}/api/v1/quotes`)} className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 font-semibold hover:border-[var(--brand)]">
                <Copy size={11} aria-hidden="true" /> Copy Quotes URL
              </button>
              <button type="button" onClick={() => void copy('sample JSON', leadPayloadSample)} className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 font-semibold hover:border-[var(--brand)]">
                <Copy size={11} aria-hidden="true" /> Copy Sample JSON
              </button>
            </div>
            <pre className="overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--card)] p-2.5 font-mono text-[11px] leading-relaxed">
              {leadPayloadSample}
            </pre>
          </div>

          <form onSubmit={saveWebhook} className="space-y-2.5 text-xs">
            <h3 className="text-sm font-semibold">2. Receive Signed Events in Zapier</h3>
            <p className="text-[var(--muted)]">
              Paste this client&apos;s <strong>Catch Raw Hook</strong> URL (<code>https://hooks.zapier.com/...</code>). Ledger signs every outgoing event with HMAC-SHA256.
            </p>
            <label className="block font-medium">
              Outgoing webhook URL for this client
              <input
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://hooks.zapier.com/hooks/catch/..."
                className="mt-1 h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--card)] px-3 text-xs"
              />
            </label>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--brand)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--brand-hover)]"
            >
              <Webhook size={13} aria-hidden="true" /> Save Zapier Webhook
            </button>
          </form>
        </div>
      )}

      {/* Expandable n8n Panel */}
      {open === 'n8n' && (
        <div className="grid grid-cols-1 gap-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:grid-cols-2">
          <div className="space-y-2.5 text-xs">
            <h3 className="text-sm font-semibold">1. Download Ready-to-Import n8n Workflows</h3>
            <p className="text-[var(--muted)]">
              Pre-configured for this instance&apos;s URL and inactive by default. Import into n8n and attach a Header Auth credential with <code>Authorization: Bearer ldg_YOUR_KEY</code>.
            </p>
            <div className="flex flex-wrap gap-2">
              <a
                href={`${base}/blueprints/n8n-missed-call`}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--card)] px-3 font-semibold hover:border-[var(--brand)] hover:text-[var(--brand)]"
              >
                <Download size={13} aria-hidden="true" /> Missed Call Intake (.json)
              </a>
              <a
                href={`${base}/blueprints/n8n-quote`}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--card)] px-3 font-semibold hover:border-[var(--brand)] hover:text-[var(--brand)]"
              >
                <Download size={13} aria-hidden="true" /> Quote Intake (.json)
              </a>
            </div>
          </div>

          <form onSubmit={saveWebhook} className="space-y-2.5 text-xs">
            <h3 className="text-sm font-semibold">2. Receive Signed Events in n8n</h3>
            <p className="text-[var(--muted)]">
              Add your n8n Webhook node hostname to <code>LEDGER_WEBHOOK_HOSTS</code> in <code>.env.pilot.local</code>, then save its HTTPS production URL here for this client.
            </p>
            <label className="block font-medium">
              Outgoing n8n webhook URL
              <input
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://n8n.yourdomain.com/webhook/ledger-events"
                className="mt-1 h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--card)] px-3 text-xs"
              />
            </label>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--brand)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--brand-hover)]"
            >
              <Webhook size={13} aria-hidden="true" /> Save n8n Webhook
            </button>
          </form>
        </div>
      )}
    </section>
  );
}
