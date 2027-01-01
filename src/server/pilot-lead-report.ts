import type { AppDatabase } from './db.js';
export function leadReport(db:AppDatabase,b:number,period:'week'|'month',now=new Date()) {
  const end=now.toISOString();
  const start=new Date(now.getTime()-(period==='week'?7:30)*86400000).toISOString();
  const rows=db.prepare("SELECT q.id,q.name,q.service,q.source,q.status,l.stage,l.created_at FROM pilot_leads l JOIN quotes q ON q.id=l.quote_id AND q.business_id=l.business_id WHERE l.business_id=? AND l.created_at>=? AND l.created_at<=? ORDER BY l.created_at DESC").all(b,start,end) as any[];
  const stages:Record<string,number>={};
  const sources:Record<string,{source:string;total:number;won:number;lost:number}> = Object.create(null);
  for(const r of rows) {
    const stage=['won','lost'].includes(r.status)?r.status:r.stage;
    stages[stage]=(stages[stage]||0)+1;
    const s=sources[r.source] ||= {source:r.source,total:0,won:0,lost:0};
    s.total++;if(stage==='won')s.won++;if(stage==='lost')s.lost++;
  }
  const sent=Number((db.prepare("SELECT COUNT(*) n FROM outbox_messages WHERE business_id=? AND status='sent' AND delivery_mode IN ('resend','smtp') AND sent_at>=? AND sent_at<=?").get(b,start,end) as any).n);
  const due=Number((db.prepare("SELECT COUNT(*) n FROM pilot_leads WHERE business_id=? AND converted=0 AND due_at<=? AND stage NOT IN ('won','lost','quoted')").get(b,end) as any).n);
  return {period,start,end,total:rows.length,stages,sources:Object.values(sources).sort((a,b)=>b.total-a.total),followUpsSent:sent,dueNow:due,rows:rows.map(r=>({id:r.id,name:r.name,service:r.service,source:r.source,stage:['won','lost'].includes(r.status)?r.status:r.stage,createdAt:r.created_at}))};
}
function cell(value:unknown) {
  let s=String(value??'');
  if(/^[\s]*[=+\-@\t\r]/.test(s)) s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
}
export function leadReportCsv(report:ReturnType<typeof leadReport>) {
  return [['Enquiry ID','Customer','Service','Source','Stage','Created at'],...report.rows.map(r=>[r.id,r.name,r.service,r.source,r.stage,r.createdAt])].map(r=>r.map(cell).join(',')).join('\r\n');
}

