import type { AppDatabase } from './db.js';
import {
  ensureBusinessAutomationConfig,
  ensureDefaultIntegrations,
  logConversationMessage,
  logQuoteEvent,
  seedDefaultAutoReplyRules,
  seedDefaultFollowUpSteps,
  seedDefaultWorkflows,
} from './db.js';
import { buildDedupKey } from './csv.js';
import { addDaysToDateString, getLocalDateAndTime, getNow } from './time.js';

export function seedSampleData(db: AppDatabase): { businessesCreated: number; quotesCreated: number } {
  db.prepare('DELETE FROM businesses WHERE is_sample = 1').run();

  const now = getNow(db);
  const nowIso = now.toISOString();
  const todayLocal = getLocalDateAndTime(now, 'Asia/Kolkata').dateStr;

  const insertBiz = db.prepare(`
    INSERT INTO businesses (
      name, services, tone, owner_email, time_zone, sending_hours_start, sending_hours_end,
      daily_cap, follow_up_days_json, min_gap_days,
      email_subject_template, email_body_template, sms_body_template,
      email_opt_out, sms_opt_out, is_paused, mock_fail_next_count, mock_fail_mode,
      max_retries, retry_delay_minutes, is_sample, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 3, 30, 1, ?, ?)
  `);

  const biz1Id = Number(
    insertBiz.run(
      'Atelier Paint & Finish',
      'Interior painting, waterproofing, cabinet refinishing',
      'warm and concise',
      'owner@atelierpaint.example',
      'Asia/Kolkata',
      '09:00',
      '19:00',
      10,
      JSON.stringify([2, 5, 14]),
      2,
      'Checking in on your {service} quote — {business}',
      'Hi {name}, just following up on the quote we sent for {service}. Happy to answer any questions or adjust the scope. Reply STOP to unsubscribe from future follow-ups.',
      'Hi {name}, quick follow-up from {business} on your {service} quote. Want us to hold a slot? Reply STOP to opt out.',
      'Reply STOP to unsubscribe from future follow-ups.',
      'Reply STOP to opt out.',
      nowIso,
      nowIso
    ).lastInsertRowid
  );

  const biz2Id = Number(
    insertBiz.run(
      'Northside Air & Solar',
      'HVAC servicing, duct cleaning, rooftop solar inspection',
      'direct and helpful',
      'ops@northsideair.example',
      'America/New_York',
      '09:00',
      '17:00',
      15,
      JSON.stringify([2, 5, 14]),
      2,
      'Quick check on your {service} estimate from {business}',
      'Hello {name}, checking in about your {service} estimate with {business}. Let us know if you would like to schedule a visit. Reply STOP to unsubscribe.',
      'Hi {name} — {business} checking on your {service} quote. Reply anytime with questions. Reply STOP to opt out.',
      'Reply STOP to unsubscribe from future follow-ups.',
      'Reply STOP to opt out.',
      nowIso,
      nowIso
    ).lastInsertRowid
  );

  for (const bizId of [biz1Id, biz2Id]) {
    ensureBusinessAutomationConfig(db, bizId, nowIso);
    seedDefaultAutoReplyRules(db, bizId, nowIso);
    seedDefaultFollowUpSteps(db, bizId, nowIso);
    seedDefaultWorkflows(db, bizId, nowIso);
    ensureDefaultIntegrations(db, bizId, nowIso);
  }

  const insertQuote = db.prepare(`
    INSERT INTO quotes (
      business_id, name, phone, email, service, quote_date, value, status, consent,
      preferred_channel, dedup_key, source, last_sent_at, last_sent_step, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sample', NULL, NULL, ?, ?)
  `);

  const sampleQuotes = [
    { bizId: biz1Id, name: 'Aarav Mehta', phone: '+919820112233', email: 'aarav.mehta@example.com', service: 'Full Home Repainting', quoteDate: addDaysToDateString(todayLocal, -3), value: 48000, status: 'open', consent: 1, preferred: 'sms' },
    { bizId: biz1Id, name: 'Maya Nair', phone: '+919845001122', email: 'maya.nair@example.com', service: 'Modular Kitchen Lighting', quoteDate: addDaysToDateString(todayLocal, -16), value: 32000, status: 'open', consent: 1, preferred: 'email' },
    { bizId: biz1Id, name: 'Rohan Kapoor', phone: null, email: 'rohan.kapoor@example.com', service: 'Waterproofing Inspection', quoteDate: addDaysToDateString(todayLocal, -6), value: 18500, status: 'open', consent: 1, preferred: 'sms' },
    { bizId: biz1Id, name: 'Dev Patel', phone: '+919900112233', email: 'dev.patel@example.com', service: 'Exterior Sealant Coat', quoteDate: addDaysToDateString(todayLocal, -4), value: 12000, status: 'open', consent: 0, preferred: 'email' },
    { bizId: biz1Id, name: 'Priya Sharma', phone: '+919811223344', email: 'priya.sharma@example.com', service: 'Living Room Accent Wall', quoteDate: addDaysToDateString(todayLocal, -8), value: 26000, status: 'won', consent: 1, preferred: 'email' },
    { bizId: biz2Id, name: 'Claire Bennett', phone: '+12125550142', email: 'claire.bennett@example.com', service: 'AC Duct Deep Clean', quoteDate: addDaysToDateString(todayLocal, -3), value: 850, status: 'open', consent: 1, preferred: 'email' },
    { bizId: biz2Id, name: 'Jordan Lee', phone: '+12125550188', email: 'jordan.lee@example.com', service: 'Rooftop Solar Tune-Up', quoteDate: addDaysToDateString(todayLocal, -1), value: 1400, status: 'open', consent: 1, preferred: 'sms' },
    { bizId: biz2Id, name: 'Sam Rivera', phone: '+12125550199', email: 'sam.rivera@example.com', service: 'Heat Pump Service', quoteDate: addDaysToDateString(todayLocal, -10), value: 2200, status: 'won', consent: 1, preferred: 'email' },
  ];

  for (const q of sampleQuotes) {
    const key = buildDedupKey(q.email, q.phone, q.quoteDate, q.service);
    const info = insertQuote.run(q.bizId, q.name, q.phone, q.email, q.service, q.quoteDate, q.value, q.status, q.consent, q.preferred, key, nowIso, nowIso);
    const qId = Number(info.lastInsertRowid);
    logQuoteEvent(db, q.bizId, qId, 'sample_seeded', 'Loaded in Test Mode sample data', nowIso);

    if (q.status === 'won') {
      logConversationMessage(db, {
        businessId: q.bizId,
        quoteId: qId,
        direction: 'inbound_reply',
        channel: 'email',
        sender: q.email ?? q.name,
        recipient: q.bizId === biz1Id ? 'owner@atelierpaint.example' : 'ops@northsideair.example',
        subject: `Re: ${q.service}`,
        body: 'Looks great — please go ahead and book us in!',
        deliveryMode: 'mock',
        status: 'received',
        createdAt: nowIso,
      });
    }
  }

  return { businessesCreated: 2, quotesCreated: sampleQuotes.length };
}
