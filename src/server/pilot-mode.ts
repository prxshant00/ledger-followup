import type { AppDatabase } from './db.js';
const pilotDatabases = new WeakSet<AppDatabase>();
export const markPilot = (db:AppDatabase) => { pilotDatabases.add(db); };
export const isPilot = (db:AppDatabase) => pilotDatabases.has(db);

