import { useEffect,useState } from 'react';
import { CalendarCheck,Download,Target } from 'lucide-react';
import type {RecoverySprint,RecoverySprintState} from '../../shared/recovery-sprint';

const formatDate=(at:string)=>new Date(at).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'});
const money=(v:number|null,currency:string)=>v===null?'Not comparable':new Intl.NumberFormat(undefined,{style:'currency',currency,maximumFractionDigits:2}).format(v);

function PilotSummary({sprint}:{sprint:RecoverySprint}){
  const b=sprint.baseline,p=sprint.progress;
  return <>
    <div className="flex flex-wrap gap-2 text-xs font-semibold text-[var(--muted)]">
      <span>{formatDate(sprint.startedAt)} → {sprint.finishedAt?formatDate(sprint.finishedAt):'target '+formatDate(sprint.targetAt)}</span>
      <span className="rounded-full bg-[var(--brand-soft)] text-[var(--brand)] px-2">{sprint.finishedAt?'Completed':'Active'}</span>
      {sprint.sample&&<span className="rounded-full bg-[var(--warning-soft)] text-[var(--warning)] px-2">Fictional demo</span>}
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div className="rounded-lg border border-[var(--border)] p-3"><small className="font-semibold text-[var(--muted)]">STARTING COHORT</small><p className="text-2xl font-bold">{b.records}</p><small>{b.enquiries} enquiries · {b.quotes} quotes</small><p className="text-xs mt-1 text-[var(--muted)]">Baseline quoted value {money(b.pricedQuoteValue,sprint.currency)} · {b.unpricedQuotes} unpriced</p></div>
      <div className="rounded-lg border border-[var(--border)] p-3"><small className="font-semibold text-[var(--muted)]">STILL NEED REVIEW</small><p className="text-2xl font-bold">{p.stillFlagged} of {b.records}</p><small>{p.openNotFlagged} open, no longer flagged</small></div>
      <div className="rounded-lg bg-[var(--brand-soft)] border border-[var(--border)] p-3"><small className="font-semibold text-[var(--muted)]">OBSERVED WON QUOTE VALUE</small><p className="text-2xl font-bold break-words">{money(p.observedWinValue,sprint.currency)}</p><small>{p.observedWinCount} recorded wins in cohort · {p.winsWithoutValue} without positive value</small></div>
    </div>
    <div className="flex flex-wrap gap-2 text-xs font-medium">
      {[['Still flagged',p.stillFlagged],['Open, not flagged',p.openNotFlagged],['Won',p.won],['Lost',p.lost],['Removed/unavailable',p.removed]].map(([label,num])=><span key={label} className="rounded-md bg-[var(--card-elevated)] px-2 py-1">{label} · {num}</span>)}
    </div>
    {p.untrackedWon>0&&<p className="text-xs text-[var(--muted)]">{p.untrackedWon} currently won record(s) have no observed win transition in this pilot and are excluded from observed won value.</p>}
    {sprint.currencyChanged&&<p role="status" className="text-xs text-[var(--warning)]">Workspace time zone or currency convention changed during this pilot. For safety, won monetary values are withheld.</p>}
    <p className="text-xs text-[var(--muted)]">Fixed cohort from the starting audit; new enquiries remain in the daily desk but are excluded from these results. Open but not flagged does not prove contact or resolution. Won values are recorded quote estimates, not money collected or revenue caused by Ledger.</p>
  </>;
}
export function RecoverySprintPanel({businessId,reviewCount,canManage,revision=0}:{businessId:number;reviewCount:number;canManage:boolean;revision?:number}){
  const [data,setData]=useState<RecoverySprintState|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0);
  const [showPrevious,setShowPrevious]=useState(false);
  const url='/api/pilot/businesses/'+businessId+'/recovery-sprints';
  useEffect(()=>{
    const controller=new AbortController();let current=true,loading=false;
    async function load(){
      if(loading)return;loading=true;
      try{
        const r=await fetch(url,{cache:'no-store',signal:controller.signal});
        if(!r.ok)throw Error('Could not load the recovery pilot.');
        const d=await r.json() as RecoverySprintState;
        if(current){setData(d);setError('');}
      }catch(e){if(current){setData(null);setError(e instanceof Error?e.message:'Could not load recovery pilot.');}}
      finally{loading=false;}
    }
    void load();const timer=window.setInterval(()=>{if(!document.hidden)void load();},30000);
    return()=>{current=false;controller.abort();window.clearInterval(timer);};
  },[url,revision,refresh]);
  async function action(finish:boolean){
    if(!data||busy||!canManage)return;
    if(finish&&!data.active)return;
    if(!window.confirm(finish?'Finish this pilot and freeze its aggregate results? It will not close quotes or send messages.':'Capture the current review cohort for a 14-day recovery pilot? This only creates an internal benchmark. No messages will send.'))return;
    setBusy(true);setError('');
    try{
      const r=await fetch(finish?url+'/'+data.active!.id+'/finish':url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirm:true})});
      const result=await r.json();
      if(!r.ok)throw Error(result.error||'Could not save recovery pilot.');
      if(finish)setData({active:null,lastCompleted:result as RecoverySprint});
      else setData(old=>({active:result as RecoverySprint,lastCompleted:old?.lastCompleted??null}));
      setRefresh(n=>n+1);
    }catch(e){setError(e instanceof Error?e.message:'Could not save recovery pilot.');}
    finally{setBusy(false);}
  }
  const active=data?.active,previous=data?.lastCompleted;
  return <section id="recovery-pilot" aria-label="14-day recovery pilot" className="mt-5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 grid gap-3">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><p className="text-xs font-semibold uppercase tracking-wide text-[var(--brand)] flex items-center gap-2"><Target size={16} aria-hidden="true"/>Evidence, not guesswork</p><h3 className="text-lg font-bold mt-1">14-day recovery pilot</h3><p className="text-sm text-[var(--muted)]">Benchmark existing opportunities, work the daily desk, and report the actual recorded outcomes.</p></div>
      {active&&<a className="lead-secondary" href={url+'/'+active.id+'?format=csv'}><Download size={16} aria-hidden="true"/>Export pilot snapshot</a>}
    </div>
    {error&&<div className="lead-error" role="alert">{error} <button className="underline" onClick={()=>setRefresh(n=>n+1)}>Retry</button></div>}
    {!data&&!error?<p role="status">Loading recovery pilot…</p>:data&&<>
      {active?<><PilotSummary sprint={active}/>
        {canManage&&<div><button className="lead-secondary" type="button" disabled={busy} onClick={()=>void action(true)}><CalendarCheck size={16} aria-hidden="true"/>{busy?'Saving…':'Finish pilot and freeze results'}</button></div>}
      </>:<div className="rounded-lg bg-[var(--card-elevated)] p-3 text-sm">
        {canManage?<><p>Start with {reviewCount} current review {reviewCount===1?'item':'items'}; capture a fixed baseline in one click.</p>
          {reviewCount===0?<p className="text-xs mt-1 text-[var(--muted)]">Capture a missed call or import existing quotes to begin.</p>:
          <button className="lead-primary mt-3" type="button" disabled={busy} onClick={()=>void action(false)}>{busy?'Saving…':'Start recovery pilot'}</button>}</>:<p>Your administrator can start a recovery pilot for your business. The results appear here when one is recorded.</p>}
      </div>}
      {previous&&<div className="border-t border-[var(--border)] pt-3 grid gap-3">
        <div className="flex flex-wrap justify-between items-center gap-2">
          <button type="button" className="lead-secondary" aria-expanded={showPrevious} onClick={()=>setShowPrevious(v=>!v)}>{showPrevious?'Hide':'View'} last completed pilot</button>
          <a className="lead-secondary" href={url+'/'+previous.id+'?format=csv'}><Download size={16} aria-hidden="true"/>Export final evidence</a>
        </div>
        {showPrevious&&<PilotSummary sprint={previous}/>}
      </div>}
    </>}
  </section>;
}
