import {useEffect,useState} from 'react';
import {CalendarClock} from 'lucide-react';
import type {QuoteReviewState} from '../../shared/quote-review-plan';

export function QuoteReviewPlanPanel({businessId,quoteId}:{businessId:number;quoteId:number}){
  const url='/api/pilot/businesses/'+businessId+'/quotes/'+quoteId+'/review-plan';
  const [state,setState]=useState<QuoteReviewState|null>(null);
  const [owner,setOwner]=useState(''),[date,setDate]=useState(''),[open,setOpen]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0);
  useEffect(()=>{
    let active=true;const controller=new AbortController();
    setState(null);setError('');
    fetch(url,{cache:'no-store',signal:controller.signal}).then(async r=>{
      if(!r.ok)throw Error('Unable to load the quote review plan.');
      return r.json() as Promise<QuoteReviewState>;
    }).then(s=>{if(active){setState(s);setOwner(s.plan?.owner||s.defaultOwner);setDate(s.plan?.reviewDate||s.today);}})
      .catch(e=>{if(active)setError(e instanceof Error?e.message:'Unable to load review plan.');});
    return()=>{active=false;controller.abort();};
  },[url,revision]);
  async function save(action:'save'|'clear'){
    if(!state||busy)return;
    setBusy(true);setError('');setNotice('');
    try{
      const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:state.version,action,...(action==='save'?{owner,reviewDate:date}:{})})});
      const data=await r.json();
      if(!r.ok)throw Error(data.error||'Unable to save review plan.');
      const next=data as QuoteReviewState;
      setState(next);setOwner(next.plan?.owner||next.defaultOwner);setDate(next.plan?.reviewDate||next.today);
      setOpen(false);setNotice(action==='save'?'Internal review planned. No customer message sent.':'Internal review plan cleared.');
    }catch(e){setError(e instanceof Error?e.message:'Unable to save review plan.');}
    finally{setBusy(false);}
  }
  const plan=state?.plan;
  return <section aria-label="Internal quote review" className="mx-4 my-3 rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-4 grid gap-3 min-w-0">
    <div className="flex flex-wrap justify-between items-start gap-2">
      <div className="min-w-0"><h3 className="flex gap-2 items-center font-semibold"><CalendarClock size={17} className="shrink-0" aria-hidden="true"/>Next internal review</h3>
        {state&&<p className="text-sm mt-1 break-words">{plan?<>{plan.owner} · {plan.reviewDate} ({state.timeZone})</>:<>No review owner/date recorded.</>}</p>}
        {plan?.needsReview&&<p className="text-xs font-semibold text-[var(--warning)]">Quote changed or a new reply arrived. Review the plan again.</p>}
        <p className="text-xs text-[var(--muted)] mt-1">An internal reminder only. It does not pause or send customer messages.</p>
      </div>
      {state?.editable&&<button type="button" className="lead-secondary" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Close review editor':plan?'Edit internal review':'Plan internal review'}</button>}
    </div>
    {!state&&!error&&<p role="status" className="text-xs">Loading review plan…</p>}
    {error&&<div role="alert" className="lead-error">{error} <button type="button" className="underline" onClick={()=>{setNotice('');setRevision(n=>n+1);}}>Reload plan</button></div>}
    {notice&&<p role="status" className="text-xs text-[var(--success)]">{notice}</p>}
    {open&&state?.editable&&<form className="grid gap-3" onSubmit={e=>{e.preventDefault();void save('save');}}>
      <label className="text-sm font-semibold">Review owner<input className="lead-field" required maxLength={120} value={owner} disabled={busy} onChange={e=>setOwner(e.target.value)} placeholder="Person responsible"/></label>
      <label className="text-sm font-semibold">Next review date<input className="lead-field" type="date" required min={state.today} max={state.latestDate} value={date} disabled={busy} onChange={e=>setDate(e.target.value)}/><span className="text-xs font-normal text-[var(--muted)]">Workspace date · {state.timeZone}</span></label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="lead-primary" disabled={busy}>{busy?'Saving…':'Save internal review'}</button>
        {plan&&<button type="button" className="lead-secondary" disabled={busy} onClick={()=>void save('clear')}>Clear review plan</button>}
      </div>
    </form>}
  </section>;
}
