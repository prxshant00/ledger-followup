import type { AppDatabase } from './db.js';
import { escapeSpreadsheetCell,isValidDateYYYYMMDD } from './csv.js';
import type {PlannedQuoteReview} from '../shared/quote-review-plan.js';
import { mapBusinessRow, isPersonSuppressed } from './scheduler.js';
import { daysBetweenDateStrings,getLocalDateAndTime } from './time.js';
import { liveReady } from './pilot-core.js';
import { recoveryReasons,type RecoveryDesk,type RecoveryItem,type RecoveryReason } from '../shared/recovery-desk.js';

const threshold=15; // Elapsed clock time, not a contractual or working-hours SLA.
const minutes=(from:string|null,now:number)=>{
  const value=from?Date.parse(from):NaN;
  return Number.isFinite(value)&&value<=now?Math.floor((now-value)/60000):null;
};
const priorityReasons=new Set<RecoveryReason>(['new_waiting','callback_due','customer_replied','approval_waiting','followup_due','quote_review_due']);
const rank:RecoveryReason[]=['customer_replied','new_waiting','callback_due','approval_waiting','quote_review_due','followup_due','closeout_review','no_owner','no_next_action'];
type Row={id:number;name:string;service:string;status:string;email:string|null;phone:string|null;consent:number;
  preferred_channel:string;quote_date:string;value:number;created_at:string;last_sent_at:string|null;
  lead_id:number|null;converted:number|null;stage:string|null;owner:string|null;due_at:string|null;callback_due_at:string|null;lead_created_at:string|null;hot:number|null;
  plan_owner:string|null;review_date:string|null;plan_needs_review:number|null;
  pending:number;reached:number;first_sent_jd:number|null;last_sent_jd:number|null;};

export function recoveryDesk(db:AppDatabase,b:number,now=new Date()):RecoveryDesk {
  const businessRow=db.prepare('SELECT * FROM businesses WHERE id=?').get(b);
  if(!businessRow)throw Error('Business not found.');
  const business=mapBusinessRow(businessRow), end=now.toISOString(), clock=now.getTime();
  const local=getLocalDateAndTime(now,business.timeZone);
  const rows=db.prepare(`SELECT q.id,q.name,q.service,q.status,q.email,q.phone,q.consent,q.preferred_channel,q.quote_date,q.value,q.created_at,q.last_sent_at,
    l.quote_id lead_id,l.converted,l.stage,l.owner,l.due_at,l.callback_due_at,l.created_at lead_created_at,l.hot,
    p.owner plan_owner,p.review_date,p.needs_review plan_needs_review,
    EXISTS(SELECT 1 FROM pilot_deliveries d WHERE d.business_id=q.business_id AND d.quote_id=q.id AND d.state='awaiting_approval') pending,
    EXISTS(SELECT 1 FROM quote_events e WHERE e.business_id=q.business_id AND e.quote_id=q.id AND e.event_type='manual_callback_reached'
      AND julianday(e.created_at)>=julianday(l.created_at) AND julianday(e.created_at)<=julianday(?)) reached,
    (SELECT MIN(julianday(o.sent_at)) FROM outbox_messages o WHERE o.business_id=q.business_id AND o.quote_id=q.id AND o.status='sent' AND o.delivery_mode IN ('smtp','resend') AND o.channel='email'
      AND lower(o.recipient)=lower(q.email) AND julianday(o.sent_at)>=julianday(l.created_at) AND julianday(o.sent_at)<=julianday(?)) first_sent_jd,
    (SELECT MAX(julianday(o.sent_at)) FROM outbox_messages o WHERE o.business_id=q.business_id AND o.quote_id=q.id AND o.status='sent' AND o.delivery_mode IN ('smtp','resend') AND o.channel='email'
      AND lower(o.recipient)=lower(q.email) AND julianday(o.sent_at)<=julianday(?)) last_sent_jd
    FROM quotes q LEFT JOIN pilot_leads l ON l.business_id=q.business_id AND l.quote_id=q.id
    LEFT JOIN pilot_quote_review_plans p ON p.business_id=q.business_id AND p.quote_id=q.id
    WHERE q.business_id=? AND q.status IN ('open','replied')`).all(end,end,end,b) as unknown as Row[];
  const steps=db.prepare(`SELECT o.quote_id,o.step_number FROM outbox_messages o JOIN quotes q ON q.business_id=o.business_id AND q.id=o.quote_id
    WHERE o.business_id=? AND o.status='sent' AND o.delivery_mode IN ('smtp','resend') AND o.channel='email'
      AND lower(o.recipient)=lower(q.email) AND julianday(o.sent_at)<=julianday(?)`).all(b,end) as {quote_id:number;step_number:number}[];
  const used=new Map<number,Set<number>>();
  for(const s of steps){if(!used.has(s.quote_id))used.set(s.quote_id,new Set());used.get(s.quote_id)!.add(s.step_number);}
  const items:RecoveryItem[]=[];
  const plannedQuoteReviews:PlannedQuoteReview[]=[];
  const counts=Object.fromEntries(rank.map(r=>[r,0])) as Record<RecoveryReason,number>;
  for(const row of rows){
    const isLead=row.lead_id!==null&&!row.converted;
    if(isLead&&['won','lost','quoted'].includes(row.stage??''))continue;
    const reasons:RecoveryReason[]=[];
    const age=minutes(isLead?row.lead_created_at:row.created_at,clock);
    const hasPlan=!isLead&&Boolean(row.review_date);
    const futureReview=hasPlan&&row.plan_needs_review!==1&&isValidDateYYYYMMDD(row.review_date!)&&row.review_date!>local.dateStr;
    if(row.status==='replied'&&!futureReview)reasons.push('customer_replied');
    if(hasPlan&&!futureReview)reasons.push('quote_review_due');
    if(row.status==='open'&&row.pending)reasons.push('approval_waiting');
    if(isLead){
      if(row.status==='open'&&row.stage==='new'&&age!==null&&age>=threshold&&!row.reached&&row.first_sent_jd===null)reasons.push('new_waiting');
      if(minutes(row.callback_due_at,clock)!==null)reasons.push('callback_due');
      if(row.status==='open'&&minutes(row.due_at,clock)!==null)reasons.push('followup_due');
      if(!row.owner?.trim())reasons.push('no_owner');
      if(!row.due_at&&!row.callback_due_at&&!row.pending&&row.status!=='replied')reasons.push('no_next_action');
    }else if(row.status==='open'){
      const next=business.followUpDays.findIndex((_,i)=>!used.get(row.id)?.has(i+1));
      const ageDays=daysBetweenDateStrings(row.quote_date,local.dateStr);
      const last=minutes(row.last_sent_at,clock);
      if(next>=0&&Number.isFinite(ageDays)&&ageDays>=business.followUpDays[next]&&(!row.last_sent_at||(last!==null&&last>=business.minGapDays*1440))) {
        reasons.push('followup_due');
      }else if(!futureReview&&next<0&&business.followUpDays.length>0&&row.last_sent_jd!==null&&
        clock-((row.last_sent_jd-2440587.5)*86400000)>=7*86400000){
        reasons.push('closeout_review');
      }
    }
    const value=!isLead&&Number.isFinite(row.value)&&row.value>0&&row.value<=100000000?row.value:null;
    if(futureReview)plannedQuoteReviews.push({id:row.id,name:row.name,service:row.service,owner:row.plan_owner??'',reviewDate:row.review_date!,quoteValue:value,alsoFlagged:reasons.length>0});
    if(!reasons.length)continue;
    reasons.sort((a,b)=>rank.indexOf(a)-rank.indexOf(b));
    reasons.forEach(r=>counts[r]++);
    const suppressed=isPersonSuppressed(db,b,row.email,row.phone);
    const contact=suppressed?'suppressed':row.email&&row.consent&&row.preferred_channel!=='sms'?'email_permission_recorded':'no_email_permission';
    const nextAction=contact==='suppressed'?'Do not contact. Review the record internally and reconcile its status.':recoveryReasons[reasons[0]].action;
    items.push({id:row.id,kind:isLead?'enquiry':'quote',name:row.name,service:row.service,owner:(isLead?row.owner:row.plan_owner||row.owner)??'',reasons,
      priority:reasons.some(r=>priorityReasons.has(r))?'review_now':'review_next',ageMinutes:age,
      quoteValue:value,contact,nextAction});
  }
  items.sort((a,b)=>rank.indexOf(a.reasons[0])-rank.indexOf(b.reasons[0])||
    (b.quoteValue??0)-(a.quoteValue??0)||(b.ageMinutes??-1)-(a.ageMinutes??-1)||a.id-b.id);
  plannedQuoteReviews.sort((a,b)=>a.reviewDate.localeCompare(b.reviewDate)||a.id-b.id);
  const quotes=items.filter(i=>i.kind==='quote');
  const totals={records:items.length,enquiries:items.length-quotes.length,quotes:quotes.length,
    reviewNow:items.filter(i=>i.priority==='review_now').length,
    pricedQuoteValue:Math.round(quotes.reduce((n,i)=>n+(i.quoteValue??0),0)*100)/100,unpricedQuotes:quotes.filter(i=>i.quoteValue===null).length};
  return {asOf:end,timezone:business.timeZone,sample:business.isSample,paused:business.isPaused,
    liveDelivery:liveReady()&&Boolean(db.prepare('SELECT live FROM pilot_settings WHERE business_id=?').get(b)?.live)&&!business.isPaused,
    reviewThresholdMinutes:threshold,items,plannedQuoteReviews,totals,counts};
}
/** Aggregate only: safe to share with the owner as a sales-process audit. */
export function recoveryDeskCsv(d:RecoveryDesk){
  return [['Metric','Value'],['Snapshot at (UTC)',d.asOf],['Workspace time zone',d.timezone],['Sample workspace',d.sample?'Yes':'No'],
    ['Unique records needing review',d.totals.records],['Enquiries',d.totals.enquiries],['Quotes',d.totals.quotes],
    ['Review now',d.totals.reviewNow],['Current quoted value needing review (workspace currency convention)',d.totals.pricedQuoteValue],
    ['Quotes without a positive recorded value',d.totals.unpricedQuotes],['Future internal quote reviews (may overlap with other flags)',d.plannedQuoteReviews.length],...Object.entries(d.counts).map(([k,v])=>[recoveryReasons[k as RecoveryReason].label,v]),
    ['Method','Reasons can overlap. Values are existing quote estimates counted once, not losses, recovered revenue, forecasts or permission to contact.'],
    ['Response review','New open enquiry, at least '+d.reviewThresholdMinutes+' elapsed minutes and no recorded matching accepted email or reached callback. Contact outside Ledger may be unrecorded.'],
    ['Safety','A review is an internal task. A future plan postpones only reply and closeout review, not existing customer delivery schedules or approval flags. New replies or material changes return it to review. Suppression and consent rules remain in force.']].map(row=>row.map(escapeSpreadsheetCell).join(',')).join('\r\n');
}
