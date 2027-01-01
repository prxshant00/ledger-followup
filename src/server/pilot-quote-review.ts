import type {AppDatabase} from './db.js';
import {createHash} from 'node:crypto';
import {isValidDateYYYYMMDD} from './csv.js';
import {getLocalDateAndTime,addDaysToDateString} from './time.js';
import {logQuoteEvent} from './db.js';
import type {QuoteReviewState} from '../shared/quote-review-plan.js';

export function initQuoteReviewPlans(db:AppDatabase){
  db.exec(`
    CREATE TABLE IF NOT EXISTS pilot_quote_review_plans (
      quote_id INTEGER PRIMARY KEY REFERENCES quotes(id) ON DELETE CASCADE,
      business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      owner TEXT NOT NULL DEFAULT '',review_date TEXT,
      needs_review INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS pilot_quote_review_due ON pilot_quote_review_plans(business_id,review_date);
    -- A material change or new reply makes a previous decision to defer stale.
    -- Keep the assigned owner and date, but put the item back in today's review.
    CREATE TRIGGER IF NOT EXISTS pilot_quote_plan_changed AFTER UPDATE OF status,last_reply_at,email,phone,consent,service,value,quote_date ON quotes
      WHEN OLD.status IS NOT NEW.status OR OLD.last_reply_at IS NOT NEW.last_reply_at OR OLD.email IS NOT NEW.email OR
        OLD.phone IS NOT NEW.phone OR OLD.consent IS NOT NEW.consent OR OLD.service IS NOT NEW.service OR
        OLD.value IS NOT NEW.value OR OLD.quote_date IS NOT NEW.quote_date
      BEGIN UPDATE pilot_quote_review_plans SET needs_review=1,revision=revision+1
        WHERE quote_id=NEW.id AND business_id=NEW.business_id AND review_date IS NOT NULL; END;
    CREATE TRIGGER IF NOT EXISTS pilot_quote_plan_new_reply AFTER INSERT ON quote_events WHEN NEW.event_type='customer_replied'
      BEGIN UPDATE pilot_quote_review_plans SET needs_review=1,revision=revision+1
        WHERE quote_id=NEW.quote_id AND business_id=NEW.business_id AND review_date IS NOT NULL; END;
    CREATE TRIGGER IF NOT EXISTS pilot_quote_plan_zone_changed AFTER UPDATE OF time_zone ON businesses
      WHEN NEW.time_zone<>OLD.time_zone
      BEGIN UPDATE pilot_quote_review_plans SET needs_review=1,revision=revision+1
        WHERE business_id=NEW.id AND review_date IS NOT NULL; END;
  `);
}
type Data={id:number;status:string;updated_at:string;last_reply_at:string|null;email:string|null;phone:string|null;consent:number;
  service:string;value:number;quote_date:string;time_zone:string;owner:string|null;lead_owner:string|null;review_date:string|null;needs_review:number|null;revision:number|null;reply_id:number|null};
function load(db:AppDatabase,b:number,id:number){
  return db.prepare(`SELECT q.id,q.status,q.updated_at,q.last_reply_at,q.email,q.phone,q.consent,q.service,q.value,q.quote_date,
    b.time_zone,l.owner lead_owner,p.owner,p.review_date,p.needs_review,p.revision,
    (SELECT MAX(e.id) FROM quote_events e WHERE e.business_id=q.business_id AND e.quote_id=q.id AND e.event_type='customer_replied') reply_id
    FROM pilot_visible_quotes q JOIN businesses b ON b.id=q.business_id
    LEFT JOIN pilot_quote_review_plans p ON p.quote_id=q.id AND p.business_id=q.business_id
    LEFT JOIN pilot_leads l ON l.quote_id=q.id AND l.business_id=q.business_id
    WHERE q.business_id=? AND q.id=?`).get(b,id) as Data|undefined;
}
function model(r:Data,now:Date):QuoteReviewState{
  const today=getLocalDateAndTime(now,r.time_zone).dateStr;
  // Opaque version includes the latest reply event as well as quote fields and
  // monotonic plan revision, so even rapid successive changes fail closed.
  const version=createHash('sha256').update(JSON.stringify([r.id,r.status,r.updated_at,r.last_reply_at,r.reply_id,r.email,r.phone,r.consent,r.service,r.value,r.quote_date,r.time_zone,r.revision??0])).digest('hex');
  return {plan:r.review_date?{owner:r.owner??'',reviewDate:r.review_date,needsReview:r.needs_review===1}:null,
    defaultOwner:r.owner||r.lead_owner||'',version,today,latestDate:addDaysToDateString(today,365),timeZone:r.time_zone,editable:r.status==='open'||r.status==='replied'};
}
export function getQuoteReviewPlan(db:AppDatabase,b:number,id:number,now=new Date()){
  const row=load(db,b,id);return row?model(row,now):null;
}
type Result={status:number;body:unknown};
const fail=(status:number,error:string):Result=>({status,body:{error}});
export function saveQuoteReviewPlan(db:AppDatabase,b:number,id:number,input:unknown,now=new Date()):Result{
  if(!input||typeof input!=='object'||Array.isArray(input))return fail(400,'Invalid review plan.');
  const v=input as Record<string,unknown>;
  if(Object.keys(v).some(k=>!['version','action','owner','reviewDate'].includes(k))||typeof v.version!=='string'||(v.action!=='save'&&v.action!=='clear'))return fail(400,'Confirm a current quote review plan.');
  db.exec('BEGIN IMMEDIATE');
  try{
    const row=load(db,b,id);
    if(!row){db.exec('ROLLBACK');return fail(404,'Quote not found.');}
    const current=model(row,now);
    if(!current.editable||v.version!==current.version){db.exec('ROLLBACK');return fail(409,'Quote or review plan changed. Reload and review the latest record.');}
    if(v.action==='clear'){
      const changed=db.prepare(`INSERT INTO pilot_quote_review_plans(quote_id,business_id,owner,review_date,needs_review,revision)
        VALUES (?,?,'',NULL,0,1) ON CONFLICT(quote_id) DO UPDATE SET owner='',review_date=NULL,needs_review=0,revision=pilot_quote_review_plans.revision+1
        WHERE pilot_quote_review_plans.business_id=excluded.business_id`).run(id,b);
      if(!changed.changes)throw Error('Review plan business scope mismatch.');
      logQuoteEvent(db,b,id,'internal_quote_review_cleared','Internal quote review plan cleared',now.toISOString());
    }else{
      if(typeof v.owner!=='string'||!v.owner.trim()||v.owner.trim().length>120||/[\u0000-\u001f\u007f]/.test(v.owner)||typeof v.reviewDate!=='string'||
        !isValidDateYYYYMMDD(v.reviewDate)||v.reviewDate<current.today||v.reviewDate>current.latestDate){
        db.exec('ROLLBACK');return fail(400,'Enter an owner and a review date within the next 365 days in the workspace time zone.');
      }
      const changed=db.prepare(`INSERT INTO pilot_quote_review_plans(quote_id,business_id,owner,review_date,needs_review,revision)
        VALUES (?,?,?,?,0,1) ON CONFLICT(quote_id) DO UPDATE SET owner=excluded.owner,review_date=excluded.review_date,
        needs_review=0,revision=pilot_quote_review_plans.revision+1
        WHERE pilot_quote_review_plans.business_id=excluded.business_id`).run(id,b,v.owner.trim(),v.reviewDate);
      if(!changed.changes)throw Error('Review plan business scope mismatch.');
      // No contact permission changes, scheduling of customer sends, webhook
      // emission, or workflow execution. This is an internal check-in only.
      logQuoteEvent(db,b,id,'internal_quote_review_planned','Internal quote review planned for '+v.reviewDate,now.toISOString());
    }
    const result=getQuoteReviewPlan(db,b,id,now)!;db.exec('COMMIT');return {status:200,body:result};
  }catch(e){db.exec('ROLLBACK');throw e;}
}
