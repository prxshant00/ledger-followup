import fs from 'node:fs';
import { openDatabase } from './db.js';
import { createApp } from './app.js';
import { runPilotScheduler, flushPilotEvents, flushPilotNotices, stopDispatch } from './pilot-core.js';
import { queueOperationalAlert, flushOperationalAlerts } from './pilot-monitor.js';
import { cleanupExpired, schedulerHealth, validateProduction, verifyStorage } from './production.js';

if (fs.existsSync('.env.pilot.local')) process.loadEnvFile('.env.pilot.local');
const production = process.env.NODE_ENV === 'production';
if (production) {
  process.umask(0o077);
  validateProduction();
  if (!fs.existsSync('dist/client/index.html')) throw new Error('Build the client before starting Ledger.');
}
const port = Number(process.env.PORT ?? (production ? 3000 : 4317));
const db = openDatabase(process.env.LEDGER_DB_PATH);
db.exec('PRAGMA busy_timeout=5000');
const health = schedulerHealth();
const app = createApp(db, { pilot: true });
if (production) verifyStorage(db);
let stopping = false;
let active: Promise<void> | undefined;
let lastCleanup = 0;
app.locals.ready = () => !stopping && health.ready();

async function cycle() {
  try {
    if (Date.now() - lastCleanup >= 3600_000) {
      cleanupExpired(db);
      lastCleanup = Date.now();
    }
    const result = await runPilotScheduler(db);
    if (!stopping) await flushPilotEvents(db);
    if (!stopping) await flushPilotNotices(db);
    if (!stopping) await flushOperationalAlerts(db);
    if (result.sent || result.failed || result.retried) console.log('[scheduler]', JSON.stringify(result));
    health.complete(true);
  } catch {
    health.complete(false);
    console.error('[scheduler] failed');
    try {
      queueOperationalAlert(db, 'scheduler failure', new Date().toISOString().slice(0, 13));
    } catch { console.error('[scheduler] could not persist alert'); }
  }
}
function tick() {
  if (!stopping && !active) active = cycle().finally(() => { active = undefined; });
}

// Do not dispatch work if a second instance cannot bind its port.
const server = app.listen(port, () => {
  console.log('Ledger listening on port ' + port);
  tick();
});
const timer = setInterval(tick, 30_000);
timer.unref();
async function shutdown() {
  if (stopping) return;
  stopping = true;
  stopDispatch(db);
  clearInterval(timer);
  const deadline = setTimeout(() => {
    console.error('Shutdown deadline exceeded. Check pending deliveries before restarting.');
    process.exit(1);
  }, 55_000);
  await Promise.all([active, new Promise<void>(resolve => server.close(() => resolve()))]);
  db.close();
  clearTimeout(deadline);
}
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => void shutdown());
