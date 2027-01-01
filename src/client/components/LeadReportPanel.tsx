import { useEffect, useState } from 'react';
import { Download, BarChart3 } from 'lucide-react';

type RevenueMetrics={
  trackedWonCount:number;trackedWonValue:number;
  associatedWonCount:number;associatedWonValue:number;
  recordedReplyWonCount:number;recordedReplyWonValue:number;
  confirmedReplyWonCount:number;confirmedReplyWonValue:number;
  untrackedWinsExcluded:number;trackedWinsWithoutValue:number;
  openQuoteCount:number;repliedQuoteCount:number;pipelineValue:number;pipelineWithoutValue:number;
  overdueQuoteCount:number;pendingApprovalQuoteCount:number;actionableQuoteCount:number;
  pendingApprovalLeadCount:number;actionableLeadCount:number;actionableTotal:number;
};
type Report={
  total:number;followUpsSent:number;dueNow:number;stages:Record<string,number>;
  sources:Array<{source:string;total:number;won:number;lost:number}>;
  start:string;end:string;days:number;timeZone:string;currency:string;isSample:boolean;
  medianFirstSendMinutes:number|null;firstSendCoverage:number;revenue:RevenueMetrics;
  callbacks:{due:number;reached:number;voicemail:number;noAnswer:number};
  routing:{unassigned:number;unscheduled:number;needsRouting:number};
};

function money(amount:number,currency:string) {
  return new Intl.NumberFormat(undefined,{style:'currency',currency,maximumFractionDigits:2}).format(amount);
}
function ValueCalculator({data}:{data:Report}) {
  const [fee,setFee]=useState('');
  const [margin,setMargin]=useState('');
  const feeNumber=Number(fee),marginNumber=Number(margin);
  const valid=fee.trim()!==''&&margin.trim()!==''&&Number.isFinite(feeNumber)&&feeNumber>=0&&feeNumber<=100000000&&
    Number.isFinite(marginNumber)&&marginNumber>=0&&marginNumber<=100;
  const contribution=data.revenue.associatedWonValue*marginNumber/100;
  const periodFee=feeNumber*data.days/30;
  const format=(value:number)=>money(value,data.currency);
  return <div className="lead-report-body">
    <h3>Illustrative value calculator (optional)</h3>
    <small>Enter your own assumptions. This estimates contribution on associated won quote value, not money collected or profit attributed to Ledger.</small>
    <div className="lead-action-row">
      <label>Monthly service fee ({data.currency})<input className="lead-field" type="number" min="0" max="100000000" step="0.01" value={fee} onChange={e=>setFee(e.target.value)} placeholder="Enter fee" /></label>
      <label>Contribution margin (%)<input className="lead-field" type="number" min="0" max="100" step="0.1" value={margin} onChange={e=>setMargin(e.target.value)} placeholder="Enter margin" /></label>
    </div>
    {valid?<div className="lead-report-metrics" aria-live="polite">
      <div><strong>{format(contribution)}</strong><span>Illustrative contribution on associated wins</span></div>
      <div><strong>{format(periodFee)}</strong><span>{data.days}-day fee equivalent (30-day basis)</span></div>
      <div><strong>{format(contribution-periodFee)}</strong><span>Illustrative difference before other costs; not actual profit or causal ROI</span></div>
    </div>:<small>Enter a non-negative service fee and a margin from 0 to 100% to calculate.</small>}
  </div>;
}

export function LeadReportPanel({businessId,revision,defaultOpen=false}:{businessId:number;revision:number;defaultOpen?:boolean}) {
  const [period,setPeriod]=useState<'week'|'month'>(defaultOpen?'month':'week');
  const [open,setOpen]=useState(defaultOpen);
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
  const format=(amount:number)=>money(amount,data?.currency??'USD');
  return <section className="lead-list">
    <button type="button" className="lead-report-toggle" aria-expanded={open} onClick={()=>setOpen(v=>!v)}><span><BarChart3 size={18}/>Enquiry performance & quote recovery</span><span>{open?'Close report':'View report'}</span></button>
    {open&&<div className="lead-report-body">
      <div className="lead-action-row">
        <select className="lead-field" aria-label="Reporting period" value={period} onChange={e=>setPeriod(e.target.value as 'week'|'month')}><option value="week">Last 7 days</option><option value="month">Last 30 days</option></select>
        <a className="lead-secondary" href={'/api/pilot/businesses/'+businessId+'/lead-report?period='+period+'&format=summary-csv'}><Download size={16}/>Export summary CSV</a>
        <a className="lead-secondary" href={'/api/pilot/businesses/'+businessId+'/lead-report?period='+period+'&format=csv'}><Download size={16}/>Export enquiries CSV (private)</a>
      </div>
      {error?<p role="alert" className="lead-error">{error}</p>:!data?<p role="status">Loading report…</p>:<>
        {data.isSample&&<p className="lead-error" role="status">Sample workspace: figures are for demonstration only.</p>}
        <h3>Tracked won quotes in period</h3>
        <div className="lead-report-metrics">
          <div><strong>{format(data.revenue.trackedWonValue)}</strong><span>Tracked won quote value · {data.revenue.trackedWonCount} wins</span></div>
          <div><strong>{format(data.revenue.associatedWonValue)}</strong><span>Won quote value with prior accepted/sent follow-up · {data.revenue.associatedWonCount} wins</span></div>
          <div><strong>{format(data.revenue.recordedReplyWonValue)}</strong><span>Won quote value with recorded reply after accepted send (manual or provider) · {data.revenue.recordedReplyWonCount} wins</span></div>
          <div><strong>{format(data.revenue.confirmedReplyWonValue)}</strong><span>Won quote value with verified reply after accepted send · {data.revenue.confirmedReplyWonCount} wins</span></div>
        </div>
        <small>Currently won quotes with a recorded latest status transition in this period, valued at that transition. This is the date observed by Ledger, not necessarily the actual sale date. Follow-up association means an accepted/sent Resend or SMTP email to the recorded recipient preceded the win. Recorded replies include manually entered entries; the narrower verified metric requires a signed inbound provider callback after its matching send. Manual and older unverified replies are not counted as verified. Association is not causation or evidence of collected revenue or profit.</small>
        {data.revenue.untrackedWinsExcluded>0&&<p>{data.revenue.untrackedWinsExcluded} currently won record(s) across all dates excluded: historical or imported as already won without a reliable tracked transition.</p>}
        {data.revenue.trackedWinsWithoutValue>0&&<p>{data.revenue.trackedWinsWithoutValue} tracked win(s) have no reliable value; they count only as outcomes.</p>}
        <h3>Current pipeline & actionable review</h3>
        <div className="lead-report-metrics">
          <div><strong>{format(data.revenue.pipelineValue)}</strong><span>Unresolved pipeline value · {data.revenue.openQuoteCount} open and {data.revenue.repliedQuoteCount} replied quotes</span></div>
          <div><strong>{data.revenue.actionableQuoteCount}</strong><span>Unique quotes needing review · {data.revenue.overdueQuoteCount} due and {data.revenue.pendingApprovalQuoteCount} awaiting approval (may overlap)</span></div>
          <div><strong>{data.revenue.actionableTotal}</strong><span>Total records needing review, including {data.revenue.actionableLeadCount} unconverted enquiries ({data.dueNow} follow-ups due, {data.callbacks.due} callbacks due, and {data.revenue.pendingApprovalLeadCount} awaiting approval; may overlap)</span></div>
        </div>
        {data.revenue.pipelineWithoutValue>0&&<small>{data.revenue.pipelineWithoutValue} unresolved quote(s) have no reliable value and are excluded from pipeline value.</small>}
        <small>Pipeline value is not guaranteed revenue. A due quote is a review prompt, not permission or approval to send.</small>
        <h3>Enquiries received in period</h3>
        <div className="lead-report-metrics">
          <div><strong>{data.total}</strong><span>New enquiries</span></div>
          <div><strong>{data.followUpsSent}</strong><span>Business follow-ups accepted/sent in period</span></div>
          <div><strong>{data.medianFirstSendMinutes===null?'Not measured':data.medianFirstSendMinutes+' min'}</strong><span>Median time to first recorded accepted/sent email · coverage {data.firstSendCoverage} of {data.total}</span></div>
        </div>
        <small>Response timing measures only first recorded accepted/sent emails; calls, manual contact and unrecorded replies are not measured.</small>
        <h3>Enquiry routing & ownership</h3>
        <div className="lead-report-metrics">
          <div><strong>{data.routing.needsRouting}</strong><span>Active enquiries needing routing review (unique)</span></div>
          <div><strong>{data.routing.unassigned}</strong><span>Active enquiries with no owner recorded</span></div>
          <div><strong>{data.routing.unscheduled}</strong><span>Active enquiries with no email or callback schedule recorded</span></div>
        </div>
        <small>Review these internally in Enquiries → Needs owner or next action. A missing schedule may be intentional and is not permission to contact. Counts may overlap with the actionable review metrics.</small>
        <h3>Manual callback activity</h3>
        <div className="lead-report-metrics">
          <div><strong>{data.callbacks.due}</strong><span>Current manual callbacks due</span></div>
          <div><strong>{data.callbacks.reached}</strong><span>Recorded calls where customer was reached</span></div>
          <div><strong>{data.callbacks.voicemail+data.callbacks.noAnswer}</strong><span>Recorded voicemail or unanswered attempts ({data.callbacks.voicemail} voicemail, {data.callbacks.noAnswer} no answer)</span></div>
        </div>
        <small>Recorded outcomes in this period are entered by your team, not verified calls, unique customers or attributed revenue.</small>
        <h3>Current stages of enquiries received</h3>
        <div className="lead-action-row">{Object.entries(data.stages).map(([s,n])=><span className="lead-count" key={s}>{s.replaceAll('_',' ')} · {n}</span>)}</div>
        <h3>Source performance</h3>
        {data.sources.length?data.sources.map(s=><div className="lead-source" key={s.source}><span>{s.source}</span><strong>{s.total} enquiries · {s.won} currently won</strong></div>):<p>No enquiries in this period.</p>}
        <small>Rolling periods use UTC. Quote due dates use workspace time zone ({data.timeZone}). Values use workspace currency convention ({data.currency}); no currency conversion. Share the summary CSV for totals without customer details.</small>
        <ValueCalculator key={businessId} data={data}/>
      </>}
    </div>}
  </section>;
}
