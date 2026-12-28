import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
const source=process.env.LEDGER_DB_PATH || path.resolve('data/followup.db');
const destination=process.env.LEDGER_BACKUP_DIR || path.resolve('backups');
async function makeBackup() {
  mkdirSync(destination,{recursive:true,mode:0o700});
  const target=path.join(destination,'ledger-' + new Date().toISOString().replace(/[:.]/g,'-') + '.db');
  const db=new DatabaseSync(source,{readOnly:true});
  try { await backup(db,target); } finally { db.close(); }
  for (const name of readdirSync(destination)) {
    if (/^ledger-\d{4}-\d\d-\d\dT[\d-]+Z\.db$/.test(name)) {
      const file=path.join(destination,name);
      if (Date.now()-statSync(file).mtimeMs>14*86400000) unlinkSync(file);
    }
  }
  console.log('Backup completed:',target);
}
await makeBackup();
if (process.argv.includes('--loop')) setInterval(()=>void makeBackup().catch(e=>console.error('Backup failed:',e.message)),86400000);

