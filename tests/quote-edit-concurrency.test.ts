import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Quote } from '../src/shared/types.js';
import { quoteEditChanges, quoteEditVersion } from '../src/shared/quote-edit.js';
import { createApp } from '../src/server/app.js';
import { openDatabase } from '../src/server/db.js';
import { recordReply } from '../src/server/pilot-core.js';

process.env.LEDGER_ADMIN_PASSWORD='quote-edit-test-password';
process.env.LEDGER_PUBLIC_URL='https://quote-edit.example.test';
process.env.LEDGER_MASTER_KEY=Buffer.alloc(32,9).toString('base64');
process.env.LEDGER_ALLOW_LIVE='0';

test('quote editing preserves intervening reply and consent changes and submits only intentional edits',async t=>{
  const db=openDatabase(':memory:');
  const server=createApp(db,{pilot:true}).listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  t.after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();});
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  let cookie='';
  const request=(path:string,method='GET',data?:unknown)=>fetch(origin+path,{
    method,headers:{Origin:process.env.LEDGER_PUBLIC_URL!,Cookie:cookie,'Content-Type':'application/json'},
    body:data===undefined?undefined:JSON.stringify(data),
  });
  const login=await request('/api/pilot/login','POST',{password:process.env.LEDGER_ADMIN_PASSWORD});
  assert.equal(login.status,200); cookie=login.headers.get('set-cookie')!.split(';')[0];
  const created=await request('/api/businesses','POST',{name:'Synthetic workspace',timeZone:'UTC'});
  assert.equal(created.status,201); const business=await created.json() as {id:number};
  const path='/api/businesses/'+business.id+'/quotes';
  const quoteResponse=await request(path,'POST',{
    name:'Synthetic contact',email:'fixture@example.test',service:'Repair',quoteDate:'2026-12-31',value:250,consent:true
  });
  assert.equal(quoteResponse.status,201); const quote=await quoteResponse.json() as Quote;
  const entity=path+'/'+quote.id;
  const changes=quoteEditChanges(quote,{...quote,notes:'Only edited notes'});
  assert.deepEqual(changes,{notes:'Only edited notes'});
  // An explicit re-consent on a changed contact must not disappear from the patch.
  assert.deepEqual(quoteEditChanges(quote,{...quote,email:'fresh@example.test'}),{email:'fresh@example.test',consent:true});

  // Provider reply is recorded while the first editor is open.
  recordReply(db,business.id,quote.id,'Synthetic reply');
  const concurrent=await request(entity,'PUT',{consent:false});
  assert.equal(concurrent.status,200);

  // Even if updated_at collides (e.g. virtual test clock), changed status and
  // consent must invalidate the original form revision.
  db.prepare('UPDATE quotes SET updated_at=? WHERE id=?').run(quote.updatedAt,quote.id);
  const stale=await request(entity,'PUT',{...changes,expectedVersion:quoteEditVersion(quote)});
  assert.equal(stale.status,409);
  assert.match((await stale.json() as {error:string}).error,/Quote changed while you were editing/);
  const current=(await (await request(path)).json() as Quote[]).find(q=>q.id===quote.id)!;
  assert.equal(current.status,'replied');
  assert.equal(current.consent,false);
  assert.equal(current.notes,quote.notes);

  const updated=await request(entity,'PUT',{
    ...quoteEditChanges(current,{...current,notes:'Reviewed and updated'}),
    expectedVersion:quoteEditVersion(current)
  });
  assert.equal(updated.status,200);
  const result=await updated.json() as Quote;
  assert.equal(result.status,'replied');
  assert.equal(result.consent,false);
  assert.equal(result.notes,'Reviewed and updated');
});
