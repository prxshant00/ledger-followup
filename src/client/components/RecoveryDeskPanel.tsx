import { useEffect,useState } from 'react';
import { ArrowUpRight,Download,RefreshCw,ShieldCheck } from 'lucide-react';
import { recoveryReasons,type RecoveryDesk,type RecoveryItem,type RecoveryReason } from '../../shared/recovery-desk';
import { formatMoney } from '../lib/format';
import { RecoverySprintPanel } from './RecoverySprintPanel';

const pageSize=8;
type Filter='all'|'now'|'enquiry'|'quote';
function ageLabel(minutes:number|null){
  if(minutes===null)return 'Age not recorded';
  if(minutes<60)return minutes+'m since recorded';
  if(minutes<1440)return Math.floor(minutes/60)+'h since recorded';
  return Math.floor(minutes/1440)+'d since recorded';
}
export function RecoveryDeskPanel({businessId,onReview,onReviewApprovals,canManage=true,onAddEnquiry,onImportQuotes}:{
  businessId:number;onReview:(item:Pick<RecoveryItem,'id'|'kind'>)=>void;onReviewApprovals:()=>void;canManage?:boolean;onAddEnquiry?:()=>void;onImportQuotes?:()=>void;
}){
  const [data,setData]=useState<RecoveryDesk|null>(null);
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const [filter,setFilter]=useState<Filter>('all');
  const [reason,setReason]=useState<RecoveryReason|'all'>('all');
  const [page,setPage]=useState(0);
  const [showPlanned,setShowPlanned]=useState(false),[planLimit,setPlanLimit]=useState(10);
  const url='/api/pilot/businesses/'+businessId+'/recovery-desk';
  useEffect(()=>{
    let active=true;const controller=new AbortController();let loading=false;
    async function load(){
      if(loading)return;loading=true;
      try{
        const res=await fetch(url,{signal:controller.signal,cache:'no-store'});
        if(!res.ok)throw Error('Recovery desk is unavailable.');
        const result:RecoveryDesk=await res.json();
        if(active){setData(result);setError('');}
      }catch(e){if(active){setError(e instanceof Error?e.message:'Unable to load recovery desk.');setData(null);}}finally{loading=false;}
    }
    void load();
    const timer=window.setInterval(()=>{if(!document.hidden)void load();},30000);
    return()=>{active=false;controller.abort();window.clearInterval(timer);};
  },[url,revision]);
  const items=data?.items.filter(i=>(filter==='all'||(filter==='now'?i.priority==='review_now':i.kind===filter))&&(reason==='all'||i.reasons.includes(reason)))??[];
  const pages=Math.max(1,Math.ceil(items.length/pageSize)),currentPage=Math.min(page,pages-1);
  const filters:[Filter,string,number][]=[['all','All review items',data?.totals.records??0],['now','Review now',data?.totals.reviewNow??0],
    ['enquiry','Enquiries',data?.totals.enquiries??0],['quote','Quotes',data?.totals.quotes??0]];
  return <section className="saas-card p-4 sm:p-6 min-w-0" aria-labelledby="recovery-desk-heading">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-widest text-[var(--brand)]">Revenue recovery desk</p>
        <h2 id="recovery-desk-heading" className="mt-1 text-2xl font-bold">Find opportunities falling through the cracks</h2>
        <p className="mt-2 text-sm text-[var(--muted)]">One queue for waiting enquiries, overdue callbacks, pending approvals and open quotes. Review the evidence before acting.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="lead-secondary" onClick={()=>setRevision(v=>v+1)}><RefreshCw size={16} aria-hidden="true"/>Refresh desk</button>
        {data&&<><a className="lead-secondary" href={url+'?format=csv'}><Download size={16} aria-hidden="true"/>Export leak audit</a><a className="lead-secondary" href="#recovery-pilot">14-day pilot ↓</a></>}
      </div>
    </div>
    {error?<div className="lead-error mt-4" role="alert">{error}</div>:!data?<p className="mt-4" role="status">Loading recovery desk…</p>:<>
      {data.sample&&<p className="mt-4 text-sm font-medium text-[var(--warning)]">Sample workspace · demonstration figures only.</p>}
      <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl bg-[var(--card-elevated)] border border-[var(--border)] p-4 min-w-0"><p className="text-xs font-semibold text-[var(--muted)]">NEEDS REVIEW NOW</p><p className="text-3xl font-bold mt-1">{data.totals.reviewNow}</p><small className="text-[var(--muted)]">of {data.totals.records} unique records</small></div>
        <div className="rounded-xl bg-[var(--brand-soft)] border border-[var(--border)] p-4 min-w-0"><p className="text-xs font-semibold text-[var(--muted)]">QUOTED VALUE TO REVIEW</p><p className="text-3xl font-bold mt-1 break-words">{formatMoney(data.totals.pricedQuoteValue,data.timezone)}</p><small className="text-[var(--muted)]">{data.totals.quotes} quotes · {data.totals.unpricedQuotes} without recorded positive value</small></div>
        <div className="rounded-xl bg-[var(--card-elevated)] border border-[var(--border)] p-4 min-w-0"><p className="text-xs font-semibold text-[var(--muted)]">ENQUIRIES WAITING</p><p className="text-3xl font-bold mt-1">{data.counts.new_waiting}</p><small className="text-[var(--muted)]">New for {data.reviewThresholdMinutes}+ elapsed minutes, no recorded matching accepted email or reached callback</small></div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {filters.map(([value,label,count])=><button key={value} aria-pressed={filter===value} type="button" onClick={()=>{setFilter(value);setPage(0);}} className={'min-h-[44px] rounded-lg border px-3 text-sm font-semibold '+(filter===value?'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]':'border-[var(--border)]')}>{label} · {count}</button>)}
        <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[var(--muted)]">Review reason
          <select aria-label="Filter recovery reason" value={reason} onChange={e=>{setReason(e.target.value as RecoveryReason|'all');setPage(0);}} className="lead-field w-auto max-w-full">
            <option value="all">All reasons</option>{Object.entries(recoveryReasons).map(([key,value])=><option key={key} value={key}>{value.label} ({data.counts[key as RecoveryReason]})</option>)}
          </select>
        </label>
      </div>
      {!items.length?<div className="mt-4 rounded-xl border border-dashed border-[var(--border)] p-6 text-center text-[var(--muted)]"><ShieldCheck className="mx-auto mb-2 text-[var(--success)]" size={26}/><strong className="text-[var(--foreground)]">{data.totals.records===0?'No recorded items need review right now':'No items match these filters'}</strong><p>{data.totals.records===0?'Keep recording enquiries and quotes. This view only reflects records captured in Ledger.':'Choose All review items and All reasons to see the full queue.'}</p></div>:
        <ul className="mt-4 divide-y divide-[var(--border)] border-y border-[var(--border)]" aria-label="Recovery review queue">
          {items.slice(currentPage*pageSize,(currentPage+1)*pageSize).map(item=><li key={item.id} className="flex flex-col sm:flex-row sm:items-start gap-3 py-4 min-w-0">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2"><span className={'rounded-full text-xs px-2.5 py-1 font-semibold '+(item.priority==='review_now'?'bg-[var(--warning-soft)] text-[var(--warning)]':'bg-[var(--card-elevated)] text-[var(--muted)]')}>{item.priority==='review_now'?'Review now':'Review next'}</span><span className="text-xs uppercase font-semibold text-[var(--muted)]">{item.kind}</span></div>
              <p className="mt-1 font-semibold break-words">{item.name} · {item.service}</p>
              <p className="text-xs text-[var(--muted)]">{ageLabel(item.ageMinutes)}{item.owner?' · Owner: '+item.owner:''}{item.quoteValue!==null?' · '+formatMoney(item.quoteValue,data.timezone):''}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">{item.reasons.map(r=><span key={r} className="rounded-md bg-[var(--card-elevated)] border border-[var(--border)] px-2 py-1 text-xs">{recoveryReasons[r].label}</span>)}</div>
              <p className="mt-2 text-sm break-words">{item.nextAction}</p>
              <small className={item.contact==='suppressed'?'text-[var(--danger)] font-semibold':'text-[var(--muted)]'}>{item.contact==='suppressed'?'Suppressed · do not contact':item.contact==='no_email_permission'?'No eligible email permission recorded':'Email permission recorded · still review before contact'}</small>
            </div>
            <div className="flex flex-wrap gap-2 sm:justify-end">
              <button type="button" className="lead-secondary" onClick={()=>onReview(item)}>Review {item.kind} <ArrowUpRight size={16} aria-hidden="true"/></button>
              {item.reasons.includes('approval_waiting')&&<button type="button" className="lead-secondary" onClick={onReviewApprovals}>{canManage?'View approvals':'View follow-ups'}</button>}
            </div>
          </li>)}
        </ul>}
      {pages>1&&<div className="flex items-center justify-between gap-2 mt-3"><button className="lead-secondary" disabled={currentPage===0} onClick={()=>setPage(currentPage-1)}>Previous</button><span className="text-sm">Page {currentPage+1} of {pages}</span><button className="lead-secondary" disabled={currentPage===pages-1} onClick={()=>setPage(currentPage+1)}>Next</button></div>}
      {data.plannedQuoteReviews.length>0&&<section aria-label="Planned quote reviews" className="mt-4 rounded-xl border border-[var(--border)] p-4">
        <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-semibold">Upcoming internal quote reviews · {data.plannedQuoteReviews.length}</h3><p className="text-xs text-[var(--muted)]">Future decision dates, separate from the daily queue. Existing draft and follow-up flags remain visible.</p></div><button type="button" aria-expanded={showPlanned} className="lead-secondary" onClick={()=>setShowPlanned(v=>!v)}>{showPlanned?'Hide planned reviews':'Show planned reviews'}</button></div>
        {showPlanned&&<ul className="mt-3 divide-y divide-[var(--border)]" aria-label="Upcoming quote review list">{data.plannedQuoteReviews.slice(0,planLimit).map(p=><li key={p.id} className="py-3 flex flex-wrap items-center justify-between gap-2"><div className="min-w-0"><strong className="break-words">{p.name} · {p.service}</strong><p className="text-xs text-[var(--muted)] break-words">{p.reviewDate} · {p.owner}{p.alsoFlagged?' · Also flagged for review today':''}</p></div><button type="button" className="lead-secondary" onClick={()=>onReview({kind:'quote',id:p.id})}>Review planned quote</button></li>)}</ul>}
        {showPlanned&&planLimit<data.plannedQuoteReviews.length&&<button type="button" className="lead-secondary mt-2" onClick={()=>setPlanLimit(n=>n+10)}>Show more</button>}
      </section>}
      {data.totals.records===0&&<div className="mt-4 rounded-lg border border-[var(--border)] p-4">
        <h3 className="font-semibold">Start here</h3>
        <p className="text-sm text-[var(--muted)] mt-1">Capture today's enquiries and add the open quotes you already have. Connect your existing intake tools only when ready.</p>
        <div className="flex flex-wrap mt-3 gap-2">{onAddEnquiry&&<button type="button" className="lead-primary" onClick={onAddEnquiry}>Open enquiries</button>}{onImportQuotes&&<button type="button" className="lead-secondary" onClick={onImportQuotes}>{canManage?'Add or import quotes':'Open quotes'}</button>}</div>
      </div>}
      <RecoverySprintPanel businessId={businessId} reviewCount={data.totals.records} canManage={canManage} revision={revision}/>
      <p className="mt-4 text-xs text-[var(--muted)]">Values are recorded estimates, counted once, not lost or recoverable revenue. Review reasons may overlap. A waiting enquiry may have been contacted outside Ledger. No message is sent by this desk. {data.paused?'Workspace paused.':data.liveDelivery?'Live delivery available elsewhere, subject to approval.':'Live delivery disabled.'} Updated {new Date(data.asOf).toLocaleTimeString()}.</p>
    </>}
  </section>;
}
