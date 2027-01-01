import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { createLead, updateLead } from '../src/server/pilot-leads.js';
import { initPilot, iso, queuePilotDraft, randomToken, runPilotScheduler, flushPilotEvents } from '../src/server/pilot-core.js';
import { runAutomationAgent } from '../src/server/pilot-agent.js';
import { createVisualWorkflow, fireQuoteWorkflow } from '../src/server/pilot-workflows.js';

function fixture(t:any) {
  const prior={...process.env};
  Object.assign(process.env,{
    LEDGER_ADMIN_PASSWORD:'test-admin-password-123',
    LEDGER_MASTER_KEY:Buffer.alloc(32,1).toString('base64'),
    LEDGER_PUBLIC_URL:'https://synthetic.example.test',
    LEDGER_ALLOW_LIVE:'0',
    RESEND_API_KEY:'synthetic-test-only',
    RESEND_FROM:'fixture@example.test',
    LEDGER_REPLY_DOMAIN:'reply.example.test',
    RESEND_WEBHOOK_SECRET:'whsec_'+Buffer.alloc(32,2).toString('base64')
  });
  const db=openDatabase(':memory:');
  createApp(db,{pilot:true});
  const at=iso();
  const business=Number(db.prepare("INSERT INTO businesses(name,time_zone,sending_hours_start,sending_hours_end,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at) VALUES ('Synthetic','UTC','00:00','23:59','[0]',0,'Quote for {service}','Hi {name}, about {service}','Hi {name}',?,?)").run(at,at).lastInsertRowid);
  t.after(()=>{
    db.close();
    for(const key of Object.keys(process.env)) if(!(key in prior)) delete process.env[key];
    Object.assign(process.env,prior);
  });
  return {db,business};
}
const lead={name:'Synthetic Customer',email:'lead@example.test',phone:'+44 7700 900123',service:'Boiler',source:'Test',consent:true};

test('enquiry contact validation and edits clear stale consent and cancel approved drafts',t=>{
  const {db,business}=fixture(t);
  const base={name:'Phone Only',phone:'+44 7700 900123',service:'Repair',source:'Test'};
  assert.equal(createLead(db,business,{...base,phone:'not a phone'}).status,400);
  assert.equal(createLead(db,business,{...base,phone:'letters 1234567890'}).status,400);
  assert.equal(createLead(db,business,{...base,consent:true}).status,400);
  assert.equal(createLead(db,business,{...base,consent:false}).status,201);
  const made=createLead(db,business,lead);
  assert.equal(made.status,201);
  const id=(made.body as any).id;
  assert.equal((made.body as any).phone,'+447700900123');
  const draft=queuePilotDraft(db,business,id,'Fixture draft','No external delivery');
  const deliveryId=(draft.body as any).id;
  db.prepare("UPDATE pilot_deliveries SET state='approved' WHERE id=?").run(deliveryId);
  assert.equal(updateLead(db,business,id,{phone:'invalid'}).status,400);
  assert.equal(updateLead(db,business,id,{email:'',consent:true}).status,400);
  const changed=updateLead(db,business,id,{phone:'+44 7700 900124'});
  assert.equal(changed.status,200);
  assert.equal((changed.body as any).consent,false);
  assert.equal((changed.body as any).phone,'+447700900124');
  assert.equal(db.prepare('SELECT state FROM pilot_deliveries WHERE id=?').get(deliveryId)?.state,'blocked');
});

test('automation chat cannot queue external delivery, even with synthetic live settings',async t=>{
  const {db,business}=fixture(t);
  // Synthetic credentials in an in-memory database; sender is a stub that must never run.
  process.env.LEDGER_ALLOW_LIVE='1';
  db.prepare('INSERT INTO pilot_settings(business_id,live,hook_url,hook_secret) VALUES (?,1,?,?)')
    .run(business,'https://fixture.example.test/never-called','not-a-real-secret');
  runAutomationAgent(db,business,'Do not send a webhook event');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pilot_events').get()?.n,0);
  const result=runAutomationAgent(db,business,'Send a test hot_lead event to Zapier');
  assert.equal(result.status,200);
  assert.equal(db.prepare('SELECT state FROM pilot_events').get()?.state,'simulated');
  let calls=0;
  await flushPilotEvents(db,async()=>{calls++;throw Error('Unexpected external delivery');});
  assert.equal(calls,0);
});

test('recovery blocks uncertain legacy SMTP attempts but preserves known Resend retries',t=>{
  const {db,business}=fixture(t);
  const made=createLead(db,business,lead);
  const id=(made.body as any).id, at=iso();
  const payload=JSON.stringify({to:lead.email,subject:'Fixture',body:'Test'});
  const insert=db.prepare("INSERT INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,first_attempt,attempt_provider,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)");
  insert.run(business,id,100,'sending',randomToken(),payload,at,null,at,at);
  insert.run(business,id,101,'approved',randomToken(),payload,at,'smtp',at,at);
  insert.run(business,id,102,'sending',randomToken(),payload,at,'resend',at,at);
  insert.run(business,id,103,'approved',randomToken(),payload,null,null,at,at);
  initPilot(db);
  assert.deepEqual(db.prepare('SELECT state FROM pilot_deliveries ORDER BY step').all().map(x=>x.state),
    ['failed','failed','retry','approved']);
});

test('scheduler refuses an ambiguous previous send rather than trying a new provider',async t=>{
  const {db,business}=fixture(t);
  process.env.LEDGER_ALLOW_LIVE='1';
  db.prepare('INSERT INTO pilot_settings(business_id,live) VALUES (?,1)').run(business);
  // The synthetic clock may happen to land within 23:59 — select another timezone.
  db.prepare('UPDATE businesses SET time_zone=? WHERE id=?').run(new Date().getUTCHours()===23?'Asia/Kolkata':'UTC',business);
  const id=(createLead(db,business,lead).body as any).id, at=iso();
  const payload=JSON.stringify({to:lead.email,subject:'Fixture',body:'Test'});
  db.prepare("INSERT INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,first_attempt,attempt_provider,created_at,updated_at) VALUES (?,?,100,'approved',?,?,?,NULL,?,?)")
    .run(business,id,randomToken(),payload,at,at,at);
  let calls=0;
  const result=await runPilotScheduler(db,business,async()=>{calls++;throw Error('Unexpected send');});
  assert.equal(calls,0);
  assert.equal(result.failed,1);
  assert.equal(db.prepare('SELECT state FROM pilot_deliveries WHERE step=100').get()?.state,'failed');
});

test('multi-trigger workflow enters only the branch matching its actual event',t=>{
  const {db,business}=fixture(t);
  const id=(createLead(db,business,lead).body as any).id;
  const nodes=[
    {id:'a',type:'lead_created',label:'Lead entry',x:0,y:0,config:{}},
    {id:'b',type:'quote_created',label:'Quote entry',x:0,y:0,config:{}},
    {id:'la',type:'add_note',label:'Lead action',x:0,y:0,config:{note:'lead-only'}},
    {id:'qa',type:'add_note',label:'Quote action',x:0,y:0,config:{note:'quote-only'}}
  ];
  const edges=[{id:'e1',from:'a',to:'la'},{id:'e2',from:'b',to:'qa'},{id:'e3',from:'b',to:'a'}];
  const made=createVisualWorkflow(db,business,{name:'Multiple triggers',enabled:true,nodes,edges});
  assert.equal(made.status,201);
  const result=fireQuoteWorkflow(db,business,id,'quote_created');
  assert.equal(result?.[0].triggerType,'quote_created');
  assert.deepEqual(result?.[0].steps.map(x=>x.label),['Quote entry','Quote action']);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM quote_events WHERE details='lead-only'").get()?.n,0);
  const duplicate=[...nodes,{...nodes[1],id:'duplicate'}];
  assert.equal(createVisualWorkflow(db,business,{name:'Ambiguous triggers',enabled:true,nodes:duplicate,edges}).status,400);
  // Legacy stored graphs with duplicate matching trigger types also fail closed.
  db.prepare('UPDATE pilot_visual_workflows SET nodes_json=? WHERE id=?')
    .run(JSON.stringify(duplicate),(made.body as any).id);
  assert.deepEqual(fireQuoteWorkflow(db,business,id,'quote_created'),[]);
});
