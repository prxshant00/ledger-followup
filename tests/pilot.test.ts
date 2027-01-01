import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { openDatabase } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { runPilotScheduler, flushPilotEvents, verifyResend } from '../src/server/pilot-core.js';
import { allowedWebhookUrl, publicIPv4 } from '../src/server/webhook-transport.js';
import { parseCsvMatrix, escapeSpreadsheetCell } from '../src/server/csv.js';

process.env.LEDGER_ADMIN_PASSWORD='test-admin-password-123';
process.env.LEDGER_MASTER_KEY=Buffer.alloc(32,7).toString('base64');
process.env.LEDGER_ALLOW_LIVE='1';
process.env.LEDGER_PUBLIC_URL='https://ledger.example.com';
process.env.LEDGER_REPLY_DOMAIN='reply.example.com';
process.env.LEDGER_WEBHOOK_HOSTS='hooks.example.com';
process.env.RESEND_API_KEY='test-only';
process.env.RESEND_FROM='Ledger <test@example.com>';
process.env.RESEND_WEBHOOK_SECRET='whsec_' + Buffer.alloc(32,9).toString('base64');

async function fixture() {
  const db=openDatabase(':memory:');
  const app=createApp(db,{pilot:true});
  const now=new Date().toISOString();
  const insert=db.prepare("INSERT INTO businesses(name,time_zone,sending_hours_start,sending_hours_end,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at) VALUES (?,'UTC','00:00','23:59','[0]',0,'Quote for {service}','Hi {name}, about {service}','Hi {name}',?,?)");
  const a=Number(insert.run('A',now,now).lastInsertRowid), b=Number(insert.run('B',now,now).lastInsertRowid);
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const url='http://127.0.0.1:' + (server.address() as AddressInfo).port;
  let cookie='';
  async function request(path:string,method='GET',body?:unknown,extra:Record<string,string>={}) {
    return fetch(url+path,{method,headers:{'Content-Type':'application/json',Origin:'https://ledger.example.com',...(cookie?{Cookie:cookie}:{}),...extra},body:body===undefined?undefined:JSON.stringify(body)});
  }
  const login=await request('/api/pilot/login','POST',{password:process.env.LEDGER_ADMIN_PASSWORD});
  cookie=login.headers.get('set-cookie')!.split(';')[0];
  async function key(id:number) {
    const r=await request('/api/pilot/businesses/'+id+'/key','POST',{});
    return (await r.json() as any).key as string;
  }
  async function close() { await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve())); db.close(); }
  return {db,a,b,request,key,close,url};
}
const quote={name:'Test Person',email:'person@example.com',service:'Boiler service',quoteDate:new Date().toISOString().slice(0,10),consent:true,hot:true};
test('pilot requires login, isolates businesses and deduplicates mutations',async()=>{
  const f=await fixture();
  try {
    assert.equal((await fetch(f.url+'/api/state')).status,401);
    assert.equal((await fetch(f.url+'/api/pilot/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:process.env.LEDGER_ADMIN_PASSWORD})})).status,403);
    assert.equal((await f.request('/api/webhooks/n8n/scheduler-tick','POST',{})).status,403);
    const ka=await f.key(f.a), kb=await f.key(f.b);
    const auth=(k:string,idem:string)=>({Authorization:'Bearer '+k,'Idempotency-Key':idem});
    const r=await f.request('/api/v1/quotes','POST',quote,auth(ka,'test-create-001'));
    assert.equal(r.status,201); const id=(await r.json() as any).id;
    const repeat=await f.request('/api/v1/quotes','POST',quote,auth(ka,'test-create-001'));
    assert.equal((await repeat.json() as any).id,id);
    assert.equal((await f.request('/api/v1/quotes','POST',{...quote,name:'Changed'},auth(ka,'test-create-001'))).status,409);
    assert.equal((await f.request('/api/v1/quotes/'+id,'GET',undefined,{Authorization:'Bearer '+kb})).status,404);
    assert.equal((await f.request('/api/v1/quotes/'+id+'/status','POST',{status:'won'},auth(kb,'test-won-001'))).status,404);
    assert.equal((await f.request('/api/v1/quotes','POST',{...quote,email:'invalid'},auth(ka,'test-invalid-001'))).status,400);
    assert.equal((await f.request('/api/v1/quotes/'+id+'/status','POST',{status:'won'},auth(ka,'test-won-002'))).status,200);
    assert.equal((await f.request('/api/v1/quotes/'+id+'/reply','POST',{body:'Please call'},auth(ka,'test-reply-001'))).status,200);
    assert.equal((await f.request('/api/v1/quotes/'+id+'/opt-out','POST',{},auth(ka,'test-stop-001'))).status,200);
    assert.equal((f.db.prepare('SELECT count(*) AS n FROM suppressions WHERE business_id=?').get(f.a) as any).n,1);
    assert.equal((f.db.prepare('SELECT count(*) AS n FROM suppressions WHERE business_id=?').get(f.b) as any).n,0);
    const revoked=await f.key(f.a); assert.notEqual(revoked,ka);
    assert.equal((await f.request('/api/v1/quotes/'+id,'GET',undefined,{Authorization:'Bearer '+ka})).status,401);
  } finally { await f.close(); }
});
test('test mode, approval, retry and reply stop real follow-ups',async()=>{
  const f=await fixture();
  try {
    const key=await f.key(f.a);
    const r=await f.request('/api/v1/quotes','POST',quote,{Authorization:'Bearer '+key,'Idempotency-Key':'schedule-create-01'});
    const id=(await r.json() as any).id;
    const calls:Array<{key:string;body:string}>=[];
    const send=(async (_url:any,opts:any)=>{
      calls.push({key:opts.headers['Idempotency-Key'],body:opts.body});
      return new Response(JSON.stringify(calls.length===1?{}:{id:'provider-123'}),{status:calls.length===1?503:200,headers:{'Content-Type':'application/json'}});
    }) as typeof fetch;
    await runPilotScheduler(f.db,f.a,send); assert.equal(calls.length,0);
    await f.request('/api/pilot/businesses/'+f.a+'/live','POST',{live:true});
    await runPilotScheduler(f.db,f.a,send); assert.equal(calls.length,0);
    const delivery=f.db.prepare('SELECT id,state FROM pilot_deliveries').get() as any;
    assert.equal(delivery.state,'awaiting_approval');
    await f.request('/api/pilot/businesses/'+f.a+'/approvals/'+delivery.id,'POST',{approve:true});
    await runPilotScheduler(f.db,f.a,send); assert.equal(calls.length,1);
    f.db.prepare("UPDATE pilot_deliveries SET next_at=NULL WHERE id=?").run(delivery.id);
    await runPilotScheduler(f.db,f.a,send); assert.equal(calls.length,2);
    assert.equal(calls[0].key,calls[1].key);
    assert.match(calls[1].body,/reply\+/);
    await runPilotScheduler(f.db,f.a,send); assert.equal(calls.length,2);
    await f.request('/api/pilot/businesses/'+f.a+'/quotes/'+id+'/reply','POST',{body:'STOP'});
    assert.equal((f.db.prepare('SELECT status FROM quotes WHERE id=?').get(id) as any).status,'replied');
    assert.equal((f.db.prepare('SELECT count(*) AS n FROM suppressions').get() as any).n,1);
  } finally { await f.close(); }
});
test('signed provider events and outgoing webhook retries',async()=>{
  const f=await fixture();
  try {
    const key=await f.key(f.a);
    await f.request('/api/pilot/businesses/'+f.a+'/live','POST',{live:true});
    const hook=await f.request('/api/pilot/businesses/'+f.a+'/webhook','POST',{url:'https://hooks.example.com/ledger'});
    const secret=(await hook.json() as any).secret;
    await f.request('/api/v1/quotes','POST',quote,{Authorization:'Bearer '+key,'Idempotency-Key':'hook-create-001'});
    let attempts=0;
    const send=(async (_url:any,opts:any)=>{
      attempts++;
      const expected=crypto.createHmac('sha256',secret).update(opts.headers['X-Ledger-Timestamp']+'.'+opts.body).digest('hex');
      assert.equal(opts.headers['X-Ledger-Signature'],expected);
      return new Response(null,{status:attempts===1?503:204});
    }) as typeof fetch;
    await flushPilotEvents(f.db,send);
    assert.equal((f.db.prepare('SELECT state FROM pilot_events').get() as any).state,'retry');
    f.db.exec('UPDATE pilot_events SET next_at=NULL');
    await flushPilotEvents(f.db,send);
    assert.equal((f.db.prepare('SELECT state FROM pilot_events').get() as any).state,'delivered');
    await f.request('/api/pilot/businesses/'+f.a+'/audience','POST',{audienceId:'audience-test'});
    const raw=JSON.stringify({type:'contact.updated',data:{audience_id:'audience-test',email:'person@example.com',unsubscribed:true}});
    const ts=String(Math.floor(Date.now()/1000)), id='msg_test';
    const sig=crypto.createHmac('sha256',Buffer.alloc(32,9)).update(id+'.'+ts+'.'+raw).digest('base64');
    const headers={'Content-Type':'application/json','svix-id':id,'svix-timestamp':ts,'svix-signature':'v1,'+sig};
    assert.equal(verifyResend(raw,headers,process.env.RESEND_WEBHOOK_SECRET!),true);
    assert.equal((await fetch(f.url+'/api/provider/resend',{method:'POST',headers,body:raw})).status,200);
    assert.equal((await fetch(f.url+'/api/provider/resend',{method:'POST',headers,body:raw})).status,200);
    assert.equal((await fetch(f.url+'/api/provider/resend',{method:'POST',headers,body:raw+' '})).status,401);
    assert.equal((f.db.prepare('SELECT count(*) AS n FROM suppressions').get() as any).n,1);
  } finally { await f.close(); }
});
test('webhook targets reject private and unapproved hosts',()=>{
  assert.equal(allowedWebhookUrl('https://hooks.example.com/a'),true);
  for (const url of ['http://hooks.example.com','https://127.0.0.1','https://evil.example.com','https://user@hooks.example.com']) assert.equal(allowedWebhookUrl(url),false);
  for (const ip of ['127.0.0.1','10.0.0.1','169.254.169.254','192.168.1.1','100.64.0.1']) assert.equal(publicIPv4(ip),false);
  assert.equal(publicIPv4('8.8.8.8'),true);
});


test('Resend replies and bounces stop follow-ups with signed callbacks',async()=>{
  const f=await fixture();
  const originalFetch=globalThis.fetch;
  try {
    const key=await f.key(f.a);
    const headers={Authorization:'Bearer '+key,'Idempotency-Key':'provider-create-01'};
    const first=await f.request('/api/v1/quotes','POST',quote,headers);
    const firstId=(await first.json() as any).id;
    await f.request('/api/v1/quotes','POST',{...quote,email:'other@example.com'},{...headers,'Idempotency-Key':'provider-create-02'});
    await f.request('/api/pilot/businesses/'+f.a+'/live','POST',{live:true});
    let n=0;
    const send=(async ()=>new Response(JSON.stringify({id:'resend-' + (++n)}),{status:200,headers:{'Content-Type':'application/json'}})) as typeof fetch;
    await runPilotScheduler(f.db,f.a,send);
    const rows=f.db.prepare('SELECT * FROM pilot_deliveries ORDER BY id').all() as any[];
    for (const row of rows) await f.request('/api/pilot/businesses/'+f.a+'/approvals/'+row.id,'POST',{approve:true});
    await runPilotScheduler(f.db,f.a,send);
    const token=rows.find(r=>r.quote_id===firstId).token;
    globalThis.fetch=(async (url:any,options:any)=>{
      if (String(url).startsWith('https://api.resend.com/emails/receiving/')) return new Response(JSON.stringify({
        from:'Test Person <person@example.com>',to:['reply+'+token+'@reply.example.com'],text:'Please call tomorrow'
      }),{status:200,headers:{'Content-Type':'application/json'}});
      return originalFetch(url,options);
    }) as typeof fetch;
    async function webhook(type:string,data:unknown,id:string) {
      const raw=JSON.stringify({type,data}),ts=String(Math.floor(Date.now()/1000));
      const sig=crypto.createHmac('sha256',Buffer.alloc(32,9)).update(id+'.'+ts+'.'+raw).digest('base64');
      return originalFetch(f.url+'/api/provider/resend',{method:'POST',headers:{'Content-Type':'application/json','svix-id':id,'svix-timestamp':ts,'svix-signature':'v1,'+sig},body:raw});
    }
    assert.equal((await webhook('email.received',{email_id:'incoming-1'},'event-incoming')).status,200);
    assert.equal((f.db.prepare('SELECT status FROM quotes WHERE id=?').get(firstId) as any).status,'replied');
    const other=f.db.prepare('SELECT provider_id FROM pilot_deliveries WHERE quote_id<>?').get(firstId) as any;
    assert.equal((await webhook('email.bounced',{email_id:other.provider_id},'event-bounce')).status,200);
    assert.equal((f.db.prepare("SELECT count(*) AS n FROM suppressions WHERE contact_value='other@example.com'").get() as any).n,1);
    assert.equal((await webhook('email.bounced',{email_id:other.provider_id},'event-bounce')).status,200);
  } finally { globalThis.fetch=originalFetch; await f.close(); }
});


test('quote intake and edits preserve deduplication, validate contacts and require fresh consent',async()=>{
  const f=await fixture();
  try {
    const key=await f.key(f.a);
    let next=0;
    const auth=()=>({Authorization:'Bearer '+key,'Idempotency-Key':'quote-edit-'+String(++next).padStart(4,'0')});
    const endpoint='/api/v1/quotes';
    assert.equal((await f.request(endpoint,'POST',{...quote,email:''},auth())).status,400);
    assert.equal((await f.request(endpoint,'POST',{...quote,email:'',phone:'invalid'},auth())).status,400);
    const create=await f.request(endpoint,'POST',quote,auth());
    assert.equal(create.status,201);
    const id=(await create.json() as any).id;
    const other=await f.request(endpoint,'POST',{...quote,email:'second@example.com'},auth());
    assert.equal(other.status,201);
    assert.equal((await f.request(endpoint+'/'+id,'PATCH',{email:'second@example.com'},auth())).status,409);
    assert.equal((await f.request(endpoint+'/'+id,'PATCH',{email:''},auth())).status,400);
    assert.equal((await f.request(endpoint+'/'+id,'PATCH',{email:'changed@example.com'},auth())).status,200);
    const changed=f.db.prepare('SELECT email,consent,dedup_key FROM quotes WHERE id=?').get(id);
    assert.equal(changed?.email,'changed@example.com');
    assert.equal(changed?.consent,0);
    assert.match(String(changed?.dedup_key),/^e:changed@example.com\|/);
    assert.equal((await f.request(endpoint,'POST',{...quote,email:'changed@example.com'},auth())).status,409);
    assert.equal((await f.request(endpoint,'POST',quote,auth())).status,201);

    assert.equal((await f.request(endpoint+'/'+id,'PATCH',{consent:true},auth())).status,200);
    assert.equal((await f.request(endpoint+'/'+id,'PATCH',{phone:'+447700900124'},auth())).status,200);
    assert.equal(f.db.prepare('SELECT consent FROM quotes WHERE id=?').get(id)?.consent,0);

    const manual='/api/businesses/'+f.a+'/quotes';
    assert.equal((await f.request(manual+'/'+id,'PUT',{email:'second@example.com'})).status,409);
    assert.equal((await f.request(manual+'/'+id,'PUT',{email:'invalid'})).status,400);
    assert.equal((await f.request(manual+'/'+id,'PUT',{consent:'false'})).status,400);
    assert.equal((await f.request(manual+'/'+id,'PUT',{email:'manual@example.com',consent:true})).status,200);
    assert.equal((await f.request(manual+'/'+id,'PUT',{email:'final@example.com'})).status,200);
    assert.equal(f.db.prepare('SELECT consent FROM quotes WHERE id=?').get(id)?.consent,0);
    assert.equal((await f.request(endpoint,'POST',{...quote,email:'final@example.com'},auth())).status,409);

    const phoneOnly={...quote,consent:false,email:'',phone:'+44 7700 900123'};
    assert.equal((await f.request(endpoint,'POST',{...phoneOnly,consent:true},auth())).status,400);
    assert.equal((await f.request(endpoint,'POST',phoneOnly,auth())).status,201);
    assert.equal((await f.request(endpoint,'POST',{...phoneOnly,phone:'+447700900123'},auth())).status,409);
    const otherKey=await f.key(f.b);
    assert.equal((await f.request(endpoint,'POST',{...quote,email:'final@example.com'},{Authorization:'Bearer '+otherKey,'Idempotency-Key':'other-business-001'})).status,201);
  } finally { await f.close(); }
});

test('quote CSV export neutralises spreadsheet formula injection without breaking field boundaries',async()=>{
  const f=await fixture();
  try {
    const base='/api/businesses/'+f.a+'/quotes';
    const name='=1+1';
    const notes='  @SUM(1,2) "quoted"\nsecond line';
    assert.equal((await f.request(base,'POST',{...quote,name,notes,phone:'+447700900123'})).status,201);
    const exported=await f.request(base+'/export-csv');
    assert.equal(exported.status,200);
    const rows=parseCsvMatrix(await exported.text());
    assert.equal(rows[1][0],"'"+name);
    assert.equal(rows[1][1],"'+447700900123");
    assert.equal(rows[1][10],"'"+notes.trim());
    assert.equal(rows[1].length,rows[0].length);
    for (const value of ['=1+1','+1+1','-1+1','@SUM(1)','  =1','\tplain','\rplain','\nplain']) {
      assert.equal(parseCsvMatrix(escapeSpreadsheetCell(value))[0][0],"'"+value);
    }
    assert.equal(parseCsvMatrix(escapeSpreadsheetCell(-1))[0][0],'-1');
  } finally { await f.close(); }
});
