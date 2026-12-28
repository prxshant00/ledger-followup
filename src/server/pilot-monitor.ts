import crypto from 'node:crypto';
import type { AppDatabase } from './db.js';

export function initMonitor(db:AppDatabase) {
  db.exec('CREATE TABLE IF NOT EXISTS pilot_alert_mail (id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)');
}
export function queueOperationalAlert(db:AppDatabase,kind:string,identity:string) {
  const id=crypto.createHash('sha256').update(kind + ':' + identity).digest('hex');
  db.prepare("INSERT OR IGNORE INTO pilot_alert_mail(id,kind,state,created_at) VALUES (?,?,'pending',?)").run(id,kind,new Date().toISOString());
}
export async function flushOperationalAlerts(db:AppDatabase) {
  if (!process.env.LEDGER_ALERT_EMAIL || !process.env.RESEND_API_KEY || !process.env.RESEND_FROM) return;
  const rows=db.prepare("SELECT * FROM pilot_alert_mail WHERE state='pending' AND next_at<=? LIMIT 10").all(Date.now()) as any[];
  for (const row of rows) {
    try {
      const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{
        Authorization:'Bearer ' + process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'ledger-alert-' + row.id
      },body:JSON.stringify({from:process.env.RESEND_FROM,to:[process.env.LEDGER_ALERT_EMAIL],subject:'Ledger operational alert',text:'Ledger requires attention. Category: ' + row.kind + '. Review the server logs and pilot event history.'}),signal:AbortSignal.timeout(10000)});
      if (!r.ok) throw new Error('Alert delivery failed');
      db.prepare("UPDATE pilot_alert_mail SET state='sent' WHERE id=?").run(row.id);
    } catch {
      const attempts=row.attempts+1;
      db.prepare('UPDATE pilot_alert_mail SET attempts=?,state=?,next_at=? WHERE id=?').run(attempts,attempts>=5?'failed':'pending',Date.now()+Math.min(3600000,60000*2**attempts),row.id);
      if (attempts>=5) console.error('[pilot alert] delivery exhausted');
    }
  }
}

