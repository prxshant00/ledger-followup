import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

// Run only against the disposable CI deployment. No external providers are contacted.
const mode=process.argv[2];
const businessName='CI restart smoke';
const fixtureName='Synthetic enquiry after restart';
if (mode==='restore') {
  assert.ok(process.env.LEDGER_BACKUP_KEY,'Encryption is required in this CI check');
  const backupDir=process.env.LEDGER_BACKUP_DIR || '/backups';
  const snapshots=readdirSync(backupDir).filter(name=>name.endsWith('.db.enc')).sort();
  assert.ok(snapshots.length,'Encrypted snapshot missing');
  const remote=process.env.LEDGER_OFFHOST_BACKUP_DIR;
  const localSnapshot=join(backupDir,snapshots.at(-1));
  const snapshot=remote?join(remote,snapshots.at(-1)):localSnapshot;
  if(remote) assert.deepEqual(readFileSync(snapshot),readFileSync(localSnapshot));
  const dir=mkdtempSync(join(tmpdir(),'ledger-container-restore-'));
  try {
    const restored=join(dir,'restored.db');
    execFileSync(process.execPath,['scripts/restore.mjs',snapshot,restored],{stdio:'inherit'});
    const db=new DatabaseSync(restored,{readOnly:true});
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM quotes q JOIN businesses b ON b.id=q.business_id WHERE b.name=? AND q.name=?').get(businessName,fixtureName).n,1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pilot_sessions').get().n,0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pilot_settings WHERE live<>0').get().n,0);
    } finally {db.close();}
  } finally {rmSync(dir,{recursive:true,force:true});}
  console.log('Encrypted container backup restored synthetic enquiry with access revoked.');
} else {
  assert.ok(mode==='seed'||mode==='check','Expected seed, check or restore');
  assert.equal(process.env.LEDGER_ALLOW_LIVE,'0');
  const origin=process.env.LEDGER_PUBLIC_URL;
  let cookie='';
  async function api(path,body,status=200) {
    const response=await fetch('http://127.0.0.1:'+process.env.PORT+'/api'+path,{
      method:body===undefined?'GET':'POST',
      headers:{Origin:origin,'Content-Type':'application/json',Cookie:cookie},
      body:body===undefined?undefined:JSON.stringify(body),
      signal:AbortSignal.timeout(10000),
    });
    assert.equal(response.status,status,path);
    if(path==='/pilot/login')cookie=response.headers.get('set-cookie').split(';')[0];
    return response.json();
  }
  await api('/pilot/login',{password:process.env.LEDGER_ADMIN_PASSWORD});
  if(mode==='seed'){
    const {id}=await api('/businesses',{name:businessName,timeZone:'Europe/London'},201);
    await api('/pilot/businesses/'+id+'/leads',{name:fixtureName,service:'Boiler check',email:'ci@example.test',source:'CI smoke',consent:false},201);
    console.log('Seeded synthetic enquiry before container restart.');
  } else {
    const businesses=await api('/businesses');
    const b=businesses.find(x=>x.name===businessName);
    assert.ok(b,'Business did not persist after container restart');
    const leads=await api('/pilot/businesses/'+b.id+'/leads');
    assert.equal(leads.filter(x=>x.name===fixtureName).length,1);
    console.log('Container restart retains synthetic enquiry.');
  }
}
