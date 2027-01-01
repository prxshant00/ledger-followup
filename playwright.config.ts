import { defineConfig } from '@playwright/test';

const origin='http://127.0.0.1:43179';
export default defineConfig({
  testDir:'./e2e',workers:1,timeout:45000,
  use:{baseURL:origin,browserName:'chromium',trace:'retain-on-failure',launchOptions:process.env.LEDGER_CHROMIUM_PATH?{executablePath:process.env.LEDGER_CHROMIUM_PATH}:{}},
  projects:[
    {name:'desktop',use:{viewport:{width:1280,height:800}}},
    {name:'mobile',use:{viewport:{width:390,height:844},isMobile:true,hasTouch:true}},
  ],
  webServer:{command:'node scripts/e2e-server.mjs',url:origin+'/api/health',reuseExistingServer:false,timeout:30000},
});
