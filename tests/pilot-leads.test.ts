import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { openDatabase } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { runPilotScheduler, flushPilotNotices, initPilot } from '../src/server/pilot-core.js';
import { suggestEnquiry } from '../src/server/pilot-ai.js';

process.env.LEDGER_ADMIN_PASSWORD='test-admin-password-123';
process.env.LEDGER_MASTER_KEY=Buffer.alloc(32,7).toString('base64');
process.env.LEDGER_ALLOW_LIVE='1';
process.env.LEDGER_PUBLIC_URL='https://ledger.example.com';
process.env.LEDGER_REPLY_DOMAIN='reply.example.com';
process.env.RESEND_API_KEY='test-only';
process.env.RESEND_FROM='Ledger <test@example.com>';
process.env.RESEND_WEBHOOK_SECRET='whsec_'+Buffer.alloc(32,9).toString('base64');

async function fixture() {
  const db=openDatabase(':memory:');
  const app=createApp(db,{pilot:true});
  const now=new Date().toISOString();
  const ins=db.prepare("INSERT INTO businesses(name,time_zone,sending_hours_start,sending_hours_end,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at) VALUES (?,'UTC','00:00','23:59','[0]',0,'Quote for {service}','Hi {name}, about {service}','Hi {name}',?,?)");
  const a=Number(ins.run('A',now,now).lastInsertRowid), b=Number(ins.run('B',now,now).lastInsertRowid);
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  let cookie='';
  async function request(path:string,method='GET',body?:unknown,headers:Record<string,string>={}) {
    return fetch(url+path,{method,headers:{'Content-Type':'application/json',Origin:'https://ledger.example.com',...(cookie?{Cookie:cookie}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
  }
  const login=await request('/api/pilot/login','POST',{password:process.env.LEDGER_ADMIN_PASSWORD});
  cookie=login.headers.get('set-cookie')!.split(';')[0];
  async function key(id:number) {return (await (await request('/api/pilot/businesses/'+id+'/key','POST',{})).json() as any).key as string;}
  async function close(){await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));db.close();}
  return {db,a,b,request,key,close};
}
const lead={name:'Sam Taylor',email:'sam@example.com',phone:'07700900123',service:'Boiler repair',source:'Missed call',consent:true,dueAt:'2020-01-01T10:00:00Z',hot:true};
test('enquiry intake isolates businesses, deduplicates and converts to a quote',async()=>{
  const f=await fixture();
  try {
    const a=await f.key(f.a), b=await f.key(f.b);
    const auth=(key:string,id:string)=>({Authorization:'Bearer '+key,'Idempotency-Key':id});
    assert.equal((await f.request('/api/v1/leads','POST',{...lead,email:'bad'},auth(a,'invalid-001'))).status,400);
    const r=await f.request('/api/v1/leads','POST',lead,auth(a,'lead-create-001'));
    assert.equal(r.status,201); const id=(await r.json() as any).id;
    const repeat=await f.request('/api/v1/leads','POST',lead,auth(a,'lead-create-001'));
    assert.equal((await repeat.json() as any).id,id);
    assert.equal((await f.request('/api/v1/leads','POST',lead,auth(a,'lead-create-002'))).status,409);
    assert.equal((await f.request('/api/v1/leads/'+id,'GET',undefined,{Authorization:'Bearer '+b})).status,404);
    assert.equal((await f.request('/api/v1/leads/'+id,'PATCH',{stage:'won'},auth(b,'lead-won-001'))).status,404);
    assert.equal((f.db.prepare('SELECT count(*) n FROM pilot_visible_quotes WHERE business_id=?').get(f.a) as any).n,0);
    assert.equal((await f.request('/api/v1/leads/'+id,'PATCH',{stage:'quoted'},auth(a,'lead-quote-001'))).status,400);
    assert.equal((await f.request('/api/v1/leads/'+id,'PATCH',{stage:'quoted',quoteValue:425},auth(a,'lead-quote-002'))).status,200);
    const q=f.db.prepare('SELECT value FROM pilot_visible_quotes WHERE business_id=?').get(f.a) as any;
    assert.equal(q.value,425);
  } finally {await f.close();}
});
test('enquiry follow-ups require live approval and do not repeat after rejection or reply',async()=>{
  const f=await fixture();
  try {
    const base='/api/pilot/businesses/'+f.a;
    const created=await f.request(base+'/leads','POST',lead);
    assert.equal(created.status,201);const id=(await created.json() as any).id;
    const calls:string[]=[];
    const send=(async (_url:any,options:any)=>{calls.push(options.body);return new Response(JSON.stringify({id:'provider-lead-1'}),{status:200});}) as typeof fetch;
    await runPilotScheduler(f.db,f.a,send);assert.equal(calls.length,0);
    await f.request(base+'/live','POST',{live:true});
    await runPilotScheduler(f.db,f.a,send);assert.equal(calls.length,0);
    const d=f.db.prepare('SELECT id,state FROM pilot_deliveries WHERE quote_id=? ORDER BY id DESC LIMIT 1').get(id) as any;
    assert.equal(d.state,'awaiting_approval');
    await f.request(base+'/approvals/'+d.id,'POST',{approve:false});
    await runPilotScheduler(f.db,f.a,send);
    assert.equal((f.db.prepare('SELECT count(*) n FROM pilot_deliveries WHERE quote_id=?').get(id) as any).n,1);
    await f.request(base+'/leads/'+id,'PATCH',{dueAt:'2020-01-02T10:00:00Z'});
    await runPilotScheduler(f.db,f.a,send);
    const next=f.db.prepare("SELECT id FROM pilot_deliveries WHERE quote_id=? AND state='awaiting_approval'").get(id) as any;
    assert.ok(next);
    await f.request(base+'/approvals/'+next.id,'POST',{approve:true});
    await f.request(base+'/leads/'+id+'/reply','POST',{body:'Please call tomorrow'});
    await runPilotScheduler(f.db,f.a,send);assert.equal(calls.length,0);
    const state=await (await f.request(base+'/leads')).json() as any[];
    assert.equal(state[0].dueAt,null);assert.equal(state[0].stage,'follow_up_required');
  } finally {await f.close();}
});
test('approved enquiry sends once and phone-only enquiries never email',async()=>{
  const f=await fixture();
  try {
    const base='/api/pilot/businesses/'+f.a;
    const created=await f.request(base+'/leads','POST',lead);
    const id=(await created.json() as any).id;
    await f.request(base+'/leads','POST',{name:'Phone only',phone:'07700900456',service:'Heating',source:'Missed call',consent:true,dueAt:lead.dueAt});
    await f.request(base+'/live','POST',{live:true});
    const calls:string[]=[];
    const send=(async (_url:any,o:any)=>{calls.push(o.body);return new Response(JSON.stringify({id:'provider-lead-2'}),{status:200});}) as typeof fetch;
    await runPilotScheduler(f.db,f.a,send);
    const ds=f.db.prepare("SELECT id FROM pilot_deliveries WHERE state='awaiting_approval'").all() as any[];
    assert.equal(ds.length,1);
    await f.request(base+'/approvals/'+ds[0].id,'POST',{approve:true});
    await runPilotScheduler(f.db,f.a,send);await runPilotScheduler(f.db,f.a,send);
    assert.equal(calls.length,1);
    const l=await (await f.request(base+'/leads')).json() as any[];
    assert.equal(l.find(x=>x.id===id).stage,'contacted');
    assert.equal(l.find(x=>x.id===id).dueAt,null);
  } finally {await f.close();}
});


test('reports, activity and notification preferences are scoped and deduplicated',async()=>{
  const f=await fixture();
  try {
    const base='/api/pilot/businesses/'+f.a;
    f.db.prepare('UPDATE businesses SET owner_email=? WHERE id=?').run('owner@example.com',f.a);
    await f.request(base+'/live','POST',{live:true});
    const created=await f.request(base+'/leads','POST',{...lead,source:'=unsafe'});
    const id=(await created.json() as any).id;
    await f.request(base+'/leads/'+id+'/note','POST',{body:'Called customer'});
    const timeline=await (await f.request(base+'/leads/'+id+'/timeline')).json() as any[];
    assert.ok(timeline.some(x=>x.summary==='Called customer'));
    assert.equal((await f.request('/api/pilot/businesses/'+f.b+'/leads/'+id+'/timeline')).status,404);
    await runPilotScheduler(f.db,f.a);
    await runPilotScheduler(f.db,f.a);
    const calls:string[]=[];
    const send=(async (_url:any,o:any)=>{calls.push(o.body);return new Response('{}',{status:200});}) as typeof fetch;
    await flushPilotNotices(f.db,send);await flushPilotNotices(f.db,send);
    assert.equal(calls.length,2);
    assert.ok(calls.every(c=>c.includes('owner@example.com')));
    const report=await (await f.request(base+'/lead-report?period=week')).json() as any;
    assert.equal(report.total,1);assert.equal(report.dueNow,1);
    const csv=await (await f.request(base+'/lead-report?period=week&format=csv')).text();
    assert.ok(csv.includes("'=unsafe"));
    assert.equal((await f.request(base+'/notifications','POST',{newEnquiry:false,followUpDue:false})).status,200);
    await f.request(base+'/leads','POST',{...lead,email:'other@example.com',externalId:'other'});
    await flushPilotNotices(f.db,send);assert.equal(calls.length,2);
  } finally {await f.close();}
});
test('optional AI is scoped, requires configuration and never sends email',async()=>{
  const f=await fixture();
  const priorKey=process.env.OPENAI_API_KEY, priorModel=process.env.OPENAI_MODEL;
  try {
    const base='/api/pilot/businesses/'+f.a;
    const created=await f.request(base+'/leads','POST',lead);
    const id=(await created.json() as any).id;
    assert.equal((await f.request(base+'/leads/'+id+'/suggest','POST',{})).status,400);
    process.env.OPENAI_API_KEY='test-only';process.env.OPENAI_MODEL='test-model';
    assert.equal((await suggestEnquiry(f.db,f.b,id)).status,404);
    const send=(async (_url:any,o:any)=>{
      const payload=JSON.parse(o.body);
      assert.equal(payload.store,false);assert.ok(!payload.input.includes(lead.email));
      return new Response(JSON.stringify({output:[{content:[{type:'output_text',text:JSON.stringify({category:'Heating',summary:'Boiler repair',draft:'Please call us.'})}]}]}),{status:200});
    }) as typeof fetch;
    const result=await suggestEnquiry(f.db,f.a,id,send);
    assert.equal(result.status,200);
    assert.equal((f.db.prepare('SELECT count(*) n FROM pilot_deliveries').get() as any).n,0);
  } finally {
    if(priorKey===undefined) delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=priorKey;
    if(priorModel===undefined) delete process.env.OPENAI_MODEL;else process.env.OPENAI_MODEL=priorModel;
    await f.close();
  }
});

test('manual callbacks are scoped, duplicate-safe, independent from email scheduling and reported accurately',async()=>{
  const f=await fixture();
  try {
    const base='/api/pilot/businesses/'+f.a, other='/api/pilot/businesses/'+f.b;
    const created=await f.request(base+'/leads','POST',{...lead,externalId:'callback-test'});
    assert.equal(created.status,201);
    let row=await created.json() as any;
    const url=base+'/leads/'+row.id+'/manual-callback';
    const expected=()=>({expectedUpdatedAt:row.updatedAt,expectedCallbackRevision:row.callbackRevision});
    const future=new Date(Date.now()+86400000).toISOString();
    const record=(outcome:string,nextReviewAt:string|null,note='')=>({outcome,nextReviewAt,note,...expected()});
    assert.equal((await f.request(other+'/leads/'+row.id+'/manual-callback','POST',record('planned',future))).status,404);
    assert.equal((await f.request(url,'POST',record('planned',null))).status,400);
    assert.equal((await f.request(url,'POST',record('no_answer','2020-01-01T00:00:00Z'))).status,400);
    assert.equal((await f.request(url,'POST',record('__proto__',null))).status,400);
    const planned=record('planned',future,'Private callback note');
    const plannedResponse=await f.request(url,'POST',planned);
    assert.equal(plannedResponse.status,200);row=await plannedResponse.json();
    assert.equal(row.callbackDueAt,future);
    assert.equal(row.dueAt,new Date(lead.dueAt).toISOString(),'manual reminder is not email due date');
    assert.equal((await f.request(url,'POST',planned)).status,409,'stale replay must not record another event');
    const noAnswer=await f.request(url,'POST',record('no_answer',future));
    assert.equal(noAnswer.status,200);row=await noAnswer.json();
    const voicemail=await f.request(url,'POST',record('voicemail',future));
    assert.equal(voicemail.status,200);row=await voicemail.json();
    // Due count is independent from email due, and union counts are unique.
    f.db.prepare('UPDATE pilot_leads SET callback_due_at=? WHERE quote_id=?').run('2020-01-01T00:00:00Z',row.id);
    let report=await (await f.request(base+'/lead-report?period=week')).json() as any;
    assert.deepEqual(report.callbacks,{due:1,reached:0,voicemail:1,noAnswer:1});
    assert.equal(report.revenue.actionableLeadCount,1);
    // Queue an email draft, then mark manual contact: unstarted drafts stop.
    await f.request(base+'/live','POST',{live:true});
    await runPilotScheduler(f.db,f.a,async()=>{throw Error('unexpected send')});
    assert.equal(f.db.prepare("SELECT count(*) n FROM pilot_deliveries WHERE quote_id=? AND state='awaiting_approval'").get(row.id)?.n,1);
    const reached=await f.request(url,'POST',record('reached',null,'Private call result'));
    assert.equal(reached.status,200);row=await reached.json();
    assert.equal(row.stage,'contacted');assert.equal(row.dueAt,null);assert.equal(row.callbackDueAt,null);assert.equal(row.consent,true);
    assert.equal(f.db.prepare("SELECT count(*) n FROM pilot_deliveries WHERE quote_id=? AND state='awaiting_approval'").get(row.id)?.n,0);
    assert.equal(f.db.prepare('SELECT count(*) n FROM conversation_messages WHERE quote_id=?').get(row.id)?.n,0);
    await runPilotScheduler(f.db,f.a,async()=>{throw Error('unexpected send')});
    report=await (await f.request(base+'/lead-report?period=week')).json() as any;
    assert.deepEqual(report.callbacks,{due:0,reached:1,voicemail:1,noAnswer:1});
    const timeline=await (await f.request(base+'/leads/'+row.id+'/timeline')).json() as any[];
    assert.ok(timeline.some(x=>x.type==='manual_callback_reached'&&x.reply==='Private call result'));
    const csv=await (await f.request(base+'/lead-report?period=week&format=summary-csv')).text();
    assert.match(csv,/Manual callback records: customer reached/);
    assert.doesNotMatch(csv,/Private call result|Private callback note/);
    const crossReport=await (await f.request(other+'/lead-report?period=week')).json() as any;
    assert.deepEqual(crossReport.callbacks,{due:0,reached:0,voicemail:0,noAnswer:0});
    const beforePlan=await f.request(url,'POST',record('planned',future));
    assert.equal(beforePlan.status,200); row=await beforePlan.json();
    await f.request(base+'/leads/'+row.id+'/opt-out','POST',{});
    assert.equal((await f.request(url,'POST',record('planned',future))).status,409);
    const list=await (await f.request(base+'/leads')).json() as any[];
    row=list.find(l=>l.id===row.id);
    assert.equal(row.callbackDueAt,null); assert.equal(row.suppressed,true);
    assert.equal((await f.request(url,'POST',record('planned',future))).status,400);
    await f.request(base+'/leads/'+row.id,'PATCH',{stage:'lost'});
    row=(await (await f.request(base+'/leads')).json() as any[]).find(l=>l.id===row.id);
    assert.equal((await f.request(url,'POST',record('reached',null))).status,409);
  } finally {await f.close();}
});


test('callback schema upgrade preserves existing enquiries and is safe to reopen',async()=>{
  const f=await fixture();
  try {
    const base='/api/pilot/businesses/'+f.a;
    const existing=await f.request(base+'/leads','POST',{...lead,externalId:'upgrade-fixture'});
    assert.equal(existing.status,201);
    const row=await existing.json() as any;
    f.db.exec('DROP INDEX idx_lead_callback_due; ALTER TABLE pilot_leads DROP COLUMN callback_due_at; ALTER TABLE pilot_leads DROP COLUMN callback_revision;');
    initPilot(f.db);
    initPilot(f.db);
    const restored=(await (await f.request(base+'/leads')).json() as any[]).find(one=>one.id===row.id);
    assert.equal(restored.name,row.name);assert.equal(restored.dueAt,row.dueAt);
    assert.equal(restored.callbackDueAt,null);assert.equal(restored.callbackRevision,0);
  } finally {await f.close();}
});
