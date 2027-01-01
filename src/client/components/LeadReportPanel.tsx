import { useEffect, useState } from 'react';
import { Download, BarChart3 } from 'lucide-react';

type Report={total:number;followUpsSent:number;dueNow:number;stages:Record<string,number>;sources:Array<{source:string;total:number;won:number;lost:number}>;start:string;end:string};
export function LeadReportPanel({businessId,revision}:{businessId:number;revision:number}) {
  const [period,setPeriod]=useState<'week'|'month'>('week');
  const [open,setOpen]=useState(false);
  const [data,setData]=useState<Report|null>(null);
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!open) return;
    let active=true;setData(null);setError('');
    fetch('/api/pilot/businesses/'+businessId+'/lead-report?period='+period).then(async r=>{
      const v=await r.json();if(!r.ok)throw Error(v.error||'Report unavailable.');return v;
    }).then(v=>{if(active)setData(v);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[businessId,period,open,revision]);
  return <section className="lead-list">
    <button type="button" className="lead-report-toggle" aria-expanded={open} onClick={()=>setOpen(v=>!v)}><span><BarChart3 size={18}/>Enquiry performance</span><span>{open?'Close report':'View report'}</span></button>
    {open&&<div className="lead-report-body">
      <div className="lead-action-row"><select className="lead-field" aria-label="Reporting period" value={period} onChange={e=>setPeriod(e.target.value as 'week'|'month')}><option value="week">Last 7 days</option><option value="month">Last 30 days</option></select>
      <a className="lead-secondary" href={'/api/pilot/businesses/'+businessId+'/lead-report?period='+period+'&format=csv'}><Download size={16}/>Export CSV</a></div>
      {error?<p role="alert" className="lead-error">{error}</p>:!data?<p role="status">Loading report…</p>:<>
        <div className="lead-report-metrics"><div><strong>{data.total}</strong><span>New enquiries in period</span></div><div><strong>{data.followUpsSent}</strong><span>Business follow-ups sent</span></div><div><strong>{data.dueNow}</strong><span>Enquiries due now</span></div></div>
        <h3>Current stages of enquiries received</h3>
        <div className="lead-action-row">{Object.entries(data.stages).map(([s,n])=><span className="lead-count" key={s}>{s.replaceAll('_',' ')} · {n}</span>)}</div>
        <h3>Source performance</h3>
        {data.sources.length?data.sources.map(s=><div className="lead-source" key={s.source}><span>{s.source}</span><strong>{s.total} enquiries · {s.won} won</strong></div>):<p>No enquiries in this period.</p>}
        <small>Rolling periods use UTC. Sent and due counts cover the whole business.</small>
      </>}
    </div>}
  </section>;
}

