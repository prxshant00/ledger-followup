import type {
  Business,
  FollowUpStepConfig,
  MessageChannel,
  Quote,
  SchedulerRunResult,
} from '../shared/types.js';
import type { AppDatabase } from './db.js';
import {
  createAlert,
  ensureBusinessAutomationConfig,
  logConversationMessage,
  logQuoteEvent,
  setAppStateRaw,
} from './db.js';
import { dispatchN8nWebhook } from './n8n.js';
import { broadcastIntegrationEvent } from './integrations.js';
import { triggerWorkflowsForEvent } from './workflowEngine.js';
import { renderFollowUpTemplate } from './templates.js';
import {
  daysBetweenDateStrings,
  getLocalDateAndTime,
  getNow,
  isWithinSendingHours,
} from './time.js';

export function mapBusinessRow(row: any): Business {
  let followUpDays: number[] = [2, 5, 14];
  try {
    const parsed = JSON.parse(row.follow_up_days_json);
    if (Array.isArray(parsed) && parsed.length > 0) {
      followUpDays = parsed.map(Number).filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
    }
  } catch {
    followUpDays = [2, 5, 14];
  }
  return {
    id: row.id,
    name: row.name,
    services: row.services,
    tone: row.tone,
    ownerEmail: row.owner_email,
    timeZone: row.time_zone,
    sendingHoursStart: row.sending_hours_start,
    sendingHoursEnd: row.sending_hours_end,
    dailyCap: row.daily_cap,
    followUpDays,
    minGapDays: row.min_gap_days,
    templates: {
      emailSubject: row.email_subject_template,
      emailBody: row.email_body_template,
      smsBody: row.sms_body_template,
      emailOptOut: row.email_opt_out,
      smsOptOut: row.sms_opt_out,
    },
    isPaused: row.is_paused === 1,
    mockFailNextCount: row.mock_fail_next_count,
    mockFailMode: row.mock_fail_mode === 1,
    maxRetries: row.max_retries,
    retryDelayMinutes: row.retry_delay_minutes,
    isSample: row.is_sample === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapQuoteRow(row: any): Quote {
  return {
    id: row.id,
    businessId: row.business_id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    service: row.service,
    quoteDate: row.quote_date,
    value: row.value,
    status: row.status,
    consent: row.consent === 1,
    preferredChannel: row.preferred_channel,
    dedupKey: row.dedup_key,
    notes: row.notes ?? '',
    externalId: row.external_id ?? null,
    source: row.source ?? 'manual',
    lastSentAt: row.last_sent_at,
    lastSentStep: row.last_sent_step,
    lastReplyAt: row.last_reply_at ?? null,
    autoRepliesSent: row.auto_replies_sent ?? 0,
    lastAutoReplyAt: row.last_auto_reply_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getStepTemplateOverride(
  db: AppDatabase,
  businessId: number,
  stepNumber: number
): Pick<FollowUpStepConfig, 'emailSubject' | 'emailBody' | 'smsBody'> | null {
  const row = db
    .prepare('SELECT email_subject, email_body, sms_body FROM follow_up_steps WHERE business_id = ? AND step_number = ?')
    .get(businessId, stepNumber) as { email_subject: string; email_body: string; sms_body: string } | undefined;
  if (!row) return null;
  return {
    emailSubject: row.email_subject ?? '',
    emailBody: row.email_body ?? '',
    smsBody: row.sms_body ?? '',
  };
}

export function isPersonSuppressed(
  db: AppDatabase,
  businessId: number,
  email: string | null,
  phone: string | null
): boolean {
  if (email) {
    const found = db
      .prepare('SELECT 1 FROM suppressions WHERE business_id = ? AND contact_type = ? AND contact_value = ?')
      .get(businessId, 'email', email.toLowerCase());
    if (found) return true;
  }
  if (phone) {
    const found = db
      .prepare('SELECT 1 FROM suppressions WHERE business_id = ? AND contact_type = ? AND contact_value = ?')
      .get(businessId, 'phone', phone);
    if (found) return true;
  }
  return false;
}

export function selectChannelForQuote(
  quote: Pick<Quote, 'preferredChannel' | 'email' | 'phone'>
): { channel: MessageChannel; recipient: string; fallbackUsed: boolean } | null {
  const hasEmail = Boolean(quote.email && quote.email.trim());
  const hasPhone = Boolean(quote.phone && quote.phone.trim());

  if (quote.preferredChannel === 'email') {
    if (hasEmail) return { channel: 'email', recipient: quote.email!, fallbackUsed: false };
    if (hasPhone) return { channel: 'sms', recipient: quote.phone!, fallbackUsed: true };
    return null;
  }
  if (quote.preferredChannel === 'sms') {
    if (hasPhone) return { channel: 'sms', recipient: quote.phone!, fallbackUsed: false };
    if (hasEmail) return { channel: 'email', recipient: quote.email!, fallbackUsed: true };
    return null;
  }
  if (hasEmail) return { channel: 'email', recipient: quote.email!, fallbackUsed: false };
  if (hasPhone) return { channel: 'sms', recipient: quote.phone!, fallbackUsed: false };
  return null;
}

export function getSentTodayCount(db: AppDatabase, businessId: number, now: Date, timeZone: string): number {
  const { dateStr: todayLocal } = getLocalDateAndTime(now, timeZone);
  const rows = db
    .prepare(`SELECT sent_at FROM outbox_messages WHERE business_id = ? AND status = 'sent' AND sent_at IS NOT NULL`)
    .all(businessId) as Array<{ sent_at: string }>;

  let count = 0;
  for (const r of rows) {
    if (getLocalDateAndTime(new Date(r.sent_at), timeZone).dateStr === todayLocal) count++;
  }
  return count;
}

function consumeMockFailure(db: AppDatabase, business: Business): { shouldFail: boolean; reason: string } {
  if (business.mockFailMode) {
    return { shouldFail: true, reason: 'Mock provider error (simulated failure mode is enabled).' };
  }
  if (business.mockFailNextCount > 0) {
    db.prepare('UPDATE businesses SET mock_fail_next_count = MAX(0, mock_fail_next_count - 1) WHERE id = ?').run(
      business.id
    );
    business.mockFailNextCount -= 1;
    return { shouldFail: true, reason: 'Mock provider timeout (simulated failure trigger).' };
  }
  return { shouldFail: false, reason: '' };
}

function findNextUnsentStep(
  db: AppDatabase,
  businessId: number,
  quoteId: number,
  followUpDays: number[]
): { stepNumber: number; scheduledDay: number } | null {
  const existingRows = db
    .prepare(`SELECT step_number FROM outbox_messages WHERE business_id = ? AND quote_id = ?`)
    .all(businessId, quoteId) as Array<{ step_number: number }>;

  const attemptedSteps = new Set(existingRows.map((r) => r.step_number));
  for (let i = 0; i < followUpDays.length; i++) {
    const stepNumber = i + 1;
    if (!attemptedSteps.has(stepNumber)) {
      return { stepNumber, scheduledDay: followUpDays[i] };
    }
  }
  return null;
}

export function getDueTodayCountForBusiness(db: AppDatabase, business: Business, now: Date): number {
  if (business.isPaused) return 0;
  const { dateStr: todayLocal } = getLocalDateAndTime(now, business.timeZone);
  const openQuotes = db
    .prepare(`SELECT * FROM quotes WHERE business_id = ? AND status = 'open'`)
    .all(business.id) as any[];

  let due = 0;
  for (const qRow of openQuotes) {
    const q = mapQuoteRow(qRow);
    if (!q.consent) continue;
    if (isPersonSuppressed(db, business.id, q.email, q.phone)) continue;
    const nextStep = findNextUnsentStep(db, business.id, q.id, business.followUpDays);
    if (!nextStep) continue;
    const ageDays = daysBetweenDateStrings(q.quoteDate, todayLocal);
    if (ageDays < nextStep.scheduledDay) continue;
    if (q.lastSentAt) {
      const lastSentLocal = getLocalDateAndTime(new Date(q.lastSentAt), business.timeZone).dateStr;
      if (daysBetweenDateStrings(lastSentLocal, todayLocal) < business.minGapDays) continue;
    }
    due++;
  }
  return due;
}

export function runScheduler(db: AppDatabase, targetBusinessId?: number): SchedulerRunResult {
  const now = getNow(db);
  const nowIso = now.toISOString();
  setAppStateRaw(db, 'last_scheduler_run_at', nowIso);

  const bizRows = (
    targetBusinessId
      ? db.prepare('SELECT * FROM businesses WHERE id = ?').all(targetBusinessId)
      : db.prepare('SELECT * FROM businesses ORDER BY id ASC').all()
  ) as any[];

  const result: SchedulerRunResult = {
    runAt: nowIso,
    businessesChecked: bizRows.length,
    sent: 0,
    retried: 0,
    failed: 0,
    blocked: 0,
    skipped: 0,
    details: [],
  };

  for (const bizRow of bizRows) {
    const business = mapBusinessRow(bizRow);
    if (business.isPaused) continue;

    if (!isWithinSendingHours(now, business.timeZone, business.sendingHoursStart, business.sendingHoursEnd)) {
      continue;
    }

    const { dateStr: todayLocal } = getLocalDateAndTime(now, business.timeZone);
    let sentToday = getSentTodayCount(db, business.id, now, business.timeZone);

    // 1. Process retries due now
    const retryingRows = db
      .prepare(`
        SELECT o.*, q.name AS quote_name, q.status AS quote_status, q.consent AS quote_consent,
               q.email AS quote_email, q.phone AS quote_phone
        FROM outbox_messages o
        JOIN quotes q ON q.id = o.quote_id
        WHERE o.business_id = ? AND o.status = 'retrying'
        ORDER BY o.next_retry_at ASC, o.id ASC
      `)
      .all(business.id) as any[];

    for (const msg of retryingRows) {
      if (sentToday >= business.dailyCap) break;
      if (msg.next_retry_at && new Date(msg.next_retry_at).getTime() > now.getTime()) continue;

      if (msg.quote_status !== 'open' || msg.quote_consent !== 1 || isPersonSuppressed(db, business.id, msg.quote_email, msg.quote_phone)) {
        db.prepare(`
          UPDATE outbox_messages
          SET status = 'blocked', error_reason = 'Cancelled retry: quote is no longer eligible.', next_retry_at = NULL, updated_at = ?
          WHERE id = ?
        `).run(nowIso, msg.id);
        logQuoteEvent(db, business.id, msg.quote_id, 'follow_up_blocked', `Step ${msg.step_number} retry cancelled`, nowIso);
        result.blocked++;
        continue;
      }

      const failCheck = consumeMockFailure(db, business);
      const nextAttempt = msg.attempt_count + 1;

      if (failCheck.shouldFail) {
        if (nextAttempt >= msg.max_attempts) {
          db.prepare(`
            UPDATE outbox_messages
            SET status = 'failed', attempt_count = ?, next_retry_at = NULL, error_reason = ?, updated_at = ?
            WHERE id = ?
          `).run(nextAttempt, failCheck.reason, nowIso, msg.id);
          logQuoteEvent(db, business.id, msg.quote_id, 'follow_up_failed', `Step ${msg.step_number} failed permanently after ${nextAttempt} attempts`, nowIso, failCheck.reason);
          createAlert(
            db,
            business.id,
            msg.quote_id,
            'send_failed',
            `Send failed for ${msg.quote_name}`,
            `Step ${msg.step_number} (${msg.channel}) failed after ${nextAttempt} attempts: ${failCheck.reason}`,
            nowIso
          );
          result.failed++;
          result.details.push({ businessId: business.id, quoteId: msg.quote_id, quoteName: msg.quote_name, stepNumber: msg.step_number, action: 'failed', channel: msg.channel, reason: failCheck.reason });
        } else {
          const nextRetryIso = new Date(now.getTime() + business.retryDelayMinutes * 60_000).toISOString();
          db.prepare(`
            UPDATE outbox_messages
            SET status = 'retrying', attempt_count = ?, next_retry_at = ?, error_reason = ?, updated_at = ?
            WHERE id = ?
          `).run(nextAttempt, nextRetryIso, failCheck.reason, nowIso, msg.id);
          logQuoteEvent(db, business.id, msg.quote_id, 'follow_up_retry_scheduled', `Step ${msg.step_number} retry ${nextAttempt}/${msg.max_attempts} failed; next retry scheduled`, nowIso, failCheck.reason);
          result.retried++;
          result.details.push({ businessId: business.id, quoteId: msg.quote_id, quoteName: msg.quote_name, stepNumber: msg.step_number, action: 'retried', channel: msg.channel, reason: failCheck.reason });
        }
      } else {
        db.prepare(`
          UPDATE outbox_messages
          SET status = 'sent', attempt_count = ?, next_retry_at = NULL, error_reason = NULL, sent_at = ?, updated_at = ?
          WHERE id = ?
        `).run(nextAttempt, nowIso, nowIso, msg.id);
        db.prepare('UPDATE quotes SET last_sent_at = ?, last_sent_step = ?, updated_at = ? WHERE id = ?').run(
          nowIso,
          msg.step_number,
          nowIso,
          msg.quote_id
        );
        logQuoteEvent(db, business.id, msg.quote_id, 'follow_up_sent', `Step ${msg.step_number} sent via ${msg.channel} on retry #${nextAttempt}`, nowIso);
        sentToday++;
        result.sent++;
        result.details.push({ businessId: business.id, quoteId: msg.quote_id, quoteName: msg.quote_name, stepNumber: msg.step_number, action: 'sent', channel: msg.channel, reason: `Delivered on retry #${nextAttempt}` });
      }
    }

    // 2. Process open quotes eligible for their next unsent step
    const openQuotes = db
      .prepare(`SELECT * FROM quotes WHERE business_id = ? AND status = 'open' ORDER BY quote_date ASC, id ASC`)
      .all(business.id) as any[];

    for (const qRow of openQuotes) {
      if (sentToday >= business.dailyCap) break;

      const quote = mapQuoteRow(qRow);
      // Do not start a new step while an earlier step is still retrying or failed
      const pendingOrFailed = db
        .prepare(`SELECT 1 FROM outbox_messages WHERE business_id = ? AND quote_id = ? AND status IN ('retrying', 'failed') LIMIT 1`)
        .get(business.id, quote.id);
      if (pendingOrFailed) continue;

      const nextStep = findNextUnsentStep(db, business.id, quote.id, business.followUpDays);
      if (!nextStep) continue;

      const ageDays = daysBetweenDateStrings(quote.quoteDate, todayLocal);
      if (ageDays < nextStep.scheduledDay) continue;

      if (quote.lastSentAt) {
        const lastSentLocal = getLocalDateAndTime(new Date(quote.lastSentAt), business.timeZone).dateStr;
        const gapDays = daysBetweenDateStrings(lastSentLocal, todayLocal);
        if (gapDays < business.minGapDays) {
          result.skipped++;
          result.details.push({
            businessId: business.id,
            quoteId: quote.id,
            quoteName: quote.name,
            stepNumber: nextStep.stepNumber,
            action: 'skipped',
            reason: `Waiting ${business.minGapDays - gapDays} more day(s) after previous follow-up.`,
          });
          continue;
        }
      }

      if (!quote.consent) {
        result.blocked++;
        result.details.push({ businessId: business.id, quoteId: quote.id, quoteName: quote.name, stepNumber: nextStep.stepNumber, action: 'blocked', reason: 'No consent recorded.' });
        logOnceBlocked(db, business.id, quote.id, 'no_consent', 'Skipped follow-up: no consent on file.', nowIso);
        continue;
      }

      if (isPersonSuppressed(db, business.id, quote.email, quote.phone)) {
        result.blocked++;
        result.details.push({ businessId: business.id, quoteId: quote.id, quoteName: quote.name, stepNumber: nextStep.stepNumber, action: 'blocked', reason: 'Contact opted out (STOP) for this business.' });
        logOnceBlocked(db, business.id, quote.id, 'suppressed', 'Skipped follow-up: contact opted out (STOP).', nowIso);
        continue;
      }

      const selected = selectChannelForQuote(quote);
      if (!selected) {
        result.blocked++;
        result.details.push({ businessId: business.id, quoteId: quote.id, quoteName: quote.name, stepNumber: nextStep.stepNumber, action: 'blocked', reason: 'No usable email or phone number.' });
        logOnceBlocked(db, business.id, quote.id, 'no_contact', 'Blocked follow-up: no email or phone available.', nowIso);
        continue;
      }

      const stepOverride = getStepTemplateOverride(db, business.id, nextStep.stepNumber);
      const rendered = renderFollowUpTemplate(business, quote, selected.channel, stepOverride);
      if (!rendered.ok) {
        result.blocked++;
        const reason = rendered.errors.join(' ');
        result.details.push({ businessId: business.id, quoteId: quote.id, quoteName: quote.name, stepNumber: nextStep.stepNumber, action: 'blocked', channel: selected.channel, reason });
        logOnceBlocked(db, business.id, quote.id, 'template_blocked', `Blocked follow-up: ${reason}`, nowIso);
        continue;
      }

      const failCheck = consumeMockFailure(db, business);
      const maxAttempts = Math.max(1, business.maxRetries);

      try {
        if (failCheck.shouldFail) {
          const isFinal = maxAttempts <= 1;
          const nextRetryIso = isFinal ? null : new Date(now.getTime() + business.retryDelayMinutes * 60_000).toISOString();

          db.prepare(`
            INSERT INTO outbox_messages (
              business_id, quote_id, step_number, channel, recipient, subject, body,
              status, attempt_count, max_attempts, next_retry_at, error_reason, sent_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, NULL, ?, ?)
          `).run(
            business.id, quote.id, nextStep.stepNumber, selected.channel, selected.recipient,
            rendered.subject, rendered.body, isFinal ? 'failed' : 'retrying', maxAttempts,
            nextRetryIso, failCheck.reason, nowIso, nowIso
          );

          if (isFinal) {
            createAlert(db, business.id, quote.id, 'send_failed', `Send failed for ${quote.name}`, `Step ${nextStep.stepNumber} (${selected.channel}) failed: ${failCheck.reason}`, nowIso);
            logQuoteEvent(db, business.id, quote.id, 'follow_up_failed', `Step ${nextStep.stepNumber} failed on mock send`, nowIso, failCheck.reason);
            void broadcastIntegrationEvent(
              db,
              business.id,
              'send_failed',
              {
                business_id: business.id,
                business_name: business.name,
                quote_id: quote.id,
                customer_name: quote.name,
                service: quote.service,
                step_number: nextStep.stepNumber,
                channel: selected.channel,
                error: failCheck.reason,
              },
              quote.id
            );
            result.failed++;
          } else {
            logQuoteEvent(db, business.id, quote.id, 'follow_up_retry_scheduled', `Step ${nextStep.stepNumber} failed (attempt 1/${maxAttempts}); retry scheduled`, nowIso, failCheck.reason);
            result.retried++;
          }
          result.details.push({ businessId: business.id, quoteId: quote.id, quoteName: quote.name, stepNumber: nextStep.stepNumber, action: isFinal ? 'failed' : 'retried', channel: selected.channel, reason: failCheck.reason });
        } else {
          db.prepare(`
            INSERT INTO outbox_messages (
              business_id, quote_id, step_number, delivery_mode, channel, recipient, subject, body,
              status, attempt_count, max_attempts, next_retry_at, error_reason, sent_at, created_at, updated_at
            ) VALUES (?, ?, ?, 'mock', ?, ?, ?, ?, 'sent', 1, ?, NULL, NULL, ?, ?, ?)
          `).run(
            business.id, quote.id, nextStep.stepNumber, selected.channel, selected.recipient,
            rendered.subject, rendered.body, maxAttempts, nowIso, nowIso, nowIso
          );
          logConversationMessage(db, {
            businessId: business.id,
            quoteId: quote.id,
            direction: 'outbound_followup',
            channel: selected.channel,
            sender: selected.channel === 'email' ? business.ownerEmail || business.name : business.name,
            recipient: selected.recipient,
            subject: rendered.subject,
            body: rendered.body,
            deliveryMode: 'mock',
            status: 'sent',
            createdAt: nowIso,
          });
          db.prepare('UPDATE quotes SET last_sent_at = ?, last_sent_step = ?, updated_at = ? WHERE id = ?').run(
            nowIso, nextStep.stepNumber, nowIso, quote.id
          );
          const fallbackNote = selected.fallbackUsed ? ` (fallback from ${quote.preferredChannel} because contact was missing)` : '';
          logQuoteEvent(db, business.id, quote.id, 'follow_up_sent', `Sent step ${nextStep.stepNumber} (day ${nextStep.scheduledDay}) via ${selected.channel} to ${selected.recipient}${fallbackNote}`, nowIso);
          triggerWorkflowsForEvent(db, {
            businessId: business.id,
            trigger: 'schedule_tick',
            quoteId: quote.id,
            summary: `Dispatched step ${nextStep.stepNumber} to ${quote.name} via ${selected.channel}.`,
            context: { service: quote.service, value: quote.value, channel: selected.channel },
          });
          void broadcastIntegrationEvent(
            db,
            business.id,
            'followup_sent',
            {
              business_id: business.id,
              business_name: business.name,
              quote_id: quote.id,
              customer_name: quote.name,
              customer_email: quote.email,
              customer_phone: quote.phone,
              service: quote.service,
              value: quote.value,
              step_number: nextStep.stepNumber,
              channel: selected.channel,
              recipient: selected.recipient,
              subject: rendered.subject,
              message_body: rendered.body,
            },
            quote.id
          );
          sentToday++;
          result.sent++;
          result.details.push({ businessId: business.id, quoteId: quote.id, quoteName: quote.name, stepNumber: nextStep.stepNumber, action: 'sent', channel: selected.channel, reason: `Sent step ${nextStep.stepNumber}${fallbackNote}` });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('UNIQUE')) {
          result.skipped++;
          continue;
        }
        throw err;
      }
    }
  }

  return result;
}

function logOnceBlocked(
  db: AppDatabase,
  businessId: number,
  quoteId: number,
  code: string,
  summary: string,
  nowIso: string
): void {
  const existing = db
    .prepare(`SELECT 1 FROM quote_events WHERE business_id = ? AND quote_id = ? AND event_type = 'follow_up_blocked' AND details = ? LIMIT 1`)
    .get(businessId, quoteId, code);
  if (!existing) {
    logQuoteEvent(db, businessId, quoteId, 'follow_up_blocked', summary, nowIso, code);
  }
}

export function applyStopOptOut(
  db: AppDatabase,
  businessId: number,
  quoteId: number,
  rawMessage: string,
  nowIso: string
): void {
  const quote = db.prepare('SELECT * FROM quotes WHERE id = ? AND business_id = ?').get(quoteId, businessId) as any;
  if (!quote) throw new Error('Quote not found.');

  const insertSupp = db.prepare(`
    INSERT OR IGNORE INTO suppressions (business_id, contact_type, contact_value, reason, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);

  if (quote.email) {
    insertSupp.run(businessId, 'email', String(quote.email).toLowerCase(), `STOP reply: ${rawMessage}`, nowIso);
  }
  if (quote.phone) {
    insertSupp.run(businessId, 'phone', String(quote.phone), `STOP reply: ${rawMessage}`, nowIso);
  }

  db.prepare(`UPDATE quotes SET status = 'lost', updated_at = ? WHERE id = ? AND business_id = ?`).run(
    nowIso, quoteId, businessId
  );
  if (quote.email) {
    db.prepare(`UPDATE quotes SET status = 'lost', updated_at = ? WHERE business_id = ? AND status = 'open' AND LOWER(email) = ?`).run(
      nowIso, businessId, String(quote.email).toLowerCase()
    );
  }
  if (quote.phone) {
    db.prepare(`UPDATE quotes SET status = 'lost', updated_at = ? WHERE business_id = ? AND status = 'open' AND phone = ?`).run(
      nowIso, businessId, String(quote.phone)
    );
  }

  logQuoteEvent(db, businessId, quoteId, 'opt_out_stop', 'STOP received — blocked all future messages from this business to this contact', nowIso, rawMessage);
  createAlert(db, businessId, quoteId, 'opt_out', `STOP opt-out: ${quote.name}`, `${quote.name} replied "${rawMessage}". All future messages from this business to this person are blocked.`, nowIso);
  triggerWorkflowsForEvent(db, {
    businessId,
    trigger: 'opt_out',
    quoteId,
    summary: `STOP guard blocked all future messages to ${quote.name} for this business.`,
    context: { service: quote.service, value: quote.value, status: 'lost' },
  });
  void broadcastIntegrationEvent(
    db,
    businessId,
    'opt_out',
    {
      business_id: businessId,
      quote_id: quoteId,
      customer_name: quote.name,
      customer_email: quote.email,
      customer_phone: quote.phone,
      service: quote.service,
      reason: rawMessage,
    },
    quoteId
  );
}

/**
 * Async scheduler runner that supports live n8n webhook delivery mode.
 * Falls back cleanly to local mock delivery when n8n delivery is disabled.
 */
export async function runSchedulerWithN8n(
  db: AppDatabase,
  targetBusinessId?: number
): Promise<SchedulerRunResult> {
  const bizRows = (
    targetBusinessId
      ? db.prepare('SELECT * FROM businesses WHERE id = ?').all(targetBusinessId)
      : db.prepare('SELECT * FROM businesses ORDER BY id ASC').all()
  ) as any[];

  const hasLiveN8n = bizRows.some((r) => {
    const cfg = ensureBusinessAutomationConfig(db, r.id);
    return cfg.n8nEnabled && cfg.deliveryMode === 'n8n';
  });

  if (!hasLiveN8n) {
    return runScheduler(db, targetBusinessId);
  }

  const now = getNow(db);
  const nowIso = now.toISOString();
  setAppStateRaw(db, 'last_scheduler_run_at', nowIso);

  const result: SchedulerRunResult = {
    runAt: nowIso,
    businessesChecked: bizRows.length,
    sent: 0,
    retried: 0,
    failed: 0,
    blocked: 0,
    skipped: 0,
    details: [],
  };

  for (const bizRow of bizRows) {
    const business = mapBusinessRow(bizRow);
    const config = ensureBusinessAutomationConfig(db, business.id, nowIso);

    if (!config.n8nEnabled || config.deliveryMode !== 'n8n') {
      const sub = runScheduler(db, business.id);
      result.sent += sub.sent;
      result.retried += sub.retried;
      result.failed += sub.failed;
      result.blocked += sub.blocked;
      result.skipped += sub.skipped;
      result.details.push(...sub.details);
      continue;
    }

    if (business.isPaused) continue;
    if (!isWithinSendingHours(now, business.timeZone, business.sendingHoursStart, business.sendingHoursEnd)) {
      continue;
    }

    const { dateStr: todayLocal } = getLocalDateAndTime(now, business.timeZone);
    let sentToday = getSentTodayCount(db, business.id, now, business.timeZone);

    // 1. Retries via n8n webhook
    const retryingRows = db
      .prepare(`
        SELECT o.*, q.name AS quote_name, q.service AS quote_service, q.value AS quote_value,
               q.status AS quote_status, q.consent AS quote_consent, q.email AS quote_email, q.phone AS quote_phone
        FROM outbox_messages o
        JOIN quotes q ON q.id = o.quote_id
        WHERE o.business_id = ? AND o.status = 'retrying'
        ORDER BY o.next_retry_at ASC, o.id ASC
      `)
      .all(business.id) as any[];

    for (const msg of retryingRows) {
      if (sentToday >= business.dailyCap) break;
      if (msg.next_retry_at && new Date(msg.next_retry_at).getTime() > now.getTime()) continue;

      if (msg.quote_status !== 'open' || msg.quote_consent !== 1 || isPersonSuppressed(db, business.id, msg.quote_email, msg.quote_phone)) {
        db.prepare(`
          UPDATE outbox_messages
          SET status = 'blocked', error_reason = 'Cancelled retry: quote is no longer eligible.', next_retry_at = NULL, updated_at = ?
          WHERE id = ?
        `).run(nowIso, msg.id);
        result.blocked++;
        continue;
      }

      const nextAttempt = msg.attempt_count + 1;
      const mockFail = consumeMockFailure(db, business);
      const dispatchRes = mockFail.shouldFail
        ? { ok: false, errorMessage: mockFail.reason }
        : await dispatchN8nWebhook(db, {
            businessId: business.id,
            quoteId: msg.quote_id,
            eventType: 'followup_dispatch',
            targetUrl: config.n8nOutboundUrl,
            payload: {
              event: 'followup_dispatch',
              idempotencyKey: `biz-${business.id}-q-${msg.quote_id}-step-${msg.step_number}`,
              outboxId: msg.id,
              attempt: nextAttempt,
              business: { id: business.id, name: business.name, ownerEmail: business.ownerEmail },
              quote: { id: msg.quote_id, name: msg.quote_name, service: msg.quote_service, value: msg.quote_value },
              stepNumber: msg.step_number,
              channel: msg.channel,
              recipient: msg.recipient,
              subject: msg.subject,
              body: msg.body,
              callbackPath: `/api/webhooks/n8n/${business.id}/delivery-status`,
              at: nowIso,
            },
          });

      if (dispatchRes.ok) {
        db.prepare(`
          UPDATE outbox_messages
          SET status = 'sent', delivery_mode = 'n8n', attempt_count = ?, next_retry_at = NULL, error_reason = NULL, sent_at = ?, updated_at = ?
          WHERE id = ?
        `).run(nextAttempt, nowIso, nowIso, msg.id);
        logConversationMessage(db, {
          businessId: business.id,
          quoteId: msg.quote_id,
          direction: 'outbound_followup',
          channel: msg.channel,
          sender: msg.channel === 'email' ? business.ownerEmail || business.name : business.name,
          recipient: msg.recipient,
          subject: msg.subject,
          body: msg.body,
          deliveryMode: 'n8n',
          status: 'sent',
          createdAt: nowIso,
        });
        db.prepare('UPDATE quotes SET last_sent_at = ?, last_sent_step = ?, updated_at = ? WHERE id = ?').run(
          nowIso, msg.step_number, nowIso, msg.quote_id
        );
        logQuoteEvent(db, business.id, msg.quote_id, 'follow_up_sent', `Step ${msg.step_number} dispatched to n8n on retry #${nextAttempt}`, nowIso);
        sentToday++;
        result.sent++;
        result.details.push({ businessId: business.id, quoteId: msg.quote_id, quoteName: msg.quote_name, stepNumber: msg.step_number, action: 'sent', channel: msg.channel, reason: `Delivered to n8n on retry #${nextAttempt}` });
      } else {
        const errText = dispatchRes.errorMessage ?? 'n8n webhook dispatch failed.';
        if (nextAttempt >= msg.max_attempts) {
          db.prepare(`
            UPDATE outbox_messages
            SET status = 'failed', delivery_mode = 'n8n', attempt_count = ?, next_retry_at = NULL, error_reason = ?, updated_at = ?
            WHERE id = ?
          `).run(nextAttempt, errText, nowIso, msg.id);
          createAlert(db, business.id, msg.quote_id, 'send_failed', `n8n send failed for ${msg.quote_name}`, `Step ${msg.step_number} failed after ${nextAttempt} attempts: ${errText}`, nowIso);
          logQuoteEvent(db, business.id, msg.quote_id, 'follow_up_failed', `Step ${msg.step_number} failed via n8n after ${nextAttempt} attempts`, nowIso, errText);
          result.failed++;
          result.details.push({ businessId: business.id, quoteId: msg.quote_id, quoteName: msg.quote_name, stepNumber: msg.step_number, action: 'failed', channel: msg.channel, reason: errText });
          if (config.n8nAlertUrl) {
            await dispatchN8nWebhook(db, {
              businessId: business.id,
              quoteId: msg.quote_id,
              eventType: 'alert_dispatch',
              targetUrl: config.n8nAlertUrl,
              payload: { event: 'send_failed', businessId: business.id, quoteId: msg.quote_id, quoteName: msg.quote_name, error: errText, at: nowIso },
              forceSend: true,
            });
          }
        } else {
          const nextRetryIso = new Date(now.getTime() + business.retryDelayMinutes * 60_000).toISOString();
          db.prepare(`
            UPDATE outbox_messages
            SET status = 'retrying', delivery_mode = 'n8n', attempt_count = ?, next_retry_at = ?, error_reason = ?, updated_at = ?
            WHERE id = ?
          `).run(nextAttempt, nextRetryIso, errText, nowIso, msg.id);
          result.retried++;
          result.details.push({ businessId: business.id, quoteId: msg.quote_id, quoteName: msg.quote_name, stepNumber: msg.step_number, action: 'retried', channel: msg.channel, reason: errText });
        }
      }
    }

    // 2. New due steps via n8n webhook
    const openQuotes = db
      .prepare(`SELECT * FROM quotes WHERE business_id = ? AND status = 'open' ORDER BY quote_date ASC, id ASC`)
      .all(business.id) as any[];

    for (const qRow of openQuotes) {
      if (sentToday >= business.dailyCap) break;
      const quote = mapQuoteRow(qRow);
      const pendingOrFailed = db
        .prepare(`SELECT 1 FROM outbox_messages WHERE business_id = ? AND quote_id = ? AND status IN ('retrying', 'failed') LIMIT 1`)
        .get(business.id, quote.id);
      if (pendingOrFailed) continue;

      const nextStep = findNextUnsentStep(db, business.id, quote.id, business.followUpDays);
      if (!nextStep) continue;
      if (daysBetweenDateStrings(quote.quoteDate, todayLocal) < nextStep.scheduledDay) continue;

      if (quote.lastSentAt) {
        const lastSentLocal = getLocalDateAndTime(new Date(quote.lastSentAt), business.timeZone).dateStr;
        if (daysBetweenDateStrings(lastSentLocal, todayLocal) < business.minGapDays) {
          result.skipped++;
          continue;
        }
      }

      if (!quote.consent || isPersonSuppressed(db, business.id, quote.email, quote.phone)) {
        result.blocked++;
        continue;
      }

      const selected = selectChannelForQuote(quote);
      if (!selected) {
        result.blocked++;
        continue;
      }

      const stepOverride = getStepTemplateOverride(db, business.id, nextStep.stepNumber);
      const rendered = renderFollowUpTemplate(business, quote, selected.channel, stepOverride);
      if (!rendered.ok) {
        result.blocked++;
        continue;
      }

      const maxAttempts = Math.max(1, business.maxRetries);
      let outboxId: number;
      try {
        const insertInfo = db
          .prepare(`
            INSERT INTO outbox_messages (
              business_id, quote_id, step_number, delivery_mode, channel, recipient, subject, body,
              status, attempt_count, max_attempts, next_retry_at, error_reason, sent_at, created_at, updated_at
            ) VALUES (?, ?, ?, 'n8n', ?, ?, ?, ?, 'retrying', 1, ?, NULL, NULL, NULL, ?, ?)
          `)
          .run(business.id, quote.id, nextStep.stepNumber, selected.channel, selected.recipient, rendered.subject, rendered.body, maxAttempts, nowIso, nowIso);
        outboxId = Number(insertInfo.lastInsertRowid);
      } catch (err) {
        if (String(err).includes('UNIQUE')) {
          result.skipped++;
          continue;
        }
        throw err;
      }

      const mockFail = consumeMockFailure(db, business);
      const dispatchRes = mockFail.shouldFail
        ? { ok: false, errorMessage: mockFail.reason }
        : await dispatchN8nWebhook(db, {
            businessId: business.id,
            quoteId: quote.id,
            eventType: 'followup_dispatch',
            targetUrl: config.n8nOutboundUrl,
            payload: {
              event: 'followup_dispatch',
              idempotencyKey: `biz-${business.id}-q-${quote.id}-step-${nextStep.stepNumber}`,
              outboxId,
              attempt: 1,
              business: { id: business.id, name: business.name, ownerEmail: business.ownerEmail },
              quote: { id: quote.id, name: quote.name, service: quote.service, value: quote.value },
              stepNumber: nextStep.stepNumber,
              channel: selected.channel,
              recipient: selected.recipient,
              subject: rendered.subject,
              body: rendered.body,
              callbackPath: `/api/webhooks/n8n/${business.id}/delivery-status`,
              at: nowIso,
            },
          });

      if (dispatchRes.ok) {
        db.prepare(`UPDATE outbox_messages SET status = 'sent', sent_at = ?, updated_at = ? WHERE id = ?`).run(
          nowIso, nowIso, outboxId
        );
        logConversationMessage(db, {
          businessId: business.id,
          quoteId: quote.id,
          direction: 'outbound_followup',
          channel: selected.channel,
          sender: selected.channel === 'email' ? business.ownerEmail || business.name : business.name,
          recipient: selected.recipient,
          subject: rendered.subject,
          body: rendered.body,
          deliveryMode: 'n8n',
          status: 'sent',
          createdAt: nowIso,
        });
        db.prepare('UPDATE quotes SET last_sent_at = ?, last_sent_step = ?, updated_at = ? WHERE id = ?').run(
          nowIso, nextStep.stepNumber, nowIso, quote.id
        );
        logQuoteEvent(db, business.id, quote.id, 'follow_up_sent', `Dispatched step ${nextStep.stepNumber} via n8n (${selected.channel})`, nowIso);
        sentToday++;
        result.sent++;
        result.details.push({ businessId: business.id, quoteId: quote.id, quoteName: quote.name, stepNumber: nextStep.stepNumber, action: 'sent', channel: selected.channel, reason: `Dispatched to n8n` });
      } else {
        const errText = dispatchRes.errorMessage ?? 'n8n webhook dispatch failed.';
        const isFinal = maxAttempts <= 1;
        const nextRetryIso = isFinal ? null : new Date(now.getTime() + business.retryDelayMinutes * 60_000).toISOString();
        db.prepare(`
          UPDATE outbox_messages SET status = ?, next_retry_at = ?, error_reason = ?, updated_at = ? WHERE id = ?
        `).run(isFinal ? 'failed' : 'retrying', nextRetryIso, errText, nowIso, outboxId);
        if (isFinal) {
          createAlert(db, business.id, quote.id, 'send_failed', `n8n send failed for ${quote.name}`, errText, nowIso);
          result.failed++;
        } else {
          logQuoteEvent(db, business.id, quote.id, 'follow_up_retry_scheduled', `Step ${nextStep.stepNumber} n8n dispatch failed (1/${maxAttempts}); retry scheduled`, nowIso, errText);
          result.retried++;
        }
        result.details.push({ businessId: business.id, quoteId: quote.id, quoteName: quote.name, stepNumber: nextStep.stepNumber, action: isFinal ? 'failed' : 'retried', channel: selected.channel, reason: errText });
      }
    }
  }

  return result;
}
