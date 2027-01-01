import { test, expect } from '@playwright/test';

test('local qualification guides approved email drafts, permission checks and client callbacks',async({page,browser},info)=>{
  const origin='http://127.0.0.1:43179';
  const headers={Origin:origin};
  const mobile=info.project.name==='mobile';
  let suggestionCalls=0;
  page.on('request',request=>{if(request.url().endsWith('/suggest')) suggestionCalls++;});
  await page.goto('/');
  await page.getByRole('button',{name:'Administrator',exact:true}).click();
  await page.locator('input[autocomplete="current-password"]').fill('ledger-e2e-password-123');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  const nav=page.getByRole('navigation',{name:mobile?'Mobile navigation':'Main navigation'});
  await expect(nav).toBeVisible();
  const created=await page.request.post('/api/businesses',{headers,data:{name:'Qualification fixture '+info.project.name,timeZone:'Europe/London'}});
  expect(created.status()).toBe(201);
  const business=await created.json();
  const base='/api/pilot/businesses/'+business.id;
  const makeLead=async(data:Record<string,unknown>)=>{
    const response=await page.request.post(base+'/leads',{headers,data:{service:'Repair',source:'Manual entry',consent:false,...data}});
    expect(response.status()).toBe(201);
    return response.json();
  };
  const lead=await makeLead({name:'Template fixture',email:'qualification@example.test',consent:true,hot:true});
  await makeLead({name:'Callback fixture',phone:'07700 900123'});
  await makeLead({name:'Permission fixture',email:'permission@example.test'});
  const stale=await makeLead({name:'Stale fixture',email:'stale@example.test',consent:true});
  const suppressed=await makeLead({name:'Suppressed fixture',email:'suppressed@example.test',consent:true});
  expect((await page.request.post(base+'/leads/'+suppressed.id+'/opt-out',{headers,data:{}})).status()).toBe(200);

  await page.reload();
  if(mobile) await page.getByRole('combobox',{name:'Select business'}).selectOption(String(business.id));
  else await page.getByRole('button',{name:business.name,exact:true}).click();
  await nav.getByRole('button',{name:'Enquiries',exact:true}).click();
  await page.getByRole('combobox',{name:'Filter enquiries'}).selectOption('needs_info');
  await page.getByRole('button',{name:/Template fixture/}).click();
  const dialog=page.getByRole('dialog');
  const panel=dialog.getByRole('region',{name:'Qualification checklist'});
  await expect(panel.getByText('Needs information',{exact:true})).toBeVisible();
  await expect(panel.getByText('Priority flagged by team',{exact:true})).toBeVisible();
  await expect(panel.getByText('2/4 information checks recorded',{exact:true})).toBeVisible();
  await expect(panel.getByText('What area or postcode is the job in?',{exact:true})).toBeVisible();
  await expect(panel.getByText('Local rules · no API usage',{exact:true})).toBeVisible();
  const queue=panel.getByRole('button',{name:'Queue template for approval'});
  await expect(queue).toBeEnabled();
  // An unsaved contact edit cannot queue a template using an old permission.
  await dialog.getByLabel('Email address').fill('changed@example.test');
  await expect(queue).toHaveCount(0);
  await dialog.getByLabel('Email address').fill('qualification@example.test');
  await dialog.getByRole('checkbox',{name:'Email follow-up permitted'}).check();
  await expect(queue).toBeEnabled();
  await queue.click();
  await expect(panel.getByRole('status')).toContainText('test preview. No email was sent.');
  await expect(panel.getByRole('button',{name:'Template in Approvals'})).toBeDisabled();
  const approvals=await (await page.request.get(base+'/approvals')).json();
  expect(approvals.filter((draft:any)=>draft.quoteId===lead.id&&draft.payload.subject==='Your enquiry')).toHaveLength(1);
  expect(approvals.find((draft:any)=>draft.quoteId===lead.id&&draft.payload.subject==='Your enquiry')).toMatchObject({state:'simulated'});
  expect(suggestionCalls).toBe(0);

  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:/Callback fixture/}).click();
  await expect(panel.getByText(/Manual callback only, if permitted/)).toBeVisible();
  await expect(panel.getByRole('button',{name:'Queue template for approval'})).toHaveCount(0);
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:/Permission fixture/}).click();
  await expect(panel.getByText(/record explicit email follow-up permission/)).toBeVisible();
  await expect(panel.getByRole('button',{name:'Queue template for approval'})).toHaveCount(0);
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:/Suppressed fixture/}).click();
  await expect(panel.getByText(/Email follow-ups are blocked/)).toBeVisible();
  await expect(panel.getByRole('button',{name:'Queue template for approval'})).toHaveCount(0);
  await dialog.getByRole('button',{name:'Close',exact:true}).click();

  await page.getByRole('button',{name:/Stale fixture/}).click();
  await expect(queue).toBeEnabled();
  // A teammate saves details while the original modal is open. A stale
  // template must not be queued, and reopening must reflect the current data.
  expect((await page.request.patch(base+'/leads/'+stale.id,{headers,data:{details:'Updated by teammate'}})).status()).toBe(200);
  await queue.click();
  await expect(panel.getByRole('alert')).toContainText('The enquiry changed');
  const afterStale=await (await page.request.get(base+'/approvals')).json();
  expect(afterStale.some((draft:any)=>draft.quoteId===stale.id&&draft.payload.subject==='Your enquiry')).toBe(false);
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:/Stale fixture/}).click();
  await expect(dialog.getByLabel('Enquiry notes')).toHaveValue('Updated by teammate');
  await dialog.getByRole('button',{name:'Close',exact:true}).click();

  const inviteEmail='qualification-member-'+info.project.name+'@example.test';
  const invite=await page.request.post(base+'/members',{headers,data:{email:inviteEmail}});
  expect(invite.status()).toBe(201);
  const {token}=await invite.json();
  const context=await browser.newContext({baseURL:origin,viewport:info.project.use.viewport||{width:1280,height:800},isMobile:mobile,hasTouch:mobile});
  try {
    const client=await context.newPage();
    await client.goto('/#activate='+encodeURIComponent(token));
    await client.getByLabel('Email address').fill(inviteEmail);
    await client.locator('input[autocomplete="new-password"]').first().fill('fixture-qualification-123');
    await client.locator('input[autocomplete="new-password"]').nth(1).fill('fixture-qualification-123');
    await client.getByRole('button',{name:'Activate account'}).click();
    await expect(client.getByRole('navigation',{name:'Workspace'})).toBeVisible();
    await client.getByRole('button',{name:/Template fixture/}).click();
    const clientDialog=client.getByRole('dialog');
    const clientPanel=clientDialog.getByRole('region',{name:'Qualification checklist'});
    await expect(clientPanel.getByText(/Only an administrator can queue an email/)).toBeVisible();
    await expect(clientPanel.getByRole('button',{name:/Queue template|Template in Approvals/})).toHaveCount(0);
    await clientPanel.getByRole('button',{name:'Add template to internal note'}).click();
    await expect(clientDialog.getByLabel('Add an internal note')).toHaveValue(/Suggested template \(not sent\)/);
    expect(await clientDialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  } finally { await context.close(); }
});
