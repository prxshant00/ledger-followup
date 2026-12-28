import fs from 'node:fs';
import { openDatabase } from './db.js';
import { createApp } from './app.js';
import { runPilotScheduler, flushPilotEvents, flushPilotNotices } from './pilot-core.js';
import { queueOperationalAlert, flushOperationalAlerts } from './pilot-monitor.js';

if (fs.existsSync('.env.pilot.local')) process.loadEnvFile('.env.pilot.local');
const PORT = Number(process.env.PORT ?? (process.env.NODE_ENV === 'production' ? 3000 : 4317));
const db = openDatabase(process.env.LEDGER_DB_PATH);
const app = createApp(db,{pilot:true});
let running = false;
const runSafe = async () => {
  if (running) return;
  running = true;
  try {
    const result = await runPilotScheduler(db);
    await flushPilotEvents(db);
    await flushPilotNotices(db);
    await flushOperationalAlerts(db);
    if (result.sent || result.failed || result.retried) console.log('[pilot scheduler]',JSON.stringify(result));
  } catch (err) {
    console.error('[pilot scheduler] failed',err instanceof Error ? err.message : 'unknown error');
    queueOperationalAlert(db,'scheduler failure',new Date().toISOString().slice(0,13));
  } finally { running = false; }
};
void runSafe();
const timer = setInterval(() => void runSafe(),30_000);
timer.unref();
const server = app.listen(PORT, () => console.log('Ledger pilot listening on port ' + PORT));
for (const signal of ['SIGTERM','SIGINT'] as const) process.on(signal,()=>{
  clearInterval(timer);
  server.close(()=>{ db.close(); process.exit(0); });
});


