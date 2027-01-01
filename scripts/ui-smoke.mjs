import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

// No local customer database, credentials, or external providers are used.
const dir=mkdtempSync(join(tmpdir(),'ledger-ui-'));
const socket=createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const port=socket.address().port;
await new Promise(r=>socket.close(r));
const url='http://127.0.0.1:'+port;
const password=randomBytes(24).toString('base64url');
symlinkSync(resolve('dist'),join(dir,'dist'),'junction');
const child=spawn(process.execPath,[resolve('dist/server/server/index.js')],{
  cwd:dir, env:{NODE_ENV:'development',PORT:String(port),LEDGER_DB_PATH:join(dir,'ui.db'),
    LEDGER_ADMIN_PASSWORD:password, LEDGER_ALLOW_LIVE:'0'}, stdio:'inherit'
});
const exit=once(child,'exit');
let browser;
try {
  let ready=false;
  for(let i=0;i<80 && child.exitCode===null;i++) {
    if ((await fetch(url+'/api/health',{signal:AbortSignal.timeout(1000)}).catch(()=>null))?.ok) {ready=true;break;}
    await sleep(150);
  }
  assert.ok(ready,'The isolated Ledger server must start');
  browser=await chromium.launch({headless:true,...(process.env.LEDGER_CHROMIUM_PATH?{executablePath:process.env.LEDGER_CHROMIUM_PATH}:{})});
  const context=await browser.newContext({viewport:{width:1280,height:800}});
  await context.route('**/*',route=>new URL(route.request().url()).origin===url?route.continue():route.abort());
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url);
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByRole('heading',{name:'Welcome to Ledger'}).waitFor();
  const business=await context.request.post(url+'/api/businesses',{headers:{Origin:url},data:{name:'Browser Smoke Heating',timeZone:'Europe/London'}});
  assert.equal(business.status(),201);
  const {id}=await business.json();
  await page.reload();
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Quotes & Inbox'}).click();
  await page.getByRole('button',{name:'Add Quote',exact:true}).click();
  const consent=page.getByLabel('Consent given');
  assert.equal(await consent.isChecked(),false);
  await page.getByLabel('Customer name',{exact:true}).fill('Synthetic Customer');
  await page.getByLabel('Service',{exact:true}).fill('Boiler service');
  await page.getByLabel('Email',{exact:true}).fill('fixture@example.test');
  await consent.check();
  await page.getByLabel('Email',{exact:true}).fill('fixture2@example.test');
  assert.equal(await consent.isChecked(),false,'New recipient requires new consent');
  await page.getByRole('button',{name:'Save Quote',exact:true}).click();
  await page.getByText('Synthetic Customer',{exact:true}).waitFor();
  const rows=await (await context.request.get(url+'/api/businesses/'+id+'/quotes')).json();
  assert.equal(rows.length,1);
  assert.equal(rows[0].consent,false);
  await page.getByRole('button',{name:'Add Quote',exact:true}).click();
  assert.equal(await consent.isChecked(),false,'Consent must reset after saving');
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  async function fits(width,height) {
    await page.setViewportSize({width,height});
    const dims=await page.evaluate(()=>({vw:document.documentElement.clientWidth,sw:document.documentElement.scrollWidth}));
    assert.ok(dims.sw<=dims.vw+1,'Unexpected page overflow at '+width+': '+JSON.stringify(dims));
  }
  await fits(1280,800);
  await fits(390,667);
  const mobile=page.getByRole('navigation',{name:'Mobile navigation'});
  await mobile.getByRole('button',{name:'Home',exact:true}).click();
  await mobile.getByRole('button',{name:'Quotes',exact:true}).click();
  await page.getByTitle('Edit Quote').click();
  const dialog=page.getByRole('dialog',{name:'Edit quote'});
  const editConsent=dialog.getByLabel('Customer consented to follow-up messages');
  await editConsent.check();
  await dialog.getByLabel('Email',{exact:true}).fill('fixture3@example.test');
  assert.equal(await editConsent.isChecked(),false);
  await dialog.getByRole('button',{name:'Save Changes',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  const edited=await (await context.request.get(url+'/api/businesses/'+id+'/quotes')).json();
  assert.equal(edited[0].email,'fixture3@example.test');
  assert.equal(edited[0].consent,false);
  assert.deepEqual(errors,[]);
  console.log('UI smoke passed: sign-in, quote creation/edit, consent reset, desktop and phone viewport.');
} finally {
  if(browser) await browser.close();
  if(child.exitCode===null) {
    child.kill('SIGTERM');
    const deadline=setTimeout(()=>child.kill('SIGKILL'),10000);
    try{await exit;}finally{clearTimeout(deadline);}
  }
  rmSync(dir,{recursive:true,force:true});
}
