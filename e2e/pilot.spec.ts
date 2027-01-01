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
  await nav.getByRole('button',{name:'Enquiries',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Enquiry inbox'})).toBeVisible();
  await page.getByRole('button',{name:'Add enquiry',exact:true}).click();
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
  await page.getByRole('button',{name:'Save Quote',exact:true}).click();
  await expect(page.getByRole('heading',{name:/Quotes \(2\)/})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
});
