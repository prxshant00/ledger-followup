import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { openDatabase } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { leadReport, leadSummaryCsv } from '../src/server/pilot-lead-report.js';
import { recordReply, randomToken } from '../src/server/pilot-core.js';

const time=(offsetMinutes:number)=>new Date(Date.now()+offsetMinutes*60000).toISOString();
function fixture(t:any) {
  const prior={...process.env};
  Object.assign(process.env,{LEDGER_ADMIN_PASSWORD:'synthetic-admin-password',LEDGER_ALLOW_LIVE:'0',
    LEDGER_MASTER_KEY:Buffer.alloc(32,1).toString('base64'),LEDGER_PUBLIC_URL:'https://fixture.example.test',
    RESEND_API_KEY:'synthetic-only',RESEND_FROM:'owner@example.test',LEDGER_REPLY_DOMAIN:'reply.example.test',
    RESEND_WEBHOOK_SECRET:'whsec_'+Buffer.alloc(32,2).toString('base64')});
  const db=openDatabase(':memory:');
  const app=createApp(db,{pilot:true}), at=time(-300);
  const addBusiness=db.prepare(`INSERT INTO businesses(name,time_zone,sending_hours_start,sending_hours_end,
    follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at)
    VALUES (?,'Europe/London','00:00','23:59','[0]',0,'s','b','s',?,?)`);
  const a=Number(addBusiness.run('Synthetic A',at,at).lastInsertRowid);
  const b=Number(addBusiness.run('Synthetic B',at,at).lastInsertRowid);
  function quote(business:number,name:string,value:number,status='open',email=name.toLowerCase()+'@example.test') {
    return Number(db.prepare(`INSERT INTO quotes(business_id,name,email,service,quote_date,value,status,consent,preferred_channel,
      dedup_key,source,created_at,updated_at) VALUES (?,?,?,'Private fixture service','2020-01-01',?,?,1,'email',?,'Private source',?,?)`)
      .run(business,name,email,value,status,randomToken(),at,at).lastInsertRowid);
  }
  function send(business:number,id:number,provider='resend',step=1,sentAt=time(-120),recipient?:string,status='sent') {
    const email=recipient??String(db.prepare('SELECT email FROM quotes WHERE id=?').get(id)?.email);
    db.prepare(`INSERT INTO outbox_messages(business_id,quote_id,step_number,delivery_mode,channel,recipient,body,status,sent_at,created_at,updated_at)
      VALUES (?,?,?,?,'email',?,'Private body',?,?,?,?)`).run(business,id,step,provider,email,status,sentAt,sentAt,sentAt);
  }
  function win(id:number) {
    db.prepare("UPDATE quotes SET status='won',updated_at='2020-01-01T00:00:00.000Z' WHERE id=?").run(id);
  }
  function lead(business:number,id:number,createdAt:string,dueAt:string|null,converted=0,stage='new') {
    db.prepare('INSERT INTO pilot_leads(quote_id,business_id,stage,due_at,converted,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(id,business,stage,dueAt,converted,createdAt,createdAt);
  }
  t.after(()=>{
    db.close();
    for(const key of Object.keys(process.env)) if(!(key in prior)) delete process.env[key];
    Object.assign(process.env,prior);
  });
  return {db,app,a,b,quote,send,win,lead};
}

test('quote wins capture value and accepted recipient-matched evidence at actual transition and exclude historical imports',t=>{
  const f=fixture(t);
  const historic=f.quote(f.a,'HistoricPersonUnique',900,'won');
  const associated=f.quote(f.a,'Associated',200);
  f.send(f.a,associated,'resend');
  recordReply(f.db,f.a,associated,'Manual reply record');
  f.win(associated);
  // A value edit and duplicate mark-won must not rewrite the captured value or date.
  f.db.prepare("UPDATE quotes SET value=999,status='won' WHERE id=?").run(associated);
  const simulated=f.quote(f.a,'Simulated',100);f.send(f.a,simulated,'mock');f.win(simulated);
  const late=f.quote(f.a,'AfterWin',50);f.win(late);f.send(f.a,late,'smtp');
  const wrongRecipient=f.quote(f.a,'ChangedRecipient',40);f.send(f.a,wrongRecipient,'smtp',1,time(-120),'old@example.test');f.win(wrongRecipient);
  const failed=f.quote(f.a,'FailedSend',30);f.send(f.a,failed,'resend',1,time(-120),undefined,'failed');f.win(failed);
  const postWin=f.quote(f.a,'FutureSend',20);f.send(f.a,postWin,'smtp',1,time(60));f.win(postWin);
  const foreign=f.quote(f.a,'ForeignSend',10);f.send(f.b,foreign);f.win(foreign);
  const other=f.quote(f.b,'OtherTenant',10000);f.send(f.b,other,'smtp');f.win(other);
  const lead=f.quote(f.a,'UnconvertedLead',500);f.lead(f.a,lead,time(-200),null);f.win(lead);
  const report=leadReport(f.db,f.a,'week',new Date(Date.now()+1000));
  assert.equal(report.currency,'GBP');
  assert.equal(report.revenue.trackedWonCount,7);
  assert.equal(report.revenue.trackedWonValue,450);
  assert.equal(report.revenue.associatedWonCount,1);
  assert.equal(report.revenue.associatedWonValue,200);
  assert.equal(report.revenue.recordedReplyWonCount,1);
  assert.equal(report.revenue.recordedReplyWonValue,200);
  assert.equal(report.revenue.confirmedReplyWonCount,0,'manual reply does not establish verified provider receipt');
  assert.equal(report.revenue.untrackedWinsExcluded,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM pilot_quote_win_evidence WHERE quote_id=?').get(historic)?.n,0);
  const summary=leadSummaryCsv(report);
  for(const privateText of ['HistoricPersonUnique','Associated@example','OtherTenant','Private fixture service','Private source','Private body','AfterWin'])
    assert.doesNotMatch(summary,new RegExp(privateText,'i'));
  assert.match(summary,/No causal attribution/);
});

test('latest won transition is counted once and reopened quotes leave the current-period result',t=>{
  const f=fixture(t), id=f.quote(f.a,'Reopened',100);
  f.send(f.a,id,'smtp');
  f.win(id);
  let report=leadReport(f.db,f.a,'week',new Date(Date.now()+1000));
  assert.equal(report.revenue.trackedWonCount,1);
  assert.equal(report.revenue.associatedWonValue,100);
  f.db.prepare("UPDATE quotes SET status='open',value=250 WHERE id=?").run(id);
  report=leadReport(f.db,f.a,'week');
  assert.equal(report.revenue.trackedWonCount,0);
  assert.equal(report.revenue.pipelineValue,250);
  f.win(id);
  report=leadReport(f.db,f.a,'week',new Date(Date.now()+1000));
  assert.equal(report.revenue.trackedWonCount,1);
  assert.equal(report.revenue.trackedWonValue,250);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM pilot_quote_win_evidence').get()?.n,1);
  f.db.prepare('UPDATE pilot_quote_win_evidence SET won_at=? WHERE quote_id=?').run(time(-10*1440),id);
  assert.equal(leadReport(f.db,f.a,'week').revenue.trackedWonCount,0);
  assert.equal(leadReport(f.db,f.a,'month').revenue.trackedWonCount,1);
  f.db.prepare('DELETE FROM quotes WHERE id=?').run(id);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM pilot_quote_win_evidence').get()?.n,0);
});

test('current pipeline and due records are scoped and deduplicated, timing measures only recorded accepted sends',t=>{
  const f=fixture(t);
  const due1=f.quote(f.a,'DueQuote',300);
  const due2=f.quote(f.a,'AlreadySent',100);f.send(f.a,due2,'smtp');
  const replied=f.quote(f.a,'RepliedQuote',75,'replied');
  const pending=f.quote(f.a,'PendingQuote',50);f.send(f.a,pending,'resend');
  for(const step of [100,101]) f.db.prepare(`INSERT INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,created_at,updated_at)
    VALUES (?,?,?,'awaiting_approval',?,'{}',?,?)`).run(f.a,pending,step,randomToken(),time(-60),time(-60));
  f.db.prepare(`INSERT INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,created_at,updated_at)
    VALUES (?,?,100,'awaiting_approval',?,'{}',?,?)`).run(f.a,due1,randomToken(),time(-60),time(-60));
  const enquiry=f.quote(f.a,'NewEnquiry',999);f.lead(f.a,enquiry,time(-120),time(-60));f.send(f.a,enquiry,'resend',1,time(-90));
  const noEmail=f.quote(f.a,'NoRealSend',888);f.lead(f.a,noEmail,time(-120),null);f.send(f.a,noEmail,'mock',1,time(-90));
  for(const quoteId of [enquiry,noEmail]) f.db.prepare(`INSERT INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,created_at,updated_at)
    VALUES (?,?,100,'awaiting_approval',?,'{}',?,?)`).run(f.a,quoteId,randomToken(),time(-60),time(-60));
  const invalidDue=f.quote(f.a,'ClosedEnquiry',777,'lost');f.lead(f.a,invalidDue,time(-120),time(-60));
  const other=f.quote(f.b,'Other',5000);f.lead(f.b,other,time(-120),time(-60));
  const report=leadReport(f.db,f.a,'week');
  assert.equal(report.revenue.openQuoteCount,3);
  assert.equal(report.revenue.repliedQuoteCount,1);
  assert.equal(report.revenue.pipelineValue,525);
  assert.equal(report.revenue.overdueQuoteCount,1);
  assert.equal(report.revenue.pendingApprovalQuoteCount,2);
  assert.equal(report.revenue.actionableQuoteCount,2);
  assert.equal(report.dueNow,1);
  assert.equal(report.revenue.pendingApprovalLeadCount,2);
  assert.equal(report.revenue.actionableLeadCount,2);
  assert.equal(report.revenue.actionableTotal,4);
  assert.deepEqual(report.routing,{unassigned:2,unscheduled:1,needsRouting:2});
  assert.equal(report.total,3);
  assert.equal(report.firstSendCoverage,1);
  assert.equal(report.medianFirstSendMinutes,30);
});

test('signed provider receipt tracks verified reply without customer data; invalid signatures and manual replies do not qualify',async t=>{
  const f=fixture(t);
  const id=f.quote(f.a,'ProviderReply',400,'open','recipient@example.test');
  f.send(f.a,id,'resend',1,time(-90));
  const token=randomToken();
  const d=Number(f.db.prepare(`INSERT INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,attempt_provider,first_attempt,created_at,updated_at)
    VALUES (?,?,1,'accepted',?,?,'resend',?,?,?)`)
    .run(f.a,id,token,JSON.stringify({to:'recipient@example.test'}),time(-91),time(-91),time(-90)).lastInsertRowid);
  const server=f.app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const originalFetch=globalThis.fetch;
  let receivingCalls=0;
  globalThis.fetch=async (input,init)=>{
    if(String(input)==='https://api.resend.com/emails/receiving/synthetic-receipt') {
      receivingCalls++;
      return Response.json({from:'recipient@example.test',to:['reply+'+token+'@reply.example.test'],text:'Private reply body'});
    }
    if(String(input).startsWith(url)) return originalFetch(input,init);
    throw Error('Unexpected external request');
  };
  try {
    const raw=JSON.stringify({type:'email.received',data:{email_id:'synthetic-receipt'}});
    const eventId='signed-receipt',ts=String(Math.floor(Date.now()/1000));
    const sig=crypto.createHmac('sha256',Buffer.alloc(32,2)).update(eventId+'.'+ts+'.'+raw).digest('base64');
    const call=(signature:string)=>fetch(url+'/api/provider/resend',{method:'POST',body:raw,headers:{
      'Content-Type':'application/json','svix-id':eventId,'svix-timestamp':ts,'svix-signature':signature}});
    assert.equal((await call('v1,invalid')).status,401);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM pilot_confirmed_reply_receipts').get()?.n,0);
    assert.equal((await call('v1,'+sig)).status,200);
    assert.equal((await call('v1,'+sig)).status,200);
    assert.equal(receivingCalls,1);
    const receipt=f.db.prepare('SELECT * FROM pilot_confirmed_reply_receipts').get() as any;
    assert.equal(receipt.delivery_id,d);
    assert.deepEqual(Object.keys(receipt).sort(),['business_id','delivery_id','id','observed_at','quote_id']);
    await sleep(10); // strict chronological evidence; same-tick observations are excluded.
    f.win(id);
    const report=leadReport(f.db,f.a,'week',new Date(Date.now()+1000));
    assert.equal(report.revenue.recordedReplyWonCount,1);
    assert.equal(report.revenue.confirmedReplyWonCount,1);
    assert.equal(report.revenue.confirmedReplyWonValue,400);
    assert.equal(report.revenue.associatedWonValue,400);
    f.db.prepare('DELETE FROM quotes WHERE id=?').run(id);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM pilot_confirmed_reply_receipts').get()?.n,0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM pilot_quote_win_evidence').get()?.n,0);
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally {
    globalThis.fetch=originalFetch;
    await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
  }
});
