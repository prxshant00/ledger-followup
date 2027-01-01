import { test, expect } from '@playwright/test';

test('sign in, enquiry intake, quote conversion, and mobile-friendly quote controls',async({page},info)=>{
  await page.goto('/');
  await page.getByRole('button',{name:'Administrator',exact:true}).click();
  await page.locator('input[autocomplete="current-password"]').fill('ledger-e2e-password-123');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByRole('navigation',{name:info.project.name==='mobile'?'Mobile navigation':'Main navigation'})).toBeVisible();

  const response=await page.request.post('/api/businesses',{headers:{Origin:'http://127.0.0.1:43179'},data:{
    name:'Test Plumbing '+info.project.name,timeZone:'Europe/London',sendingHoursStart:'00:00',sendingHoursEnd:'23:59',
  }});
  expect(response.status()).toBe(201);
  const business=await response.json();
  await page.reload();
  const mobile=info.project.name==='mobile';
  const nav=page.getByRole('navigation',{name:mobile?'Mobile navigation':'Main navigation'});
  if(mobile) await page.getByRole('combobox',{name:'Select business'}).selectOption(String(business.id));
  else await page.getByRole('button',{name:business.name,exact:true}).click();
  await expect(nav.getByRole('button',{name:'Home',exact:true})).toHaveAttribute('aria-current','page');
  await page.getByRole('button',{name:'Add enquiry',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Enquiry inbox'})).toBeVisible();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('Customer name').fill('Pilot Customer');
  await dialog.getByLabel('Service required').fill('Boiler service');
  await dialog.getByLabel('Email address').fill('pilot@example.test');
  const permission=dialog.getByRole('checkbox',{name:'Email follow-up permitted'});
  await expect(permission).not.toBeChecked();
  await dialog.getByRole('button',{name:'Save enquiry'}).click();
  await expect(page.getByRole('button',{name:/Pilot Customer/})).toBeVisible();
  await page.getByRole('button',{name:/Pilot Customer/}).click();
  await dialog.getByLabel('Pipeline stage').selectOption('quoted');
  await dialog.getByLabel(/Quote value/).fill('250');
  await dialog.getByRole('button',{name:'Save enquiry'}).click();
  await expect(dialog).not.toBeVisible();
  await nav.getByRole('button',{name:'Quotes & Inbox',exact:true}).click();
  await expect(page.getByRole('heading',{name:/Quotes \(1\)/})).toBeVisible();
  if(mobile) {
    const cards=page.getByRole('region',{name:'Quote cards'});
    await expect(cards.getByText('Pilot Customer')).toBeVisible();
    await expect(cards.getByRole('button',{name:'Edit Quote'})).toBeVisible();
  } else await expect(page.getByRole('table').getByText('Pilot Customer')).toBeVisible();
  await page.getByRole('button',{name:'Add Quote',exact:true}).click();
  await expect(page.getByRole('checkbox',{name:'Email follow-up permitted'})).not.toBeChecked();
  await expect(page.getByRole('checkbox',{name:'Email follow-up permitted'})).toBeDisabled();
  await page.getByRole('textbox',{name:'Customer name',exact:true}).fill('Second Customer');
  await page.getByRole('textbox',{name:'Service',exact:true}).fill('Repair');
  await page.getByRole('textbox',{name:'Email',exact:true}).fill('second@example.test');
  await expect(page.getByRole('checkbox',{name:'Email follow-up permitted'})).not.toBeChecked();
  const quotePermission=page.getByRole('checkbox',{name:'Email follow-up permitted'});
  await quotePermission.check();
  await page.getByRole('textbox',{name:'Email',exact:true}).fill('second-changed@example.test');
  await expect(quotePermission).not.toBeChecked();
  await page.getByRole('button',{name:'Save Quote',exact:true}).click();
  await expect(page.getByRole('heading',{name:/Quotes \(2\)/})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  const quoteRow = mobile ? page.getByRole('region',{name:'Quote cards'}).locator('article').filter({hasText:'Second Customer'}) : page.getByRole('row').filter({hasText:'Second Customer'});
  await quoteRow.getByRole('button',{name:'Edit Quote'}).click();
  const editor=page.getByRole('dialog',{name:'Edit quote'});
  await expect(editor).toBeVisible();
  const consent=editor.getByRole('checkbox',{name:'Customer consented to follow-up messages'});
  await consent.check();
  await editor.getByRole('textbox',{name:'Edit email'}).fill('edited@example.test');
  await expect(consent).not.toBeChecked();
  await editor.getByRole('button',{name:'Save Changes'}).click();
  await expect(editor).not.toBeVisible();
  const rows=await (await page.request.get('/api/businesses/'+business.id+'/quotes')).json();
  const editedQuote=rows.find((q:{name:string})=>q.name==='Second Customer');
  expect(editedQuote).toMatchObject({email:'edited@example.test',consent:false});
  // Another workspace user records a reply while the editor is open.
  await quoteRow.getByRole('button',{name:'Edit Quote'}).click();
  await editor.getByRole('textbox',{name:'Notes'}).fill('Updated notes');
  const replied=await page.request.post('/api/businesses/'+business.id+'/quotes/'+editedQuote.id+'/status',{
    headers:{Origin:'http://127.0.0.1:43179'},data:{status:'replied'}
  });
  expect(replied.status()).toBe(200);
  await editor.getByRole('button',{name:'Save Changes'}).click();
  await expect(editor.getByRole('alert')).toContainText('Quote changed while you were editing');
  await editor.getByRole('button',{name:'Cancel'}).click();
  await quoteRow.getByRole('button',{name:'Edit Quote'}).click();
  await expect(editor.getByRole('combobox',{name:'Status',exact:true})).toHaveValue('replied');
  await editor.getByRole('textbox',{name:'Notes'}).fill('Updated notes');
  await editor.getByRole('button',{name:'Save Changes'}).click();
  await expect(editor).not.toBeVisible();
  const latest=await (await page.request.get('/api/businesses/'+business.id+'/quotes')).json();
  expect(latest.find((q:{id:number})=>q.id===editedQuote.id)).toMatchObject({status:'replied',notes:'Updated notes',consent:false});
  await page.getByRole('button',{name:'Add Quote',exact:true}).click();
  await expect(page.getByRole('checkbox',{name:'Email follow-up permitted'})).not.toBeChecked();
});


test('invited client activates in a separate workspace and loses access when revoked',async({page,browser},info)=>{
  const origin='http://127.0.0.1:43179';
  const headers={Origin:origin};
  const suffix=info.project.name;
  await page.goto('/');
  await page.getByRole('button',{name:'Administrator',exact:true}).click();
  await page.locator('input[autocomplete="current-password"]').fill('ledger-e2e-password-123');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByRole('navigation',{name:suffix==='mobile'?'Mobile navigation':'Main navigation'})).toBeVisible();

  const businessA=await page.request.post('/api/businesses',{headers,data:{name:'Client workspace A '+suffix,timeZone:'Europe/London'}});
  const businessB=await page.request.post('/api/businesses',{headers,data:{name:'Client workspace B '+suffix,timeZone:'Europe/London'}});
  expect(businessA.status()).toBe(201); expect(businessB.status()).toBe(201);
  const a=await businessA.json(), b=await businessB.json();
  const baseA='/api/pilot/businesses/'+a.id;
  const baseB='/api/pilot/businesses/'+b.id;
  const privateLead=await page.request.post(baseB+'/leads',{headers,data:{
    name:'Private business B enquiry',service:'Repair',email:'only-b@example.test',source:'Manual entry',consent:false
  }});
  expect(privateLead.status()).toBe(201);
  const email='member-'+suffix+'@example.test';
  const inviteResponse=await page.request.post(baseA+'/members',{headers,data:{email}});
  expect(inviteResponse.status()).toBe(201);
  const invite=await inviteResponse.json();

  // The client must use a separate context (no shared administrator session).
  const clientContext=await browser.newContext({baseURL:origin,viewport:info.project.use.viewport||{width:1280,height:800},
    isMobile:suffix==='mobile',hasTouch:suffix==='mobile'});
  try {
    const clientPage=await clientContext.newPage();
    await clientPage.goto('/#activate='+encodeURIComponent(invite.token));
    await expect(clientPage.getByRole('heading',{name:'Set up your account'})).toBeVisible();
    await clientPage.getByLabel('Email address').fill(email);
    const password='fixture-client-password-123';
    await clientPage.locator('input[autocomplete="new-password"]').first().fill(password);
    await clientPage.locator('input[autocomplete="new-password"]').nth(1).fill(password);
    await clientPage.getByRole('button',{name:'Activate account'}).click();
    const workspace=clientPage.getByRole('navigation',{name:'Workspace'});
    await expect(workspace).toBeVisible();
    await expect(workspace.getByRole('button',{name:'Recovery desk'})).toHaveAttribute('aria-current','page');
    await expect(clientPage.getByRole('heading',{name:"Today's work"})).toBeVisible();
    await expect(clientPage.getByRole('region',{name:'Find opportunities falling through the cracks'})).toBeVisible();
    expect(await clientPage.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
    if(info.project.name==='desktop'){
      await clientPage.getByRole('link',{name:'Skip to main content'}).focus();
      await clientPage.keyboard.press('Enter');
      await expect(clientPage.locator('#client-main')).toBeFocused();
    }else{
      await clientPage.setViewportSize({width:320,height:720});
      expect(await clientPage.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
      expect(await workspace.getByRole('button').evaluateAll(buttons=>buttons.every(b=>b.getBoundingClientRect().height>=44))).toBe(true);
      await clientPage.setViewportSize(info.project.use.viewport||{width:390,height:844});
    }
    await expect(clientPage.getByRole('navigation',{name:'Main navigation'})).toHaveCount(0);
    await expect(clientPage.getByText(a.name,{exact:true})).toBeVisible();
    await expect(clientPage.getByText('Private business B enquiry',{exact:true})).toHaveCount(0);
    expect((await clientPage.request.get(baseB+'/leads')).status()).toBe(403);
    expect((await clientPage.request.get(baseA+'/members')).status()).toBe(403);
    await clientPage.getByRole('button',{name:'Add enquiry',exact:true}).click();
    const editor=clientPage.getByRole('dialog');
    await editor.getByLabel('Customer name').fill('Client A synthetic enquiry');
    await editor.getByLabel('Service required').fill('Repair');
    await editor.getByLabel('Email address').fill('only-a@example.test');
    await editor.getByRole('button',{name:'Save enquiry'}).click();
    await expect(clientPage.getByRole('button',{name:/Client A synthetic enquiry/})).toBeVisible();
    const own=await (await clientPage.request.get(baseA+'/leads')).json();
    const clientLead=own.find((lead:{name:string})=>lead.name==='Client A synthetic enquiry');
    expect(clientLead).toMatchObject({consent:false});
    const leadRow=clientPage.getByRole('button',{name:/Client A synthetic enquiry/});
    const permission=editor.getByRole('checkbox',{name:'Email follow-up permitted'});
    await leadRow.click();
    await permission.check();
    await editor.getByRole('button',{name:'Save enquiry'}).click();
    await expect(editor).not.toBeVisible();
    await leadRow.click();
    await expect(permission).toBeChecked();
    await editor.getByLabel('Phone number').fill('07700 900123');
    await expect(permission).not.toBeChecked();
    // Explicit fresh permission after changing the contact must survive the partial edit.
    await permission.check();
    await editor.getByRole('button',{name:'Save enquiry'}).click();
    await expect(editor).not.toBeVisible();
    await leadRow.click();
    await expect(permission).toBeChecked();
    await editor.getByLabel('Email address').fill('updated-a@example.test');
    await expect(permission).not.toBeChecked();
    await editor.getByRole('button',{name:'Save enquiry'}).click();
    await expect(editor).not.toBeVisible();
    const latest=(await (await clientPage.request.get(baseA+'/leads')).json()).find((lead:{id:number})=>lead.id===clientLead.id);
    expect(latest).toMatchObject({email:'updated-a@example.test',consent:false});
    await workspace.getByRole('button',{name:'Quotes',exact:true}).click();
    await expect(clientPage.getByText('No quotes yet.',{exact:true})).toBeVisible();
    const revoked=await page.request.delete(baseA+'/members/'+invite.id,{headers});
    expect(revoked.status()).toBe(200);
    expect((await clientPage.request.get(baseA+'/leads')).status()).toBe(401);
    await clientPage.reload();
    await expect(clientPage.getByRole('heading',{name:'Sign in to Ledger'})).toBeVisible();
    await expect(workspace).toHaveCount(0);
  } finally { await clientContext.close(); }
});
