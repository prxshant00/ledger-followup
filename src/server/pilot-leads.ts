import type { AppDatabase } from './db.js';
import { logQuoteEvent } from './db.js';
import { isValidEmail, normalizeEmail, isValidPhone, normalizePhone, findDuplicateQuote } from './csv.js';
import { fireQuoteWorkflow } from './pilot-workflows.js';
import { digest, emitPilotEvent, iso, recordReply, stopContact, pilotNotice } from './pilot-core.js';

const stages = ['new','contacted','quoted','follow_up_required','won','lost'] as const;
const openStates = "('queued','simulated','awaiting_approval','approved','retry')";
type Result = {status:number;body:unknown};
const bad = (error:string, status=400):Result => ({status,body:{error}});
const leadQuery = `SELECT q.*,l.location,l.stage,l.owner,l.due_at,l.converted,l.hot,
  l.created_at AS lead_created_at,l.updated_at AS lead_updated_at,
  EXISTS(SELECT 1 FROM suppressions s WHERE s.business_id=q.business_id
    AND s.contact_type='email' AND s.contact_value=lower(q.email)) AS suppressed
  FROM pilot_leads l JOIN quotes q ON q.id=l.quote_id AND q.business_id=l.business_id WHERE l.business_id=?`;
const find = (db:AppDatabase,b:number,id:number) =>
  db.prepare(leadQuery+' AND l.quote_id=?').get(b,id) as any;
const present = (r:any) => ({id:r.id,name:r.name,email:r.email || '',phone:r.phone || '',service:r.service,source:r.source,details:r.notes,location:r.location,stage:r.status==='won'||r.status==='lost'?r.status:r.stage,owner:r.owner,dueAt:r.due_at,consent:!!r.consent,hot:!!r.hot,converted:!!r.converted,suppressed:!!r.suppressed,quoteValue:r.value,createdAt:r.lead_created_at,updatedAt:r.lead_updated_at});
export function getLeads(db:AppDatabase,b:number) {
  return (db.prepare(leadQuery+' ORDER BY l.created_at DESC,l.quote_id DESC').all(b) as any[]).map(present);
}
export function getLead(db:AppDatabase,b:number,id:number):Result {
  const r=find(db,b,id); return r ? {status:200,body:present(r)} : bad('Enquiry not found.',404);
}
function validate(v:any,partial:boolean):string|null {
  if (!v || typeof v!=='object' || Array.isArray(v)) return 'A JSON object is required.';
  const keys=['name','email','phone','service','source','details','location','stage','owner','dueAt','consent','hot','externalId','quoteValue'];
  if (Object.keys(v).some(k=>!keys.includes(k))) return 'Unknown enquiry field.';
  for (const k of ['name','service','source']) if ((!partial || k in v) && (typeof v[k]!=='string' || !v[k].trim() || v[k].length>200)) return 'Invalid '+k+'.';
  for (const k of ['email','phone','details','location','owner','externalId']) if (k in v && (typeof v[k]!=='string' || v[k].length>(k==='details'?10000:254))) return 'Invalid '+k+'.';
  if (v.email?.trim() && !isValidEmail(v.email.trim())) return 'Invalid email.';
  if (v.phone?.trim() && (!/^[+\d\s().-]+$/.test(v.phone.trim()) || !isValidPhone(v.phone))) return 'Invalid phone.';
  if (!partial && !v.email?.trim() && !v.phone?.trim()) return 'An email or phone number is required.';
  if ('stage' in v && !stages.includes(v.stage)) return 'Invalid stage.';
  if ('quoteValue' in v && (typeof v.quoteValue!=='number' || !Number.isFinite(v.quoteValue) || v.quoteValue<0 || v.quoteValue>100000000)) return 'Invalid quote value.';
  for (const k of ['consent','hot']) if (k in v && typeof v[k]!=='boolean') return 'Invalid '+k+'.';
  if ('dueAt' in v && v.dueAt!==null && (typeof v.dueAt!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(v.dueAt) || !Number.isFinite(Date.parse(v.dueAt)))) return 'dueAt must include a time zone.';
  return null;
}
function cancel(db:AppDatabase,b:number,id:number,reason:string) {
  db.prepare("UPDATE pilot_deliveries SET state='blocked',error=?,updated_at=? WHERE business_id=? AND quote_id=? AND state IN "+openStates).run(reason,iso(),b,id);
}
export function createLead(db:AppDatabase,b:number,v:any):Result {
  const error=validate(v,false); if(error) return bad(error);
  const email=v.email?.trim()?normalizeEmail(v.email):null;
  const phone=normalizePhone(v.phone);
  if (!email && !phone) return bad('An email or phone number is required.');
  if (v.consent && !email) return bad('Email consent requires a valid email address.');
  const fingerprint=v.externalId?.trim() ? 'external:'+v.externalId.trim() : 'contact:'+JSON.stringify([email,phone?.replace(/\D/g,''),v.service.trim().toLowerCase()]);
  const dedup='lead:'+digest(fingerprint);
  if (db.prepare('SELECT 1 FROM quotes WHERE business_id=? AND dedup_key=?').get(b,dedup)) return bad('This enquiry already exists.',409);
  const at=iso(), stage=v.stage || 'new';
  if (stage!=='new') return bad('New enquiries must start in the new stage.');
  const insert=db.prepare("INSERT INTO quotes(business_id,name,email,phone,service,quote_date,value,status,consent,preferred_channel,dedup_key,notes,external_id,source,created_at,updated_at) VALUES (?,?,?,?,?,?,0,'open',?,'email',?,?,?,?,?,?)")
    .run(b,v.name.trim(),email,phone,v.service.trim(),at.slice(0,10),v.consent?1:0,dedup,v.details || '',v.externalId || null,v.source.trim(),at,at);
  const id=Number(insert.lastInsertRowid);
  const due=v.dueAt ? new Date(v.dueAt).toISOString() : null;
  db.prepare('INSERT INTO pilot_leads(quote_id,business_id,location,stage,owner,due_at,converted,hot,created_at,updated_at) VALUES (?,?,?,?,?,?,0,?,?,?)')
    .run(id,b,v.location || '',stage,v.owner || '',due,v.hot?1:0,at,at);
  logQuoteEvent(db,b,id,'created','Enquiry received via '+v.source.trim(),at);
  pilotNotice(db,b,'new_enquiry',String(id),id);
  if(v.hot) emitPilotEvent(db,b,'hot_lead',{leadId:id});
  if(due) emitPilotEvent(db,b,'follow_up_scheduled',{leadId:id,dueAt:due});
  fireQuoteWorkflow(db,b,id,'lead_created');
  return {status:201,body:present(find(db,b,id))};
}
export function updateLead(db:AppDatabase,b:number,id:number,v:any):Result {
  const r=find(db,b,id); if(!r) return bad('Enquiry not found.',404);
  const error=validate(v,true); if(error) return bad(error);
  if (r.converted && v.stage && !['quoted','won','lost'].includes(v.stage)) return bad('Converted enquiries must be managed as quotes.');
  const email='email' in v?normalizeEmail(v.email):r.email;
  const phone='phone' in v?normalizePhone(v.phone):r.phone;
  const contactChanged=email!==r.email || phone!==r.phone;
  if (!email && !phone) return bad('An email or phone number is required.');
  if (!('consent' in v) && (contactChanged || (!email && r.consent))) v={...v,consent:false};
  const consent='consent' in v?v.consent:Boolean(r.consent);
  if (consent && (!email || !isValidEmail(email))) return bad('Email consent requires a valid email address.');
  if ('externalId' in v) return bad('External ID cannot be changed.');
  if ('quoteValue' in v && v.stage!=='quoted') return bad('Quote value requires the quoted stage.');
  if (v.stage==='quoted' && !r.converted && !('quoteValue' in v)) return bad('Quote value is required when converting an enquiry.');
  if (v.stage==='quoted' && !r.converted && findDuplicateQuote(db,b,
    email,phone,iso().slice(0,10),v.service ?? r.service,id))
    return bad('A matching quote already exists.',409);
  const at=iso();
  const fields:Record<string,string>={name:'name',email:'email',phone:'phone',service:'service',source:'source',details:'notes',consent:'consent'};
  for (const [key,col] of Object.entries(fields)) if(key in v) {
    const value=key==='consent'?Number(v[key]):key==='email'?email:key==='phone'?phone:v[key];
    db.prepare('UPDATE quotes SET '+col+'=?,updated_at=? WHERE business_id=? AND id=?').run(value,at,b,id);
  }
  const previousStage=['won','lost'].includes(r.status)?r.status:r.stage;
  const stage=v.stage || previousStage;
  const converted=!!r.converted || stage==='quoted';
  const due='dueAt' in v ? (v.dueAt ? new Date(v.dueAt).toISOString() : null) : r.due_at;
  const terminal=['won','lost','quoted'].includes(stage);
  if (('stage' in v && terminal) || 'dueAt' in v || 'email' in v || 'phone' in v || 'consent' in v || 'name' in v || 'service' in v) {
    cancel(db,b,id,'Enquiry updated; review required');
    db.prepare('UPDATE pilot_leads SET revision=revision+1 WHERE business_id=? AND quote_id=?').run(b,id);
  }
  db.prepare('UPDATE pilot_leads SET location=?,stage=?,owner=?,due_at=?,converted=?,hot=?,updated_at=? WHERE business_id=? AND quote_id=?')
    .run(v.location ?? r.location,stage,v.owner ?? r.owner,terminal?null:due,converted?1:0,'hot' in v?Number(v.hot):r.hot,at,b,id);
  if (stage==='quoted' && !r.converted) db.prepare("UPDATE quotes SET quote_date=?,value=?,status='open',last_sent_step=NULL,updated_at=? WHERE business_id=? AND id=?").run(at.slice(0,10),v.quoteValue,at,b,id);
  if ('dueAt' in v && due && !terminal && r.status==='replied') db.prepare("UPDATE quotes SET status='open',updated_at=? WHERE business_id=? AND id=?").run(at,b,id);
  if (stage!==previousStage) {
    const status=stage==='won'?'won':stage==='lost'?'lost':stage==='quoted'||['won','lost'].includes(r.status)?'open':r.status;
    db.prepare('UPDATE quotes SET status=?,updated_at=? WHERE business_id=? AND id=?').run(status,at,b,id);
    logQuoteEvent(db,b,id,'status_changed','Enquiry moved to '+stage.replaceAll('_',' '),at);
    if(stage==='won') { emitPilotEvent(db,b,'won',{leadId:id}); fireQuoteWorkflow(db,b,id,'quote_won'); }
  }
  if (stage==='quoted' && !r.converted) fireQuoteWorkflow(db,b,id,'quote_created');
  if(v.hot && !r.hot) emitPilotEvent(db,b,'hot_lead',{leadId:id});
  if ('dueAt' in v && due && !terminal) logQuoteEvent(db,b,id,'followup_scheduled','Follow-up scheduled for '+due,at);
  if ('dueAt' in v && due && !terminal) emitPilotEvent(db,b,'follow_up_scheduled',{leadId:id,dueAt:due});
  return {status:200,body:present(find(db,b,id))};
}
export function leadTimeline(db:AppDatabase,b:number,id:number):Result {
  if(!find(db,b,id)) return bad('Enquiry not found.',404);
  return {status:200,body:db.prepare('SELECT id,event_type AS type,summary,CASE WHEN event_type=\'customer_replied\' THEN details END AS reply,created_at AS createdAt FROM quote_events WHERE business_id=? AND quote_id=? ORDER BY id DESC LIMIT 50').all(b,id)};
}
export function leadAction(db:AppDatabase,b:number,id:number,action:'reply'|'opt-out'|'note',body:any):Result {
  const r=find(db,b,id); if(!r) return bad('Enquiry not found.',404);
  if(action==='reply') {
    if(typeof body?.body!=='string' || !body.body.trim() || body.body.length>10000) return bad('A reply body is required.');
    recordReply(db,b,id,body.body);
    db.prepare("UPDATE pilot_leads SET stage=CASE WHEN converted=0 AND stage NOT IN ('won','lost') THEN 'follow_up_required' ELSE stage END,due_at=NULL,updated_at=? WHERE business_id=? AND quote_id=?").run(iso(),b,id);
  } else if(action==='note') {
    if(typeof body?.body!=='string' || !body.body.trim() || body.body.length>1000) return bad('A note of up to 1,000 characters is required.');
    logQuoteEvent(db,b,id,'note',body.body.trim(),iso());
  } else {
    if(!r.email) return bad('This enquiry has no email.');
    stopContact(db,b,r.email,'Enquiry opt-out');
    db.prepare('UPDATE pilot_leads SET due_at=NULL,updated_at=? WHERE business_id=? AND quote_id=?').run(iso(),b,id);
  }
  return getLead(db,b,id);
}

