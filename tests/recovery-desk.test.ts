import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { recoveryDesk,recoveryDeskCsv } from '../src/server/pilot-recovery-desk.js';
const now=new Date('2026-12-15T12:00:00Z');
const ago=(m:number)=>new Date(now.getTime()-m*60000).toISOString();
test('recovery desk finds current evidence, counts each quote once, excludes terminal records and checks contact safety without writes',t=>{
  const db=openDatabase(':memory:'); createApp(db,{pilot:true});t.after(()=>db.close());
  const create=db.prepare(`INSERT INTO businesses(name,time_zone,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at)
    VALUES(?,'Europe/London','[2,5]',0,'s','b','s',?,?)`);
  const a=Number(create.run('Alpha',ago(1000),ago(1000)).lastInsertRowid),b=Number(create.run('Beta',ago(1000),ago(1000)).lastInsertRowid);
  let sequence=0;
  function record(biz:number,name:string,value:number,status='open',email=name+'@example.test',at=ago(1000)){
    return Number(db.prepare(`INSERT INTO quotes(business_id,name,email,service,quote_date,value,status,consent,preferred_channel,dedup_key,created_at,updated_at)
      VALUES (?,?,?,'Test service','2026-12-05',?,?,1,'email',?,?,?)`).run(biz,name,email,value,status,'k'+(++sequence),at,at).lastInsertRowid);
  }
  function lead(id:number,biz:number,at:string,owner='',due:string|null=null,callback:string|null=null,converted=0,stage='new'){
    db.prepare(`INSERT INTO pilot_leads(quote_id,business_id,stage,owner,due_at,callback_due_at,converted,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id,biz,stage,owner,due,callback,converted,at,at);
  }
  function send(id:number,biz:number,step:number,mode='smtp',email?:string,at=ago(50)){
    db.prepare(`INSERT INTO outbox_messages(business_id,quote_id,step_number,delivery_mode,channel,recipient,body,status,sent_at,created_at,updated_at)
      VALUES(?,?,?,?,'email',?,'Private message','sent',?,?,?)`).run(biz,id,step,mode,email??String(db.prepare('SELECT email FROM quotes WHERE id=?').get(id)?.email),at,at,at);
  }
  const pending=record(a,'PendingPrivate',1250);db.prepare("INSERT INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,created_at,updated_at) VALUES (?,?,1,'awaiting_approval','opaque-test','{}',?,?)").run(a,pending,ago(5),ago(5));
  const waiting=record(a,'WaitingPrivate',999);lead(waiting,a,ago(45),'',ago(10),ago(2));
  send(waiting,a,-1,'mock'); // test send is not actual contact
  const contacted=record(a,'Contacted',0);lead(contacted,a,ago(45),'Owner',ago(-10));send(contacted,a,-1,'smtp',undefined,ago(20));
  const wrong=record(a,'WrongRecipient',0);lead(wrong,a,ago(60),'Owner',ago(-10));send(wrong,a,-1,'smtp','old@example.test');
  const recent=record(a,'Recent',0);lead(recent,a,ago(4),'Owner',ago(-10));
  const reached=record(a,'Reached',0);lead(reached,a,ago(45),'Owner',ago(-10));
  db.prepare("INSERT INTO quote_events(business_id,quote_id,event_type,summary,created_at) VALUES (?,?,'manual_callback_reached','Fixture',?)").run(a,reached,ago(10));
  const replied=record(a,'RepliedPrivate',300,'replied');lead(replied,a,ago(500),'Owner',null,null,1,'quoted');
  const suppressed=record(a,'SuppressedPrivate',200);db.prepare("INSERT INTO suppressions(business_id,contact_type,contact_value,created_at) VALUES (?,'email',?,?)").run(a,'suppressedprivate@example.test',ago(10));
  const complete=record(a,'Closeout',50);send(complete,a,1,'smtp',undefined,ago(9*1440));send(complete,a,2,'smtp',undefined,ago(8*1440));
  const unpriced=record(a,'Unpriced',0);
  record(a,'Won',500,'won');record(a,'Lost',500,'lost');
  const terminal=record(a,'TerminalLead',0);lead(terminal,a,ago(100),'',null,null,0,'lost');
  record(b,'OtherTenantPrivate',999999);
  const before=db.prepare('SELECT total_changes() n').get()?.n;
  const desk=recoveryDesk(db,a,now);
  assert.equal(db.prepare('SELECT total_changes() n').get()?.n,before);
  const byId=new Map(desk.items.map(i=>[i.id,i]));
  assert.deepEqual(byId.get(pending)?.reasons,['approval_waiting','followup_due']);
  assert.deepEqual(byId.get(waiting)?.reasons,['new_waiting','callback_due','followup_due','no_owner']);
  assert.equal(byId.get(waiting)?.quoteValue,null);
  assert.equal(byId.get(wrong)?.reasons.includes('new_waiting'),true);
  for(const id of [contacted,recent,reached,terminal])assert.equal(byId.has(id),false,id.toString());
  assert.equal(byId.get(replied)?.reasons[0],'customer_replied');
  assert.equal(byId.get(suppressed)?.contact,'suppressed');assert.match(byId.get(suppressed)!.nextAction,/Do not contact/);
  assert.equal(byId.get(complete)?.reasons[0],'closeout_review');assert.equal(byId.get(unpriced)?.quoteValue,null);
  assert.equal(desk.totals.pricedQuoteValue,1800);assert.equal(desk.totals.unpricedQuotes,1);assert.equal(desk.totals.records,7);
  assert.equal(desk.counts.new_waiting,2);assert.equal(desk.liveDelivery,false);
  const csv=recoveryDeskCsv(desk);
  assert.match(csv,/not losses, recovered revenue/);assert.doesNotMatch(csv,/PendingPrivate|WaitingPrivate|SuppressedPrivate|OtherTenantPrivate|Private message|example.test/);
});
