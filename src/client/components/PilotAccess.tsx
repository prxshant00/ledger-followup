import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Copy, Eye, EyeOff, LogOut } from 'lucide-react';

async function call<T>(url:string,body?:unknown):Promise<T> {
  const r=await fetch(url,body===undefined ? undefined : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await r.json().catch(()=>({}));
  if (!r.ok) throw new Error(data.error || 'Request failed.');
  return data as T;
}
export function PilotAccess({children}:{children:ReactNode}) {
  const [state,setState]=useState<'loading'|'login'|'ready'|'setup'|'error'>('loading');
  const [password,setPassword]=useState('');
  const [showPw,setShowPw]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    call<{authenticated:boolean;configured:boolean}>('/api/pilot/session')
      .then(s=>setState(s.authenticated?'ready':s.configured?'login':'setup'))
      .catch(()=>setState('error'));
  },[]);
  if (state==='ready') return <>{children}</>;
  return <main className="flex min-h-screen items-center justify-center bg-[var(--background)] p-5">
    <section className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--card)] p-7 shadow-lg">
      <div className="mb-5 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--brand)] font-display text-lg font-bold text-white shadow-sm">L</div>
      <p className="font-mono text-[11px] font-semibold uppercase tracking-widest text-[var(--brand)]">Ledger workspace</p>
      <h1 className="mt-1.5 text-2xl font-semibold tracking-tight">Administrator sign in</h1>
      {state==='loading' && <p className="mt-4 text-sm text-[var(--muted)]">Checking your session…</p>}
      {state==='setup' && <p className="mt-4 rounded-lg bg-[var(--warning-soft)] p-3 text-sm text-[var(--warning)]">Administrator access is not configured. Run the pilot setup command and restart the server.</p>}
      {state==='error' && <p role="alert" className="mt-4 rounded-lg bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">The server could not be reached. Refresh to try again.</p>}
      {state==='login' && <form className="mt-5 space-y-4" onSubmit={async e=>{
        e.preventDefault(); setError(''); setBusy(true);
        try { await call('/api/pilot/login',{password}); setPassword(''); setState('ready'); }
        catch (err) { setError(err instanceof Error?err.message:'Sign in failed.'); }
        finally { setBusy(false); }
      }}>
        <label className="block text-sm font-medium">Password
          <div className="relative mt-1.5">
            <input
              type={showPw?'text':'password'}
              autoComplete="current-password"
              required
              value={password}
              onChange={e=>setPassword(e.target.value)}
              className="h-11 w-full rounded-lg border border-[var(--field-border)] bg-[var(--surface)] px-3 pr-11 text-sm focus:border-[var(--brand)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]/20"
            />
            <button
              type="button"
              onClick={()=>setShowPw(v=>!v)}
              aria-label={showPw?'Hide password':'Show password'}
              className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-[var(--muted)] hover:text-[var(--foreground)]"
            >
              {showPw?<EyeOff size={16} aria-hidden="true"/>:<Eye size={16} aria-hidden="true"/>}
            </button>
          </div>
        </label>
        {error && <p role="alert" className="rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-sm text-[var(--danger)]">{error}</p>}
        <button disabled={busy} className="min-h-[44px] w-full rounded-lg bg-[var(--brand)] font-semibold text-white transition hover:bg-[var(--brand-hover)] disabled:opacity-60">
          {busy?'Signing in…':'Sign in'}
        </button>
      </form>}
    </section>
  </main>;
}
export function PilotLogout({compact=false}:{compact?:boolean}) {
  const onOut = async()=>{ await call('/api/pilot/logout',{}); window.location.reload(); };
  if (compact) return <button type="button" onClick={onOut} aria-label="Sign out" className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--muted)] hover:border-[var(--brand)] hover:text-[var(--brand)]"><LogOut className="h-4 w-4" aria-hidden="true"/></button>;
  return <button type="button" className="text-sm font-medium text-[var(--muted)] hover:text-[var(--brand)]" onClick={onOut}>Sign out</button>;
}
type Approval={id:number;quoteId:number;state:string;payload:{to:string;subject:string;body:string}};
type Status={aiConfigured?:boolean;aiModel?:string;webhookHosts?:string[];live:boolean;notifyNew:boolean;notifyDue:boolean;ready:boolean;webhookUrl:string;audienceId:string;keys:Array<{id:number;revoked:number}>;events:Array<{id:string;type:string;state:string}>};
export function PilotPanel({businessId,section}:{businessId:number;section:'approvals'|'integrations'|'settings'}) {
  const [status,setStatus]=useState<Status|null>(null);
  const [approvals,setApprovals]=useState<Approval[]>([]);
  const [url,setUrl]=useState('');
  const [audience,setAudience]=useState('');
  const [notifyNew,setNotifyNew]=useState(true);
  const [notifyDue,setNotifyDue]=useState(true);
  const [notice,setNotice]=useState('');
  const [secret,setSecret]=useState('');
  const [copiedSecret,setCopiedSecret]=useState(false);
  const base='/api/pilot/businesses/'+businessId;
  async function refresh() {
    const [s,a]=await Promise.all([call<Status>(base),call<Approval[]>(base+'/approvals')]);
    setStatus(s); setNotifyNew(s.notifyNew); setNotifyDue(s.notifyDue); setUrl(s.webhookUrl); setAudience(s.audienceId); setApprovals(a);
  }
  useEffect(()=>{setSecret('');setNotice('');void refresh().catch(e=>setNotice(String(e)));},[businessId]);
  async function action(fn:()=>Promise<void>) {
    setNotice(''); setSecret('');
    try { await fn(); await refresh(); } catch(e) { setNotice(e instanceof Error?e.message:'Action failed.'); }
  }
  const button='rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm font-medium hover:bg-[var(--brand-soft)]';
  return <section className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-xs font-semibold uppercase tracking-widest text-[var(--brand)]">Pilot controls</p>
        <h2 className="mt-1 text-xl font-semibold">{section==='approvals'?'Follow-up approvals':section==='integrations'?'API and webhooks':'Delivery mode'}</h2></div>
      <span className="rounded-full bg-[var(--brand-soft)] px-3 py-1 text-xs font-semibold text-[var(--brand)]">{status?.live?'Live':'Test mode'}</span>
    </div>
    {notice && <p role="status" className="rounded-lg bg-[var(--brand-soft)] px-3 py-2 text-sm text-[var(--foreground)]">{notice}</p>}
    {secret && <div className="break-all rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-3.5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>Copy this secret now — it will not be shown again.</strong>
        <button
          type="button"
          onClick={()=>{void navigator.clipboard.writeText(secret).then(()=>{setCopiedSecret(true);setTimeout(()=>setCopiedSecret(false),1800);}).catch(()=>{});}}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--card)] px-2.5 text-xs font-semibold hover:border-[var(--brand)]"
        >
          {copiedSecret?<Check size={12} className="text-[var(--success)]" aria-hidden="true"/>:<Copy size={12} aria-hidden="true"/>}
          {copiedSecret?'Copied':'Copy'}
        </button>
      </div>
      <p className="mt-2 select-all rounded-lg bg-[var(--card)] px-2.5 py-2 font-mono text-xs">{secret}</p>
    </div>}
    {section==='settings' && <>
      <p className="text-sm text-[var(--muted)]">The app schedules email. Every customer message requires approval. Live mode also requires the server configuration.</p>
      <p className="text-sm">{status?.ready?'Live configuration is available.':'Live configuration is incomplete.'}</p>
      <form className="space-y-2" onSubmit={e=>{e.preventDefault();void action(async()=>{await call(base+'/notifications',{newEnquiry:notifyNew,followUpDue:notifyDue});setNotice('Notification preferences saved.');});}}>
        <h3 className="font-semibold">Business notifications</h3>
        <p className="text-sm text-[var(--muted)]">Alerts appear in the workspace. Live email alerts go to the business owner email.</p>
        <label className="flex items-center gap-2"><input type="checkbox" checked={notifyNew} onChange={e=>setNotifyNew(e.target.checked)}/> New enquiries</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={notifyDue} onChange={e=>setNotifyDue(e.target.checked)}/> Follow-ups due</label>
        <button className={button}>Save notification preferences</button>
      </form>
      <form className="space-y-2" onSubmit={e=>{e.preventDefault();void action(async()=>{await call(base+'/audience',{audienceId:audience});setNotice('Resend audience saved.');});}}>
        <label className="block text-sm font-medium">Resend audience ID for unsubscribe events<input value={audience} onChange={e=>setAudience(e.target.value)} className="mt-1 w-full rounded-lg border border-[var(--border-strong)] p-2.5" /></label>
        <button className={button}>Save audience</button>
      </form>
      <button className={button} disabled={!status || (!status.live && !status.ready)} onClick={()=>{
        if (status && window.confirm(status.live?'Return this business to test mode?':'Enable live email for this business? Approved follow-ups can then be sent.'))
          void action(async()=>{await call(base+'/live',{live:!status.live});setNotice('Delivery mode updated.');});
      }}>{status?.live?'Switch to test mode':'Enable live mode'}</button>
    </>}
    {section==='approvals' && <>
      <p className="text-sm text-[var(--muted)]">Review each message before it can be sent. The scheduler checks due messages automatically.</p>
      {!approvals.length && <p className="rounded-lg bg-[var(--card-elevated)] p-4 text-sm">No messages awaiting approval.</p>}
      {approvals.map(a=><article key={a.id} className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-medium text-[var(--muted)]">Enquiry #{a.quoteId} · <span className="text-[var(--foreground)]">{a.payload.to}</span></p>
          <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${a.state==='simulated'?'bg-[var(--warning-soft)] text-[var(--warning)]':'bg-[var(--brand-soft)] text-[var(--brand)]'}`}>
            {a.state==='simulated'?'Test preview':'Awaiting approval'}
          </span>
        </div>
        <h3 className="text-sm font-semibold">{a.payload.subject}</h3>
        <p className="whitespace-pre-wrap rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-sm leading-relaxed">{a.payload.body}</p>
        {a.state==='simulated' ? <p className="text-xs text-[var(--muted)]">Test preview · no email will be sent while in Test mode.</p> : <div className="flex flex-wrap gap-2">{[true,false].map(approve=><button key={String(approve)} className={approve?'rounded-lg bg-[var(--brand)] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[var(--brand-hover)]':button} onClick={()=>void action(async()=>{await call(base+'/approvals/'+a.id,{approve});setNotice(approve?'Approved for the scheduler.':'Message blocked.');})}>{approve?'Approve & Queue':'Block'}</button>)}</div>}
      </article>)}
      <button className={button} onClick={()=>void action(async()=>{await call('/api/pilot/run',{});setNotice('Scheduler checked.');})}>Check due messages</button>
    </>}
    {section==='integrations' && <>
      <p className="text-sm text-[var(--muted)]">Connect n8n or Zapier using a business-scoped key. Existing keys are revoked when you generate a replacement.</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-3.5">
          <p className="text-xs font-medium text-[var(--muted)]">API key</p>
          <p className="mt-1 text-sm font-semibold">{status?.keys.some(k=>!k.revoked)?'Active key':'Not generated'}</p>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-3.5">
          <p className="text-xs font-medium text-[var(--muted)]">Zapier webhook host</p>
          <p className="mt-1 text-sm font-semibold">{status?.webhookHosts?.includes('hooks.zapier.com')?'Allowlisted':'Not allowlisted'}</p>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-3.5">
          <p className="text-xs font-medium text-[var(--muted)]">Resend email</p>
          <p className="mt-1 text-sm font-semibold">{status?.ready?'Configured':'Incomplete'}</p>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-3.5">
          <p className="text-xs font-medium text-[var(--muted)]">AI assistant</p>
          <p title={status?.aiConfigured?(status.aiModel||'Enabled'):'Disabled'} className="mt-1 truncate text-sm font-semibold">{status?.aiConfigured?(status.aiModel||'Enabled'):'Disabled'}</p>
        </div>
      </div>
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-4 text-xs text-[var(--muted)] space-y-1.5">
        <p className="font-semibold text-[var(--foreground)]">Zapier / n8n intake endpoints</p>
        <p><code className="rounded bg-[var(--card)] px-1.5 py-0.5">POST /api/v1/leads</code> — Missed calls &amp; website enquiries (requires <code className="rounded bg-[var(--card)] px-1.5 py-0.5">Authorization: Bearer</code> + <code className="rounded bg-[var(--card)] px-1.5 py-0.5">Idempotency-Key</code>)</p>
        <p><code className="rounded bg-[var(--card)] px-1.5 py-0.5">POST /api/v1/quotes</code> — New quotes</p>
      </div>
      <button className={button} onClick={()=>{if(window.confirm('Generate a new key and revoke the previous key?')) void action(async()=>{const r=await call<{key:string}>(base+'/key',{});setSecret(r.key);});}}>Generate API key</button>
      <form className="space-y-2" onSubmit={e=>{e.preventDefault();void action(async()=>{const r=await call<{secret:string}>(base+'/webhook',{url});setSecret(r.secret);setNotice('Webhook settings saved.');});}}>
        <label className="block text-sm font-medium">Signed webhook URL
          <input type="url" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://hooks.zapier.com/hooks/catch/..." className="mt-1 w-full rounded-lg border border-[var(--border-strong)] p-2.5" />
        </label>
        <button className={button}>Save webhook and rotate signing secret</button>
      </form>
      <p className="text-xs text-[var(--muted)]">Recent events {status?.events.length || 0}</p>
      {status?.events.map(e=><p key={e.id} className="text-xs text-[var(--muted)]">{e.type} · {e.state}</p>)}
    </>}
  </section>;
}

