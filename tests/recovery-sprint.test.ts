import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initPilot } from '../src/server/pilot-core.js';
import { openDatabase } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { getRecoverySprints,getRecoverySprint,startRecoverySprint,finishRecoverySprint,recoverySprintCsv } from '../src/server/pilot-recovery-sprint.js';
import type {RecoverySprint} from '../src/shared/recovery-sprint.js';
import {provisionClient} from '../src/server/pilot-onboarding.js';
import {recoveryDesk} from '../src/server/pilot-recovery-desk.js';

test('fixed cohort reports actual observed transitions, removal, changing status and immutable aggregate finish',t=>{
  const db=openDatabase(':memory:');createApp(db,{pilot:true});t.after(()=>db.close());
  const now=new Date(Date.now()-3600000),started=now.toISOString(),later=new Date(Date.now()+10000);
  const add=db.prepare("INSERT INTO businesses(name,time_zone,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at) VALUES (?,'Europe/London','[0]',0,'s','b','s',?,?)");
  const a=Number(add.run('Sprint A',started,started).lastInsertRowid),b=Number(add.run('Sprint B',started,started).lastInsertRowid);
  let seq=0;const quote=(business:number,name:string,value:number,status='open')=>Number(db.prepare(`INSERT INTO quotes(business_id,name,email,service,quote_date,value,status,consent,preferred_channel,dedup_key,created_at,updated_at)
    VALUES(?,?,?,'Private service','2020-01-01',?,?,0,'email',?,?,?)`).run(business,name,name+'@example.test',value,status,'key'+(++seq),started,started).lastInsertRowid);
  const win=quote(a,'PrivateWin',500),lost=quote(a,'PrivateLost',100),removed=quote(a,'PrivateRemoved',200),open=quote(a,'PrivateOpen',400);
  const untracked=quote(a,'PrivateUntracked',700),unpriced=quote(a,'PrivateUnpriced',0);
  const foreign=quote(b,'OtherTenant',100000);
  assert.deepEqual(getRecoverySprints(db,a),{active:null,lastCompleted:null});
  const result=startRecoverySprint(db,a,now);assert.equal(result.status,201);
  const baseline=result.body as RecoverySprint;
  assert.equal(baseline.baseline.records,6);assert.equal(baseline.baseline.pricedQuoteValue,1900);assert.equal(baseline.baseline.unpricedQuotes,1);
  assert.equal(baseline.progress.stillFlagged,6);
  assert.equal(startRecoverySprint(db,a,now).status,409);
  assert.equal(getRecoverySprint(db,b,baseline.id),null);
  assert.equal(finishRecoverySprint(db,b,baseline.id,later).status,404);
  // The initial cohort is immutable: later arrivals (including a won one) never inflate it.
  const newArrival=quote(a,'NewPrivate',2000);db.prepare("UPDATE quotes SET status='won' WHERE id IN (?, ?, ?, ?)").run(win,unpriced,newArrival,untracked);
  db.prepare('DELETE FROM pilot_quote_win_evidence WHERE quote_id=?').run(untracked);
  db.prepare("UPDATE quotes SET status='lost' WHERE id=?").run(lost);
  db.prepare('DELETE FROM quotes WHERE id=?').run(removed);
  db.prepare("UPDATE quotes SET value=999 WHERE id=?").run(win);
  db.prepare("UPDATE quotes SET quote_date='2099-01-01' WHERE id=?").run(open);
  const active=getRecoverySprints(db,a,later).active!;
  assert.deepEqual(active.progress,{stillFlagged:0,openNotFlagged:1,won:3,lost:1,removed:1,observedWinCount:2,observedWinValue:500,winsWithoutValue:1,untrackedWon:1});
  assert.equal(active.baseline.pricedQuoteValue,1900);
  assert.equal(active.progress.won+active.progress.lost+active.progress.removed+active.progress.openNotFlagged+active.progress.stillFlagged,active.baseline.records);
  // If the workspace currency changes, never combine potentially non-comparable amounts.
  db.prepare("UPDATE businesses SET time_zone='Asia/Kolkata' WHERE id=?").run(a);
  assert.equal(getRecoverySprints(db,a,later).active?.progress.observedWinValue,null);
  db.prepare("UPDATE businesses SET time_zone='Europe/London' WHERE id=?").run(a);
  assert.equal(getRecoverySprints(db,a,later).active?.progress.observedWinValue,null);
  const final=finishRecoverySprint(db,a,baseline.id,later);assert.equal(final.status,200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pilot_recovery_sprint_records WHERE sprint_id=?').get(baseline.id)?.n,0);
  assert.equal(finishRecoverySprint(db,a,baseline.id,later).status,409);
  db.prepare("UPDATE quotes SET status='open' WHERE id=?").run(win);
  assert.deepEqual(getRecoverySprint(db,a,baseline.id,new Date(Date.now()+200000)),final.body);
  const csv=recoverySprintCsv(final.body as RecoverySprint);
  assert.match(csv,/Fixed cohort/);assert.doesNotMatch(csv,/PrivateWin|NewPrivate|OtherTenant|example.test|Private service/);
  assert.equal(startRecoverySprint(db,b,later).status,201);
  db.prepare('DELETE FROM businesses WHERE id=?').run(b);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pilot_recovery_sprints WHERE business_id=?').get(b)?.n,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM quotes WHERE id=?').get(foreign)?.n,0);
});

test('isolated sample workspace has useful fictional review cases and cannot enable live delivery',t=>{
  const db=openDatabase(':memory:');createApp(db,{pilot:true});t.after(()=>db.close());
  const result=provisionClient(db,{name:'Demo',ownerEmail:'owner@example.test',blueprintId:'plumbing_heating',includeSampleData:true});
  assert.equal(result.status,201);const b=Number((result.body as any).businessId);
  assert.equal((result.body as any).sample,true);
  const row=db.prepare('SELECT is_sample,owner_email FROM businesses WHERE id=?').get(b);
  assert.equal(row?.is_sample,1);assert.equal(row?.owner_email,'');
  const desk=recoveryDesk(db,b);
  assert.equal(desk.sample,true);assert.equal(desk.liveDelivery,false);
  assert.equal(desk.totals.records,3);assert.equal(desk.totals.pricedQuoteValue,2000);
  assert.equal(desk.counts.callback_due,1);assert.equal(desk.counts.customer_replied,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM quotes WHERE business_id=? AND consent<>0').get(b)?.n,0);
  assert.throws(()=>db.prepare('UPDATE pilot_settings SET live=1 WHERE business_id=?').run(b),/Demo workspace/);
  assert.equal(db.prepare('SELECT live FROM pilot_settings WHERE business_id=?').get(b)?.live,0);
  const real=provisionClient(db,{name:'Real',blueprintId:'plumbing_heating'});
  const realId=Number((real.body as any).businessId);
  assert.equal(db.prepare('SELECT is_sample FROM businesses WHERE id=?').get(realId)?.is_sample,0);
  assert.equal(recoveryDesk(db,realId).totals.records,0);
  assert.equal(startRecoverySprint(db,realId).status,400);
});


test('additive schema upgrades existing workspaces and retains active pilot across restart',t=>{
  const dir=mkdtempSync(join(tmpdir(),'ledger-recovery-migration-')),file=join(dir,'data.db');
  let db=openDatabase(file);t.after(()=>{try{db.close();}finally{rmSync(dir,{recursive:true,force:true});}});
  initPilot(db); // prior release tables exist, new sprint tables have not yet been installed
  const at=new Date().toISOString();
  const b=Number(db.prepare("INSERT INTO businesses(name,email_subject_template,email_body_template,sms_body_template,follow_up_days_json,min_gap_days,created_at,updated_at) VALUES ('Legacy fixture','s','b','s','[0]',0,?,?)").run(at,at).lastInsertRowid);
  const id=Number(db.prepare(`INSERT INTO quotes(business_id,name,email,service,quote_date,value,status,consent,preferred_channel,dedup_key,created_at,updated_at)
    VALUES (?,'LegacyPrivate','legacy@example.test','Existing service','2020-01-01',350,'open',0,'email','existing',?,?)`).run(b,at,at).lastInsertRowid);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='pilot_recovery_sprints'").get(),undefined);
  createApp(db,{pilot:true});
  assert.equal(db.prepare('SELECT value FROM quotes WHERE id=?').get(id)?.value,350);
  const started=startRecoverySprint(db,b).body as RecoverySprint;assert.equal(started.baseline.pricedQuoteValue,350);
  db.close();db=openDatabase(file);createApp(db,{pilot:true});
  const active=getRecoverySprints(db,b).active!;
  assert.equal(active.id,started.id);assert.deepEqual(active.baseline,started.baseline);
  assert.equal(active.progress.stillFlagged,1);
  assert.equal(finishRecoverySprint(db,b,active.id).status,200);
  assert.equal(db.prepare('PRAGMA quick_check(1)').get()?.quick_check,'ok');
});
