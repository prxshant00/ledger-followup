import type {AppDatabase} from './db.js';
import {escapeSpreadsheetCell} from './csv.js';
import {recoveryDesk} from './pilot-recovery-desk.js';
import {currencyForTimeZone} from './pilot-lead-report.js';
import type {RecoveryBaseline,RecoverySprint,RecoverySprintState,SprintProgress} from '../shared/recovery-sprint.js';

const days=14;
export function initRecoverySprints(db:AppDatabase){
  db.exec(`
    CREATE TABLE IF NOT EXISTS pilot_recovery_sprints (
      id INTEGER PRIMARY KEY AUTOINCREMENT, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      started_at TEXT NOT NULL,target_at TEXT NOT NULL,finished_at TEXT,
      sample INTEGER NOT NULL CHECK(sample IN(0,1)),currency TEXT NOT NULL,zone_changed INTEGER NOT NULL DEFAULT 0,
      baseline_json TEXT NOT NULL,final_json TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS pilot_one_active_recovery_sprint ON pilot_recovery_sprints(business_id) WHERE finished_at IS NULL;
    CREATE INDEX IF NOT EXISTS pilot_recovery_sprint_business ON pilot_recovery_sprints(business_id,id);
    CREATE TABLE IF NOT EXISTS pilot_recovery_sprint_records (
      id INTEGER PRIMARY KEY, sprint_id INTEGER NOT NULL REFERENCES pilot_recovery_sprints(id) ON DELETE CASCADE,
      quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL, UNIQUE(sprint_id,quote_id)
    );
    CREATE INDEX IF NOT EXISTS pilot_recovery_sprint_quote ON pilot_recovery_sprint_records(quote_id);
    CREATE TRIGGER IF NOT EXISTS pilot_sprint_workspace_zone_changed AFTER UPDATE OF time_zone ON businesses
      WHEN NEW.time_zone<>OLD.time_zone
      BEGIN UPDATE pilot_recovery_sprints SET zone_changed=1 WHERE business_id=NEW.id AND finished_at IS NULL; END;
  `);
}
type Row={id:number;business_id:number;started_at:string;target_at:string;finished_at:string|null;sample:number;currency:string;zone_changed:number;baseline_json:string;final_json:string|null};
type Result={status:number;body:unknown};
const bad=(status:number,error:string):Result=>({status,body:{error}});
const validMoney=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=100000000;
function calculate(db:AppDatabase,row:Row,now:Date):RecoverySprint{
  // Completed snapshots remain fixed. Only aggregates survive closure;
  // recorded customer identifiers are deleted from the cohort table.
  if(row.finished_at&&row.final_json)return JSON.parse(row.final_json) as RecoverySprint;
  const desk=recoveryDesk(db,row.business_id,now);
  const flagged=new Set(desk.items.map(i=>i.id));
  const currencyChanged=row.zone_changed===1||currencyForTimeZone(desk.timezone)!==row.currency;
  const baseline=JSON.parse(row.baseline_json) as RecoveryBaseline;
  const members=db.prepare(`SELECT q.id,q.status,w.won_at,w.value_at_win
    FROM pilot_recovery_sprint_records s LEFT JOIN quotes q ON q.id=s.quote_id AND q.business_id=?
    LEFT JOIN pilot_quote_win_evidence w ON w.quote_id=q.id AND w.business_id=q.business_id
    WHERE s.sprint_id=?`).all(row.business_id,row.id) as {id:number|null;status:string|null;won_at:string|null;value_at_win:number|null}[];
  const progress:SprintProgress={stillFlagged:0,openNotFlagged:0,won:0,lost:0,removed:0,
    observedWinCount:0,observedWinValue:currencyChanged?null:0,winsWithoutValue:0,untrackedWon:0};
  const start=Date.parse(row.started_at),end=now.getTime();
  for(const member of members){
    if(member.id===null){progress.removed++;continue;}
    if(member.status==='won'){
      progress.won++;
      const at=member.won_at?Date.parse(member.won_at):NaN;
      if(!Number.isFinite(at)||at<start||at>end){progress.untrackedWon++;continue;}
      progress.observedWinCount++;
      if(!validMoney(member.value_at_win)||member.value_at_win===0)progress.winsWithoutValue++;
      else if(progress.observedWinValue!==null)progress.observedWinValue+=member.value_at_win;
    }else if(member.status==='lost')progress.lost++;
    else if(flagged.has(member.id))progress.stillFlagged++;
    else progress.openNotFlagged++;
  }
  if(progress.observedWinValue!==null)progress.observedWinValue=Math.round(progress.observedWinValue*100)/100;
  return {id:row.id,startedAt:row.started_at,targetAt:row.target_at,finishedAt:row.finished_at,asOf:now.toISOString(),sample:row.sample===1,
    currency:row.currency,currencyChanged,baseline,progress};
}
export function getRecoverySprints(db:AppDatabase,b:number,now=new Date()):RecoverySprintState{
  const active=db.prepare('SELECT * FROM pilot_recovery_sprints WHERE business_id=? AND finished_at IS NULL').get(b) as Row|undefined;
  const previous=db.prepare('SELECT * FROM pilot_recovery_sprints WHERE business_id=? AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 1').get(b) as Row|undefined;
  return {active:active?calculate(db,active,now):null,lastCompleted:previous?calculate(db,previous,now):null};
}
export function getRecoverySprint(db:AppDatabase,b:number,id:number,now=new Date()){
  const row=db.prepare('SELECT * FROM pilot_recovery_sprints WHERE business_id=? AND id=?').get(b,id) as Row|undefined;
  return row?calculate(db,row,now):null;
}
export function startRecoverySprint(db:AppDatabase,b:number,now=new Date()):Result{
  db.exec('BEGIN IMMEDIATE');
  try{
    if(db.prepare('SELECT 1 FROM pilot_recovery_sprints WHERE business_id=? AND finished_at IS NULL').get(b)){
      db.exec('ROLLBACK');return bad(409,'A recovery pilot is already active. Finish it before starting another.');
    }
    const desk=recoveryDesk(db,b,now);
    if(!desk.items.length){db.exec('ROLLBACK');return bad(400,'No current review items. Capture or import existing enquiries and quotes first.');}
    // Capture only the current cohort and aggregate values. Never persist names,
    // contact information, customer messages, or the mutable desk contents.
    const id=Number(db.prepare(`INSERT INTO pilot_recovery_sprints(business_id,started_at,target_at,sample,currency,baseline_json)
      VALUES(?,?,?,?,?,?)`).run(b,now.toISOString(),new Date(now.getTime()+days*86400000).toISOString(),Number(desk.sample),
      currencyForTimeZone(desk.timezone),JSON.stringify(desk.totals)).lastInsertRowid);
    const insert=db.prepare('INSERT INTO pilot_recovery_sprint_records(sprint_id,quote_id) VALUES (?,?)');
    for(const item of desk.items)insert.run(id,item.id);
    const sprint=getRecoverySprint(db,b,id,now)!;
    db.exec('COMMIT');return {status:201,body:sprint};
  }catch(err){db.exec('ROLLBACK');throw err;}
}
export function finishRecoverySprint(db:AppDatabase,b:number,id:number,now=new Date()):Result{
  db.exec('BEGIN IMMEDIATE');
  try{
    const row=db.prepare('SELECT * FROM pilot_recovery_sprints WHERE business_id=? AND id=?').get(b,id) as Row|undefined;
    if(!row){db.exec('ROLLBACK');return bad(404,'Recovery pilot not found.');}
    if(row.finished_at){db.exec('ROLLBACK');return bad(409,'This recovery pilot is already finished.');}
    const final:RecoverySprint={...calculate(db,row,now),finishedAt:now.toISOString()};
    db.prepare('UPDATE pilot_recovery_sprints SET finished_at=?,final_json=? WHERE business_id=? AND id=?').run(final.finishedAt,JSON.stringify(final),b,id);
    db.prepare('DELETE FROM pilot_recovery_sprint_records WHERE sprint_id=?').run(id);
    db.exec('COMMIT');return {status:200,body:final};
  }catch(err){db.exec('ROLLBACK');throw err;}
}
export function recoverySprintCsv(s:RecoverySprint){
  const p=s.progress,b=s.baseline;
  const rows:(string|number)[][]=[
    ['Metric','Value'],['Pilot started (UTC)',s.startedAt],['Suggested review date (UTC)',s.targetAt],['Snapshot at (UTC)',s.asOf],
    ['Finished (UTC)',s.finishedAt??'Active'],['Sample workspace',s.sample?'Yes — fictional':'No'],['Baseline currency convention',s.currency],
    ['Baseline review cohort (unique records)',b.records],['Baseline enquiries',b.enquiries],['Baseline quotes',b.quotes],
    ['Baseline quotes with no positive value',b.unpricedQuotes],['Baseline quoted estimate value',b.pricedQuoteValue],
    ['Current cohort records still flagged',p.stillFlagged],['Current cohort records open but not flagged',p.openNotFlagged],
    ['Current cohort records marked won',p.won],['Current cohort records marked lost',p.lost],['Cohort records removed or unavailable',p.removed],
    ['Observed win transitions in pilot among currently won cohort items',p.observedWinCount],
    ['Observed win quote value at recorded transition',p.observedWinValue??'Not comparable — workspace time zone or currency convention changed'],
    ['Observed wins without positive recorded value',p.winsWithoutValue],['Current won records without tracked transition in pilot',p.untrackedWon],
    ['Method','Fixed cohort captured at start; new arrivals are not part of this cohort. Open but not flagged is not evidence of resolution. A reopened, lost or removed record is not counted as currently won.'],
    ['Value caveat','Observed quote amounts are not collected revenue, causal recovery or profit. No currency conversion. Contact outside Ledger may be unrecorded.'],
    ['Privacy','Aggregate only. Completion freezes totals and removes internal cohort references. No customer data or automated sends.']
  ];
  return rows.map(row=>row.map(escapeSpreadsheetCell).join(',')).join('\r\n');
}
