import type { AppDatabase } from './db.js';
import { getAppStateRaw, setAppStateRaw } from './db.js';

export function getVirtualOffsetMs(db: AppDatabase): number {
  const raw = getAppStateRaw(db, 'virtual_offset_ms');
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function getNow(db: AppDatabase): Date {
  return new Date(Date.now() + getVirtualOffsetMs(db));
}

export function getNowIso(db: AppDatabase): string {
  return getNow(db).toISOString();
}

export function advanceTimeMs(db: AppDatabase, deltaMs: number): Date {
  const currentOffset = getVirtualOffsetMs(db);
  setAppStateRaw(db, 'virtual_offset_ms', String(currentOffset + deltaMs));
  return getNow(db);
}

export function setCurrentTimeTo(db: AppDatabase, targetIso: string): Date {
  const targetMs = new Date(targetIso).getTime();
  if (Number.isNaN(targetMs)) {
    throw new Error('Invalid date/time provided.');
  }
  const newOffset = targetMs - Date.now();
  setAppStateRaw(db, 'virtual_offset_ms', String(newOffset));
  return getNow(db);
}

export function resetClock(db: AppDatabase): Date {
  setAppStateRaw(db, 'virtual_offset_ms', '0');
  return getNow(db);
}

export function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function getLocalDateAndTime(date: Date, timeZone: string): {
  dateStr: string;
  timeStr: string;
  minutesSinceMidnight: number;
  monthStr: string;
} {
  const safeTz = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const year = pick('year');
  const month = pick('month');
  const day = pick('day');
  let hour = Number(pick('hour'));
  if (hour === 24) hour = 0;
  const minute = Number(pick('minute'));

  return {
    dateStr: `${year}-${month}-${day}`,
    timeStr: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    minutesSinceMidnight: hour * 60 + minute,
    monthStr: `${year}-${month}`,
  };
}

export function parseHHMM(hhmm: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return -1;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return -1;
  return h * 60 + m;
}

export function isWithinSendingHours(date: Date, timeZone: string, startHHMM: string, endHHMM: string): boolean {
  const start = parseHHMM(startHHMM);
  const end = parseHHMM(endHHMM);
  if (start < 0 || end < 0) return false;
  const { minutesSinceMidnight } = getLocalDateAndTime(date, timeZone);
  if (start <= end) {
    return minutesSinceMidnight >= start && minutesSinceMidnight < end;
  }
  return minutesSinceMidnight >= start || minutesSinceMidnight < end;
}

export function daysBetweenDateStrings(fromDateStr: string, toDateStr: string): number {
  const [fy, fm, fd] = fromDateStr.split('-').map(Number);
  const [ty, tm, td] = toDateStr.split('-').map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.floor((toUtc - fromUtc) / (24 * 60 * 60 * 1000));
}

export function addDaysToDateString(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}
