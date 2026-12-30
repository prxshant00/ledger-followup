import type { Express, Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { getLeads, getLead, createLead, updateLead, leadAction, leadTimeline } from './pilot-leads.js';
import { activeAiModel, aiConfigured, suggestEnquiry } from './pilot-ai.js';
import {
  createVisualWorkflow,
  deleteVisualWorkflow,
  executeVisualWorkflow,
  initVisualWorkflows,
  listVisualWorkflows,
  triggerVisualWorkflowsForEvent,
  updateVisualWorkflow,
} from './pilot-workflows.js';
import {
  clearAgentMessages,
  getAgentContext,
  initPilotAgent,
  listAgentMessages,
  runAutomationAgent,
} from './pilot-agent.js';
import {
  exportOnboardingPack,
  listBlueprints,
  provisionClient,
} from './pilot-onboarding.js';
import {
  callZapierMcpTool,
  getZapierConfig,
  initPilotZapier,
  listZapierMcpTools,
  saveZapierConfig,
} from './pilot-zapier.js';
import { leadReport, leadReportCsv } from './pilot-lead-report.js';
import { allowedWebhookUrl } from './webhook-transport.js';
import type { AppDatabase } from './db.js';
import { logQuoteEvent, createAlert } from './db.js';
import { isValidEmail, isValidDateYYYYMMDD, buildDedupKey, normalizeEmail } from './csv.js';
import { digest, randomToken, iso, initPilot, limit, encryptSecret, liveReady, verifyResend, emitPilotEvent, stopContact, recordReply, runPilotScheduler, flushPilotEvents } from './pilot-core.js';
import { isPersonSuppressed } from './scheduler.js';

type RawRequest = Request & {rawBody?:string; businessId?:number};
const same = (a:string,b:string) => crypto.timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)));
const validId = (v:unknown) => typeof v === 'string' && /^[1-9]\d*$/.test(v) && Number.isSafeInteger(Number(v));
const businessExists = (db:AppDatabase,id:number) => Boolean(db.prepare('SELECT 1 FROM businesses WHERE id=?').get(id));
const quoteFor = (db:AppDatabase,b:number,q:number) => db.prepare('SELECT * FROM pilot_visible_quotes WHERE business_id=? AND id=?').get(b,q) as any;
const emailFrom = (value:unknown) => typeof value === 'string' ? (value.match(/<([^<>]+)>/)?.[1] || value).trim().toLowerCase() : '';
function cookie(req:Request) {
  return (req.headers.cookie || '').split(';').map(x=>x.trim()).find(x=>x.startsWith('ledger_session='))?.slice(15) || '';
}
function originAllowed(req:Request) {
  const origin = req.get('origin');
  if (!origin) return false;
  try {
    const u = new URL(origin);
    const publicOrigin = process.env.LEDGER_PUBLIC_URL ? new URL(process.env.LEDGER_PUBLIC_URL).origin : '';
    return origin === publicOrigin || (!publicOrigin && ['localhost','127.0.0.1'].includes(u.hostname) && ['http:','https:'].includes(u.protocol));
  } catch { return false; }
}
function secureCookie() { return process.env.NODE_ENV === 'production' || process.env.LEDGER_PUBLIC_URL?.startsWith('https://'); }
function signedIn(db:AppDatabase,req:Request) {
  const token = cookie(req);
  return Boolean(token && db.prepare('SELECT 1 FROM pilot_sessions WHERE hash=? AND expires>?').get(digest(token),Date.now()));
}
function fail(res:Response,status:number,error:string) { return res.status(status).json({error}); }
function idempotent(db:AppDatabase,req:RawRequest,res:Response,operation:()=>{status:number;body:unknown}) {
  const key = req.get('Idempotency-Key') || '';
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) return fail(res,400,'A valid Idempotency-Key is required.');
  const b = req.businessId!;
  const hash = digest(req.method + ' ' + req.path + ' ' + JSON.stringify(req.body ?? {}));
  db.exec('BEGIN IMMEDIATE');
  try {
    const previous = db.prepare('SELECT * FROM pilot_requests WHERE business_id=? AND key=?').get(b,key) as any;
    if (previous) {
      db.exec('COMMIT');
      return previous.hash === hash ? res.status(previous.status).json(JSON.parse(previous.body)) : fail(res,409,'Idempotency key was used for a different request.');
    }
    const result = operation();
    if (result.status >= 400) { db.exec('ROLLBACK'); return res.status(result.status).json(result.body); }
    db.prepare('INSERT INTO pilot_requests(business_id,key,hash,status,body,created_at) VALUES (?,?,?,?,?,?)').run(b,key,hash,result.status,JSON.stringify(result.body),iso());
    db.exec('COMMIT');
    return res.status(result.status).json(result.body);
  } catch (e) { db.exec('ROLLBACK'); console.error('[pilot API]',e instanceof Error ? e.message : 'request failed'); return fail(res,500,'Request could not be completed.'); }
}
function validateQuote(body:any,partial:boolean):string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'A JSON object is required.';
  const allowed = ['name','email','phone','service','quoteDate','value','consent','externalId','source','notes','hot'];
  if (Object.keys(body).some(k=>!allowed.includes(k))) return 'Unknown quote field.';
  for (const k of ['name','service']) if ((!partial || k in body) && (typeof body[k] !== 'string' || !body[k].trim() || body[k].length>200)) return 'Invalid ' + k + '.';
  if ((!partial || 'quoteDate' in body) && (typeof body.quoteDate !== 'string' || !isValidDateYYYYMMDD(body.quoteDate))) return 'Invalid quoteDate.';
  if ('email' in body && (typeof body.email !== 'string' || body.email.length>254 || !isValidEmail(body.email))) return 'Invalid email.';
  for (const k of ['phone','externalId','source','notes']) if (k in body && (typeof body[k] !== 'string' || body[k].length>(k==='notes'?10000:200))) return 'Invalid ' + k + '.';
  if ('value' in body && (typeof body.value !== 'number' || !Number.isFinite(body.value) || body.value<0 || body.value>100000000)) return 'Invalid value.';
  for (const k of ['consent','hot']) if (k in body && typeof body[k] !== 'boolean') return 'Invalid ' + k + '.';
  return null;
}
function clientIp(req:Request) {
  const peer = req.socket?.remoteAddress || '';
  const isLoopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  const cfIp = (req.get('cf-connecting-ip') || '').trim();
  if (isLoopback && cfIp && net.isIP(cfIp)) return cfIp;
  return req.ip || peer || 'unknown';
}
export function installPilot(app:Express,db:AppDatabase) {
  initPilot(db);
  initVisualWorkflows(db);
  initPilotAgent(db);
  initPilotZapier(db);
  app.get('/api/pilot/session',(req,res)=>res.json({authenticated:signedIn(db,req),configured:Boolean(process.env.LEDGER_ADMIN_PASSWORD && process.env.LEDGER_ADMIN_PASSWORD.length>=12)}));
  app.post('/api/pilot/login',(req,res)=>{
    if (!originAllowed(req)) return fail(res,403,'Invalid origin.');
    if (!limit(db,'login:' + clientIp(req),10,300)) return fail(res,429,'Too many attempts. Try again later.');
    const password = process.env.LEDGER_ADMIN_PASSWORD || '';
    if (password.length<12) return fail(res,503,'Administrator password is not configured.');
    if (typeof req.body?.password !== 'string' || req.body.password.length>1024 || !same(req.body.password,password)) return fail(res,401,'Invalid password.');
    const token = randomToken();
    db.prepare('INSERT INTO pilot_sessions(hash,expires) VALUES (?,?)').run(digest(token),Date.now()+8*3600000);
    res.cookie('ledger_session',token,{httpOnly:true,secure:!!secureCookie(),sameSite:'strict',maxAge:8*3600000,path:'/'});
    return res.json({ok:true});
  });
  app.post('/api/pilot/logout',(req,res)=>{
    if (!originAllowed(req)) return fail(res,403,'Invalid origin.');
    db.prepare('DELETE FROM pilot_sessions WHERE hash=?').run(digest(cookie(req)));
    res.clearCookie('ledger_session',{path:'/'}); return res.json({ok:true});
  });
  app.get('/api/health',(_req,res)=>res.json({ok:true}));
  app.get('/unsubscribe/:token',(req,res)=>{
    if (!/^[A-Za-z0-9_-]{43}$/.test(req.params.token)) return res.status(404).send('Link not found.');
    res.type('html').send('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Unsubscribe</title><h1>Stop follow-ups</h1><form method="post"><button type="submit">Unsubscribe</button></form></html>');
  });
  app.post('/unsubscribe/:token',(req,res)=>{
    const d = db.prepare("SELECT d.business_id,json_extract(d.payload,'$.to') AS email FROM pilot_deliveries d WHERE d.token=?").get(req.params.token) as any;
    if (!d?.email) return res.status(404).send('Link not found.');
    stopContact(db,d.business_id,d.email,'Unsubscribed');
    return res.type('text').send('You have been unsubscribed from follow-ups.');
  });
  app.post('/api/provider/resend',async (req:RawRequest,res)=>{
    const secret = process.env.RESEND_WEBHOOK_SECRET || '';
    if (!verifyResend(req.rawBody || '',req.headers,secret)) return fail(res,401,'Invalid signature.');
    const eventId = String(req.headers['svix-id']);
    if (db.prepare('SELECT 1 FROM pilot_provider_events WHERE id=? AND state=?').get(eventId,'done')) return res.json({ok:true,duplicate:true});
    const event = req.body;
    if (!event || typeof event.type !== 'string' || !event.data) return fail(res,400,'Invalid event.');
    try {
      let received:any = null;
      if (event.type === 'email.received') {
        const id = event.data.email_id;
        if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) return fail(res,400,'Invalid email ID.');
        const r = await fetch('https://api.resend.com/emails/receiving/' + id,{headers:{Authorization:'Bearer ' + process.env.RESEND_API_KEY},signal:AbortSignal.timeout(10000)});
        if (!r.ok) throw new Error('Receiving API failed');
        received = await r.json();
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        if (db.prepare('SELECT 1 FROM pilot_provider_events WHERE id=? AND state=?').get(eventId,'done')) { db.exec('COMMIT'); return res.json({ok:true,duplicate:true}); }
        const data = event.data;
        if (event.type === 'email.received' && received) {
          const recipients = Array.isArray(received.to) ? received.to : Array.isArray(data.to) ? data.to : [];
          for (const recipient of recipients) {
            const address = String(recipient).match(/<([^<>]+)>/)?.[1] || String(recipient);
            const match = /^reply\+([a-z0-9_-]{43})@/i.exec(address);
            if (!match || address.split('@')[1]?.toLowerCase() !== (process.env.LEDGER_REPLY_DOMAIN || '').toLowerCase()) continue;
            const d = db.prepare('SELECT d.business_id,d.quote_id,q.email FROM pilot_deliveries d JOIN quotes q ON q.id=d.quote_id AND q.business_id=d.business_id WHERE d.token=?').get(match[1]) as any;
            if (d && emailFrom(received.from || data.from) === String(d.email).toLowerCase()) recordReply(db,d.business_id,d.quote_id,String(received.text || received.subject || 'Email reply').slice(0,10000));
          }
        } else if (['email.bounced','email.complained','email.suppressed','email.failed'].includes(event.type)) {
          const d = db.prepare('SELECT d.*,q.email FROM pilot_deliveries d JOIN quotes q ON q.id=d.quote_id AND q.business_id=d.business_id WHERE d.provider_id=?').get(String(data.email_id || '')) as any;
          if (!d && data.email_id) throw new Error('Provider delivery not yet recorded');
          if (d) {
            const recipient=JSON.parse(d.payload).to;
            if (recipient) stopContact(db,d.business_id,recipient,event.type);
            db.prepare("UPDATE pilot_deliveries SET state='failed',error=?,updated_at=? WHERE id=?").run(event.type,iso(),d.id);
            createAlert(db,d.business_id,d.quote_id,'send_failed','Email delivery failed','Follow-ups stopped after a provider failure.',iso());
            emitPilotEvent(db,d.business_id,'failed_send',{quoteId:d.quote_id,deliveryId:d.id,reason:event.type});
          }
        } else if (event.type === 'email.delivered') {
          db.prepare("UPDATE pilot_deliveries SET state='delivered',updated_at=? WHERE provider_id=? AND state='accepted'").run(iso(),String(data.email_id || ''));
        } else if (event.type === 'contact.updated' && data.unsubscribed === true && typeof data.email === 'string') {
          const audience=db.prepare('SELECT business_id FROM pilot_audiences WHERE audience_id=?').get(String(data.audience_id || '')) as any;
          if (audience) stopContact(db,audience.business_id,data.email,'Provider unsubscribe');
        }
        db.prepare('INSERT OR REPLACE INTO pilot_provider_events(id,state,created_at) VALUES (?,?,?)').run(eventId,'done',iso());
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return res.json({ok:true});
    } catch { console.error('[resend webhook] processing failed'); return fail(res,503,'Please retry.'); }
  });
  app.use('/api/v1',(req:RawRequest,res,next)=>{
    const key = /^Bearer (ldg_[A-Za-z0-9_-]{43})$/.exec(req.get('authorization') || '')?.[1];
    if (!key) return fail(res,401,'Bearer API key required.');
    const row = db.prepare('SELECT business_id,id FROM pilot_keys WHERE hash=? AND revoked=0').get(digest(key)) as any;
    if (!row) return fail(res,401,'Invalid API key.');
    if (!limit(db,'api:' + row.id,120)) { res.set('Retry-After','60'); return fail(res,429,'Rate limit exceeded.'); }
    req.businessId = row.business_id; next();
  });
  app.get('/api/v1/leads',(req:RawRequest,res)=>res.json(getLeads(db,req.businessId!)));
  app.get('/api/v1/leads/:id',(req:RawRequest,res)=>{
    if (!validId(req.params.id)) return fail(res,400,'Invalid enquiry ID.');
    const r=getLead(db,req.businessId!,Number(req.params.id)); return res.status(r.status).json(r.body);
  });
  app.post('/api/v1/leads',(req:RawRequest,res)=>idempotent(db,req,res,()=>{
    const r=createLead(db,req.businessId!,req.body);
    if (r.status===201) {
      triggerVisualWorkflowsForEvent(db,req.businessId!,'lead_created',{
        quoteId:(r.body as any).id,
        name:req.body?.name,
        service:req.body?.service,
        source:req.body?.source,
        value:Number(req.body?.value || 0),
        consent:Boolean(req.body?.consent),
        email:req.body?.email,
      });
    }
    return r;
  }));
  app.patch('/api/v1/leads/:id',(req:RawRequest,res)=>idempotent(db,req,res,()=>validId(req.params.id)?updateLead(db,req.businessId!,Number(req.params.id),req.body):{status:400,body:{error:'Invalid enquiry ID.'}}));
  app.post('/api/v1/leads/:id/:action',(req:RawRequest,res)=>idempotent(db,req,res,()=>{
    if (!validId(req.params.id) || (typeof req.params.action!=='string' || !['reply','opt-out','note'].includes(req.params.action))) return {status:400,body:{error:'Invalid enquiry action.'}};
    return leadAction(db,req.businessId!,Number(req.params.id),req.params.action as 'reply'|'opt-out'|'note',req.body);
  }));
  app.get('/api/v1/quotes/:id',(req:RawRequest,res)=>{
    if (!validId(req.params.id)) return fail(res,400,'Invalid quote ID.');
    const q=quoteFor(db,req.businessId!,Number(req.params.id)); return q ? res.json(q) : fail(res,404,'Quote not found.');
  });
  app.post('/api/v1/quotes',(req:RawRequest,res)=>idempotent(db,req,res,()=>{
    const error=validateQuote(req.body,false);
    if (error) return {status:400,body:{error}};
    const v=req.body, b=req.businessId!;
    const email=v.email ? normalizeEmail(v.email) : null;
    const dedup=buildDedupKey(email,v.phone || null,v.quoteDate,v.service);
    const existing=db.prepare('SELECT id FROM quotes WHERE business_id=? AND dedup_key=?').get(b,dedup) as any;
    if (existing) return {status:409,body:{error:'Quote already exists.',id:existing.id}};
    const at=iso();
    const inserted=db.prepare("INSERT INTO quotes(business_id,name,email,phone,service,quote_date,value,status,consent,preferred_channel,dedup_key,notes,external_id,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'open',?,'email',?,?,?,?,?,?)").run(b,v.name.trim(),email,v.phone || null,v.service.trim(),v.quoteDate,v.value || 0,v.consent?1:0,dedup,v.notes || '',v.externalId || null,v.source || 'api',at,at);
    const id=Number(inserted.lastInsertRowid);
    logQuoteEvent(db,b,id,'created','Quote created through API',at);
    if (v.hot) { db.prepare('INSERT INTO pilot_quote_flags(business_id,quote_id,hot) VALUES (?,?,1)').run(b,id); emitPilotEvent(db,b,'hot_lead',{quoteId:id}); }
    triggerVisualWorkflowsForEvent(db,b,'quote_created',{quoteId:id,name:v.name,service:v.service,source:v.source||'api',value:v.value||0,consent:Boolean(v.consent),email});
    return {status:201,body:{id}};
  }));
  app.patch('/api/v1/quotes/:id',(req:RawRequest,res)=>idempotent(db,req,res,()=>{
    if (!validId(req.params.id)) return {status:400,body:{error:'Invalid quote ID.'}};
    const b=req.businessId!, id=Number(req.params.id), q=quoteFor(db,b,id);
    if (!q) return {status:404,body:{error:'Quote not found.'}};
    const error=validateQuote(req.body,true); if (error) return {status:400,body:{error}};
    const fields:Record<string,string>={name:'name',email:'email',phone:'phone',service:'service',quoteDate:'quote_date',value:'value',consent:'consent',externalId:'external_id',source:'source',notes:'notes'};
    for (const [key,column] of Object.entries(fields)) if (key in req.body) {
      const val=key==='consent'?Number(req.body[key]):key==='email'?normalizeEmail(req.body[key]):req.body[key];
      db.prepare('UPDATE quotes SET ' + column + '=?,updated_at=? WHERE business_id=? AND id=?').run(val,iso(),b,id);
    }
    if ('hot' in req.body) {
      const previous=db.prepare('SELECT hot FROM pilot_quote_flags WHERE business_id=? AND quote_id=?').get(b,id) as any;
      db.prepare('INSERT INTO pilot_quote_flags(business_id,quote_id,hot) VALUES (?,?,?) ON CONFLICT(business_id,quote_id) DO UPDATE SET hot=excluded.hot').run(b,id,req.body.hot?1:0);
      if (req.body.hot && !previous?.hot) emitPilotEvent(db,b,'hot_lead',{quoteId:id});
    }
    logQuoteEvent(db,b,id,'updated','Quote updated through API',iso());
    return {status:200,body:{id}};
  }));
  app.post('/api/v1/quotes/:id/status',(req:RawRequest,res)=>idempotent(db,req,res,()=>{
    if (!validId(req.params.id) || !['won','lost'].includes(req.body?.status)) return {status:400,body:{error:'Valid quote ID and won or lost status required.'}};
    const b=req.businessId!, id=Number(req.params.id), q=quoteFor(db,b,id);
    if (!q) return {status:404,body:{error:'Quote not found.'}};
    if (q.status!==req.body.status) {
      db.prepare('UPDATE quotes SET status=?,updated_at=? WHERE business_id=? AND id=?').run(req.body.status,iso(),b,id);
      logQuoteEvent(db,b,id,'status_changed','Quote marked ' + req.body.status,iso());
      if (req.body.status==='won') emitPilotEvent(db,b,'won',{quoteId:id});
    }
    return {status:200,body:{id,status:req.body.status}};
  }));
  app.post('/api/v1/quotes/:id/reply',(req:RawRequest,res)=>idempotent(db,req,res,()=>{
    if (!validId(req.params.id) || typeof req.body?.body!=='string' || !req.body.body.trim() || req.body.body.length>10000) return {status:400,body:{error:'Valid quote ID and reply body required.'}};
    const b=req.businessId!, id=Number(req.params.id);
    if (!quoteFor(db,b,id)) return {status:404,body:{error:'Quote not found.'}};
    recordReply(db,b,id,req.body.body); return {status:200,body:{id}};
  }));
  app.post('/api/v1/quotes/:id/opt-out',(req:RawRequest,res)=>idempotent(db,req,res,()=>{
    if (!validId(req.params.id)) return {status:400,body:{error:'Invalid quote ID.'}};
    const b=req.businessId!, id=Number(req.params.id), q=quoteFor(db,b,id);
    if (!q?.email) return {status:404,body:{error:'Quote with email not found.'}};
    stopContact(db,b,q.email,'API opt-out'); return {status:200,body:{id}};
  }));
  app.use('/api',(req,res,next)=>{
    if (!signedIn(db,req)) return fail(res,401,'Administrator login required.');
    if (!['GET','HEAD','OPTIONS'].includes(req.method) && !originAllowed(req)) return fail(res,403,'Invalid origin.');
    const path = req.path;
    if (/^\/(webhooks|integrations|test-mode|n8n)(\/|$)/.test(path) ||
      (req.method!=='GET' && /\/(automation|workflows|auto-reply|simulate-reply|simulate-stop|send-reply|mock-fail-next)(\/|$)/.test(path)))
      return fail(res,403,'Legacy automation is disabled in pilot mode.');
    next();
  });
  app.get('/api/pilot/businesses/:id/leads/:leadId/timeline',(req,res)=>{
    if (!validId(req.params.id) || !validId(req.params.leadId)) return fail(res,404,'Enquiry not found.');
    const r=leadTimeline(db,Number(req.params.id),Number(req.params.leadId)); return res.status(r.status).json(r.body);
  });
  app.get('/api/pilot/businesses/:id/leads',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    return res.json(getLeads(db,b));
  });
  app.get('/api/pilot/businesses/:id/lead-report',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    const period=req.query.period || 'week';
    if (period!=='week' && period!=='month') return fail(res,400,'Period must be week or month.');
    const report=leadReport(db,b,period);
    if (req.query.format==='csv') {
      res.set('Content-Disposition','attachment; filename="enquiries-'+period+'.csv"');
      return res.type('text/csv').send(leadReportCsv(report));
    }
    return res.json(report);
  });
  const adminLeadWrite=(res:Response,operation:()=>{status:number;body:unknown})=>{
    db.exec('BEGIN IMMEDIATE');
    try { const r=operation(); db.exec(r.status>=400?'ROLLBACK':'COMMIT'); return res.status(r.status).json(r.body); }
    catch(e) { db.exec('ROLLBACK'); console.error('[lead workspace]',e instanceof Error?e.message:'write failed'); return fail(res,500,'Enquiry could not be saved.'); }
  };
  app.post('/api/pilot/businesses/:id/leads',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    return adminLeadWrite(res,()=>createLead(db,b,req.body));
  });
  app.patch('/api/pilot/businesses/:id/leads/:leadId',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !validId(req.params.leadId) || !businessExists(db,b)) return fail(res,404,'Enquiry not found.');
    return adminLeadWrite(res,()=>updateLead(db,b,Number(req.params.leadId),req.body));
  });
  app.post('/api/pilot/businesses/:id/leads/:leadId/suggest',async (req,res)=>{
    const b=Number(req.params.id);
    if (!validId(req.params.id) || !validId(req.params.leadId) || !businessExists(db,b)) return fail(res,404,'Enquiry not found.');
    if (req.body?.shareDetails!==true) return fail(res,400,'Confirm sharing service and enquiry notes.');
    if (!limit(db,'ai:'+b,10,60)) return fail(res,429,'AI request limit exceeded.');
    const result=await suggestEnquiry(db,b,Number(req.params.leadId));return res.status(result.status).json(result.body);
  });
  app.post('/api/pilot/businesses/:id/leads/:leadId/queue-draft',(req,res)=>{
    const b=Number(req.params.id), leadId=Number(req.params.leadId);
    if (!validId(req.params.id) || !validId(req.params.leadId) || !businessExists(db,b)) return fail(res,404,'Enquiry not found.');
    const subject=typeof req.body?.subject==='string'?req.body.subject.trim():'';
    const body=typeof req.body?.body==='string'?req.body.body.trim():'';
    if (!subject || subject.length>200 || !body || body.length>5000) return fail(res,400,'A draft subject (max 200 chars) and body (max 5,000 chars) are required.');
    return adminLeadWrite(res,()=>{
      const row=db.prepare('SELECT id,email,consent,status,service FROM quotes WHERE business_id=? AND id=?').get(b,leadId) as {id:number;email:string|null;consent:number;status:string;service:string}|undefined;
      if (!row) return {status:404,body:{error:'Enquiry not found.'}};
      if (row.status!=='open') return {status:400,body:{error:'Only open enquiries can queue a reply draft.'}};
      if (!row.email || !isValidEmail(row.email)) return {status:400,body:{error:'Add a valid email address and save the enquiry first.'}};
      if (!row.consent) return {status:400,body:{error:'Record email follow-up consent and save the enquiry first.'}};
      if (isPersonSuppressed(db,b,row.email,null)) return {status:400,body:{error:'This email address is opted out or suppressed.'}};
      const settings=db.prepare('SELECT live FROM pilot_settings WHERE business_id=?').get(b) as {live:number}|undefined;
      const isLive=Boolean(settings?.live && liveReady());
      const state=isLive?'awaiting_approval':'simulated';
      const payloadJson=JSON.stringify({to:row.email,subject,body});
      const dup=db.prepare("SELECT id FROM pilot_deliveries WHERE business_id=? AND quote_id=? AND step>=100 AND state IN ('simulated','awaiting_approval','approved','queued','retry') AND payload=?").get(b,leadId,payloadJson);
      if (dup) return {status:409,body:{error:'This draft is already queued in Approvals.'}};
      const maxRow=db.prepare('SELECT COALESCE(MAX(step),99) AS m FROM pilot_deliveries WHERE business_id=? AND quote_id=?').get(b,leadId) as {m:number};
      const step=Math.max(100,Number(maxRow?.m||99)+1);
      const now=iso();
      const ins=db.prepare('INSERT INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(b,leadId,step,state,randomToken(),payloadJson,now,now);
      logQuoteEvent(db,b,leadId,'queued_draft',isLive?'AI reply draft queued in Approvals for review':'AI reply draft queued as test preview in Approvals',now);
      return {status:201,body:{id:Number(ins.lastInsertRowid),state,step}};
    });
  });
  app.post('/api/pilot/businesses/:id/leads/:leadId/:action',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !validId(req.params.leadId) || !businessExists(db,b) || (typeof req.params.action!=='string' || !['reply','opt-out','note'].includes(req.params.action))) return fail(res,404,'Enquiry action not found.');
    return adminLeadWrite(res,()=>leadAction(db,b,Number(req.params.leadId),req.params.action as 'reply'|'opt-out'|'note',req.body));
  });
  app.get('/api/pilot/businesses/:id',(req,res)=>{
    const id=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,id)) return fail(res,404,'Business not found.');
    const settings=db.prepare('SELECT live,hook_url,notify_new,notify_due FROM pilot_settings WHERE business_id=?').get(id) as any;
    const keys=db.prepare('SELECT id,created_at,revoked FROM pilot_keys WHERE business_id=?').all(id);
    const events=db.prepare('SELECT id,type,state,attempts,error,created_at FROM pilot_events WHERE business_id=? ORDER BY created_at DESC LIMIT 30').all(id);
    const audience=db.prepare('SELECT audience_id FROM pilot_audiences WHERE business_id=?').get(id) as any;
    const webhookHosts=(process.env.LEDGER_WEBHOOK_HOSTS || '').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
    const aiModel=activeAiModel();
    return res.json({aiConfigured:aiConfigured(),aiModel,webhookHosts,live:!!settings?.live,notifyNew:settings?.notify_new!==0,notifyDue:settings?.notify_due!==0,ready:liveReady(),webhookUrl:settings?.hook_url || '',audienceId:audience?.audience_id || '',keys,events});
  });
  app.post('/api/pilot/businesses/:id/notifications',(req,res)=>{
    const id=Number(req.params.id);
    if (!validId(req.params.id) || !businessExists(db,id)) return fail(res,404,'Business not found.');
    if (typeof req.body?.newEnquiry!=='boolean' || typeof req.body?.followUpDue!=='boolean') return fail(res,400,'Notification preferences must be boolean.');
    db.prepare('INSERT INTO pilot_settings(business_id,notify_new,notify_due) VALUES (?,?,?) ON CONFLICT(business_id) DO UPDATE SET notify_new=excluded.notify_new,notify_due=excluded.notify_due').run(id,Number(req.body.newEnquiry),Number(req.body.followUpDue));
    return res.json({ok:true});
  });
  app.post('/api/pilot/businesses/:id/audience',(req,res)=>{
    const id=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,id)) return fail(res,404,'Business not found.');
    const audience=String(req.body?.audienceId || '').trim();
    if (audience && !/^[a-zA-Z0-9_-]{1,100}$/.test(audience)) return fail(res,400,'Invalid audience ID.');
    const existing=db.prepare('SELECT business_id FROM pilot_audiences WHERE audience_id=?').get(audience) as any;
    if (existing && existing.business_id!==id) return fail(res,409,'Audience is already assigned.');
    db.prepare('DELETE FROM pilot_audiences WHERE business_id=?').run(id);
    if (audience) db.prepare('INSERT INTO pilot_audiences(audience_id,business_id) VALUES (?,?)').run(audience,id);
    return res.json({ok:true});
  });
  app.post('/api/pilot/businesses/:id/key',(req,res)=>{
    const id=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,id)) return fail(res,404,'Business not found.');
    const key='ldg_' + randomToken();
    db.prepare('UPDATE pilot_keys SET revoked=1 WHERE business_id=?').run(id);
    db.prepare('INSERT INTO pilot_keys(business_id,hash,created_at) VALUES (?,?,?)').run(id,digest(key),iso());
    return res.status(201).json({key});
  });
  app.post('/api/pilot/businesses/:id/live',(req,res)=>{
    const id=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,id)) return fail(res,404,'Business not found.');
    if (typeof req.body?.live!=='boolean') return fail(res,400,'Boolean live required.');
    if (req.body.live && !liveReady()) return fail(res,503,'Complete live configuration first.');
    db.prepare('INSERT INTO pilot_settings(business_id,live) VALUES (?,?) ON CONFLICT(business_id) DO UPDATE SET live=excluded.live').run(id,req.body.live?1:0);
    if (!req.body.live) {
      db.prepare("UPDATE pilot_notices SET state='blocked' WHERE business_id=? AND state='pending'").run(id);
      db.prepare("UPDATE pilot_deliveries SET state='simulated',updated_at=? WHERE business_id=? AND state IN ('approved','awaiting_approval','retry')").run(iso(),id);
      db.prepare("UPDATE pilot_events SET state='simulated' WHERE business_id=? AND state IN ('pending','retry')").run(id);
    }
    return res.json({live:req.body.live});
  });
  app.post('/api/pilot/businesses/:id/webhook',(req,res)=>{
    const id=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,id)) return fail(res,404,'Business not found.');
    const url=String(req.body?.url || '');
    try {
      if (url && !allowedWebhookUrl(url)) return fail(res,400,'Use an HTTPS URL on the configured webhook host allowlist.');
      const secret=url ? randomToken() : '';
      db.prepare('INSERT INTO pilot_settings(business_id,hook_url,hook_secret) VALUES (?,?,?) ON CONFLICT(business_id) DO UPDATE SET hook_url=excluded.hook_url,hook_secret=excluded.hook_secret').run(id,url || null,secret?encryptSecret(secret):null);
      return res.json({secret});
    } catch { return fail(res,400,'Invalid webhook URL or master key.'); }
  });
  app.post('/api/pilot/businesses/:id/quotes/:quoteId/:action',(req,res)=>{
    if (!validId(req.params.id) || !validId(req.params.quoteId)) return fail(res,400,'Invalid ID.');
    const b=Number(req.params.id), id=Number(req.params.quoteId), q=quoteFor(db,b,id);
    if (!q) return fail(res,404,'Quote not found.');
    if (req.params.action==='reply' && typeof req.body?.body==='string' && req.body.body.trim() && req.body.body.length<=10000) recordReply(db,b,id,req.body.body);
    else if (req.params.action==='opt-out' && q.email) stopContact(db,b,q.email,'Administrator opt-out');
    else return fail(res,400,'Invalid action or reply.');
    return res.json({ok:true});
  });
  app.get('/api/pilot/businesses/:id/approvals',(req,res)=>{
    const id=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,id)) return fail(res,404,'Business not found.');
    const rows=db.prepare("SELECT d.id,d.quote_id AS quoteId,d.payload,d.state,d.created_at AS createdAt FROM pilot_deliveries d WHERE d.business_id=? AND d.state IN ('awaiting_approval','simulated') ORDER BY d.id").all(id) as any[];
    return res.json(rows.map(r=>({...r,payload:JSON.parse(r.payload)})));
  });
  app.post('/api/pilot/businesses/:id/approvals/:deliveryId',(req,res)=>{
    if (!validId(req.params.id) || !validId(req.params.deliveryId) || typeof req.body?.approve!=='boolean') return fail(res,400,'Invalid approval.');
    const r=db.prepare("UPDATE pilot_deliveries SET state=?,updated_at=? WHERE business_id=? AND id=? AND state='awaiting_approval'").run(req.body.approve?'approved':'blocked',iso(),Number(req.params.id),Number(req.params.deliveryId));
    return r.changes ? res.json({ok:true}) : fail(res,404,'Pending approval not found.');
  });
  app.post('/api/pilot/run',async (_req,res)=>{
    const result=await runPilotScheduler(db); await flushPilotEvents(db); return res.json(result);
  });
  app.get('/api/pilot/businesses/:id/visual-workflows',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    return res.json(listVisualWorkflows(db,b));
  });
  app.post('/api/pilot/businesses/:id/visual-workflows',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    const r=createVisualWorkflow(db,b,req.body); return res.status(r.status).json(r.body);
  });
  app.patch('/api/pilot/businesses/:id/visual-workflows/:workflowId',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !validId(req.params.workflowId) || !businessExists(db,b)) return fail(res,404,'Workflow not found.');
    const r=updateVisualWorkflow(db,b,Number(req.params.workflowId),req.body); return res.status(r.status).json(r.body);
  });
  app.delete('/api/pilot/businesses/:id/visual-workflows/:workflowId',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !validId(req.params.workflowId) || !businessExists(db,b)) return fail(res,404,'Workflow not found.');
    const r=deleteVisualWorkflow(db,b,Number(req.params.workflowId)); return res.status(r.status).json(r.body);
  });
  app.post('/api/pilot/businesses/:id/visual-workflows/:workflowId/test',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !validId(req.params.workflowId) || !businessExists(db,b)) return fail(res,404,'Workflow not found.');
    const r=executeVisualWorkflow(db,b,Number(req.params.workflowId),req.body?.payload || {},'dry_run'); return res.status(r.status).json(r.body);
  });
  app.get('/api/pilot/businesses/:id/blueprints/:name',(req,res)=>{
    const b=Number(req.params.id);
    if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    const files:Record<string,string>={
      'n8n-missed-call':'ledger-missed-call-intake.json',
      'n8n-quote':'ledger-quote-intake.json',
    };
    const filename=files[String(req.params.name)];
    if (!filename) return fail(res,404,'Blueprint not found.');
    const filePath=path.resolve(process.cwd(),'n8n','pilot',filename);
    if (!fs.existsSync(filePath)) return fail(res,404,'Blueprint file missing.');
    const origin=process.env.LEDGER_PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
    const content=fs.readFileSync(filePath,'utf8').replaceAll('https://YOUR-LEDGER-DOMAIN',origin.replace(/\/+$/,''));
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.setHeader('Content-Disposition',`attachment; filename="${filename}"`);
    return res.send(content);
  });
  app.get('/api/pilot/businesses/:id/agent',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    return res.json({context:getAgentContext(db,b),messages:listAgentMessages(db,b)});
  });
  app.post('/api/pilot/businesses/:id/agent/chat',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    const r=runAutomationAgent(db,b,req.body?.message); return res.status(r.status).json(r.body);
  });
  app.delete('/api/pilot/businesses/:id/agent',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    clearAgentMessages(db,b); return res.json({ok:true});
  });
  app.get('/api/pilot/blueprints',(_req,res)=>res.json(listBlueprints()));
  app.post('/api/pilot/provision',(req,res)=>{
    db.exec('BEGIN IMMEDIATE');
    try {
      const r=provisionClient(db,req.body);
      db.exec(r.status>=400?'ROLLBACK':'COMMIT');
      return res.status(r.status).json(r.body);
    } catch(e) {
      db.exec('ROLLBACK');
      console.error('[provision client]',e instanceof Error?e.message:'failed');
      return fail(res,500,'Could not provision client.');
    }
  });
  app.get('/api/pilot/businesses/:id/onboarding-pack',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    const r=exportOnboardingPack(db,b);
    if (r.status===200 && req.query.download==='1') {
      res.setHeader('Content-Disposition',`attachment; filename="ledger-client-${b}-pack.json"`);
    }
    return res.status(r.status).json(r.body);
  });
  app.get('/api/pilot/businesses/:id/zapier',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    return res.json(getZapierConfig(db,b));
  });
  app.post('/api/pilot/businesses/:id/zapier',(req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    const r=saveZapierConfig(db,b,req.body || {}); return res.status(r.status).json(r.body);
  });
  app.post('/api/pilot/businesses/:id/zapier/tools',async (req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    const r=await listZapierMcpTools(db,b); return res.status(r.status).json(r.body);
  });
  app.post('/api/pilot/businesses/:id/zapier/call',async (req,res)=>{
    const b=Number(req.params.id); if (!validId(req.params.id) || !businessExists(db,b)) return fail(res,404,'Business not found.');
    const r=await callZapierMcpTool(db,b,req.body?.name,req.body?.arguments || {}); return res.status(r.status).json(r.body);
  });
}

