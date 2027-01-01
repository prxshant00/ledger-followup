import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/server/db.js';
import {createApp} from '../src/server/app.js';
import {getQuoteReviewPlan,saveQuoteReviewPlan} from '../src/server/pilot-quote-review.js';
import {recoveryDesk,recoveryDeskCsv} from '../src/server/pilot-recovery-desk.js';
import {recordReply} from '../src/server/pilot-core.js';
import type {QuoteReviewState} from '../src/shared/quote-review-plan.js';

test('quote review plans preserve delivery safeguards, surface due/changed records and reject stale saves',t=>{
  const db=openDatabase(':memory:');createApp(db,{pilot:true});t.after(()=>db.close());
  const now=new Date('2027-01-01T23:45:00Z');const at=now.toISOString();
  const insert=db.prepare("INSERT INTO businesses(name,time_zone,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at) VALUES (?,'Asia/Kolkata','[2]',0,'s','b','s',?,?)");
  const a=Number(insert.run('Alpha',at,at).lastInsertRowid),b=Number(insert.run('Beta',at,at).lastInsertRowid);
  let sequence=0;
  const quote=(biz:number,name:string,status:string,quoteDate='2027-01-02')=>Number(db.prepare(
    "INSERT INTO quotes(business_id,name,email,service,quote_date,value,status,consent,preferred_channel,dedup_key,created_at,updated_at) VALUES (?,?,?,'Private service',?,1000,?,0,'email',?,?,?)"
  ).run(biz,name,name+'@example.test',quoteDate,status,'key'+(++sequence),at,at).lastInsertRowid);
  const replied=quote(a,'RepliedPrivate','replied');
  const open=quote(a,'OpenPrivate','open','2026-12-01');
  const foreign=quote(b,'ForeignPrivate','open');
  const lead=quote(a,'LeadPrivate','open');db.prepare("INSERT INTO pilot_leads(quote_id,business_id,stage,created_at,updated_at) VALUES (?,?,'new',?,?)").run(lead,a,at,at);
  const initial=getQuoteReviewPlan(db,a,replied,now)!;
  assert.equal(initial.today,'2027-01-02');
  assert.equal(initial.plan,null);
  assert.equal(getQuoteReviewPlan(db,a,foreign,now),null);
  assert.equal(getQuoteReviewPlan(db,a,lead,now),null);
  assert.equal(saveQuoteReviewPlan(db,b,replied,{action:'save',version:initial.version,owner:'Team',reviewDate:'2027-01-04'},now).status,404);
  assert.equal(saveQuoteReviewPlan(db,a,replied,{action:'save',version:initial.version,owner:'Team',reviewDate:'2027-01-01'},now).status,400);
  assert.equal(saveQuoteReviewPlan(db,a,replied,{action:'save',version:initial.version,owner:'',reviewDate:'2027-01-04'},now).status,400);
  const planned=saveQuoteReviewPlan(db,a,replied,{action:'save',version:initial.version,owner:'Owner',reviewDate:'2027-01-04'},now);
  assert.equal(planned.status,200);
  const saved=planned.body as QuoteReviewState;assert.equal(saved.plan?.reviewDate,'2027-01-04');
  assert.equal(saveQuoteReviewPlan(db,a,replied,{action:'clear',version:initial.version},now).status,409);
  const d1=recoveryDesk(db,a,now);
  assert.equal(d1.items.some(x=>x.id===replied),false);
  assert.equal(d1.plannedQuoteReviews.find(x=>x.id===replied)?.owner,'Owner');
  const due=recoveryDesk(db,a,new Date('2027-01-03T18:30:00Z'));
  assert.ok(due.items.find(i=>i.id===replied)?.reasons.includes('quote_review_due'));
  // Provider/manual recorded reply invalidates even a future internal plan.
  recordReply(db,a,replied,'Private reply fixture');
  const changed=getQuoteReviewPlan(db,a,replied,now)!;
  assert.equal(changed.plan?.needsReview,true);
  assert.equal(saveQuoteReviewPlan(db,a,replied,{action:'save',version:saved.version,owner:'Owner',reviewDate:'2027-01-05'},now).status,409);
  assert.ok(recoveryDesk(db,a,now).items.find(i=>i.id===replied)?.reasons.includes('customer_replied'));
  // Schedule does not suppress real due follow-up/approval flags on an open quote.
  const openInitial=getQuoteReviewPlan(db,a,open,now)!;
  db.prepare("INSERT INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,created_at,updated_at) VALUES (?,?,1,'awaiting_approval','synthetic-token','{}',?,?)").run(a,open,at,at);
  assert.equal(saveQuoteReviewPlan(db,a,open,{action:'save',version:openInitial.version,owner:'Scheduler',reviewDate:'2027-01-05'},now).status,200);
  const active=recoveryDesk(db,a,now);
  const openFlag=active.items.find(i=>i.id===open)!;
  assert.ok(openFlag.reasons.includes('followup_due'));assert.ok(openFlag.reasons.includes('approval_waiting'));
  assert.equal(active.plannedQuoteReviews.find(i=>i.id===open)?.alsoFlagged,true);
  assert.equal(db.prepare('SELECT consent,status FROM quotes WHERE id=?').get(open)?.consent,0);
  assert.equal(db.prepare('SELECT state FROM pilot_deliveries WHERE quote_id=?').get(open)?.state,'awaiting_approval');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM outbox_messages').get()?.n,0);
  assert.doesNotMatch(recoveryDeskCsv(active),/RepliedPrivate|ForeignPrivate|Private service|Owner|Scheduler/);
  // A clear increments revision (no stale create-clear ABA), and closed quote cannot be planned.
  const beforeClear=getQuoteReviewPlan(db,a,open,now)!;
  const cleared=saveQuoteReviewPlan(db,a,open,{action:'clear',version:beforeClear.version},now);assert.equal(cleared.status,200);
  assert.equal((cleared.body as QuoteReviewState).plan,null);
  assert.equal(saveQuoteReviewPlan(db,a,open,{action:'save',version:openInitial.version,owner:'Scheduler',reviewDate:'2027-01-05'},now).status,409);
  db.prepare("UPDATE quotes SET status='won' WHERE id=?").run(replied);
  assert.equal(saveQuoteReviewPlan(db,a,replied,{action:'clear',version:getQuoteReviewPlan(db,a,replied,now)!.version},now).status,409);
  assert.equal(recoveryDesk(db,a,now).items.some(i=>i.id===replied),false);
  db.prepare('DELETE FROM quotes WHERE id=?').run(replied);
  assert.equal(db.prepare('SELECT 1 FROM pilot_quote_review_plans WHERE quote_id=?').get(replied),undefined);
});
