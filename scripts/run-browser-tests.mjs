// Each viewport suite gets its own disposable server/database. This prevents
// the test suite's legitimate repeated logins from tripping the real admin
// login rate limiter. Production security settings are intentionally unchanged.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../node_modules/@playwright/test/cli.js',import.meta.url));
const args=process.argv.slice(2);
const explicit=args.some(arg=>arg==='--project'||arg.startsWith('--project='));
const projects=explicit?[[]]:[['--project=desktop'],['--project=mobile']];
for(const project of projects){
  const result=spawnSync(process.execPath,[cli,'test',...project,...args],{stdio:'inherit',env:process.env});
  if(result.error)throw result.error;
  if(result.status!==0)process.exit(result.status??1);
}
