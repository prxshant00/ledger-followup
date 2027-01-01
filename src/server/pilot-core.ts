import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { postSignedWebhook } from './webhook-transport.js';
import { initMonitor, queueOperationalAlert } from './pilot-monitor.js';
import type { AppDatabase } from './db.js';
import { logQuoteEvent, createAlert } from './db.js';
import { getLocalDateAndTime, isWithinSendingHours, daysBetweenDateStrings } from './time.js';
import { mapBusinessRow, mapQuoteRow, getSentTodayCount, isPersonSuppressed } from './scheduler.js';
import { renderFollowUpTemplate } from './templates.js';
import { isValidEmail } from './csv.js';
import { fireQuoteWorkflow } from './pilot-workflows.js';

export const digest = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = () => crypto.randomBytes(32).toString('base64url');
export const iso = () => new Date().toISOString();
export function initPilot(db: AppDatabase) {
  initMonitor(db);
  db.exec(
    'CREATE TABLE IF NOT EXISTS pilot_settings (business_id INTEGER PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE, live INTEGER NOT NULL DEFAULT 0, hook_url TEXT, hook_secret TEXT);' +
    'CREATE TABLE IF NOT EXISTS pilot_keys (id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, hash TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);' +
    'CREATE TABLE IF NOT EXISTS pilot_audiences (audience_id TEXT PRIMARY KEY, business_id INTEGER UNIQUE NOT NULL REFERENCES businesses(id) ON DELETE CASCADE);' +
    'CREATE TABLE IF NOT EXISTS pilot_sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS pilot_limits (bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS pilot_requests (business_id INTEGER NOT NULL, key TEXT NOT NULL, hash TEXT NOT NULL, status INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(business_id,key));' +
    'CREATE TABLE IF NOT EXISTS pilot_deliveries (id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE, step INTEGER NOT NULL, state TEXT NOT NULL, token TEXT UNIQUE NOT NULL, payload TEXT NOT NULL, provider_id TEXT UNIQUE, attempts INTEGER NOT NULL DEFAULT 0, first_attempt TEXT, next_at TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(business_id,quote_id,step));' +
    'CREATE TABLE IF NOT EXISTS pilot_events (id TEXT PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, type TEXT NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT, error TEXT, created_at TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS pilot_quote_flags (business_id INTEGER NOT NULL, quote_id INTEGER NOT NULL, hot INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(business_id,quote_id));' +
    "CREATE TABLE IF NOT EXISTS pilot_leads (quote_id INTEGER PRIMARY KEY REFERENCES quotes(id) ON DELETE CASCADE, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, location TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT 'new', owner TEXT NOT NULL DEFAULT '', due_at TEXT, converted INTEGER NOT NULL DEFAULT 0, hot INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
    'CREATE INDEX IF NOT EXISTS idx_pilot_leads_business ON pilot_leads(business_id,stage,due_at);' +
    'CREATE VIEW IF NOT EXISTS pilot_visible_quotes AS SELECT q.* FROM quotes q WHERE NOT EXISTS (SELECT 1 FROM pilot_leads l WHERE l.quote_id=q.id AND l.converted=0);' +
    'CREATE TABLE IF NOT EXISTS pilot_provider_events (id TEXT PRIMARY KEY, state TEXT NOT NULL, created_at TEXT NOT NULL);'
  );
  // Demonstration workspaces may never enter live dispatch, regardless of
  // global provider configuration or a caller bypassing the workspace UI.
  db.exec(`UPDATE pilot_settings SET live=0
    WHERE live=1 AND business_id IN (SELECT id FROM businesses WHERE is_sample=1);
    CREATE TRIGGER IF NOT EXISTS pilot_sample_no_live_insert BEFORE INSERT ON pilot_settings
      WHEN NEW.live=1 AND EXISTS(SELECT 1 FROM businesses WHERE id=NEW.business_id AND is_sample=1)
      BEGIN SELECT RAISE(ABORT,'Demo workspace cannot enable live delivery'); END;
    CREATE TRIGGER IF NOT EXISTS pilot_sample_no_live_update BEFORE UPDATE OF live,business_id ON pilot_settings
      WHEN NEW.live=1 AND EXISTS(SELECT 1 FROM businesses WHERE id=NEW.business_id AND is_sample=1)
      BEGIN SELECT RAISE(ABORT,'Demo workspace cannot enable live delivery'); END;
    CREATE TRIGGER IF NOT EXISTS pilot_sample_no_turn_live AFTER UPDATE OF is_sample ON businesses
      WHEN NEW.is_sample=1 AND OLD.is_sample<>NEW.is_sample
      BEGIN UPDATE pilot_settings SET live=0 WHERE business_id=NEW.id; END;`);
  // Revenue evidence is captured at a real status transition, not inferred from
  // mutable quote dates, updated_at or historical records inserted as already won.
  // Snapshot at most the latest transition per quote; no customer details are copied.
  db.exec(`CREATE TABLE IF NOT EXISTS pilot_confirmed_reply_receipts (
    id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
    delivery_id INTEGER NOT NULL REFERENCES pilot_deliveries(id) ON DELETE CASCADE,
    observed_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_pilot_reply_receipts_quote ON pilot_confirmed_reply_receipts(business_id,quote_id,observed_at);
  CREATE TABLE IF NOT EXISTS pilot_quote_win_evidence (
    quote_id INTEGER PRIMARY KEY REFERENCES quotes(id) ON DELETE CASCADE,
    business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    won_at TEXT NOT NULL, value_at_win REAL,
    associated_send INTEGER NOT NULL DEFAULT 0, recorded_reply INTEGER NOT NULL DEFAULT 0, confirmed_reply INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_pilot_win_evidence_period ON pilot_quote_win_evidence(business_id,won_at);
  CREATE INDEX IF NOT EXISTS idx_pilot_real_outbox_quote_time ON outbox_messages(business_id,quote_id,sent_at);
  CREATE TRIGGER IF NOT EXISTS pilot_record_quote_win_evidence
  AFTER UPDATE OF status ON quotes WHEN NEW.status='won' AND OLD.status<>'won'
  BEGIN
    INSERT INTO pilot_quote_win_evidence(quote_id,business_id,won_at,value_at_win,associated_send,recorded_reply,confirmed_reply)
    VALUES (NEW.id,NEW.business_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'),
      CASE WHEN typeof(NEW.value) IN ('real','integer') AND NEW.value>=0 AND NEW.value<=100000000 THEN NEW.value ELSE NULL END,
      EXISTS(SELECT 1 FROM outbox_messages o
        WHERE o.business_id=NEW.business_id AND o.quote_id=NEW.id
          AND o.status='sent' AND o.delivery_mode IN ('resend','smtp') AND o.channel='email'
          AND NEW.email IS NOT NULL AND lower(o.recipient)=lower(NEW.email)
          AND julianday(o.sent_at)<=julianday('now')),
      EXISTS(SELECT 1 FROM conversation_messages c JOIN outbox_messages o
        ON o.business_id=c.business_id AND o.quote_id=c.quote_id
        WHERE c.business_id=NEW.business_id AND c.quote_id=NEW.id
          AND c.direction='inbound_reply' AND c.status='received' AND c.channel='email' AND c.delivery_mode<>'mock'
          AND o.status='sent' AND o.delivery_mode IN ('resend','smtp') AND o.channel='email'
          AND NEW.email IS NOT NULL AND lower(o.recipient)=lower(NEW.email) AND lower(c.sender)=lower(o.recipient)
          AND julianday(o.sent_at)<julianday(c.created_at) AND julianday(c.created_at)<=julianday('now')),
      EXISTS(SELECT 1 FROM pilot_confirmed_reply_receipts r
        JOIN pilot_deliveries d ON d.id=r.delivery_id AND d.business_id=r.business_id AND d.quote_id=r.quote_id
        JOIN outbox_messages o ON o.business_id=d.business_id AND o.quote_id=d.quote_id AND o.step_number=d.step
        WHERE r.business_id=NEW.business_id AND r.quote_id=NEW.id
          AND o.status='sent' AND o.delivery_mode='resend' AND o.channel='email'
          AND NEW.email IS NOT NULL AND lower(o.recipient)=lower(NEW.email)
          AND julianday(o.sent_at)<julianday(r.observed_at) AND julianday(r.observed_at)<=julianday('now')))
    ON CONFLICT(quote_id) DO UPDATE SET business_id=excluded.business_id,won_at=excluded.won_at,
      value_at_win=excluded.value_at_win,associated_send=excluded.associated_send,recorded_reply=excluded.recorded_reply,confirmed_reply=excluded.confirmed_reply;
  END;`);
  db.exec("CREATE TABLE IF NOT EXISTS pilot_notices (id TEXT PRIMARY KEY,business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,kind TEXT NOT NULL,recipient TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER NOT NULL DEFAULT 0,first_at INTEGER,created_at TEXT NOT NULL);");
  db.exec(`CREATE TRIGGER IF NOT EXISTS pilot_stop_pending_delivery
    AFTER UPDATE OF status,consent ON quotes
    WHEN (NEW.status IN ('won','lost') AND OLD.status<>NEW.status) OR (NEW.consent=0 AND OLD.consent=1)
    BEGIN
      UPDATE pilot_deliveries SET state='blocked',error='Quote closed or consent withdrawn',updated_at=NEW.updated_at
        WHERE business_id=NEW.business_id AND quote_id=NEW.id AND state IN ('retry','simulated','queued','approved','awaiting_approval');
    END;`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS pilot_stop_replied_delivery
    AFTER UPDATE OF status ON quotes WHEN NEW.status='replied' AND OLD.status<>'replied'
    BEGIN
      UPDATE pilot_deliveries SET state='blocked',error='Customer replied',updated_at=NEW.updated_at
        WHERE business_id=NEW.business_id AND quote_id=NEW.id AND state IN ('retry','simulated','queued','approved','awaiting_approval');
      UPDATE pilot_leads SET due_at=NULL,updated_at=NEW.updated_at WHERE business_id=NEW.business_id AND quote_id=NEW.id;
    END;`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS pilot_permission_record_created
    AFTER INSERT ON quotes
    BEGIN
      INSERT INTO quote_events(business_id,quote_id,event_type,summary,created_at)
        VALUES (NEW.business_id,NEW.id,'email_permission',CASE WHEN NEW.consent=1 AND NEW.email IS NOT NULL
          THEN 'Email follow-up permission recorded' ELSE 'No email follow-up permission recorded' END,NEW.created_at);
    END;
    CREATE TRIGGER IF NOT EXISTS pilot_permission_record_changed
    AFTER UPDATE OF email,consent ON quotes WHEN NEW.email IS NOT OLD.email OR NEW.consent<>OLD.consent
    BEGIN
      INSERT INTO quote_events(business_id,quote_id,event_type,summary,created_at)
        VALUES (NEW.business_id,NEW.id,'email_permission',CASE WHEN NEW.consent=1 AND NEW.email IS NOT NULL
          THEN 'Email follow-up permission recorded or reconfirmed' ELSE 'Email follow-up permission not granted or withdrawn' END,NEW.updated_at);
    END;
    CREATE TRIGGER IF NOT EXISTS pilot_scrub_removed_record
    AFTER DELETE ON quotes
    BEGIN
      UPDATE pilot_requests SET status=410,body='{"error":"Record no longer available."}'
        WHERE business_id=OLD.business_id AND json_valid(body) AND json_extract(body,'$.id')=OLD.id;
      DELETE FROM pilot_quote_flags WHERE business_id=OLD.business_id AND quote_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS pilot_scrub_removed_business
    AFTER DELETE ON businesses
    BEGIN
      DELETE FROM pilot_requests WHERE business_id=OLD.id;
      DELETE FROM pilot_quote_flags WHERE business_id=OLD.id;
    END;`);
  const settingsColumns=db.prepare('PRAGMA table_info(pilot_settings)').all() as any[];
  if (!settingsColumns.some(c=>c.name==='notify_new')) db.exec('ALTER TABLE pilot_settings ADD COLUMN notify_new INTEGER NOT NULL DEFAULT 1');
  if (!settingsColumns.some(c=>c.name==='notify_due')) db.exec('ALTER TABLE pilot_settings ADD COLUMN notify_due INTEGER NOT NULL DEFAULT 1');
  const leadColumns = db.prepare('PRAGMA table_info(pilot_leads)').all() as any[];
  if (!leadColumns.some(c=>c.name==='revision')) db.exec('ALTER TABLE pilot_leads ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');
  if (!leadColumns.some(c=>c.name==='callback_due_at')) db.exec('ALTER TABLE pilot_leads ADD COLUMN callback_due_at TEXT');
  if (!leadColumns.some(c=>c.name==='callback_revision')) db.exec('ALTER TABLE pilot_leads ADD COLUMN callback_revision INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE INDEX IF NOT EXISTS idx_lead_callback_due ON pilot_leads(business_id,callback_due_at)');
  const deliveryColumns = db.prepare('PRAGMA table_info(pilot_deliveries)').all() as any[];
  if (!deliveryColumns.some(c=>c.name==='lead_revision')) db.exec('ALTER TABLE pilot_deliveries ADD COLUMN lead_revision INTEGER');
  db.exec('DELETE FROM pilot_sessions WHERE expires<' + Date.now() + '; DELETE FROM pilot_limits WHERE expires<' + Math.floor(Date.now()/1000) + ';');
  if (!deliveryColumns.some(c=>c.name==='attempt_provider')) db.exec('ALTER TABLE pilot_deliveries ADD COLUMN attempt_provider TEXT');
  {
    // An interrupted or previously attempted SMTP/legacy send has no safe
    // cross-provider idempotency guarantee. Never replay it automatically,
    // including after a live/test toggle or a provider configuration change.
    const interrupted=db.prepare(`UPDATE pilot_deliveries SET state='failed',
      error='Interrupted or unknown-provider send; check provider before retrying'
      WHERE state IN ('sending','retry','simulated','awaiting_approval','approved')
        AND (state IN ('sending','retry') OR first_attempt IS NOT NULL)
        AND (attempt_provider IS NOT 'resend' OR first_attempt IS NULL)
      RETURNING id,business_id,quote_id`).all() as any[];
    for (const row of interrupted) createAlert(db,row.business_id,row.quote_id,'send_failed','Check interrupted email send','Check provider logs before sending again.',iso());
  }
  db.exec("UPDATE pilot_deliveries SET state='retry',next_at=NULL WHERE state='sending'; UPDATE pilot_events SET state='retry',next_at=NULL WHERE state='sending';");
}
export function pilotNotice(db:AppDatabase,b:number,kind:'new_enquiry'|'follow_up_due',identity:string,quoteId:number) {
  const settings=db.prepare('SELECT notify_new,notify_due,live FROM pilot_settings WHERE business_id=?').get(b) as any;
  if (kind==='new_enquiry' ? settings?.notify_new===0 : settings?.notify_due===0) return;
  const id=digest(b+':'+kind+':'+identity);
  const owner=db.prepare('SELECT owner_email FROM businesses WHERE id=?').get(b) as any;
  const recipient=String(owner?.owner_email||'').trim();
  const live=Boolean(settings?.live) && liveReady() && resendConfigured();
  const inserted=db.prepare('INSERT OR IGNORE INTO pilot_notices(id,business_id,kind,recipient,state,created_at) VALUES (?,?,?,?,?,?)')
    .run(id,b,kind,recipient,live && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)?'pending':'simulated',iso());
  if (inserted.changes) createAlert(db,b,quoteId,kind,kind==='new_enquiry'?'New enquiry received':'Follow-up due',kind==='new_enquiry'?'Review the enquiry in your inbox.':'A scheduled follow-up needs attention.',iso());
}
export async function flushPilotNotices(db:AppDatabase,send:typeof fetch=fetch) {
  if (!liveReady() || !resendConfigured()) return;
  const rows=db.prepare("SELECT n.* FROM pilot_notices n JOIN pilot_settings s ON s.business_id=n.business_id WHERE n.state='pending' AND n.next_at<=? AND s.live=1 LIMIT 10").all(Date.now()) as any[];
  for(const row of rows) {
    if (stopping.has(db)) break;
    const enabled=db.prepare('SELECT s.live,s.notify_new,s.notify_due,b.owner_email FROM pilot_settings s JOIN businesses b ON b.id=s.business_id WHERE s.business_id=?').get(row.business_id) as any;
    if (!enabled?.live || String(enabled?.owner_email||'').trim().toLowerCase()!==row.recipient.toLowerCase() || (row.kind==='new_enquiry'?enabled?.notify_new:enabled?.notify_due)===0 || (row.first_at && Date.now()-row.first_at>23*3600000)) {
      db.prepare("UPDATE pilot_notices SET state='blocked' WHERE id=?").run(row.id);continue;
    }
    try {
      db.prepare('UPDATE pilot_notices SET first_at=COALESCE(first_at,?) WHERE id=?').run(Date.now(),row.id);
      const r=await send('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'ledger-notice-'+row.id},body:JSON.stringify({from:process.env.RESEND_FROM,to:[row.recipient],subject:row.kind==='new_enquiry'?'Ledger · New enquiry':'Ledger · Follow-up due',text:'An item needs your attention. Sign in to Ledger to review your business workspace.\n'+process.env.LEDGER_PUBLIC_URL}),signal:AbortSignal.timeout(10000)});
      if(!r.ok) throw Error('Notification failed');
      db.prepare("UPDATE pilot_notices SET state='sent' WHERE id=?").run(row.id);
    } catch {
      const attempts=row.attempts+1;
      db.prepare('UPDATE pilot_notices SET attempts=?,state=?,next_at=? WHERE id=?').run(attempts,attempts>=5?'failed':'pending',Date.now()+Math.min(3600000,60000*2**attempts),row.id);
      if(attempts>=5) queueOperationalAlert(db,'business notification failed',row.id);
    }
  }
}
export function limit(db: AppDatabase, bucket: string, max: number, seconds = 60) {
  const now = Math.floor(Date.now() / 1000);
  db.prepare('INSERT INTO pilot_limits(bucket,count,expires) VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=CASE WHEN expires<=? THEN 1 ELSE count+1 END, expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END').run(bucket, now + seconds, now, now);
  const r = db.prepare('SELECT count FROM pilot_limits WHERE bucket=?').get(bucket) as {count:number};
  return r.count <= max;
}
export function encryptSecret(secret: string) {
  const key = Buffer.from(process.env.LEDGER_MASTER_KEY || '', 'base64');
  if (key.length !== 32) throw new Error('LEDGER_MASTER_KEY must be 32 random bytes in base64');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(secret,'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64');
}
export function decryptSecret(value: string) {
  const key = Buffer.from(process.env.LEDGER_MASTER_KEY || '', 'base64');
  const b = Buffer.from(value,'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
  decipher.setAuthTag(b.subarray(12,28));
  return Buffer.concat([decipher.update(b.subarray(28)),decipher.final()]).toString('utf8');
}
export function emitPilotEvent(db: AppDatabase, businessId: number, type: string, data: Record<string,unknown>, simulationOnly = false) {
  const id = crypto.randomUUID();
  const body = JSON.stringify({id,type,createdAt:iso(),businessId,data});
  const live=!simulationOnly && Boolean((db.prepare('SELECT live FROM pilot_settings WHERE business_id=?').get(businessId) as any)?.live) && liveReady();
  db.prepare('INSERT INTO pilot_events(id,business_id,type,body,state,created_at) VALUES (?,?,?,?,?,?)').run(id,businessId,type,body,live?'pending':'simulated',iso());
}
export function stopContact(db: AppDatabase, businessId: number, email: string, reason: string) {
  const normalized = email.trim().toLowerCase();
  const now=iso();
  const saved=db.prepare("INSERT OR IGNORE INTO suppressions(business_id,contact_type,contact_value,reason,created_at) VALUES (?,'email',?,?,?)").run(businessId,normalized,reason,now);
  if (saved.changes && !reason.startsWith('email.')) {
    const quotes=db.prepare('SELECT id FROM quotes WHERE business_id=? AND lower(email)=? ORDER BY id DESC').all(businessId,normalized) as {id:number}[];
    // One business opt-out per address, with a timeline entry for every affected enquiry.
    quotes.forEach((q,index)=>logQuoteEvent(db,businessId,q.id,index?'contact_suppressed':'opt_out_stop','Email follow-ups stopped',now,reason));
  }
  db.prepare(`UPDATE pilot_leads SET due_at=NULL,callback_due_at=NULL,callback_revision=callback_revision+1,updated_at=? WHERE business_id=? AND (due_at IS NOT NULL OR callback_due_at IS NOT NULL)
    AND quote_id IN (SELECT id FROM quotes WHERE business_id=? AND lower(email)=?)`).run(now,businessId,businessId,normalized);
  db.prepare("UPDATE pilot_deliveries SET state='blocked',error=?,updated_at=? WHERE business_id=? AND state IN ('retry','simulated','queued','approved','awaiting_approval') AND quote_id IN (SELECT id FROM quotes WHERE business_id=? AND lower(email)=?)").run(reason,iso(),businessId,businessId,normalized);
}
export function recordReply(db: AppDatabase, businessId: number, quoteId: number, body: string, sender?: string) {
  const q = db.prepare('SELECT * FROM quotes WHERE business_id=? AND id=?').get(businessId,quoteId) as any;
  if (!q) throw new Error('Quote not found');
  const now = iso();
  const replyEmail = sender ?? q.email;
  db.prepare("UPDATE quotes SET status=CASE WHEN status='open' THEN 'replied' ELSE status END,last_reply_at=?,updated_at=? WHERE id=? AND business_id=?").run(now,now,quoteId,businessId);
  db.prepare("UPDATE pilot_deliveries SET state='blocked',error='Customer replied',updated_at=? WHERE business_id=? AND quote_id=? AND state IN ('retry','simulated','queued','approved','awaiting_approval')").run(now,businessId,quoteId);
  db.prepare("INSERT INTO conversation_messages(business_id,quote_id,direction,channel,sender,recipient,body,delivery_mode,status,created_at) VALUES (?,?,'inbound_reply','email',?,?,?,'resend','received',?)").run(businessId,quoteId,replyEmail || '',q.name,body,now);
  db.prepare("UPDATE pilot_leads SET stage=CASE WHEN converted=0 AND stage NOT IN ('won','lost') THEN 'follow_up_required' ELSE stage END,due_at=NULL,callback_due_at=NULL,callback_revision=callback_revision+1,updated_at=? WHERE business_id=? AND quote_id=?").run(now,businessId,quoteId);
  if (/^\s*(stop|unsubscribe|opt[ -]?out)\b/i.test(body) && replyEmail) stopContact(db,businessId,replyEmail,'Reply opt-out');
  logQuoteEvent(db,businessId,quoteId,'customer_replied','Customer reply recorded',now,body);
  createAlert(db,businessId,quoteId,'reply_received','Customer replied','Follow-ups have been stopped for this quote.',now);
  emitPilotEvent(db,businessId,'reply',{quoteId});
  fireQuoteWorkflow(db,businessId,quoteId,'reply_received');
}
// Queue an explicit message, never dispatch directly. Call inside the owning write transaction.
export function queuePilotDraft(db: AppDatabase, businessId: number, quoteId: number, subject: string, body: string) {
  const fail=(status:number,error:string)=>({status,body:{error}});
  const row=db.prepare('SELECT email,consent,status,preferred_channel FROM quotes WHERE business_id=? AND id=?').get(businessId,quoteId) as any;
  if (!row) return fail(404,'Record not found.');
  if (row.status!=='open') return fail(400,'Only open records can queue a draft.');
  if (!row.email || !isValidEmail(row.email) || row.preferred_channel==='sms') return fail(400,'Save a valid email address and email preference first.');
  if (!row.consent) return fail(400,'Record email follow-up permission first.');
  if (isPersonSuppressed(db,businessId,row.email,null)) return fail(400,'This email address is opted out or suppressed.');
  subject=subject.trim(); body=body.trim();
  if (!subject || subject.length>200 || /[\r\n]/.test(subject) || !body || body.length>5000)
    return fail(400,'A valid subject (max 200 characters) and body (max 5,000 characters) are required.');
  const payload=JSON.stringify({to:row.email,subject,body});
  const live=Boolean((db.prepare('SELECT live FROM pilot_settings WHERE business_id=?').get(businessId) as any)?.live) && liveReady();
  const dup=db.prepare(`SELECT id FROM pilot_deliveries WHERE business_id=? AND quote_id=? AND step>=100
    AND state IN ('simulated','awaiting_approval','approved','queued','retry','sending') AND payload=?
    AND NOT (? AND state='simulated' AND first_attempt IS NULL)`).get(businessId,quoteId,payload,Number(live));
  if (dup) return fail(409,'This draft is already queued in Approvals or has an unresolved send attempt.');
  if (live) db.prepare(`UPDATE pilot_deliveries SET state='blocked',error='Recreated as a new live draft for review',updated_at=?
    WHERE business_id=? AND quote_id=? AND step>=100 AND state='simulated' AND first_attempt IS NULL AND payload=?`).run(iso(),businessId,quoteId,payload);
  const max=db.prepare('SELECT COALESCE(MAX(step),99) AS m FROM pilot_deliveries WHERE business_id=? AND quote_id=?').get(businessId,quoteId) as {m:number};
  const step=Math.max(100,max.m+1);
  const state=live?'awaiting_approval':'simulated', at=iso();
  const res=db.prepare('INSERT INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(businessId,quoteId,step,state,randomToken(),payload,at,at);
  logQuoteEvent(db,businessId,quoteId,'queued_draft',live?'Draft queued in Approvals for review':'Draft queued as test preview in Approvals',at);
  return {status:201,body:{id:Number(res.lastInsertRowid),state,step}};
}

export function resendConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM && process.env.RESEND_WEBHOOK_SECRET?.startsWith('whsec_') && Buffer.from((process.env.RESEND_WEBHOOK_SECRET || '').slice(6),'base64').length>=16 && /^[a-z0-9.-]+$/i.test(process.env.LEDGER_REPLY_DOMAIN || ''));
}
export function smtpConfigured() {
  return Boolean(process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim());
}
export function emailProviderName(): 'resend' | 'smtp' | '' {
  if (resendConfigured()) return 'resend';
  if (smtpConfigured()) return 'smtp';
  return '';
}
export function liveReady() {
  return process.env.LEDGER_ALLOW_LIVE === '1' && Boolean((resendConfigured() || smtpConfigured()) && process.env.LEDGER_PUBLIC_URL?.startsWith('https://') && (process.env.LEDGER_ADMIN_PASSWORD || '').length>=12 && Buffer.from(process.env.LEDGER_MASTER_KEY || '','base64').length===32);
}
async function sendViaConfiguredProvider(
  opts: { to: string; subject: string; text: string; token: string; unsubscribe: string },
  send: typeof fetch
): Promise<{ id: string; provider: 'resend' | 'smtp'; from: string }> {
  if (resendConfigured()) {
    const response = await send('https://api.resend.com/emails',{
      method:'POST',
      headers:{Authorization:'Bearer ' + process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'ledger-' + opts.token},
      body:JSON.stringify({from:process.env.RESEND_FROM,to:[opts.to],subject:opts.subject,text:opts.text,reply_to:'reply+' + opts.token + '@' + process.env.LEDGER_REPLY_DOMAIN,headers:{'List-Unsubscribe':'<' + opts.unsubscribe + '>','List-Unsubscribe-Post':'List-Unsubscribe=One-Click'}}),
      signal:AbortSignal.timeout(15000)
    });
    const data = await response.json() as any;
    if (!response.ok || !data.id) throw new Error('Resend HTTP ' + response.status);
    return { id: String(data.id), provider: 'resend', from: process.env.RESEND_FROM! };
  }
  const host = (process.env.SMTP_HOST || 'smtp.gmail.com').trim();
  const port = Number(process.env.SMTP_PORT || 465);
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();
  const from = (process.env.SMTP_FROM || user).trim();
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    greetingTimeout: 12000,
    auth: { user, pass },
    connectionTimeout: 12000,
    socketTimeout: 15000,
  });
  const info = await transport.sendMail({
    from,
    to: opts.to,
    subject: opts.subject,
    text: opts.text,
    headers: {
      'List-Unsubscribe': `<${opts.unsubscribe}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  });
  if (!info.messageId) throw new Error('SMTP send returned no messageId');
  return { id: String(info.messageId), provider: 'smtp', from };
}
export function verifyResend(raw: string, headers: Record<string,unknown>, secret: string, now = Date.now()) {
  const id = String(headers['svix-id'] || '');
  const ts = String(headers['svix-timestamp'] || '');
  const signature = String(headers['svix-signature'] || '');
  if (!id || !/^\d+$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > 300 || !secret.startsWith('whsec_')) return false;
  const key = Buffer.from(secret.slice(6),'base64');
  if (key.length<16) return false;
  const expected = crypto.createHmac('sha256',key).update(id + '.' + ts + '.' + raw).digest();
  return signature.split(' ').some(part => {
    const [version, value] = part.split(',');
    if (version !== 'v1' || !value) return false;
    const actual = Buffer.from(value,'base64');
    return actual.length === expected.length && crypto.timingSafeEqual(actual,expected);
  });
}
function mayRetryDelivery(db:AppDatabase, businessId:number, quoteId:number, deliveryId:number, recipient:string) {
  const row=db.prepare(`SELECT q.email,q.status,q.consent,q.preferred_channel,s.live,b.is_paused
    FROM quotes q JOIN businesses b ON b.id=q.business_id
    LEFT JOIN pilot_settings s ON s.business_id=q.business_id
    JOIN pilot_deliveries d ON d.quote_id=q.id AND d.business_id=q.business_id
    WHERE q.business_id=? AND q.id=? AND d.id=? AND d.state='sending'`).get(businessId,quoteId,deliveryId) as any;
  return Boolean(row && row.status==='open' && row.consent && row.preferred_channel!=='sms' &&
    String(row.email).toLowerCase()===recipient.toLowerCase() && !isPersonSuppressed(db,businessId,row.email,null) &&
    row.live && !row.is_paused && liveReady());
}
const stopping = new WeakSet<AppDatabase>();
export function stopDispatch(db: AppDatabase) { stopping.add(db); }
const activeSchedulers = new WeakSet<AppDatabase>();
export async function runPilotScheduler(db: AppDatabase, businessId?: number, send: typeof fetch = fetch) {
  if (stopping.has(db) || activeSchedulers.has(db)) return {runAt:iso(),sent:0,failed:0,retried:0,blocked:0,simulated:0};
  activeSchedulers.add(db);
  try { return await runPilotSchedulerUnlocked(db,businessId,send); } finally { activeSchedulers.delete(db); }
}
async function runPilotSchedulerUnlocked(db: AppDatabase, businessId?: number, send: typeof fetch = fetch) {
  const result = {runAt:iso(),sent:0,failed:0,retried:0,blocked:0,simulated:0};
  const businesses = (businessId ? db.prepare('SELECT * FROM businesses WHERE id=?').all(businessId) : db.prepare('SELECT * FROM businesses').all()) as any[];
  for (const row of businesses) {
    if (stopping.has(db)) break;
    const b = mapBusinessRow(row);
    if (b.isSample) continue;
    const dueLeads=db.prepare("SELECT quote_id,revision FROM pilot_leads WHERE business_id=? AND converted=0 AND due_at<=? AND stage NOT IN ('won','lost','quoted')").all(b.id,iso()) as any[];
    for(const lead of dueLeads) {
      pilotNotice(db,b.id,'follow_up_due',lead.quote_id+':'+lead.revision,lead.quote_id);
      const contact=db.prepare('SELECT email,consent,status,preferred_channel FROM quotes WHERE business_id=? AND id=?').get(b.id,lead.quote_id) as any;
      if (!b.isPaused && contact && (!contact.email || !contact.consent || contact.preferred_channel==='sms' || isPersonSuppressed(db,b.id,contact.email,null)))
        fireQuoteWorkflow(db,b.id,lead.quote_id,'follow_up_due','lead:'+lead.quote_id+':'+lead.revision);
    }
    if (b.isPaused) continue;
    const live = Boolean((db.prepare('SELECT live FROM pilot_settings WHERE business_id=?').get(b.id) as any)?.live) && liveReady();
    const now = new Date();
    const local = getLocalDateAndTime(now,b.timeZone);
    if (!isWithinSendingHours(now,b.timeZone,b.sendingHoursStart,b.sendingHoursEnd)) continue;
    let sentToday = getSentTodayCount(db,b.id,now,b.timeZone);
    // Provider calls yield to edits, replies and pauses. Reload each candidate before composing.
    const quotes = db.prepare("SELECT id FROM quotes WHERE business_id=? AND status='open' AND consent=1 ORDER BY quote_date,id").all(b.id);
    const currentQuote = db.prepare(`SELECT q.*,l.stage AS lead_stage,l.due_at AS lead_due_at,
      l.converted AS lead_converted,l.revision AS lead_revision
      FROM quotes q LEFT JOIN pilot_leads l ON l.quote_id=q.id AND l.business_id=q.business_id
      WHERE q.business_id=? AND q.id=? AND q.status='open' AND q.consent=1`);
    const stillEnabled = db.prepare(`SELECT 1 FROM businesses b JOIN pilot_settings s ON s.business_id=b.id
      WHERE b.id=? AND b.is_paused=0 AND b.updated_at=? AND s.live=1`);
    const canContinue = () => !stopping.has(db) && liveReady() && stillEnabled.get(b.id,row.updated_at) &&
      isWithinSendingHours(new Date(),b.timeZone,b.sendingHoursStart,b.sendingHoursEnd);
    for (const item of quotes) {
      if (stopping.has(db) || (live && !canContinue())) break;
      const qr = currentQuote.get(b.id,item.id) as any;
      if (!qr) continue;
      const q = mapQuoteRow(qr);
      if (!q.email || q.preferredChannel === 'sms' || isPersonSuppressed(db,b.id,q.email,null)) { result.blocked++; continue; }
      if (sentToday >= b.dailyCap) break;
      const used = new Set((db.prepare("SELECT step_number FROM outbox_messages WHERE business_id=? AND quote_id=? AND status='sent' AND delivery_mode<>'mock'").all(b.id,q.id) as any[]).map(x=>x.step_number));
      const isLead = qr.lead_stage !== null && qr.lead_stage !== undefined && !qr.lead_converted;
      let n:number;
      if (isLead) {
        if (['won','lost','quoted'].includes(qr.lead_stage) || !qr.lead_due_at || qr.lead_due_at > iso()) continue;
        const pending=db.prepare('SELECT step,state FROM pilot_deliveries WHERE business_id=? AND quote_id=? AND step<0 AND lead_revision=? ORDER BY id DESC LIMIT 1').get(b.id,q.id,qr.lead_revision) as any;
        if (pending && ['blocked','failed','accepted','delivered','bounced'].includes(pending.state)) continue;
        n=pending?.step ?? Number((db.prepare('SELECT COALESCE(MIN(step),0)-1 AS n FROM pilot_deliveries WHERE business_id=? AND quote_id=? AND step<0').get(b.id,q.id) as any).n);
      } else {
        const step = b.followUpDays.findIndex((day,i)=> !used.has(i+1) && daysBetweenDateStrings(q.quoteDate,local.dateStr) >= day);
        if (step < 0 || step !== b.followUpDays.findIndex((_,i)=>!used.has(i+1))) continue;
        n=step+1;
      }
      if (q.lastSentAt && (now.getTime()-new Date(q.lastSentAt).getTime()) < b.minGapDays*86400000) continue;
      const override = isLead ? {email_subject:'Your {service} enquiry | {business}',email_body:'Hi {name},\n\nThank you for your {service} enquiry. We would be happy to discuss the next steps. Please reply with a suitable time to talk.\n\nKind regards,\n{business}\n\nReply STOP to unsubscribe.'} : db.prepare('SELECT email_subject,email_body FROM follow_up_steps WHERE business_id=? AND step_number=?').get(b.id,n) as any;
      const rendered = renderFollowUpTemplate(b,q,'email',override ? {emailSubject:override.email_subject,emailBody:override.email_body,smsBody:''} : undefined);
      if (!rendered.ok || !rendered.subject) { result.blocked++; continue; }
      const token = randomToken();
      const payload = JSON.stringify({to:q.email,subject:rendered.subject,body:rendered.body});
      const insertedDelivery=db.prepare("INSERT OR IGNORE INTO pilot_deliveries(business_id,quote_id,step,state,token,payload,created_at,updated_at,lead_revision) VALUES (?,?,?,'queued',?,?,?,?,?)").run(b.id,q.id,n,token,payload,iso(),iso(),isLead?qr.lead_revision:null);
      if (insertedDelivery.changes && !isLead) {
        pilotNotice(db,b.id,'follow_up_due','quote:'+q.id+':'+n,q.id);
        fireQuoteWorkflow(db,b.id,q.id,'follow_up_due','quote:'+q.id+':'+n);
      }
      if (insertedDelivery.changes && isLead) fireQuoteWorkflow(db,b.id,q.id,'follow_up_due','lead:'+q.id+':'+qr.lead_revision);
      if (insertedDelivery.changes) emitPilotEvent(db,b.id,isLead?'follow_up_due':'quote_follow_up_triggered',isLead?{leadId:q.id}:{quoteId:q.id});
      const d = db.prepare('SELECT * FROM pilot_deliveries WHERE business_id=? AND quote_id=? AND step=?').get(b.id,q.id,n) as any;
      if (d.payload!==payload && ['queued','simulated','awaiting_approval','approved','retry'].includes(d.state)) {
        if (d.first_attempt) {
          db.prepare("UPDATE pilot_deliveries SET state='blocked',error='Message changed after a send attempt; review required',updated_at=? WHERE id=?").run(iso(),d.id);
        } else {
          db.prepare('UPDATE pilot_deliveries SET payload=?,state=?,updated_at=? WHERE id=?').run(payload,live?'awaiting_approval':'simulated',iso(),d.id);
        }
        continue;
      }
      if (!live) {
        if (['queued','retry','approved','awaiting_approval'].includes(d.state)) db.prepare("UPDATE pilot_deliveries SET state='simulated',updated_at=? WHERE id=?").run(iso(),d.id);
        if (['queued','retry','approved','awaiting_approval','simulated'].includes(d.state)) result.simulated++; continue;
      }
      if (d.state === 'simulated' || (d.state === 'queued' && !d.first_attempt)) {
        db.prepare("UPDATE pilot_deliveries SET state='awaiting_approval',updated_at=? WHERE id=?").run(iso(),d.id); continue;
      }
      if (!['approved','retry'].includes(d.state) || (d.next_at && d.next_at > iso())) continue;
      if (String(JSON.parse(d.payload).to).toLowerCase() !== String(q.email).toLowerCase()) {
        db.prepare("UPDATE pilot_deliveries SET state='blocked',error='Recipient changed',updated_at=? WHERE id=?").run(iso(),d.id); result.blocked++; continue;
      }
      if (d.first_attempt && (Date.now()-Date.parse(d.first_attempt) >= 23*3600000 || d.attempt_provider!=='resend' || emailProviderName()!=='resend')) {
        db.prepare("UPDATE pilot_deliveries SET state='failed',error='Retry window expired or provider cannot safely retry; review required',updated_at=? WHERE id=?").run(iso(),d.id);
        emitPilotEvent(db,b.id,'failed_send',{quoteId:q.id,deliveryId:d.id});
        createAlert(db,b.id,q.id,'send_failed','Delivery needs review','The retry window expired or the provider cannot safely retry.',iso());
        queueOperationalAlert(db,'email delivery needs review',String(d.id)); result.failed++; continue;
      }
      const claimed = db.prepare("UPDATE pilot_deliveries SET state='sending',attempt_provider=?,attempts=attempts+1,first_attempt=COALESCE(first_attempt,?),updated_at=? WHERE id=? AND state IN ('approved','retry')").run(emailProviderName(),iso(),iso(),d.id);
      if (!claimed.changes) continue;
      const p = JSON.parse(d.payload);
      const base = process.env.LEDGER_PUBLIC_URL!.replace(/\/$/,'');
      const unsubscribe = base + '/unsubscribe/' + d.token;
      const text = p.body + '\n\nUnsubscribe: ' + unsubscribe;
      try {
        const sent = await sendViaConfiguredProvider({ to: p.to, subject: p.subject, text, token: d.token, unsubscribe }, send);
        const at = iso();
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare("UPDATE pilot_deliveries SET state='accepted',provider_id=?,updated_at=? WHERE id=?").run(sent.id,at,d.id);
          db.prepare("INSERT OR IGNORE INTO outbox_messages(business_id,quote_id,step_number,delivery_mode,channel,recipient,subject,body,status,attempt_count,sent_at,created_at,updated_at) VALUES (?,?,?,?,'email',?,?,?,'sent',1,?,?,?)").run(b.id,q.id,n,sent.provider,p.to,p.subject,text,at,at,at);
          db.prepare('UPDATE quotes SET last_sent_at=?,last_sent_step=?,updated_at=? WHERE business_id=? AND id=?').run(at,n,at,b.id,q.id);
          if (isLead) db.prepare("UPDATE pilot_leads SET due_at=NULL,stage=CASE WHEN stage='new' THEN 'contacted' ELSE stage END,updated_at=? WHERE business_id=? AND quote_id=? AND due_at=?").run(at,b.id,q.id,qr.lead_due_at);
          db.prepare("INSERT INTO conversation_messages(business_id,quote_id,direction,channel,sender,recipient,subject,body,delivery_mode,status,created_at) VALUES (?,?,'outbound_followup','email',?,?,?,?,'" + sent.provider + "','sent',?)").run(b.id,q.id,sent.from,p.to,p.subject,text,at);
          logQuoteEvent(db,b.id,q.id,'followup_sent','Follow-up accepted by ' + (sent.provider === 'smtp' ? 'SMTP relay' : 'Resend'),at);
          db.exec('COMMIT');
        } catch (e) { db.exec('ROLLBACK'); throw e; }
        result.sent++; sentToday++;
      } catch (e) {
        const attempts = d.attempts+1;
        const terminal = emailProviderName()==='smtp' || attempts >= Math.max(1,b.maxRetries) || !mayRetryDelivery(db,b.id,q.id,d.id,p.to);
        const error = emailProviderName()==='smtp' ? 'SMTP delivery failed; check relay securely before retrying' : 'Resend delivery failed; check provider securely';
        db.prepare('UPDATE pilot_deliveries SET state=?,error=?,next_at=?,updated_at=? WHERE id=?').run(terminal?'failed':'retry',error,new Date(Date.now()+Math.max(1,b.retryDelayMinutes)*60000).toISOString(),iso(),d.id);
        if (terminal) {
          result.failed++; emitPilotEvent(db,b.id,'failed_send',{quoteId:q.id,deliveryId:d.id});
          queueOperationalAlert(db,'email delivery failed',String(d.id));
          createAlert(db,b.id,q.id,'send_failed','Email needs attention',error,iso());
        } else result.retried++;
      }
    }
    // Dispatch approved manual / AI-drafted replies (step >= 100)
    if (live) {
      const manualDrafts = db.prepare(`SELECT id FROM pilot_deliveries
        WHERE business_id=? AND step>=100 AND state IN ('approved','retry') AND (next_at IS NULL OR next_at<=?)
        ORDER BY id`).all(b.id,iso()) as {id:number}[];
      const readDraft = db.prepare(`SELECT d.*,q.email AS q_email,q.consent AS q_consent,q.status AS q_status,q.preferred_channel,q.last_sent_at
        FROM pilot_deliveries d JOIN quotes q ON q.id=d.quote_id AND q.business_id=d.business_id
        JOIN businesses b ON b.id=d.business_id JOIN pilot_settings s ON s.business_id=b.id
        WHERE d.business_id=? AND d.id=? AND d.state IN ('approved','retry') AND b.is_paused=0 AND s.live=1`);
      for (const item of manualDrafts) {
        if (sentToday >= b.dailyCap || !canContinue()) break;
        // Earlier sends may have yielded to a reply, pause or another change.
        const d = readDraft.get(b.id,item.id) as any;
        if (!d) continue;
        const p = JSON.parse(d.payload);
        if (d.q_status !== 'open' || d.preferred_channel==='sms' || !d.q_consent || !d.q_email || isPersonSuppressed(db,b.id,d.q_email,null) || String(p.to).toLowerCase() !== String(d.q_email).toLowerCase()) {
          db.prepare("UPDATE pilot_deliveries SET state='blocked',error='Consent, status, or recipient changed',updated_at=? WHERE id=?").run(iso(),d.id);
          result.blocked++;
          continue;
        }
        if (d.first_attempt && (Date.now()-Date.parse(d.first_attempt) >= 23*3600000 || d.attempt_provider!=='resend' || emailProviderName()!=='resend')) {
          db.prepare("UPDATE pilot_deliveries SET state='failed',error='Retry window expired or provider cannot safely retry; review required',updated_at=? WHERE id=?").run(iso(),d.id);
          emitPilotEvent(db,b.id,'failed_send',{quoteId:d.quote_id,deliveryId:d.id});
          createAlert(db,b.id,d.quote_id,'send_failed','Delivery needs review','The retry window expired or the provider cannot safely retry.',iso());
          queueOperationalAlert(db,'email delivery needs review',String(d.id));
          result.failed++;
          continue;
        }
        if (d.last_sent_at && Date.now()-Date.parse(d.last_sent_at)<b.minGapDays*86400000) continue;
        const claimed = db.prepare("UPDATE pilot_deliveries SET state='sending',attempt_provider=?,attempts=attempts+1,first_attempt=COALESCE(first_attempt,?),updated_at=? WHERE id=? AND state IN ('approved','retry')").run(emailProviderName(),iso(),iso(),d.id);
        if (!claimed.changes) continue;
        const base = process.env.LEDGER_PUBLIC_URL!.replace(/\/$/,'');
        const unsubscribe = base + '/unsubscribe/' + d.token;
        const text = p.body + '\n\nUnsubscribe: ' + unsubscribe;
        try {
          const sent = await sendViaConfiguredProvider({ to: p.to, subject: p.subject, text, token: d.token, unsubscribe }, send);
          const at = iso();
          db.exec('BEGIN IMMEDIATE');
          try {
            db.prepare("UPDATE pilot_deliveries SET state='accepted',provider_id=?,updated_at=? WHERE id=?").run(sent.id,at,d.id);
            db.prepare("INSERT OR IGNORE INTO outbox_messages(business_id,quote_id,step_number,delivery_mode,channel,recipient,subject,body,status,attempt_count,sent_at,created_at,updated_at) VALUES (?,?,?,?,'email',?,?,?,'sent',1,?,?,?)").run(b.id,d.quote_id,d.step,sent.provider,p.to,p.subject,text,at,at,at);
            db.prepare('UPDATE quotes SET last_sent_at=?,updated_at=? WHERE business_id=? AND id=?').run(at,at,b.id,d.quote_id);
            db.prepare("UPDATE pilot_leads SET stage=CASE WHEN stage='new' THEN 'contacted' ELSE stage END,updated_at=? WHERE business_id=? AND quote_id=?").run(at,b.id,d.quote_id);
            db.prepare("INSERT INTO conversation_messages(business_id,quote_id,direction,channel,sender,recipient,subject,body,delivery_mode,status,created_at) VALUES (?,?,'outbound_followup','email',?,?,?,?,'" + sent.provider + "','sent',?)").run(b.id,d.quote_id,sent.from,p.to,p.subject,text,at);
            logQuoteEvent(db,b.id,d.quote_id,'followup_sent','Approved reply sent via ' + (sent.provider === 'smtp' ? 'SMTP relay' : 'Resend'),at);
            db.exec('COMMIT');
          } catch (e) { db.exec('ROLLBACK'); throw e; }
          result.sent++; sentToday++;
        } catch (e) {
          const attempts = d.attempts+1;
          const terminal = emailProviderName()==='smtp' || attempts >= Math.max(1,b.maxRetries) || !mayRetryDelivery(db,b.id,d.quote_id,d.id,p.to);
          const error = emailProviderName()==='smtp' ? 'SMTP delivery failed; check relay securely before retrying' : 'Resend delivery failed; check provider securely';
          db.prepare('UPDATE pilot_deliveries SET state=?,error=?,next_at=?,updated_at=? WHERE id=?').run(terminal?'failed':'retry',error,new Date(Date.now()+Math.max(1,b.retryDelayMinutes)*60000).toISOString(),iso(),d.id);
          if (terminal) {
            result.failed++; emitPilotEvent(db,b.id,'failed_send',{quoteId:d.quote_id,deliveryId:d.id});
            queueOperationalAlert(db,'email delivery failed',String(d.id));
            createAlert(db,b.id,d.quote_id,'send_failed','Email needs attention',error,iso());
          } else result.retried++;
        }
      }
    }
  }
  return result;
}
export async function flushPilotEvents(db: AppDatabase, send?: typeof fetch) {
  if (!liveReady()) return;
  const rows = db.prepare("SELECT e.*,s.hook_url,s.hook_secret FROM pilot_events e JOIN pilot_settings s ON s.business_id=e.business_id WHERE s.live=1 AND e.state IN ('pending','retry') AND (e.next_at IS NULL OR e.next_at<=?) LIMIT 50").all(iso()) as any[];
  for (const e of rows) {
    if (stopping.has(db)) break;
    if (!e.hook_url || !e.hook_secret) continue;
    const claim = db.prepare("UPDATE pilot_events SET state='sending',attempts=attempts+1 WHERE id=? AND state IN ('pending','retry') AND EXISTS (SELECT 1 FROM pilot_settings WHERE business_id=? AND live=1 AND hook_url=? AND hook_secret=?)").run(e.id,e.business_id,e.hook_url,e.hook_secret);
    if (!claim.changes) continue;
    try {
      const ts = String(Math.floor(Date.now()/1000));
      const signature = crypto.createHmac('sha256',decryptSecret(e.hook_secret)).update(ts + '.' + e.body).digest('hex');
      const headers={'Content-Type':'application/json','X-Ledger-Event-Id':e.id,'X-Ledger-Timestamp':ts,'X-Ledger-Signature':signature};
      const response = send ? await send(e.hook_url,{method:'POST',redirect:'error',headers,body:e.body,signal:AbortSignal.timeout(10000)}) : await postSignedWebhook(e.hook_url,headers,e.body);
      if (!response.ok) throw new Error('HTTP ' + response.status);
      db.prepare("UPDATE pilot_events SET state='delivered',error=NULL WHERE id=?").run(e.id);
    } catch {
      const attempts = e.attempts+1;
      db.prepare('UPDATE pilot_events SET state=?,error=?,next_at=? WHERE id=?').run(attempts>=6?'failed':'retry','Webhook delivery failed',new Date(Date.now()+Math.min(3600000,30000*2**attempts)).toISOString(),e.id);
      if (attempts>=6) {
        createAlert(db,e.business_id,null,'send_failed','Webhook delivery failed','Review the integration event log.',iso());
        queueOperationalAlert(db,'webhook delivery failed',e.id);
      }
    }
  }
}



