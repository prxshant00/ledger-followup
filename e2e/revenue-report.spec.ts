import { test, expect } from '@playwright/test';

test('managed service report shows evidence-based wins and aggregate export to admin and client',async({page,browser},info)=>{
  const origin='http://127.0.0.1:43179';
  const headers={Origin:origin};
  const mobile=info.project.name==='mobile';
  await page.goto('/');
  await page.getByRole('button',{name:'Administrator',exact:true}).click();
  await page.locator('input[autocomplete="current-password"]').fill('ledger-e2e-password-123');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  const nav=page.getByRole('navigation',{name:mobile?'Mobile navigation':'Main navigation'});
  await expect(nav).toBeVisible();
  async function business(name:string) {
    const result=await page.request.post('/api/businesses',{headers,data:{name,timeZone:'Europe/London'}});
    expect(result.status()).toBe(201);
    return result.json();
  }
  const b=await business('Recovery report '+info.project.name);
  const other=await business('Separate report '+info.project.name);
  async function quote(businessId:number,name:string,value:number,status:'open'|'won') {
    const result=await page.request.post('/api/businesses/'+businessId+'/quotes',{headers,data:{
      name,service:'Heating repair',email:name.toLowerCase().replace(/\s+/g,'-')+'@example.test',
      quoteDate:new Date().toISOString().slice(0,10),value,status:'open',consent:false
    }});
    expect(result.status()).toBe(201);
    const q=await result.json();
    if(status==='won') expect((await page.request.post('/api/businesses/'+businessId+'/quotes/'+q.id+'/status',{headers,data:{status}})).status()).toBe(200);
    return q;
  }
  await quote(b.id,'Private Test Won',1000,'won');
  await quote(b.id,'Still Open',400,'open');
  await quote(other.id,'Other Tenant Won',9000,'won');
  const base='/api/pilot/businesses/'+b.id;
  const report=await (await page.request.get(base+'/lead-report?period=month')).json();
  expect(report.revenue).toMatchObject({trackedWonCount:1,trackedWonValue:1000,associatedWonCount:0,associatedWonValue:0,pipelineValue:400});
  const aggregate=await (await page.request.get(base+'/lead-report?period=month&format=summary-csv')).text();
  expect(aggregate).toContain('Tracked won quote value');
  expect(aggregate).not.toContain('Private Test Won');
  expect(aggregate).not.toContain('@example.test');
  expect(aggregate).not.toContain('Other Tenant Won');

  await page.reload();
  if(mobile) await page.getByRole('combobox',{name:'Select business'}).selectOption(String(b.id));
  else await page.getByRole('button',{name:b.name,exact:true}).click();
  await nav.getByRole('button',{name:'Reports & Settings',exact:true}).click();
  const reportToggle=page.getByRole('button',{name:/Enquiry performance & quote recovery/});
  await expect(reportToggle).toHaveAttribute('aria-expanded','true');
  await expect(page.getByLabel('Reporting period')).toHaveValue('month');
  await expect(page.getByRole('heading',{name:'Tracked won quotes in period'})).toBeVisible();
  await expect(page.getByText(/Tracked won quote value · 1 win/)).toBeVisible();
  await expect(page.getByText(/prior accepted\/sent follow-up · 0 wins/)).toBeVisible();
  await expect(page.getByRole('link',{name:'Export summary CSV'})).toBeVisible();
  await page.getByLabel(/Monthly service fee/).fill('249');
  await page.getByLabel('Contribution margin (%)').fill('40');
  await expect(page.getByText(/Illustrative difference before other costs/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);

  const email='recovery-client-'+info.project.name+'@example.test';
  const invite=await page.request.post(base+'/members',{headers,data:{email}});
  expect(invite.status()).toBe(201);
  const {token}=await invite.json();
  const ctx=await browser.newContext({baseURL:origin,viewport:info.project.use.viewport||{width:1280,height:800},isMobile:mobile,hasTouch:mobile});
  try {
    const client=await ctx.newPage();
    await client.goto('/#activate='+encodeURIComponent(token));
    await client.getByLabel('Email address').fill(email);
    await client.locator('input[autocomplete="new-password"]').first().fill('recovery-fixture-password');
    await client.locator('input[autocomplete="new-password"]').nth(1).fill('recovery-fixture-password');
    await client.getByRole('button',{name:'Activate account'}).click();
    await client.getByRole('navigation',{name:'Workspace'}).getByRole('button',{name:'Reports',exact:true}).click();
    await expect(client.getByRole('heading',{name:'Tracked won quotes in period'})).toBeVisible();
    await expect(client.getByText(/Tracked won quote value · 1 win/)).toBeVisible();
    expect((await client.request.get('/api/pilot/businesses/'+other.id+'/lead-report')).status()).toBe(403);
    await expect(client.getByRole('link',{name:'Export summary CSV'})).toBeVisible();
  } finally {await ctx.close();}
});
