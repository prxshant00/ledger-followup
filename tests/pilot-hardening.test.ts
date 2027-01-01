import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { openDatabase } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { runPilotScheduler } from '../src/server/pilot-core.js';
import { createVisualWorkflow } from '../src/server/pilot-workflows.js';
import { cleanupExpired } from '../src/server/production.js';

process.env.LEDGER_ADMIN_PASSWORD='test-admin-password-123';
process.env.LEDGER_MASTER_KEY=Buffer.alloc(32,1).toString('base64');
process.env.LEDGER_PUBLIC_URL='https://ledger.example.test';
process.env.LEDGER_ALLOW_LIVE='1';
process.env.RESEND_API_KEY='test-only';
process.env.RESEND_FROM='test@example.test';
process.env.LEDGER_REPLY_DOMAIN='reply.example.test';
process.env.RESEND_WEBHOOK_SECRET='whsec_'+Buffer.alloc(32,2).toString('base64');

async function fixture(t: any) {
  const db=openDatabase(':memory:');
  const app=createApp(db,{pilot:true}), at=new Date().toISOString();
  const business=Number(db.prepare(`INSERT INTO businesses(name,time_zone,sending_hours_start,sending_hours_end,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at)
    VALUES ('Test Business','UTC','00:00','23:59','[0]',0,'Quote for {service}','Hi {name}, about {service}','Hi {name}',?,?)`).run(at,at).lastInsertRowid);
  const base='/api/pilot/businesses/'+business, workspace='/api/businesses/'+business;
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const url='http://127.0.0.1:'+ (server.address() as AddressInfo).port;
  let cookie='';
  async function request(path:string,method='GET',body?:unknown,extra:Record<string,string>={}) {
    return fetch(url+path,{method,headers:{'Content-Type':'application/json',Origin:process.env.LEDGER_PUBLIC_URL!,Cookie:cookie,...extra},body:body===undefined?undefined:JSON.stringify(body)});
  }
  const login=await request('/api/pilot/login','POST',{password:process.env.LEDGER_ADMIN_PASSWORD});
  assert.equal(login.status,200); cookie=login.headers.get('set-cookie')!.split(';')[0];
  const {key}=await (await request(base+'/key','POST',{})).json() as any;
  const auth=(id:string)=>({Authorization:'Bearer '+key,'Idempotency-Key':id});
  t.after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();});
  return {db,business,request,auth,base,workspace,url};
}
const quote={name:'Test Customer',email:'customer@example.test',phone:'07700 900123',service:'Repair',quoteDate:'2020-01-01',value:250,consent:true};
const lead={name:'Test Enquiry',email:'lead@example.test',service:'Boiler',source:'Website',consent:true};
const mockSend=async()=>Response.json({id:'provider-1'});

test('quote edits revoke inherited consent and preserve normalized duplicate detection',async t=>{
  const f=await fixture(t);
  const create=await f.request('/api/v1/quotes','POST',quote,f.auth('create-001'));
  assert.equal(create.status,201); const {id}=await create.json() as any;
  const edit=await f.request('/api/v1/quotes/'+id,'PATCH',{email:'new@example.test'},f.auth('edit-001'));
  assert.equal(edit.status,200);
  assert.equal(f.db.prepare('SELECT consent FROM quotes WHERE id=?').get(id)?.consent,0);
  assert.equal((await f.request('/api/v1/quotes','POST',{...quote,email:'NEW@example.test'},f.auth('create-002'))).status,409);
  assert.equal((await f.request('/api/v1/quotes','POST',quote,f.auth('create-003'))).status,201);
  assert.equal((await f.request('/api/v1/quotes/'+id,'PATCH',{email:quote.email},f.auth('edit-002'))).status,409);
  assert.equal((await f.request('/api/v1/quotes','POST',{name:'No Contact',service:'Repair',quoteDate:quote.quoteDate},f.auth('create-004'))).status,400);
  assert.equal((await f.request(f.workspace+'/quotes','POST',{...quote,email:'a@example.test',consent:'false'})).status,400);
  assert.equal((await f.request(f.workspace+'/quotes/'+id,'PUT',{email:'manual@example.test'})).status,200);
  assert.equal((await f.request('/api/v1/quotes','POST',{...quote,email:'manual@example.test'},f.auth('create-005'))).status,409);
  assert.equal((await f.request(f.workspace+'/quotes/'+id,'PUT',{email:'not-an-email'})).status,400);
});

test('quote CSV protects spreadsheet formula cells and generic reply revokes approvals',async t=>{
  const f=await fixture(t);
  const r=await f.request(f.workspace+'/quotes','POST',{...quote,name:'=1+1',notes:'  @test'});
  assert.equal(r.status,201); const {id}=await r.json() as any;
  const csv=await (await f.request(f.workspace+'/quotes/export-csv')).text();
  assert.match(csv,/"'=1\+1"/);
  assert.match(csv,/"'@test"/);
  await f.request(f.base+'/live','POST',{live:true});
  await runPilotScheduler(f.db,f.business,mockSend);
  const delivery=f.db.prepare('SELECT id FROM pilot_deliveries WHERE quote_id=?').get(id) as any;
  await f.request(f.base+'/approvals/'+delivery.id,'POST',{approve:true});
  await f.request(f.workspace+'/quotes/'+id+'/status','POST',{status:'replied'});
  assert.equal(f.db.prepare('SELECT state FROM pilot_deliveries WHERE id=?').get(delivery.id)?.state,'blocked');
});

function workflow(db:any,business:number,trigger:string,type:string,config={}) {
  const created=createVisualWorkflow(db,business,{name:trigger+' '+type,enabled:true,
    nodes:[{id:'t',type:trigger,label:'Trigger',x:0,y:0,config:{}},{id:'a',type,label:'Action',x:200,y:0,config}],
    edges:[{id:'e',from:'t',to:'a'}]});
  assert.equal(created.status,201);
}

test('workspace and integration intakes trigger real draft approvals once, and replies run workflows',async t=>{
  const f=await fixture(t);
  workflow(f.db,f.business,'lead_created','queue_approval',{subject:'Reply draft'});
  workflow(f.db,f.business,'reply_received','add_note',{note:'Reply needs attention'});
  await f.request(f.base+'/live','POST',{live:true});
  const r=await f.request(f.base+'/leads','POST',lead);
  assert.equal(r.status,201); const {id}=await r.json() as any;
  const pending=f.db.prepare('SELECT id,state FROM pilot_deliveries WHERE quote_id=?').get(id) as any;
  assert.equal(pending.state,'awaiting_approval');
  let sends=0;
  await runPilotScheduler(f.db,f.business,async()=>{sends++;return Response.json({id:'unexpected'});});
  assert.equal(sends,0);
  const r2=await f.request('/api/v1/leads','POST',{...lead,email:'second@example.test'},f.auth('workflow-intake-01'));
  assert.equal(r2.status,201);
  assert.equal((await f.request('/api/v1/leads','POST',{...lead,email:'second@example.test'},f.auth('workflow-intake-01'))).status,201);
  assert.equal(f.db.prepare('SELECT count(*) n FROM pilot_deliveries').get()?.n,2);
  assert.equal((await f.request(f.base+'/leads/'+id+'/reply','POST',{body:'Thank you'})).status,200);
  assert.equal(f.db.prepare('SELECT state FROM pilot_deliveries WHERE id=?').get(pending.id)?.state,'blocked');
  assert.equal(f.db.prepare("SELECT count(*) n FROM quote_events WHERE quote_id=? AND summary='Workflow note'").get(id)?.n,1);
});

test('due workflows do not queue another message or repeat every scheduler tick',async t=>{
  const f=await fixture(t);
  workflow(f.db,f.business,'follow_up_due','queue_approval');
  const r=await f.request(f.base+'/leads','POST',{...lead,dueAt:'2020-01-01T10:00:00Z'});
  const {id}=await r.json() as any;
  await runPilotScheduler(f.db,f.business,mockSend);
  await runPilotScheduler(f.db,f.business,mockSend);
  assert.equal(f.db.prepare('SELECT count(*) n FROM pilot_deliveries WHERE quote_id=?').get(id)?.n,1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM pilot_visual_workflow_runs WHERE trigger_type='follow_up_due'").get()?.n,1);
});

test('in-flight reply and provider error cannot create a retry; early receipt is retried',async t=>{
  const f=await fixture(t);
  const r=await f.request('/api/v1/quotes','POST',quote,f.auth('race-create-01')); const {id}=await r.json() as any;
  await f.request(f.base+'/live','POST',{live:true});
  await runPilotScheduler(f.db,f.business,mockSend);
  const d=f.db.prepare('SELECT id FROM pilot_deliveries WHERE quote_id=?').get(id) as any;
  await f.request(f.base+'/approvals/'+d.id,'POST',{approve:true});
  await runPilotScheduler(f.db,f.business,async()=>{
    await f.request(f.base+'/quotes/'+id+'/reply','POST',{body:'No thanks'});
    return new Response('{}',{status:503});
  });
  assert.equal(f.db.prepare('SELECT state FROM pilot_deliveries WHERE id=?').get(d.id)?.state,'failed');

  const r2=await f.request('/api/v1/quotes','POST',{...quote,email:'another@example.test'},f.auth('race-create-02'));const second=(await r2.json() as any).id;
  await runPilotScheduler(f.db,f.business,mockSend);
  const d2=f.db.prepare('SELECT id FROM pilot_deliveries WHERE quote_id=?').get(second) as any;
  await f.request(f.base+'/approvals/'+d2.id,'POST',{approve:true});
  const raw=JSON.stringify({type:'email.delivered',data:{email_id:'provider-early'}}), ts=String(Math.floor(Date.now()/1000)), eventId='delivery-early';
  const sig=crypto.createHmac('sha256',Buffer.alloc(32,2)).update(eventId+'.'+ts+'.'+raw).digest('base64');
  const webhook=()=>fetch(f.url+'/api/provider/resend',{method:'POST',headers:{'Content-Type':'application/json','svix-id':eventId,'svix-timestamp':ts,'svix-signature':'v1,'+sig},body:raw});
  await runPilotScheduler(f.db,f.business,async()=>{assert.equal((await webhook()).status,503);return Response.json({id:'provider-early'});});
  assert.equal((await webhook()).status,200);
  assert.equal(f.db.prepare('SELECT state FROM pilot_deliveries WHERE id=?').get(d2.id)?.state,'delivered');
});

test('test-only draft cannot be approved; operator can create fresh live draft for approval',async t=>{
  const f=await fixture(t);
  const r=await f.request(f.base+'/leads','POST',lead);const {id}=await r.json() as any;
  const endpoint=f.base+'/leads/'+id+'/queue-draft', draft={subject:'Fixture draft',body:'Test only'};
  const preview=await f.request(endpoint,'POST',draft);assert.equal(preview.status,201);
  const first=await preview.json() as any;assert.equal(first.state,'simulated');
  assert.equal((await f.request(f.base+'/approvals/'+first.id,'POST',{approve:true})).status,404);
  await f.request(f.base+'/live','POST',{live:true});
  const created=await f.request(endpoint,'POST',draft);assert.equal(created.status,201);
  const second=await created.json() as any;assert.equal(second.state,'awaiting_approval');assert.notEqual(second.id,first.id);
  assert.equal(f.db.prepare('SELECT state FROM pilot_deliveries WHERE id=?').get(first.id)?.state,'blocked');
  assert.equal((await f.request(endpoint,'POST',draft)).status,409);
});

test('deletion and replay expiry scrub customer response cache without replaying the operation',async t=>{
  const f=await fixture(t);
  const key=f.auth('retention-001');
  const r=await f.request('/api/v1/quotes','POST',quote,key);const {id}=await r.json() as any;
  assert.equal(r.status,201);
  assert.equal(f.db.prepare("SELECT count(*) n FROM quote_events WHERE quote_id=? AND event_type='email_permission'").get(id)?.n,1);
  await f.request(f.workspace+'/quotes/'+id,'DELETE');
  const cached=f.db.prepare("SELECT status,body FROM pilot_requests WHERE key='retention-001'").get() as any;
  assert.equal(cached.status,410);assert.ok(!cached.body.includes(String(id)));
  assert.equal((await f.request('/api/v1/quotes','POST',quote,key)).status,410);
  const auth=f.auth('retention-002');
  assert.equal((await f.request('/api/v1/leads','POST',lead,auth)).status,201);
  f.db.prepare("UPDATE pilot_requests SET created_at='2020-01-01T00:00:00Z' WHERE key='retention-002'").run();
  cleanupExpired(f.db);
  assert.equal((await f.request('/api/v1/leads','POST',lead,auth)).status,410);
});

test('external actions default to blocked in test mode and require a server allowlist in live mode',async t=>{
  const f=await fixture(t);
  const path=f.base+'/zapier/call', payload={name:'test_action',arguments:{},confirmExternalAction:true};
  assert.equal((await f.request(path,'POST',payload)).status,403);
  await f.request(f.base+'/live','POST',{live:true});
  assert.equal((await f.request(path,'POST',payload)).status,403);
  assert.equal((await f.request(f.workspace,'PUT',{followUpDays:Array.from({length:100},(_,i)=>i)})).status,400);
});
