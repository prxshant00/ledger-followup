import type { AppDatabase } from './db.js';
import { escapeSpreadsheetCell } from './csv.js';
import { mapBusinessRow } from './scheduler.js';
import { daysBetweenDateStrings, getLocalDateAndTime } from './time.js';

// Match the application's existing workspace currency convention; the stored
// values are not converted, and the currency is never inferred from a recipient.
function currencyForTimeZone(timeZone:string):string {
  if (timeZone.startsWith('Asia/Kolkata') || timeZone.startsWith('Asia/Calcutta')) return 'INR';
  if (timeZone.startsWith('Europe/London')) return 'GBP';
  if (timeZone.startsWith('Europe/')) return 'EUR';
  if (timeZone.startsWith('Australia/')) return 'AUD';
  return 'USD';
}
const realSent = "o.status='sent' AND o.delivery_mode IN ('resend','smtp') AND o.channel='email'";
const roundMoney=(amount:number)=>Math.round((amount+Number.EPSILON)*100)/100;
const validValue=(v:unknown):v is number=>typeof v==='number' && Number.isFinite(v) && v>=0 && v<=100000000;

export function leadReport(db:AppDatabase,b:number,period:'week'|'month',now=new Date()) {
  const end=now.toISOString();
  const days=period==='week'?7:30;
  const start=new Date(now.getTime()-days*86400000).toISOString();
  const businessRow=db.prepare('SELECT * FROM businesses WHERE id=?').get(b);
  if (!businessRow) throw new Error('Business not found.');
  const business=mapBusinessRow(businessRow), timeZone=business.timeZone;
  const currency=currencyForTimeZone(timeZone);
  const rows=db.prepare(`SELECT q.id,q.name,q.service,q.source,q.status,l.stage,l.created_at,
    (SELECT MIN(julianday(o.sent_at)) FROM outbox_messages o WHERE o.business_id=l.business_id AND o.quote_id=q.id
       AND ${realSent} AND julianday(o.sent_at)>=julianday(l.created_at) AND julianday(o.sent_at)<=julianday(?)) first_sent_jd,
    julianday(l.created_at) created_jd
    FROM pilot_leads l JOIN quotes q ON q.id=l.quote_id AND q.business_id=l.business_id
    WHERE l.business_id=? AND julianday(l.created_at)>=julianday(?) AND julianday(l.created_at)<=julianday(?)
    ORDER BY l.created_at DESC`).all(end,b,start,end) as any[];
  const stages:Record<string,number>=Object.create(null);
  const sources:Record<string,{source:string;total:number;won:number;lost:number}>=Object.create(null);
  const leadSendMinutes:number[]=[];
  for(const r of rows) {
    const stage=['won','lost'].includes(r.status)?r.status:r.stage;
    stages[stage]=(stages[stage]||0)+1;
    const s=sources[r.source] ||= {source:r.source,total:0,won:0,lost:0};
    s.total++;if(stage==='won')s.won++;if(stage==='lost')s.lost++;
    if (typeof r.first_sent_jd==='number' && typeof r.created_jd==='number')
      leadSendMinutes.push(Math.max(0,(r.first_sent_jd-r.created_jd)*1440));
  }
  leadSendMinutes.sort((a,b)=>a-b);
  const middle=Math.floor(leadSendMinutes.length/2);
  const medianFirstSendMinutes=leadSendMinutes.length?Math.round(leadSendMinutes.length%2?
    leadSendMinutes[middle]:(leadSendMinutes[middle-1]+leadSendMinutes[middle])/2):null;

  const sent=Number((db.prepare(`SELECT COUNT(*) n FROM outbox_messages o JOIN quotes q
    ON q.id=o.quote_id AND q.business_id=o.business_id
    WHERE o.business_id=? AND ${realSent} AND julianday(o.sent_at)>=julianday(?) AND julianday(o.sent_at)<=julianday(?)`)
    .get(b,start,end) as any).n);
  const dueLeadRows=db.prepare(`SELECT l.quote_id FROM pilot_leads l JOIN quotes q
    ON q.id=l.quote_id AND q.business_id=l.business_id
    WHERE l.business_id=? AND l.converted=0 AND julianday(l.due_at)<=julianday(?)
    AND l.stage NOT IN ('won','lost','quoted') AND q.status NOT IN ('won','lost')`).all(b,end) as {quote_id:number}[];
  const due=dueLeadRows.length;
  const pendingApprovalLeadRows=db.prepare(`SELECT DISTINCT l.quote_id FROM pilot_leads l JOIN quotes q
    ON q.id=l.quote_id AND q.business_id=l.business_id
    JOIN pilot_deliveries d ON d.quote_id=l.quote_id AND d.business_id=l.business_id
    WHERE l.business_id=? AND l.converted=0 AND l.stage NOT IN ('won','lost','quoted') AND q.status='open'
    AND d.state='awaiting_approval'`).all(b) as {quote_id:number}[];
  const callbackDueRows=db.prepare(`SELECT l.quote_id FROM pilot_leads l JOIN quotes q
    ON q.id=l.quote_id AND q.business_id=l.business_id
    WHERE l.business_id=? AND l.converted=0 AND julianday(l.callback_due_at)<=julianday(?)
    AND l.stage NOT IN ('won','lost','quoted') AND q.status NOT IN ('won','lost')`).all(b,end) as {quote_id:number}[];
  const callbackCounts=db.prepare(`SELECT e.event_type,COUNT(*) n FROM quote_events e
    JOIN pilot_leads l ON l.quote_id=e.quote_id AND l.business_id=e.business_id
    WHERE e.business_id=? AND e.event_type IN ('manual_callback_reached','manual_callback_voicemail','manual_callback_no_answer')
    AND julianday(e.created_at)>=julianday(?) AND julianday(e.created_at)<=julianday(?) GROUP BY e.event_type`).all(b,start,end) as {event_type:string;n:number}[];
  const callbackCount=(event:string)=>callbackCounts.find(row=>row.event_type===event)?.n??0;
  const callbacks={due:callbackDueRows.length,reached:callbackCount('manual_callback_reached'),
    voicemail:callbackCount('manual_callback_voicemail'),noAnswer:callbackCount('manual_callback_no_answer')};
  const routingRows=db.prepare(`SELECT l.quote_id,l.owner,l.due_at,l.callback_due_at FROM pilot_leads l
    JOIN quotes q ON q.id=l.quote_id AND q.business_id=l.business_id
    WHERE l.business_id=? AND l.converted=0 AND l.stage NOT IN ('won','lost','quoted')
    AND q.status NOT IN ('won','lost')`).all(b) as {quote_id:number;owner:string;due_at:string|null;callback_due_at:string|null}[];
  const unassigned=routingRows.filter(row=>!row.owner.trim());
  const unscheduled=routingRows.filter(row=>!row.due_at && !row.callback_due_at);
  const routing={unassigned:unassigned.length,unscheduled:unscheduled.length,
    needsRouting:new Set([...unassigned,...unscheduled].map(row=>row.quote_id)).size};
  const actionableLeads=new Set([...dueLeadRows,...pendingApprovalLeadRows,...callbackDueRows].map(r=>r.quote_id));

  // Only currently won quotes with an observed latest transition qualify.
  // Reopened/lost records aren't counted; historical/imported already-won rows
  // have no reliable transition/value snapshot and are reported separately.
  const wins=db.prepare(`SELECT w.value_at_win,w.associated_send,w.recorded_reply,w.confirmed_reply
    FROM pilot_quote_win_evidence w JOIN pilot_visible_quotes q ON q.id=w.quote_id AND q.business_id=w.business_id
    WHERE w.business_id=? AND q.status='won'
      AND julianday(w.won_at)>=julianday(?) AND julianday(w.won_at)<=julianday(?)`).all(b,start,end) as any[];
  const untrackedWins=Number((db.prepare(`SELECT COUNT(*) n FROM pilot_visible_quotes q WHERE q.business_id=? AND q.status='won'
    AND NOT EXISTS(SELECT 1 FROM pilot_quote_win_evidence w WHERE w.business_id=q.business_id AND w.quote_id=q.id)`).get(b) as any).n);
  const sumValues=(items:any[])=>roundMoney(items.reduce((total,w)=>total+(validValue(w.value_at_win)?w.value_at_win:0),0));
  const associated=wins.filter(w=>w.associated_send===1);
  const recorded=wins.filter(w=>w.associated_send===1 && w.recorded_reply===1);
  const confirmed=wins.filter(w=>w.associated_send===1 && w.confirmed_reply===1);

  const pipeline=db.prepare("SELECT id,quote_date,value,status,last_sent_at FROM pilot_visible_quotes WHERE business_id=? AND status IN ('open','replied')").all(b) as any[];
  const usedSteps=db.prepare(`SELECT o.quote_id,o.step_number FROM outbox_messages o JOIN pilot_visible_quotes q
    ON q.id=o.quote_id AND q.business_id=o.business_id WHERE o.business_id=? AND ${realSent}
    AND julianday(o.sent_at)<=julianday(?)`).all(b,end) as any[];
  const sentSteps=new Map<number,Set<number>>();
  for(const row of usedSteps) {
    if(!sentSteps.has(row.quote_id)) sentSteps.set(row.quote_id,new Set());
    sentSteps.get(row.quote_id)!.add(row.step_number);
  }
  const today=getLocalDateAndTime(now,timeZone).dateStr;
  let overdueQuotes=0;
  const actionable=new Set<number>();
  const pendingApprovalQuotes=db.prepare(`SELECT DISTINCT d.quote_id FROM pilot_deliveries d JOIN pilot_visible_quotes q
    ON q.id=d.quote_id AND q.business_id=d.business_id WHERE d.business_id=? AND q.status='open'
      AND d.state='awaiting_approval'`).all(b) as {quote_id:number}[];
  for(const row of pendingApprovalQuotes) actionable.add(row.quote_id);
  for(const quote of pipeline) {
    // A due schedule means operator review is needed, NOT permission to send.
    // Even opt-outs, paused businesses and blocked deliveries need reconciliation.
    if(quote.status!=='open') continue;
    const used=sentSteps.get(quote.id);
    const step=business.followUpDays.findIndex((_,i)=>!used?.has(i+1));
    if(step<0 || daysBetweenDateStrings(quote.quote_date,today)<business.followUpDays[step]) continue;
    if(!Number.isFinite(daysBetweenDateStrings(quote.quote_date,today))) continue;
    if(quote.last_sent_at && (!Number.isFinite(Date.parse(quote.last_sent_at)) ||
      now.getTime()-Date.parse(quote.last_sent_at)<business.minGapDays*86400000)) continue;
    overdueQuotes++;actionable.add(quote.id);
  }
  const revenue={
    trackedWonCount:wins.length,trackedWonValue:sumValues(wins),
    associatedWonCount:associated.length,associatedWonValue:sumValues(associated),
    recordedReplyWonCount:recorded.length,recordedReplyWonValue:sumValues(recorded),
    confirmedReplyWonCount:confirmed.length,confirmedReplyWonValue:sumValues(confirmed),
    untrackedWinsExcluded:untrackedWins,trackedWinsWithoutValue:wins.filter(w=>!validValue(w.value_at_win)).length,
    openQuoteCount:pipeline.filter(q=>q.status==='open').length,
    repliedQuoteCount:pipeline.filter(q=>q.status==='replied').length,
    pipelineValue:roundMoney(pipeline.reduce((total,q)=>total+(validValue(q.value)?q.value:0),0)),
    pipelineWithoutValue:pipeline.filter(q=>!validValue(q.value)).length,
    overdueQuoteCount:overdueQuotes,pendingApprovalQuoteCount:pendingApprovalQuotes.length,
    actionableQuoteCount:actionable.size,pendingApprovalLeadCount:pendingApprovalLeadRows.length,
    actionableLeadCount:actionableLeads.size,actionableTotal:actionable.size+actionableLeads.size
  };
  return {period,days,start,end,timeZone,currency,isSample:business.isSample,total:rows.length,stages,
    sources:Object.values(sources).sort((a,b)=>b.total-a.total),followUpsSent:sent,dueNow:due,
    medianFirstSendMinutes,firstSendCoverage:leadSendMinutes.length,revenue,callbacks,routing,
    rows:rows.map(r=>({id:r.id,name:r.name,service:r.service,source:r.source,stage:['won','lost'].includes(r.status)?r.status:r.stage,createdAt:r.created_at}))};
}
export function leadReportCsv(report:ReturnType<typeof leadReport>) {
  return [['Enquiry ID','Customer','Service','Source','Stage','Created at'],...report.rows.map(r=>[r.id,r.name,r.service,r.source,r.stage,r.createdAt])].map(r=>r.map(escapeSpreadsheetCell).join(',')).join('\r\n');
}

/** Shareable totals only: no customer IDs, names, addresses, details or free-text sources. */
export function leadSummaryCsv(report:ReturnType<typeof leadReport>) {
  const r=report.revenue;
  const rows:(string|number)[][]=[
    ['Metric','Value'],
    ['Period (rolling days)',report.days],['Start (UTC)',report.start],['End (UTC)',report.end],
    ['Workspace time zone',report.timeZone],['Workspace currency convention',report.currency],
    ['Sample workspace',report.isSample?'Yes — demo figures':'No'],
    ['New enquiries',report.total],['Accepted/sent follow-ups in period',report.followUpsSent],
    ['Tracked won quote count',r.trackedWonCount],['Tracked won quote value at transition',r.trackedWonValue],
    ['Wins with prior accepted/sent follow-up',r.associatedWonCount],['Associated won quote value',r.associatedWonValue],
    ['Wins with recorded reply after accepted follow-up (manual or provider)',r.recordedReplyWonCount],['Recorded-reply associated won quote value',r.recordedReplyWonValue],
    ['Wins with verified reply after accepted follow-up',r.confirmedReplyWonCount],['Confirmed-reply associated won quote value',r.confirmedReplyWonValue],
    ['Current previously won records without tracked transition (excluded; all dates)',r.untrackedWinsExcluded],
    ['Tracked wins without reliable monetary value',r.trackedWinsWithoutValue],
    ['Current open quotes',r.openQuoteCount],['Current replied quotes',r.repliedQuoteCount],
    ['Current unresolved pipeline value',r.pipelineValue],['Current unresolved quotes without reliable value',r.pipelineWithoutValue],
    ['Current overdue quotes needing review',r.overdueQuoteCount],['Current quotes awaiting approval',r.pendingApprovalQuoteCount],
    ['Unique current quotes needing review',r.actionableQuoteCount],['Current unconverted enquiries due',report.dueNow],
    ['Current unconverted enquiries awaiting approval',r.pendingApprovalLeadCount],
    ['Current active enquiries with no owner recorded',report.routing.unassigned],
    ['Current active enquiries with no email or manual callback schedule',report.routing.unscheduled],
    ['Unique current active enquiries needing routing review',report.routing.needsRouting],
    ['Routing review','Check ownership and next actions internally; missing schedules are not permission to send or call. These indicators may overlap with other review counts.'],
    ['Current manual callback reminders due',report.callbacks.due],
    ['Manual callback records: customer reached',report.callbacks.reached],
    ['Manual callback records: voicemail left',report.callbacks.voicemail],
    ['Manual callback records: no answer',report.callbacks.noAnswer],
    ['Callback methodology','Manually recorded outcomes on enquiries in the period; counts are attempts, not verified calls, unique customers or evidence of revenue.'],
    ['Unique current unconverted enquiries needing review',r.actionableLeadCount],
    ['Total current records needing review (quotes and leads)',r.actionableTotal],
    ['Median minutes from enquiry to first accepted/sent follow-up',report.medianFirstSendMinutes??'Not measured'],
    ['New enquiries with recorded first accepted/sent follow-up',report.firstSendCoverage],
    ['New enquiries without recorded first accepted/sent follow-up',report.total-report.firstSendCoverage],
    ['Method','Current won quotes with a recorded status transition during the period; value and send/reply evidence captured at that transition. The recorded date is when Ledger observed the status change, not necessarily the actual sale date. Imported or historical already-won records lack a reliable snapshot and are excluded.'],
    ['Association','A matching-recipient Resend/SMTP accepted send occurred before the recorded win; recorded replies include manual records, while verified replies are matched to a provider-confirmed callback and send. No causal attribution, actual revenue, margin or profit is established.'],
    ['Pipeline','Current open/replied quote values are estimates, not guaranteed revenue; due counts indicate review, not approval or permission to send.'],
    ['Response coverage','First recorded accepted/sent email only; manual calls, messages and unrecorded replies are not measured.'],
  ];
  return rows.map(row=>row.map(escapeSpreadsheetCell).join(',')).join('\r\n');
}
