import { spawn } from 'node:child_process';
import { mkdtempSync, symlinkSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';

const root=mkdtempSync(join(tmpdir(),'ledger-e2e-'));
const port=43179;
for(const file of ['dist','n8n']) symlinkSync(resolve(file),join(root,file),'junction');
const child=spawn(process.execPath,[resolve('dist/server/server/index.js')],{
  cwd:root,stdio:'inherit',
  env:{PORT:String(port),LEDGER_ADMIN_PASSWORD:'ledger-e2e-password-123',
    LEDGER_MASTER_KEY:randomBytes(32).toString('base64'),LEDGER_ALLOW_LIVE:'0',
    LEDGER_DB_PATH:join(root,'test.db'),LEDGER_PUBLIC_URL:'http://127.0.0.1:'+port}
});
for(const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>child.kill(signal));
child.on('exit',code=>{rmSync(root,{recursive:true,force:true});process.exitCode=code??1;});
