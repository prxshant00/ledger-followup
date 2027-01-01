import { useEffect, useState } from 'react';
import { CheckCircle2, Copy, Layers, Rocket, X } from 'lucide-react';
import type { Business } from '../../shared/types';
import { APP_CONTENT } from '../lib/content';

interface Blueprint {
  id: string;
  name: string;
  services: string;
  sendingHoursStart: string;
  sendingHoursEnd: string;
  dailyCap: number;
  followUpDays: number[];
  highValueThreshold: number;
}

interface ProvisionResult {
  businessId: number;
  name: string;
  sourceLabel: string;
  apiKey: string;
  workflowCount: number;
  live: boolean;
  sample?:boolean;
  endpoints: { leads: string; quotes: string };
}

export function ClientOnboardingModal({
  open,
  businesses,
  onClose,
  onCreated,
}: {
  open: boolean;
  businesses: Business[];
  onClose: () => void;
  onCreated: (businessId: number, openAutomations: boolean) => Promise<void>;
}) {
  const [mode, setMode] = useState<'blueprint' | 'clone'>('blueprint');
  const [blueprints, setBlueprints] = useState<Blueprint[]>([]);
  const [blueprintId, setBlueprintId] = useState('plumbing_heating');
  const [cloneFromId, setCloneFromId] = useState<string>('');
  const [name, setName] = useState('');
  const [services, setServices] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [timeZone, setTimeZone] = useState('Europe/London');
  const [threshold, setThreshold] = useState('500');
  const [includeSampleData, setIncludeSampleData] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ProvisionResult | null>(null);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setResult(null);
    setCopied('');
    setName('');
    setServices('');
    setOwnerEmail('');
    setIncludeSampleData(false);
    setCloneFromId(businesses[0] ? String(businesses[0].id) : '');
    fetch('/api/pilot/blueprints')
      .then((r) => r.json())
      .then((list: Blueprint[]) => {
        if (Array.isArray(list) && list.length) {
          setBlueprints(list);
          setBlueprintId(list[0].id);
          setThreshold(String(list[0].highValueThreshold));
        }
      })
      .catch(() => {});
  }, [open, businesses]);

  if (!open) return null;

  const selectedBp = blueprints.find((b) => b.id === blueprintId) ?? null;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(''), 2000);
    } catch {
      setError('Could not copy to clipboard.');
    }
  };

  const quickDemo=async()=>{
    if(busy)return;
    const existing=businesses.find(b=>b.isSample&&b.name==='Ledger Recovery Demo');
    if(existing){await onCreated(existing.id,false);return;}
    setBusy(true);setError('');
    try{
      const r=await fetch('/api/pilot/provision',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Ledger Recovery Demo',blueprintId:'plumbing_heating',timeZone:'Europe/London',includeSampleData:true})});
      const d=await r.json();if(!r.ok)throw Error(d.error||'Could not create demo.');
      setResult(d as ProvisionResult);
    }catch(e){setError(e instanceof Error?e.message:'Could not create demo.');}finally{setBusy(false);}
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const payload =
        mode === 'clone' && cloneFromId
          ? {
              name: name.trim(),
              services: services.trim(),
              ownerEmail: ownerEmail.trim(),
              timeZone,
              cloneFromId: Number(cloneFromId),
            }
          : {
              name: name.trim(),
              services: services.trim(),
              ownerEmail: ownerEmail.trim(),
              timeZone,
              blueprintId,
              highValueThreshold: Number(threshold) || undefined,
              includeSampleData,
            };

      const r = await fetch('/api/pilot/provision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Could not provision client.');
      setResult(data as ProvisionResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not provision client.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Provision new client"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]"
    >
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--card)] p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--brand)]">
              Repeatable Client Setup
            </p>
            <h2 className="mt-0.5 text-lg font-semibold">
              {result ? 'Client Launch Kit Ready' : 'Launch a New Client'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--muted)] hover:text-[var(--foreground)]"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {result ? (
          <div className="mt-5 space-y-4 text-sm">
            <div className="flex items-start gap-2.5 rounded-xl border border-[var(--success)]/30 bg-[var(--success-soft)] p-3.5 text-xs text-[var(--success)]">
              <CheckCircle2 size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              <div>
                <strong>{result.name}</strong> created in safe <strong>Test Mode</strong> ({result.sourceLabel}).{' '}
                {result.sample?' Isolated fictional demo — live delivery permanently disabled.':` ${result.workflowCount} visual workflow(s) and tailored follow-up templates are ready.`}
              </div>
            </div>

            {!result.sample&&<div className="space-y-1.5 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-3.5 text-xs">
              <p className="font-semibold">Copy this client API key now (shown once):</p>
              <div className="flex items-center justify-between gap-2">
                <code className="break-all font-mono text-[var(--foreground)]">{result.apiKey}</code>
                <button
                  type="button"
                  onClick={() => void copyText('API key', result.apiKey)}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-semibold"
                >
                  <Copy size={11} aria-hidden="true" /> {copied === 'API key' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>}

            {!result.sample&&<div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-3.5 text-xs">
              <p className="font-semibold text-[var(--foreground)]">Zapier / n8n Intake URLs</p>
              <div className="flex items-center justify-between gap-2">
                <code className="truncate font-mono">{origin}{result.endpoints.leads}</code>
                <button
                  type="button"
                  onClick={() => void copyText('Leads URL', origin + result.endpoints.leads)}
                  className="shrink-0 font-semibold text-[var(--brand)] hover:underline"
                >
                  {copied === 'Leads URL' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <code className="truncate font-mono">{origin}{result.endpoints.quotes}</code>
                <button
                  type="button"
                  onClick={() => void copyText('Quotes URL', origin + result.endpoints.quotes)}
                  className="shrink-0 font-semibold text-[var(--brand)] hover:underline"
                >
                  {copied === 'Quotes URL' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>}

            {result.sample?<section className="rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-3 text-xs grid gap-2"><strong>Demo walkthrough</strong><p>Open the dashboard, start a recovery pilot, review the fictional missed call and two quote cases, then mark a fictional quote won or lost. Export the final outcome report. Do not import real contacts into this workspace.</p></section>:<section aria-label="Managed service launch checklist" className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-3.5 text-xs">
              <p className="font-semibold text-[var(--foreground)]">Managed service launch checklist</p>
              <ol className="list-decimal space-y-1.5 pl-4 text-[var(--muted)]">
                <li>Agree which enquiry sources, callback times and follow-up permissions the client uses.</li>
                <li>Review the existing email connection and run a fictional enquiry through qualification and Approvals in Test Mode.</li>
                <li>Confirm a real, controlled delivery, reply and opt-out test before enabling customer messaging.</li>
                <li>Capture a 14-day recovery pilot from the Home Recovery Desk and use the aggregate outcome report to review progress.</li>
              </ol>
              <p className="text-[var(--muted)]">The basic qualification and reply drafts do not need an AI API. External phone, SMS and calendar providers are optional and may have separate costs.</p>
              <button type="button" onClick={() => void copyText('Launch checklist','Managed service launch checklist\n1. Agree enquiry sources, callback times and follow-up permissions.\n2. Run a fictional enquiry in Test Mode.\n3. Verify controlled delivery, replies and opt-outs before enabling customer messaging.\n4. Capture a 14-day recovery pilot and review the aggregate outcome report.')} className="inline-flex items-center gap-1 font-semibold text-[var(--brand)] hover:underline"><Copy size={12} aria-hidden="true"/>{copied==='Launch checklist'?'Copied':'Copy launch checklist'}</button>
            </section>}

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => void onCreated(result.businessId, false)}
                className="h-10 rounded-lg border border-[var(--border)] px-4 text-xs font-semibold hover:border-[var(--brand)]"
              >
                Open Recovery Desk
              </button>
              {!result.sample&&<button
                type="button"
                onClick={() => void onCreated(result.businessId, true)}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[var(--brand)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-hover)]"
              >
                <Rocket size={14} aria-hidden="true" /> Open Client Automations
              </button>}
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--brand-soft)] p-3 grid gap-2"><strong>See the product in action</strong><p className="text-xs text-[var(--muted)]">Open a separate fictional workspace with a missed call and two quote cases. Live delivery is permanently disabled.</p><button type="button" className="lead-secondary" disabled={busy} onClick={()=>void quickDemo()}>Open safe demo workspace</button></div>
            {/* Mode Switcher */}
            {businesses.length > 0 && (
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setMode('blueprint')}
                  className={`flex h-9 items-center justify-center gap-1.5 rounded-lg ${
                    mode === 'blueprint' ? 'bg-[var(--brand)] text-white' : 'text-[var(--muted)]'
                  }`}
                >
                  <Rocket size={13} aria-hidden="true" /> Industry Blueprint
                </button>
                <button
                  type="button"
                  onClick={() => setMode('clone')}
                  className={`flex h-9 items-center justify-center gap-1.5 rounded-lg ${
                    mode === 'clone' ? 'bg-[var(--brand)] text-white' : 'text-[var(--muted)]'
                  }`}
                >
                  <Layers size={13} aria-hidden="true" /> Clone Existing Client
                </button>
              </div>
            )}

            {mode === 'blueprint' ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {blueprints.map((bp) => (
                  <button
                    key={bp.id}
                    type="button"
                    onClick={() => {
                      setBlueprintId(bp.id);
                      setThreshold(String(bp.highValueThreshold));
                    }}
                    className={`rounded-xl border p-3 text-left text-xs ${
                      blueprintId === bp.id
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)]/50'
                        : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand)]'
                    }`}
                  >
                    <span className="block font-semibold">{bp.name}</span>
                    <span className="mt-0.5 block text-[11px] text-[var(--muted)]">
                      Days {bp.followUpDays.join(', ')} · ≥ £{bp.highValueThreshold}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <label className="block text-xs font-medium text-[var(--muted)]">
                Clone settings, templates &amp; workflows from
                <select
                  value={cloneFromId}
                  onChange={(e) => setCloneFromId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--field-border)] px-3 text-sm"
                >
                  {businesses.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
                <span className="mt-1 block text-[11px] text-[var(--muted)]">
                  Zero customer leads, quotes, replies, or API keys are copied.
                </span>
              </label>
            )}

            <div>
              <label htmlFor="onb-name" className="mb-1 block text-xs font-medium text-[var(--muted)]">
                Client Business Name *
              </label>
              <input
                id="onb-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Oakridge Heating Ltd"
                className="h-10 w-full rounded-lg border border-[var(--field-border)] px-3 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="onb-email" className="mb-1 block text-xs font-medium text-[var(--muted)]">
                  Owner Email
                </label>
                <input
                  id="onb-email"
                  type="email"
                  value={ownerEmail}
                  onChange={(e) => setOwnerEmail(e.target.value)}
                  placeholder="owner@client.co.uk"
                  className="h-10 w-full rounded-lg border border-[var(--field-border)] px-3 text-sm"
                />
              </div>
              <div>
                <label htmlFor="onb-tz" className="mb-1 block text-xs font-medium text-[var(--muted)]">
                  Time Zone
                </label>
                <select
                  id="onb-tz"
                  value={timeZone}
                  onChange={(e) => setTimeZone(e.target.value)}
                  className="w-full rounded-lg border border-[var(--field-border)] px-3 text-sm"
                >
                  {APP_CONTENT.timeZones.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="onb-services" className="mb-1 block text-xs font-medium text-[var(--muted)]">
                  Services (optional override)
                </label>
                <input
                  id="onb-services"
                  value={services}
                  onChange={(e) => setServices(e.target.value)}
                  placeholder={selectedBp?.services || 'Custom services'}
                  className="h-10 w-full rounded-lg border border-[var(--field-border)] px-3 text-sm"
                />
              </div>
              {mode === 'blueprint' && (
                <div>
                  <label htmlFor="onb-threshold" className="mb-1 block text-xs font-medium text-[var(--muted)]">
                    High-Value Quote (£)
                  </label>
                  <input
                    id="onb-threshold"
                    type="number"
                    min="0"
                    value={threshold}
                    onChange={(e) => setThreshold(e.target.value)}
                    className="h-10 w-full rounded-lg border border-[var(--field-border)] px-3 text-sm"
                  />
                </div>
              )}
            </div>

            {mode === 'blueprint' && (
              <label className="flex items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={includeSampleData}
                  onChange={(e) => setIncludeSampleData(e.target.checked)}
                  className="h-4 w-4 accent-[var(--brand)]"
                />
                Create an isolated demo workspace with fictional enquiries and quotes (never live)
              </label>
            )}

            {error && (
              <p role="alert" className="rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
                {error}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="h-10 rounded-lg border border-[var(--border)] px-4 text-sm text-[var(--muted)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[var(--brand)] px-5 text-sm font-medium text-white shadow-sm hover:bg-[var(--brand-hover)] disabled:opacity-50"
              >
                <Rocket size={14} aria-hidden="true" />
                {busy ? 'Creating…' : 'Create Client & Launch Kit'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
