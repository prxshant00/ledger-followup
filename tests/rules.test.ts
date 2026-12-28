import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, type AppDatabase } from '../src/server/db.js';
import { importQuotesFromCsv } from '../src/server/csv.js';
import { applyStopOptOut, runScheduler } from '../src/server/scheduler.js';
import { renderFollowUpTemplate, hasOptOutWording } from '../src/server/templates.js';
import { advanceTimeMs, setCurrentTimeTo, getNowIso } from '../src/server/time.js';
import { seedSampleData } from '../src/server/seed.js';

function createTempDb(): { db: AppDatabase; cleanup: () => void; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'followup-test-'));
  const dbPath = path.join(dir, 'test.db');
  const db = openDatabase(dbPath);
  return {
    db,
    dbPath,
    cleanup: () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function createBusiness(
  db: AppDatabase,
  overrides: Partial<{
    name: string;
    timeZone: string;
    sendingStart: string;
    sendingEnd: string;
    dailyCap: number;
    followUpDays: number[];
    minGapDays: number;
    isPaused: boolean;
    mockFailMode: boolean;
    mockFailNextCount: number;
    maxRetries: number;
    retryDelayMinutes: number;
    emailBody: string;
    smsBody: string;
  }> = {}
): number {
  const nowIso = getNowIso(db);
  const info = db
    .prepare(`
      INSERT INTO businesses (
        name, services, tone, owner_email, time_zone, sending_hours_start, sending_hours_end,
        daily_cap, follow_up_days_json, min_gap_days,
        email_subject_template, email_body_template, sms_body_template,
        email_opt_out, sms_opt_out, is_paused, mock_fail_next_count, mock_fail_mode,
        max_retries, retry_delay_minutes, is_sample, created_at, updated_at
      ) VALUES (?, 'Painting', 'warm', 'owner@example.com', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `)
    .run(
      overrides.name ?? 'Test Biz',
      overrides.timeZone ?? 'UTC',
      overrides.sendingStart ?? '09:00',
      overrides.sendingEnd ?? '17:00',
      overrides.dailyCap ?? 20,
      JSON.stringify(overrides.followUpDays ?? [2, 5, 14]),
      overrides.minGapDays ?? 2,
      'Quote for {service} — {business}',
      overrides.emailBody ?? 'Hi {name}, checking on {service} from {business}. Reply STOP to unsubscribe.',
      overrides.smsBody ?? 'Hi {name}, {business} here about {service}. Reply STOP to opt out.',
      'Reply STOP to unsubscribe.',
      'Reply STOP to opt out.',
      overrides.isPaused ? 1 : 0,
      overrides.mockFailNextCount ?? 0,
      overrides.mockFailMode ? 1 : 0,
      overrides.maxRetries ?? 3,
      overrides.retryDelayMinutes ?? 30,
      nowIso,
      nowIso
    );
  return Number(info.lastInsertRowid);
}

test('CSV import rejects bad rows with plain-English reasons and inserts valid rows', () => {
  const { db, cleanup } = createTempDb();
  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db);

    const csv = [
      'name,phone,email,service,quote date,value,status,consent,preferred channel',
      'Alice Smith,+15551112222,alice@example.com,Interior Paint,2026-12-20,5000,open,yes,email',
      ',+15550001111,noname@example.com,Paint,2026-12-20,1000,open,yes,email',
      'Bob Badval,+15550002222,bob@example.com,Paint,2026-12-20,-50,open,yes,email',
      'Carol Nocontact,,,Roofing,2026-12-20,2000,open,yes,email',
      'Dan Baddate,+15550003333,dan@example.com,Tile,not-a-date,2000,open,yes,sms',
      'Eve Badstatus,+15550004444,eve@example.com,Deck,2026-12-20,2000,maybe,yes,sms',
    ].join('\n');

    const res = importQuotesFromCsv(db, bizId, csv);
    assert.equal(res.totalRows, 6);
    assert.equal(res.inserted, 1);
    assert.equal(res.rejected, 5);
    assert.match(res.errors[0].reasons.join(' '), /Name is required/i);
    assert.match(res.errors[1].reasons.join(' '), /0 or greater|non-negative/i);
    assert.match(res.errors[2].reasons.join(' '), /contact info|contact method/i);
    assert.match(res.errors[3].reasons.join(' '), /quote date/i);
    assert.match(res.errors[4].reasons.join(' '), /Invalid status/i);
  } finally {
    cleanup();
  }
});

test('CSV re-import updates existing quotes without duplicating or restarting follow-ups', () => {
  const { db, cleanup } = createTempDb();
  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db);

    const csv1 = [
      'name,phone,email,service,quote date,value,status,consent,preferred channel',
      'Alice Smith,+15551112222,alice@example.com,Interior Paint,2026-12-20,5000,open,yes,email',
    ].join('\n');

    const r1 = importQuotesFromCsv(db, bizId, csv1);
    assert.equal(r1.inserted, 1);

    // Send step 1
    const s1 = runScheduler(db, bizId);
    assert.equal(s1.sent, 1);

    // Re-import with updated value
    const csv2 = [
      'name,phone,email,service,quote date,value,status,consent,preferred channel',
      'Alice Smith,+15551112222,alice@example.com,Interior Paint,2026-12-20,6200,open,yes,sms',
    ].join('\n');
    const r2 = importQuotesFromCsv(db, bizId, csv2);
    assert.equal(r2.inserted, 0);
    assert.equal(r2.updated, 1);

    const quotes = db.prepare('SELECT * FROM quotes WHERE business_id = ?').all(bizId) as any[];
    assert.equal(quotes.length, 1);
    assert.equal(quotes[0].value, 6200);
    assert.equal(quotes[0].last_sent_step, 1, 'follow-up progress must be preserved');

    // Scheduler immediately afterwards must NOT resend step 1
    const s2 = runScheduler(db, bizId);
    assert.equal(s2.sent, 0);
  } finally {
    cleanup();
  }
});

test('Old quotes send only ONE overdue follow-up at a time and enforce sensible gap before next', () => {
  const { db, cleanup } = createTempDb();
  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db, { followUpDays: [2, 5, 14], minGapDays: 2 });

    importQuotesFromCsv(
      db,
      bizId,
      [
        'name,phone,email,service,quote date,value,status,consent,preferred channel',
        'Old Lead,+15551234567,old@example.com,Roofing,2026-12-01,10000,open,yes,email',
      ].join('\n')
    );

    const r1 = runScheduler(db, bizId);
    assert.equal(r1.sent, 1);
    assert.equal(r1.details[0].stepNumber, 1);

    // Move forward 1 day (< minGapDays 2) -> must NOT send step 2
    advanceTimeMs(db, 24 * 60 * 60 * 1000);
    const r2 = runScheduler(db, bizId);
    assert.equal(r2.sent, 0);

    // Move forward 1 more day (total 2 days gap) -> sends step 2 only
    advanceTimeMs(db, 24 * 60 * 60 * 1000);
    const r3 = runScheduler(db, bizId);
    assert.equal(r3.sent, 1);
    assert.equal(r3.details[0].stepNumber, 2);

    // Move forward 2 more days -> sends step 3
    advanceTimeMs(db, 2 * 24 * 60 * 60 * 1000);
    const r4 = runScheduler(db, bizId);
    assert.equal(r4.sent, 1);
    assert.equal(r4.details[0].stepNumber, 3);

    // No more steps
    advanceTimeMs(db, 5 * 24 * 60 * 60 * 1000);
    const r5 = runScheduler(db, bizId);
    assert.equal(r5.sent, 0);
  } finally {
    cleanup();
  }
});

test('Only open quotes receive follow-ups; replied, won, lost are skipped', () => {
  const { db, cleanup } = createTempDb();
  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db);

    importQuotesFromCsv(
      db,
      bizId,
      [
        'name,phone,email,service,quote date,value,status,consent,preferred channel',
        'Open Q,,open@example.com,Paint,2026-12-20,100,open,yes,email',
        'Replied Q,,rep@example.com,Paint,2026-12-20,100,replied,yes,email',
        'Won Q,,won@example.com,Paint,2026-12-20,100,won,yes,email',
        'Lost Q,,lost@example.com,Paint,2026-12-20,100,lost,yes,email',
      ].join('\n')
    );

    const res = runScheduler(db, bizId);
    assert.equal(res.sent, 1);
    assert.equal(res.details[0].quoteName, 'Open Q');
  } finally {
    cleanup();
  }
});

test('Channel selection respects preference and falls back when preferred contact is missing', () => {
  const { db, cleanup } = createTempDb();
  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db);

    importQuotesFromCsv(
      db,
      bizId,
      [
        'name,phone,email,service,quote date,value,status,consent,preferred channel',
        'Sms Pref Both,+15551110001,a@example.com,Paint,2026-12-20,100,open,yes,sms',
        'Sms Pref Email Only,,b@example.com,Paint,2026-12-20,100,open,yes,sms',
        'Email Pref Phone Only,+15551110002,,Paint,2026-12-20,100,open,yes,email',
      ].join('\n')
    );

    runScheduler(db, bizId);
    const outbox = db
      .prepare('SELECT q.name, o.channel FROM outbox_messages o JOIN quotes q ON q.id = o.quote_id ORDER BY q.name ASC')
      .all() as Array<{ name: string; channel: string }>;

    assert.deepEqual(
      outbox.map((r) => ({ name: r.name, channel: r.channel })),
      [
        { name: 'Email Pref Phone Only', channel: 'sms' },
        { name: 'Sms Pref Both', channel: 'sms' },
        { name: 'Sms Pref Email Only', channel: 'email' },
      ]
    );
  } finally {
    cleanup();
  }
});

test('Templates substitute variables, include opt-out wording, and block empty fields', () => {
  const business = {
    name: 'Atelier Paint',
    templates: {
      emailSubject: 'Quote for {service} — {business}',
      emailBody: 'Hi {name}, checking in on {service}.',
      smsBody: 'Hi {name}, {business} checking on {service}.',
      emailOptOut: 'Reply STOP to unsubscribe.',
      smsOptOut: 'Reply STOP to opt out.',
    },
  };

  const validEmail = renderFollowUpTemplate(business, { name: 'Maya', service: 'Kitchen' }, 'email');
  assert.equal(validEmail.ok, true);
  assert.equal(validEmail.subject, 'Quote for Kitchen — Atelier Paint');
  assert.equal(hasOptOutWording(validEmail.body), true);

  const missingField = renderFollowUpTemplate(business, { name: '', service: 'Kitchen' }, 'sms');
  assert.equal(missingField.ok, false);
  assert.ok(missingField.missingFields.includes('name'));
});

test('No consent means no message', () => {
  const { db, cleanup } = createTempDb();
  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db);

    importQuotesFromCsv(
      db,
      bizId,
      [
        'name,phone,email,service,quote date,value,status,consent,preferred channel',
        'No Consent,,nc@example.com,Paint,2026-12-20,1000,open,no,email',
      ].join('\n')
    );

    const res = runScheduler(db, bizId);
    assert.equal(res.sent, 0);
    assert.equal(res.blocked, 1);
  } finally {
    cleanup();
  }
});

test('Never sends the same step twice even after closing and reopening DB (restart simulation)', () => {
  const { db, dbPath, cleanup } = createTempDb();
  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db);
    importQuotesFromCsv(
      db,
      bizId,
      [
        'name,phone,email,service,quote date,value,status,consent,preferred channel',
        'Restart Lead,,r@example.com,Paint,2026-12-24,1000,open,yes,email',
      ].join('\n')
    );

    const r1 = runScheduler(db, bizId);
    assert.equal(r1.sent, 1);
    db.close();

    // Reopen database as if server restarted
    const db2 = openDatabase(dbPath);
    try {
      const r2 = runScheduler(db2, bizId);
      assert.equal(r2.sent, 0);
      const count = (db2.prepare('SELECT COUNT(*) AS c FROM outbox_messages').get() as any).c;
      assert.equal(count, 1);

      // Even a direct duplicate insert must fail at DB level
      assert.throws(() => {
        const q = db2.prepare('SELECT id FROM quotes LIMIT 1').get() as any;
        db2.prepare(`
          INSERT INTO outbox_messages (
            business_id, quote_id, step_number, channel, recipient, subject, body,
            status, attempt_count, max_attempts, created_at, updated_at
          ) VALUES (?, ?, 1, 'email', 'r@example.com', 's', 'b', 'sent', 1, 3, '2026-12-27T10:00:00Z', '2026-12-27T10:00:00Z')
        `).run(bizId, q.id);
      });
    } finally {
      db2.close();
    }
  } finally {
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test('Respects sending hours, daily cap, and pause button', () => {
  const { db, cleanup } = createTempDb();
  try {
    // 06:00 UTC is outside 09:00-17:00 UTC
    setCurrentTimeTo(db, '2026-12-27T06:00:00.000Z');
    const bizId = createBusiness(db, { sendingStart: '09:00', sendingEnd: '17:00', dailyCap: 1 });

    importQuotesFromCsv(
      db,
      bizId,
      [
        'name,phone,email,service,quote date,value,status,consent,preferred channel',
        'Lead One,,one@example.com,Paint,2026-12-20,100,open,yes,email',
        'Lead Two,,two@example.com,Paint,2026-12-20,100,open,yes,email',
      ].join('\n')
    );

    const outOfHours = runScheduler(db, bizId);
    assert.equal(outOfHours.sent, 0);

    // Move inside sending hours -> daily cap 1 allows only 1 send
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const inHours = runScheduler(db, bizId);
    assert.equal(inHours.sent, 1);

    // Running again same day respects daily cap
    const capped = runScheduler(db, bizId);
    assert.equal(capped.sent, 0);

    // Next day, pause business -> sends 0
    advanceTimeMs(db, 24 * 60 * 60 * 1000);
    db.prepare('UPDATE businesses SET is_paused = 1 WHERE id = ?').run(bizId);
    const paused = runScheduler(db, bizId);
    assert.equal(paused.sent, 0);
  } finally {
    cleanup();
  }
});

test('STOP blocks all future messages from THAT business to THAT person, not other businesses', () => {
  const { db, cleanup } = createTempDb();
  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizA = createBusiness(db, { name: 'Business A' });
    const bizB = createBusiness(db, { name: 'Business B' });

    const csv = [
      'name,phone,email,service,quote date,value,status,consent,preferred channel',
      'Shared Customer,+15559998888,shared@example.com,Service X,2026-12-20,500,open,yes,email',
    ].join('\n');

    importQuotesFromCsv(db, bizA, csv);
    importQuotesFromCsv(db, bizB, csv);

    const qA = db.prepare('SELECT id FROM quotes WHERE business_id = ?').get(bizA) as any;
    applyStopOptOut(db, bizA, qA.id, 'STOP', getNowIso(db));

    // A second quote for the same person in Business A must also be blocked
    importQuotesFromCsv(
      db,
      bizA,
      [
        'name,phone,email,service,quote date,value,status,consent,preferred channel',
        'Shared Customer,+15559998888,shared@example.com,Service Y,2026-12-19,700,open,yes,email',
      ].join('\n')
    );

    const rA = runScheduler(db, bizA);
    assert.equal(rA.sent, 0, 'STOP must block all future messages from Business A');

    const rB = runScheduler(db, bizB);
    assert.equal(rB.sent, 1, 'STOP in Business A must NOT block Business B');
  } finally {
    cleanup();
  }
});

test('Mock failed sends retry up to maxRetries and then raise an alert', () => {
  const { db, cleanup } = createTempDb();
  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const bizId = createBusiness(db, { mockFailMode: true, maxRetries: 3, retryDelayMinutes: 30 });

    importQuotesFromCsv(
      db,
      bizId,
      [
        'name,phone,email,service,quote date,value,status,consent,preferred channel',
        'Retry Lead,,retry@example.com,Paint,2026-12-20,1000,open,yes,email',
      ].join('\n')
    );

    // Attempt 1 -> retrying
    const a1 = runScheduler(db, bizId);
    assert.equal(a1.retried, 1);
    assert.equal(a1.failed, 0);

    // Attempt 2 after 31 mins -> retrying
    advanceTimeMs(db, 31 * 60 * 1000);
    const a2 = runScheduler(db, bizId);
    assert.equal(a2.retried, 1);
    assert.equal(a2.failed, 0);

    // Attempt 3 after 31 mins -> permanently failed + alert raised
    advanceTimeMs(db, 31 * 60 * 1000);
    const a3 = runScheduler(db, bizId);
    assert.equal(a3.failed, 1);

    const alerts = db
      .prepare(`SELECT * FROM alerts WHERE business_id = ? AND type = 'send_failed'`)
      .all(bizId) as any[];
    assert.equal(alerts.length, 1);
  } finally {
    cleanup();
  }
});

test('Sample data seeding works and virtual clock advancement triggers follow-ups', () => {
  const { db, cleanup } = createTempDb();
  try {
    setCurrentTimeTo(db, '2026-12-27T10:00:00.000Z');
    const seeded = seedSampleData(db);
    assert.equal(seeded.businessesCreated, 2);
    assert.ok(seeded.quotesCreated >= 6);

    const res = runScheduler(db);
    assert.ok(res.sent >= 1);
  } finally {
    cleanup();
  }
});
