import express from 'express';
import { randomUUID } from 'node:crypto';
import { installPilot } from './pilot-routes.js';
import { currencyForTimeZone } from '../shared/currency.js';
import {quoteCsvHeader} from './csv.js';
import { quoteEditVersion } from '../shared/quote-edit.js';
import { markPilot } from './pilot-mode.js';
import { fireQuoteWorkflow } from './pilot-workflows.js';
import { runPilotScheduler, emitPilotEvent, iso } from './pilot-core.js';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AlertItem,
  AppState,
  AutoReplyAction,
  AutoReplyMatchType,
  AutomationLogItem,
  ConversationThreadSummary,
  DashboardMetrics,
  FollowUpStepConfig,
  MessageChannel,
  MonthlyReport,
  OutboxMessage,
  QuoteStatus,
} from '../shared/types.js';
import type { AppDatabase } from './db.js';
import {
  ensureBusinessAutomationConfig,
  ensureDefaultIntegrations,
  generateWebhookSecret,
  getAppStateRaw,
  logAutomationEvent,
  logConversationMessage,
  logQuoteEvent,
  seedDefaultAutoReplyRules,
  seedDefaultFollowUpSteps,
  seedDefaultWorkflows,
  setAppStateRaw,
  createAlert,
} from './db.js';
import {
  INTEGRATION_PROVIDERS,
  broadcastIntegrationEvent,
  buildGoogleSheetsAppsScript,
  dispatchToIntegration,
  listIntegrations,
  updateIntegration,
} from './integrations.js';
import type { IntegrationProvider } from '../shared/types.js';
import {
  listWorkflowRuns,
  listWorkflows,
  mapWorkflowRow,
  runSingleWorkflowTest,
  triggerWorkflowsForEvent,
} from './workflowEngine.js';
import {
  buildDedupKey,
  escapeSpreadsheetCell,
  findDuplicateQuote,
  importQuotesFromCsv,
  isValidDateYYYYMMDD,
  isValidEmail,
  isValidPhone,
  normalizeEmail,
  normalizePhone,
} from './csv.js';
import {
  listAutoReplyRules,
  mapAutoReplyRuleRow,
  mapConversationMessageRow,
  processInboundReply,
  testAutoReplyMatch,
} from './autoReply.js';
import {
  N8N_WORKFLOW_CATALOG,
  dispatchN8nWebhook,
  getAutomationConfig,
  getN8nWorkflowFileContent,
  verifyN8nRequest,
} from './n8n.js';
import {
  applyStopOptOut,
  getDueTodayCountForBusiness,
  getSentTodayCount,
  isPersonSuppressed,
  mapBusinessRow,
  mapQuoteRow,
  runSchedulerWithN8n,
} from './scheduler.js';
import { seedSampleData } from './seed.js';
import { hasOptOutWording, renderFollowUpTemplate } from './templates.js';
import {
  advanceTimeMs,
  getLocalDateAndTime,
  getNow,
  getNowIso,
  getVirtualOffsetMs,
  isValidTimeZone,
  isWithinSendingHours,
  parseHHMM,
  resetClock,
  setCurrentTimeTo,
} from './time.js';

const VALID_MATCH_TYPES: AutoReplyMatchType[] = ['contains', 'keywords_any', 'keywords_all', 'exact', 'regex'];
const VALID_ACTIONS: AutoReplyAction[] = [
  'auto_reply_and_stop',
  'auto_reply_keep_open',
  'mark_won',
  'mark_lost',
  'stop_opt_out',
  'escalate_alert',
];

function getAppState(db: AppDatabase): AppState {
  const testMode = getAppStateRaw(db, 'test_mode') === 'true';
  const lastRun = getAppStateRaw(db, 'last_scheduler_run_at');
  return {
    testMode,
    virtualOffsetMs: getVirtualOffsetMs(db),
    currentTime: getNowIso(db),
    realTime: new Date().toISOString(),
    lastSchedulerRunAt: lastRun || null,
  };
}

function getBusinessById(db: AppDatabase, id: number) {
  const row = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id) as any;
  return row ? mapBusinessRow(row) : null;
}

function parseFollowUpDays(input: unknown): number[] {
  if (Array.isArray(input)) {
    const nums = input.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n >= 0);
    return Array.from(new Set(nums)).sort((a, b) => a - b);
  }
  if (typeof input === 'string') {
    const nums = input
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n >= 0);
    return Array.from(new Set(nums)).sort((a, b) => a - b);
  }
  return [2, 5, 14];
}

function pilotSettingsError(body:any):string|null {
  if (!body || typeof body!=='object' || Array.isArray(body)) return 'Invalid business settings.';
  const ranges:Record<string,[number,number]>={dailyCap:[1,1000],minGapDays:[1,365],maxRetries:[1,5],retryDelayMinutes:[1,1440]};
  for (const [key,[min,max]] of Object.entries(ranges))
    if (key in body && (!Number.isInteger(body[key]) || body[key]<min || body[key]>max)) return key+' must be a whole number between '+min+' and '+max+'.';
  if ('followUpDays' in body && (!Array.isArray(body.followUpDays) || body.followUpDays.length<1 || body.followUpDays.length>10 ||
      body.followUpDays.some((day:unknown)=>typeof day!=='number' || !Number.isInteger(day) || day<0 || day>365) ||
      new Set(body.followUpDays).size!==body.followUpDays.length))
    return 'Provide 1–10 distinct whole-day delays between 0 and 365.';
  return null;
}

function escapeCsvCell(val: unknown): string {
  return escapeSpreadsheetCell(val);
}

export function createApp(db: AppDatabase, options: {pilot?:boolean} = {}): express.Express {
  const quoteReadTable = options.pilot ? 'pilot_visible_quotes' : 'quotes';
  const app = express();
  if (options.pilot) {
    app.disable('x-powered-by');
    if (process.env.LEDGER_TRUST_PROXY === '1') app.set('trust proxy', 1);
  }
  if (!options.pilot) app.use(cors());
  if (options.pilot) app.use((req,res,next)=>{
    res.locals.requestId=randomUUID();
    res.set('X-Request-Id',res.locals.requestId);
    res.set('X-Content-Type-Options','nosniff');
    res.set('X-Frame-Options','DENY');
    res.set('Referrer-Policy','no-referrer');
    if (/^\/(api|unsubscribe)\//i.test(req.path)) res.set('Cache-Control','no-store');
    if (process.env.NODE_ENV==='production' || process.env.LEDGER_PUBLIC_URL?.startsWith('https://')) res.set('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-src https://*.zapier.app https://zapier.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    next();
  });
  app.use(
    express.json({
      limit: '5mb',
      verify: (req: express.Request & { rawBody?: string }, _res, buf) => {
        req.rawBody = buf.toString('utf-8');
      },
    })
  );

  if (options.pilot) { markPilot(db); installPilot(app,db); }
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, time: getNowIso(db) });
  });

  app.get('/api/state', (_req, res) => {
    res.json(getAppState(db));
  });

  app.post('/api/test-mode', (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    setAppStateRaw(db, 'test_mode', enabled ? 'true' : 'false');
    res.json(getAppState(db));
  });

  app.post('/api/test-mode/seed', (_req, res) => {
    setAppStateRaw(db, 'test_mode', 'true');
    const seeded = seedSampleData(db);
    res.json({ ...seeded, state: getAppState(db) });
  });

  app.post('/api/test-mode/advance', async (req, res) => {
    const { hours, days, targetIso, runSchedulerAfter = true } = req.body ?? {};
    if (typeof targetIso === 'string' && targetIso.trim()) {
      try {
        setCurrentTimeTo(db, targetIso);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid date.' });
        return;
      }
    } else {
      const h = Number(hours ?? 0);
      const d = Number(days ?? 0);
      if (!Number.isFinite(h) || !Number.isFinite(d)) {
        res.status(400).json({ error: 'Invalid time offset.' });
        return;
      }
      const deltaMs = (d * 24 + h) * 60 * 60 * 1000;
      advanceTimeMs(db, deltaMs);
    }

    const schedulerResult = runSchedulerAfter ? await runSchedulerWithN8n(db) : null;
    res.json({ state: getAppState(db), schedulerResult });
  });

  app.post('/api/test-mode/reset-clock', (_req, res) => {
    resetClock(db);
    res.json(getAppState(db));
  });

  app.post('/api/scheduler/run', async (req, res) => {
    const businessId = req.body?.businessId ? Number(req.body.businessId) : undefined;
    const result = options.pilot ? await runPilotScheduler(db, Number.isFinite(businessId) ? businessId : undefined) : await runSchedulerWithN8n(db, Number.isFinite(businessId) ? businessId : undefined);
    res.json({ result, state: getAppState(db) });
  });

  // ------------------------------------------------------------------
  // N8N GLOBAL WORKFLOW CATALOG & DOCKER COMPOSE DOWNLOADS
  // ------------------------------------------------------------------
  app.get('/api/n8n/workflows', (_req, res) => {
    res.json(N8N_WORKFLOW_CATALOG);
  });

  app.get('/api/n8n/workflows/:id/download', (req, res) => {
    const file = getN8nWorkflowFileContent(req.params.id);
    if (!file) {
      res.status(404).json({ error: 'Workflow blueprint not found.' });
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.send(file.content);
  });

  app.get('/api/n8n/docker-compose', (_req, res) => {
    const composePath = path.resolve(process.cwd(), 'docker-compose.yml');
    if (!fs.existsSync(composePath)) {
      res.status(404).json({ error: 'docker-compose.yml not found.' });
      return;
    }
    res.setHeader('Content-Type', 'text/yaml; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="docker-compose.yml"');
    res.send(fs.readFileSync(composePath, 'utf-8'));
  });

  // ------------------------------------------------------------------
  // INBOUND N8N WEBHOOKS (n8n -> Ledger, authenticated via secret/HMAC)
  // ------------------------------------------------------------------
  app.post('/api/webhooks/n8n/scheduler-tick', async (req: express.Request & { rawBody?: string }, res) => {
    const allConfigs = db.prepare('SELECT n8n_inbound_secret FROM business_automations').all() as Array<{
      n8n_inbound_secret: string;
    }>;
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    const authorized =
      allConfigs.length === 0 || allConfigs.some((c) => verifyN8nRequest(rawBody, req.headers, c.n8n_inbound_secret));
    if (!authorized) {
      res.status(401).json({ error: 'Invalid X-Ledger-Secret or X-Ledger-Signature.' });
      return;
    }
    const targetBizId = req.body?.businessId ? Number(req.body.businessId) : undefined;
    const result = await runSchedulerWithN8n(db, Number.isFinite(targetBizId) ? targetBizId : undefined);
    res.json(result);
  });

  app.post('/api/webhooks/n8n/:businessId/inbound-reply', async (req: express.Request & { rawBody?: string }, res) => {
    const bizId = Number(req.params.businessId);
    const biz = getBusinessById(db, bizId);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const config = getAutomationConfig(db, bizId);
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    if (!verifyN8nRequest(rawBody, req.headers, config.n8nInboundSecret)) {
      logAutomationEvent(db, {
        businessId: bizId,
        direction: 'inbound',
        eventType: 'inbound_reply',
        requestPayload: req.body ?? {},
        responseStatus: 401,
        status: 'rejected',
        errorMessage: 'Unauthorized webhook request (invalid secret or signature).',
        createdAt: getNowIso(db),
      });
      res.status(401).json({ error: 'Invalid X-Ledger-Secret or X-Ledger-Signature.' });
      return;
    }

    const body = req.body ?? {};
    const message = String(body.message ?? body.text ?? '').trim();
    if (!message) {
      res.status(400).json({ error: 'Field "message" is required.' });
      return;
    }

    let quoteId = body.quoteId ? Number(body.quoteId) : null;
    if (!quoteId) {
      const email = normalizeEmail(body.email);
      const phone = normalizePhone(body.phone);
      if (email) {
        const match = db
          .prepare('SELECT id FROM quotes WHERE business_id = ? AND LOWER(email) = ? ORDER BY id DESC LIMIT 1')
          .get(bizId, email) as { id: number } | undefined;
        if (match) quoteId = match.id;
      }
      if (!quoteId && phone) {
        const match = db
          .prepare('SELECT id FROM quotes WHERE business_id = ? AND phone = ? ORDER BY id DESC LIMIT 1')
          .get(bizId, phone) as { id: number } | undefined;
        if (match) quoteId = match.id;
      }
    }

    if (!quoteId) {
      logAutomationEvent(db, {
        businessId: bizId,
        direction: 'inbound',
        eventType: 'inbound_reply',
        requestPayload: body,
        responseStatus: 404,
        status: 'rejected',
        errorMessage: 'No matching quote found for provided quoteId/email/phone.',
        createdAt: getNowIso(db),
      });
      res.status(404).json({ error: 'No matching quote found for this business.' });
      return;
    }

    const channel: MessageChannel | undefined =
      body.channel === 'sms' ? 'sms' : body.channel === 'email' ? 'email' : undefined;

    try {
      const outcome = await processInboundReply(db, {
        businessId: bizId,
        quoteId,
        message,
        channel,
        source: 'n8n_webhook',
      });
      logAutomationEvent(db, {
        businessId: bizId,
        quoteId,
        direction: 'inbound',
        eventType: 'inbound_reply',
        requestPayload: body,
        responseStatus: 200,
        responseBody: outcome.autoReplyReason,
        status: 'delivered',
        createdAt: getNowIso(db),
      });
      res.json(outcome);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to process reply.' });
    }
  });

  app.post('/api/webhooks/n8n/:businessId/delivery-status', (req: express.Request & { rawBody?: string }, res) => {
    const bizId = Number(req.params.businessId);
    const biz = getBusinessById(db, bizId);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const config = getAutomationConfig(db, bizId);
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    if (!verifyN8nRequest(rawBody, req.headers, config.n8nInboundSecret)) {
      res.status(401).json({ error: 'Invalid X-Ledger-Secret or X-Ledger-Signature.' });
      return;
    }

    const outboxId = Number(req.body?.outboxId);
    const deliveryStatus = String(req.body?.status ?? '').toLowerCase();
    const errorReason = req.body?.errorReason ? String(req.body.errorReason) : null;
    const nowIso = getNowIso(db);

    const row = db
      .prepare('SELECT * FROM outbox_messages WHERE id = ? AND business_id = ?')
      .get(outboxId, bizId) as any;
    if (!row) {
      res.status(404).json({ error: 'Outbox message not found.' });
      return;
    }

    if (deliveryStatus === 'sent' || deliveryStatus === 'delivered') {
      db.prepare(`
        UPDATE outbox_messages
        SET status = 'sent', sent_at = COALESCE(sent_at, ?), error_reason = NULL, next_retry_at = NULL, updated_at = ?
        WHERE id = ?
      `).run(nowIso, nowIso, outboxId);
      logQuoteEvent(db, bizId, row.quote_id, 'n8n_delivery_confirmed', `n8n confirmed step ${row.step_number} delivered`, nowIso);
    } else if (deliveryStatus === 'failed') {
      const nextRetry =
        row.attempt_count < row.max_attempts
          ? new Date(getNow(db).getTime() + biz.retryDelayMinutes * 60_000).toISOString()
          : null;
      const newStatus = nextRetry ? 'retrying' : 'failed';
      db.prepare(`
        UPDATE outbox_messages
        SET status = ?, next_retry_at = ?, error_reason = ?, updated_at = ?
        WHERE id = ?
      `).run(newStatus, nextRetry, errorReason ?? 'Delivery failed reported by n8n.', nowIso, outboxId);
      if (newStatus === 'failed') {
        createAlert(
          db,
          bizId,
          row.quote_id,
          'send_failed',
          'n8n delivery failure',
          errorReason ?? `Step ${row.step_number} failed permanently in n8n.`,
          nowIso
        );
      }
    } else {
      res.status(400).json({ error: 'Status must be "sent", "delivered", or "failed".' });
      return;
    }

    logAutomationEvent(db, {
      businessId: bizId,
      quoteId: row.quote_id,
      direction: 'inbound',
      eventType: 'delivery_callback',
      requestPayload: req.body ?? {},
      responseStatus: 200,
      status: 'delivered',
      createdAt: nowIso,
    });
    res.json({ ok: true, outboxId, status: deliveryStatus });
  });

  app.post('/api/webhooks/n8n/:businessId/ingest-quote', (req: express.Request & { rawBody?: string }, res) => {
    const bizId = Number(req.params.businessId);
    const biz = getBusinessById(db, bizId);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const config = getAutomationConfig(db, bizId);
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    if (!verifyN8nRequest(rawBody, req.headers, config.n8nInboundSecret)) {
      res.status(401).json({ error: 'Invalid X-Ledger-Secret or X-Ledger-Signature.' });
      return;
    }

    const b = req.body ?? {};
    const name = String(b.name ?? '').trim();
    const service = String(b.service ?? '').trim();
    const email = normalizeEmail(b.email);
    const phone = normalizePhone(b.phone);
    const quoteDate = String(b.quoteDate ?? getLocalDateAndTime(getNow(db), biz.timeZone).dateStr).trim();
    const value = Number(b.value ?? 0);
    const status = (['open', 'replied', 'won', 'lost'].includes(b.status) ? b.status : 'open') as QuoteStatus;
    const consent = Boolean(b.consent);
    const preferred = ['email', 'sms', 'auto'].includes(b.preferredChannel) ? b.preferredChannel : 'auto';
    const notes = String(b.notes ?? '').trim();
    const externalId = b.externalId ? String(b.externalId) : null;

    if (!name || !service || (!email && !phone) || !isValidDateYYYYMMDD(quoteDate) || !Number.isFinite(value) || value < 0) {
      res.status(400).json({ error: 'Invalid quote payload. Require name, service, email or phone, valid quoteDate, and non-negative value.' });
      return;
    }

    const nowIso = getNowIso(db);
    const dedupKey = buildDedupKey(email, phone, quoteDate, service);
    const existing = db
      .prepare('SELECT id, status FROM quotes WHERE business_id = ? AND dedup_key = ?')
      .get(bizId, dedupKey) as { id: number; status: string } | undefined;

    let quoteId: number;
    let action: 'created' | 'updated';
    if (existing) {
      const nextStatus = existing.status !== 'open' && status === 'open' ? existing.status : status;
      db.prepare(`
        UPDATE quotes
        SET name = ?, phone = COALESCE(?, phone), email = COALESCE(?, email), value = ?,
            status = ?, consent = ?, preferred_channel = ?, notes = ?, external_id = COALESCE(?, external_id),
            updated_at = ?
        WHERE id = ? AND business_id = ?
      `).run(name, phone, email, value, nextStatus, consent ? 1 : 0, preferred, notes, externalId, nowIso, existing.id, bizId);
      quoteId = existing.id;
      action = 'updated';
      logQuoteEvent(db, bizId, quoteId, 'n8n_updated', 'Quote updated via n8n intake webhook', nowIso);
    } else {
      const info = db
        .prepare(`
          INSERT INTO quotes (
            business_id, name, phone, email, service, quote_date, value, status, consent,
            preferred_channel, dedup_key, notes, external_id, source, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'n8n_webhook', ?, ?)
        `)
        .run(bizId, name, phone, email, service, quoteDate, value, status, consent ? 1 : 0, preferred, dedupKey, notes, externalId, nowIso, nowIso);
      quoteId = Number(info.lastInsertRowid);
      action = 'created';
      logQuoteEvent(db, bizId, quoteId, 'n8n_imported', 'Quote created via n8n intake webhook', nowIso);
    }

    logAutomationEvent(db, {
      businessId: bizId,
      quoteId,
      direction: 'inbound',
      eventType: 'quote_ingest',
      requestPayload: b,
      responseStatus: 200,
      responseBody: `Quote ${action} (id=${quoteId})`,
      status: 'delivered',
      createdAt: nowIso,
    });
    triggerWorkflowsForEvent(db, {
      businessId: bizId,
      trigger: 'quote_ingested',
      quoteId,
      summary: `Webhook quote "${name}" (${service}, value ${value}) ${action}.`,
      context: { name, service, value, status, consent },
    });

    res.json({ ok: true, action, quote: mapQuoteRow(db.prepare('SELECT * FROM quotes WHERE id = ?').get(quoteId)) });
  });

  // ------------------------------------------------------------------
  // ------------------------------------------------------------------
  // MULTI-BUSINESS OVERVIEW
  // ------------------------------------------------------------------
  app.get('/api/overview', (_req, res) => {
    const bizRows = db.prepare('SELECT * FROM businesses ORDER BY is_sample ASC, id ASC').all() as any[];
    const now = getNow(db);
    const items = bizRows.map((r) => {
      const biz = mapBusinessRow(r);
      const dueToday = options.pilot ? Number((db.prepare("SELECT COUNT(*) AS c FROM (SELECT quote_id FROM pilot_leads WHERE business_id=? AND converted=0 AND due_at<=? AND stage NOT IN ('won','lost','quoted') UNION SELECT quote_id FROM pilot_deliveries WHERE business_id=? AND state IN ('awaiting_approval','approved','retry','simulated'))").get(biz.id,now.toISOString(),biz.id) as any).c) : getDueTodayCountForBusiness(db, biz, now);
      const openQuotes = (db.prepare(`SELECT COUNT(*) AS c FROM ${quoteReadTable} WHERE business_id = ? AND status = 'open'`).get(biz.id) as any).c;
      const openAlerts = (db.prepare(`SELECT COUNT(*) AS c FROM alerts WHERE business_id = ? AND is_resolved = 0`).get(biz.id) as any).c;
      const sentTotal = (db.prepare(`SELECT COUNT(*) AS c FROM outbox_messages WHERE business_id = ? AND status = 'sent'`).get(biz.id) as any).c;
      const wonRow = db.prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(value), 0) AS total FROM ${quoteReadTable} WHERE business_id = ? AND status = 'won'`).get(biz.id) as any;
      return {
        id: biz.id,
        name: biz.name,
        timeZone: biz.timeZone,
        isPaused: biz.isPaused,
        isSample:biz.isSample,
        dueToday,
        openQuotes,
        openAlerts,
        sentTotal,
        wonCount: Number(wonRow.c ?? 0),
        wonValue: Number(wonRow.total ?? 0),
      };
    });
    // Sample workspaces and differing currency conventions must never inflate
    // the real business portfolio's apparent results.
    const real=items.filter(b=>!b.isSample);
    const currencies=new Map<string,number>();
    for(const b of real){
      const currency=currencyForTimeZone(b.timeZone);
      currencies.set(currency,(currencies.get(currency)??0)+b.wonValue);
    }
    const wonByCurrency=Array.from(currencies,([currency,value])=>({currency,value:Math.round(value*100)/100})).sort((a,b)=>a.currency.localeCompare(b.currency));
    res.json({
      totals: {
        businesses: real.length,
        sampleBusinesses:items.length-real.length,
        dueToday: real.reduce((a, b) => a + b.dueToday, 0),
        openQuotes: real.reduce((a, b) => a + b.openQuotes, 0),
        openAlerts: real.reduce((a, b) => a + b.openAlerts, 0),
        sentTotal: real.reduce((a, b) => a + b.sentTotal, 0),
        wonCount: real.reduce((a, b) => a + b.wonCount, 0),
        wonValue:wonByCurrency.length>1?null:wonByCurrency[0]?.value??0,
        wonByCurrency,
      },
      businesses: items,
    });
  });

  // BUSINESSES
  // ------------------------------------------------------------------
  app.get('/api/businesses', (_req, res) => {
    const rows = db.prepare('SELECT * FROM businesses ORDER BY is_sample ASC, id ASC').all() as any[];
    res.json(rows.map(mapBusinessRow));
  });

  app.get('/api/businesses/:id', (req, res) => {
    const biz = getBusinessById(db, Number(req.params.id));
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    res.json(biz);
  });

  app.post('/api/businesses', (req, res) => {
    const b = req.body ?? {};
    const invalid=options.pilot ? pilotSettingsError(b):null;
    if (invalid) return res.status(400).json({error:invalid});
    const name = String(b.name ?? '').trim();
    if (!name) {
      res.status(400).json({ error: 'Business name is required.' });
      return;
    }
    const timeZone = String(b.timeZone ?? 'UTC').trim() || 'UTC';
    if (!isValidTimeZone(timeZone)) {
      res.status(400).json({ error: `Invalid time zone: ${timeZone}` });
      return;
    }
    const sendingStart = String(b.sendingHoursStart ?? '09:00').trim();
    const sendingEnd = String(b.sendingHoursEnd ?? '17:00').trim();
    if (parseHHMM(sendingStart) < 0 || parseHHMM(sendingEnd) < 0) {
      res.status(400).json({ error: 'Sending hours must be in HH:MM format.' });
      return;
    }

    const followUpDays = parseFollowUpDays(b.followUpDays ?? [2, 5, 14]);
    if (followUpDays.length === 0) {
      res.status(400).json({ error: 'Provide at least one follow-up day.' });
      return;
    }

    const emailSubject = String(b.templates?.emailSubject ?? 'Following up on your {service} quote — {business}').trim();
    const emailBody = String(
      b.templates?.emailBody ??
        'Hi {name}, just checking in on your quote for {service} from {business}. Reply if you have any questions. Reply STOP to unsubscribe from future follow-ups.'
    ).trim();
    const smsBody = String(
      b.templates?.smsBody ??
        'Hi {name}, quick follow-up from {business} on your {service} quote. Reply STOP to opt out.'
    ).trim();
    const emailOptOut = String(b.templates?.emailOptOut ?? 'Reply STOP to unsubscribe from future follow-ups.').trim();
    const smsOptOut = String(b.templates?.smsOptOut ?? 'Reply STOP to opt out.').trim();

    if (!hasOptOutWording(emailBody) && !hasOptOutWording(emailOptOut)) {
      res.status(400).json({ error: 'Email template must include opt-out wording.' });
      return;
    }
    if (!hasOptOutWording(smsBody) && !hasOptOutWording(smsOptOut)) {
      res.status(400).json({ error: 'SMS template must include opt-out wording.' });
      return;
    }

    const nowIso = getNowIso(db);
    const info = db
      .prepare(`
        INSERT INTO businesses (
          name, services, tone, owner_email, time_zone, sending_hours_start, sending_hours_end,
          daily_cap, follow_up_days_json, min_gap_days,
          email_subject_template, email_body_template, sms_body_template,
          email_opt_out, sms_opt_out, is_paused, mock_fail_next_count, mock_fail_mode,
          max_retries, retry_delay_minutes, is_sample, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        name,
        String(b.services ?? '').trim(),
        String(b.tone ?? 'warm and concise').trim(),
        String(b.ownerEmail ?? '').trim(),
        timeZone,
        sendingStart,
        sendingEnd,
        Math.max(1, Number(b.dailyCap ?? 20)),
        JSON.stringify(followUpDays),
        Math.max(1, Number(b.minGapDays ?? 2)),
        emailSubject,
        emailBody,
        smsBody,
        emailOptOut,
        smsOptOut,
        b.isPaused ? 1 : 0,
        b.mockFailMode ? 1 : 0,
        Math.max(1, Number(b.maxRetries ?? 3)),
        Math.max(1, Number(b.retryDelayMinutes ?? 30)),
        b.isSample ? 1 : 0,
        nowIso,
        nowIso
      );

    const bizId = Number(info.lastInsertRowid);
    ensureBusinessAutomationConfig(db, bizId, nowIso);
    seedDefaultAutoReplyRules(db, bizId, nowIso);
    seedDefaultFollowUpSteps(db, bizId, nowIso);
    seedDefaultWorkflows(db, bizId, nowIso);
    ensureDefaultIntegrations(db, bizId, nowIso);

    res.status(201).json(getBusinessById(db, bizId));
  });

  app.put('/api/businesses/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = getBusinessById(db, id);
    if (!existing) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }

    const b = req.body ?? {};
    const invalid=options.pilot ? pilotSettingsError(b):null;
    if (invalid) return res.status(400).json({error:invalid});
    const name = String(b.name ?? existing.name).trim();
    if (!name) {
      res.status(400).json({ error: 'Business name is required.' });
      return;
    }
    const timeZone = String(b.timeZone ?? existing.timeZone).trim();
    if (!isValidTimeZone(timeZone)) {
      res.status(400).json({ error: `Invalid time zone: ${timeZone}` });
      return;
    }
    const sendingStart = String(b.sendingHoursStart ?? existing.sendingHoursStart).trim();
    const sendingEnd = String(b.sendingHoursEnd ?? existing.sendingHoursEnd).trim();
    if (parseHHMM(sendingStart) < 0 || parseHHMM(sendingEnd) < 0) {
      res.status(400).json({ error: 'Sending hours must be in HH:MM format.' });
      return;
    }

    const followUpDays = b.followUpDays !== undefined ? parseFollowUpDays(b.followUpDays) : existing.followUpDays;
    if (followUpDays.length === 0) {
      res.status(400).json({ error: 'Provide at least one follow-up day.' });
      return;
    }

    const nowIso = getNowIso(db);
    db.prepare(`
      UPDATE businesses
      SET name = ?, services = ?, tone = ?, owner_email = ?, time_zone = ?,
          sending_hours_start = ?, sending_hours_end = ?, daily_cap = ?,
          follow_up_days_json = ?, min_gap_days = ?,
          email_subject_template = ?, email_body_template = ?, sms_body_template = ?,
          email_opt_out = ?, sms_opt_out = ?, is_paused = ?, mock_fail_mode = ?,
          max_retries = ?, retry_delay_minutes = ?, updated_at = ?
      WHERE id = ?
    `).run(
      name,
      String(b.services ?? existing.services).trim(),
      String(b.tone ?? existing.tone).trim(),
      String(b.ownerEmail ?? existing.ownerEmail).trim(),
      timeZone,
      sendingStart,
      sendingEnd,
      Math.max(1, Number(b.dailyCap ?? existing.dailyCap)),
      JSON.stringify(followUpDays),
      Math.max(1, Number(b.minGapDays ?? existing.minGapDays)),
      String(b.templates?.emailSubject ?? existing.templates.emailSubject),
      String(b.templates?.emailBody ?? existing.templates.emailBody),
      String(b.templates?.smsBody ?? existing.templates.smsBody),
      String(b.templates?.emailOptOut ?? existing.templates.emailOptOut),
      String(b.templates?.smsOptOut ?? existing.templates.smsOptOut),
      b.isPaused !== undefined ? (b.isPaused ? 1 : 0) : existing.isPaused ? 1 : 0,
      b.mockFailMode !== undefined ? (b.mockFailMode ? 1 : 0) : existing.mockFailMode ? 1 : 0,
      Math.max(1, Number(b.maxRetries ?? existing.maxRetries)),
      Math.max(1, Number(b.retryDelayMinutes ?? existing.retryDelayMinutes)),
      nowIso,
      id
    );

    res.json(getBusinessById(db, id));
  });

  app.get('/api/businesses/:id/backup', (req, res) => {
    const bizId = Number(req.params.id);
    const biz = getBusinessById(db, bizId);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const backup = {
      exportedAt: getNowIso(db),
      version: '2.0',
      business: biz,
      steps: db.prepare('SELECT * FROM follow_up_steps WHERE business_id = ? ORDER BY step_number ASC').all(bizId),
      quotes: db.prepare('SELECT * FROM quotes WHERE business_id = ? ORDER BY id ASC').all(bizId),
      autoReplyRules: db.prepare('SELECT * FROM auto_reply_rules WHERE business_id = ? ORDER BY priority ASC').all(bizId),
      workflows: db.prepare('SELECT * FROM automation_workflows WHERE business_id = ? ORDER BY id ASC').all(bizId),
      integrations: db.prepare('SELECT * FROM business_integrations WHERE business_id = ? ORDER BY id ASC').all(bizId),
      suppressions: db.prepare('SELECT * FROM suppressions WHERE business_id = ? ORDER BY id ASC').all(bizId),
      alerts: db.prepare('SELECT * FROM alerts WHERE business_id = ? ORDER BY id ASC').all(bizId),
    };
    const slug = biz.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `business-${bizId}`;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ledger-backup-${slug}.json"`);
    res.send(JSON.stringify(backup, null, 2));
  });

  app.post('/api/businesses/:id/quotes/bulk', (req, res) => {
    const bizId = Number(req.params.id);
    const ids: number[] = Array.isArray(req.body?.ids)
      ? req.body.ids.map(Number).filter((n: number) => Number.isFinite(n))
      : [];
    const action = String(req.body?.action ?? '');
    if (ids.length === 0) {
      res.status(400).json({ error: 'No quotes selected.' });
      return;
    }
    const nowIso = getNowIso(db);
    let affected = 0;
    if (options.pilot && (!['mark_won','mark_lost','mark_open','enable_consent','disable_consent','delete'].includes(action) || ids.length>500))
      return res.status(400).json({error:'Select up to 500 quotes and a valid action.'});
    for (const qId of new Set(ids)) {
      const current=options.pilot?db.prepare('SELECT * FROM pilot_visible_quotes WHERE business_id=? AND id=?').get(bizId,qId) as any:null;
      if (options.pilot && !current) continue;
      if (action === 'mark_won' || action === 'mark_lost' || action === 'mark_open') {
        const status = action === 'mark_won' ? 'won' : action === 'mark_lost' ? 'lost' : 'open';
        const info = db.prepare('UPDATE quotes SET status = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(status, nowIso, qId, bizId);
        if (info.changes > 0) {
          logQuoteEvent(db, bizId, qId, `status_${status}`, `Bulk action set status to ${status}`, nowIso);
          if (options.pilot && status==='won' && current.status!=='won') { emitPilotEvent(db,bizId,'won',{quoteId:qId}); fireQuoteWorkflow(db,bizId,qId,'quote_won'); }
          affected++;
        }
      } else if (action === 'enable_consent' || action === 'disable_consent') {
        const c = action === 'enable_consent' ? 1 : 0;
        if (options.pilot && c && (!current.email || !isValidEmail(current.email) || isPersonSuppressed(db,bizId,current.email,null))) continue;
        const info = db.prepare('UPDATE quotes SET consent = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(c, nowIso, qId, bizId);
        if (info.changes > 0) affected++;
      } else if (action === 'delete') {
        const info = db.prepare('DELETE FROM quotes WHERE id = ? AND business_id = ?').run(qId, bizId);
        if (info.changes > 0) affected++;
      }
    }
    res.json({ ok: true, action, affected });
  });

  app.delete('/api/businesses/:id/suppressions/:suppId', (req, res) => {
    db.prepare('DELETE FROM suppressions WHERE id = ? AND business_id = ?').run(
      Number(req.params.suppId),
      Number(req.params.id)
    );
    res.json({ ok: true });
  });

  app.post('/api/businesses/:id/alerts/resolve-all', (req, res) => {
    const bizId = Number(req.params.id);
    db.prepare('UPDATE alerts SET is_resolved = 1, resolved_at = ? WHERE business_id = ? AND is_resolved = 0').run(
      getNowIso(db),
      bizId
    );
    res.json({ ok: true });
  });

  app.delete('/api/businesses/:id', (req, res) => {
    db.prepare('DELETE FROM businesses WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/businesses/:id/pause', (req, res) => {
    const id = Number(req.params.id);
    const biz = getBusinessById(db, id);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const nextPaused = req.body?.isPaused !== undefined ? Boolean(req.body.isPaused) : !biz.isPaused;
    db.prepare('UPDATE businesses SET is_paused = ?, updated_at = ? WHERE id = ?').run(
      nextPaused ? 1 : 0,
      getNowIso(db),
      id
    );
    res.json(getBusinessById(db, id));
  });

  app.post('/api/businesses/:id/mock-fail-next', (req, res) => {
    const id = Number(req.params.id);
    const biz = getBusinessById(db, id);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const count = Math.max(0, Number(req.body?.count ?? 1));
    db.prepare('UPDATE businesses SET mock_fail_next_count = ?, updated_at = ? WHERE id = ?').run(
      count,
      getNowIso(db),
      id
    );
    res.json(getBusinessById(db, id));
  });

  app.post('/api/businesses/:id/preview', (req, res) => {
    const biz = getBusinessById(db, Number(req.params.id));
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const channel = req.body?.channel === 'sms' ? 'sms' : 'email';
    const preview = renderFollowUpTemplate(
      { name: String(req.body?.businessName ?? biz.name), templates: req.body?.templates ?? biz.templates },
      { name: String(req.body?.name ?? 'Aarav Mehta'), service: String(req.body?.service ?? 'Full Home Repainting'), value: 48000 },
      channel
    );
    res.json(preview);
  });

  // Per-step follow-up templates
  app.get('/api/businesses/:id/steps', (req, res) => {
    const bizId = Number(req.params.id);
    seedDefaultFollowUpSteps(db, bizId, getNowIso(db));
    const rows = db
      .prepare('SELECT * FROM follow_up_steps WHERE business_id = ? ORDER BY step_number ASC')
      .all(bizId) as any[];
    const steps: FollowUpStepConfig[] = rows.map((r) => ({
      id: r.id,
      businessId: r.business_id,
      stepNumber: r.step_number,
      delayDays: r.delay_days,
      emailSubject: r.email_subject,
      emailBody: r.email_body,
      smsBody: r.sms_body,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
    res.json(steps);
  });

  app.put('/api/businesses/:id/steps', (req, res) => {
    const bizId = Number(req.params.id);
    const biz = getBusinessById(db, bizId);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const incoming = Array.isArray(req.body?.steps) ? req.body.steps : [];
    const valid=incoming.length>=1 && incoming.length<=10 && incoming.every((s:any,i:number)=>
      s && Number.isInteger(s.delayDays) && s.delayDays>=0 && s.delayDays<=365 && (i===0 || s.delayDays>incoming[i-1].delayDays) &&
      ['emailSubject','emailBody','smsBody'].every(k=>typeof s[k]==='string' && s[k].length<=10000));
    if (!valid) return res.status(400).json({error:'Provide 1–10 steps with increasing whole-day delays and valid templates.'});
    const nowIso = getNowIso(db);
    db.exec('BEGIN IMMEDIATE');
    try {
    db.prepare('DELETE FROM follow_up_steps WHERE business_id = ?').run(bizId);
    const insert = db.prepare(`
      INSERT INTO follow_up_steps (
        business_id, step_number, delay_days, email_subject, email_body, sms_body, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const sortedDays: number[] = [];
    incoming.forEach((s: any, idx: number) => {
      const delay = Math.max(0, Number(s.delayDays ?? 2));
      sortedDays.push(delay);
      insert.run(
        bizId,
        idx + 1,
        delay,
        String(s.emailSubject ?? ''),
        String(s.emailBody ?? ''),
        String(s.smsBody ?? ''),
        nowIso,
        nowIso
      );
    });
    if (sortedDays.length > 0) {
      db.prepare('UPDATE businesses SET follow_up_days_json = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(sortedDays.sort((a, b) => a - b)),
        nowIso,
        bizId
      );
    }

    db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    const rows = db
      .prepare('SELECT * FROM follow_up_steps WHERE business_id = ? ORDER BY step_number ASC')
      .all(bizId) as any[];
    res.json(
      rows.map((r) => ({
        id: r.id,
        businessId: r.business_id,
        stepNumber: r.step_number,
        delayDays: r.delay_days,
        emailSubject: r.email_subject,
        emailBody: r.email_body,
        smsBody: r.sms_body,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }))
    );
  });

  // ------------------------------------------------------------------
  // FREE AUTOMATION INTEGRATIONS (Zapier, Make, n8n, IFTTT, Pipedream, Sheets)
  // ------------------------------------------------------------------
  app.get('/api/integrations/catalog', (_req, res) => {
    res.json(INTEGRATION_PROVIDERS);
  });

  app.get('/api/businesses/:id/integrations', (req, res) => {
    const bizId = Number(req.params.id);
    if (!getBusinessById(db, bizId)) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    res.json(listIntegrations(db, bizId));
  });

  app.put('/api/businesses/:id/integrations/:provider', (req, res) => {
    const bizId = Number(req.params.id);
    const provider = req.params.provider as IntegrationProvider;
    if (!['zapier', 'make', 'n8n', 'ifttt', 'pipedream', 'webhook'].includes(provider)) {
      res.status(400).json({ error: 'Unsupported integration provider.' });
      return;
    }
    try {
      const updated = updateIntegration(db, bizId, provider, {
        webhookUrl: req.body?.webhookUrl,
        isEnabled: req.body?.isEnabled,
        events: req.body?.events,
        label: req.body?.label,
      });
      res.json(updated);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Update failed.' });
    }
  });

  app.post('/api/businesses/:id/integrations/:provider/test', async (req, res) => {
    const bizId = Number(req.params.id);
    const provider = req.params.provider as IntegrationProvider;
    const biz = getBusinessById(db, bizId);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const items = listIntegrations(db, bizId);
    const target = items.find((i) => i.provider === provider);
    if (!target) {
      res.status(404).json({ error: 'Integration not found.' });
      return;
    }
    const testUrl = req.body?.webhookUrl ? String(req.body.webhookUrl).trim() : target.webhookUrl;
    const result = await dispatchToIntegration(
      db,
      { ...target, webhookUrl: testUrl },
      'test_connection',
      {
        business_id: biz.id,
        business_name: biz.name,
        customer_name: 'Sample Customer',
        customer_email: 'sample@example.com',
        customer_phone: '+919820000000',
        service: 'Sample Quote Service',
        value: 15000,
        status: 'open',
        message_body: `Test ping from Ledger (${biz.name}) — your ${provider} connection is working!`,
      }
    );
    res.json(result);
  });

  app.get('/api/businesses/:id/integrations/google-sheets-script', (req, res) => {
    const bizId = Number(req.params.id);
    if (!getBusinessById(db, bizId)) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const cfg = getAutomationConfig(db, bizId);
    const origin = `${req.protocol}://${req.get('host')}`;
    res.json({ script: buildGoogleSheetsAppsScript(origin, bizId, cfg.n8nInboundSecret) });
  });

  // Universal inbound webhook for Zapier, Make, IFTTT, Pipedream, Google Sheets
  app.post('/api/integrations/:provider/:businessId/action', async (req: express.Request & { rawBody?: string }, res) => {
    const bizId = Number(req.params.businessId);
    const provider = Array.isArray(req.params.provider) ? req.params.provider[0] : String(req.params.provider);
    const biz = getBusinessById(db, bizId);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const cfg = getAutomationConfig(db, bizId);
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    const querySecret = typeof req.query.secret === 'string' ? req.query.secret : undefined;
    const bodySecret = typeof req.body?.secret === 'string' ? req.body.secret : undefined;
    const mergedHeaders = {
      ...req.headers,
      'x-ledger-secret': (req.headers['x-ledger-secret'] as string | undefined) ?? querySecret ?? bodySecret,
    };
    if (!verifyN8nRequest(rawBody, mergedHeaders, cfg.n8nInboundSecret)) {
      res.status(401).json({ error: 'Invalid secret. Pass ?secret=... or header X-Ledger-Secret.' });
      return;
    }

    const body = req.body ?? {};
    const action = String(body.action ?? 'create_quote').toLowerCase();
    const nowIso = getNowIso(db);

    if (action === 'run_followups') {
      const result = await runSchedulerWithN8n(db, bizId);
      res.json({ ok: true, provider, action, result });
      return;
    }

    if (action === 'inbound_reply') {
      const message = String(body.message ?? body.reply_text ?? '').trim();
      const email = normalizeEmail(body.email ?? body.customer_email);
      const phone = normalizePhone(body.phone ?? body.customer_phone);
      let quoteId = body.quoteId ? Number(body.quoteId) : null;
      if (!quoteId && email) {
        quoteId = (db.prepare('SELECT id FROM quotes WHERE business_id = ? AND LOWER(email) = ? ORDER BY id DESC LIMIT 1').get(bizId, email) as any)?.id ?? null;
      }
      if (!quoteId && phone) {
        quoteId = (db.prepare('SELECT id FROM quotes WHERE business_id = ? AND phone = ? ORDER BY id DESC LIMIT 1').get(bizId, phone) as any)?.id ?? null;
      }
      if (!quoteId || !message) {
        res.status(400).json({ error: 'Provide message and matching quoteId, email, or phone.' });
        return;
      }
      const outcome = await processInboundReply(db, {
        businessId: bizId,
        quoteId,
        message,
        channel: body.channel === 'sms' ? 'sms' : 'email',
        source: 'n8n_webhook',
      });
      res.json({ ok: true, provider, action, outcome });
      return;
    }

    if (action === 'mark_won' || action === 'mark_lost') {
      const quoteId = Number(body.quoteId);
      const nextStatus = action === 'mark_won' ? 'won' : 'lost';
      db.prepare('UPDATE quotes SET status = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(nextStatus, nowIso, quoteId, bizId);
      logQuoteEvent(db, bizId, quoteId, `status_${nextStatus}`, `Marked ${nextStatus} via ${provider}`, nowIso);
      res.json({ ok: true, provider, action, status: nextStatus });
      return;
    }

    if (action === 'stop_opt_out') {
      const quoteId = Number(body.quoteId);
      applyStopOptOut(db, bizId, quoteId, `STOP via ${provider}`, nowIso);
      res.json({ ok: true, provider, action });
      return;
    }

    // Default: create_quote (upsert)
    const name = String(body.name ?? body.customer_name ?? '').trim();
    const service = String(body.service ?? '').trim();
    const email = normalizeEmail(body.email ?? body.customer_email);
    const phone = normalizePhone(body.phone ?? body.customer_phone);
    const quoteDate = String(body.quoteDate ?? body.quote_date ?? getLocalDateAndTime(getNow(db), biz.timeZone).dateStr).trim();
    const value = Number(body.value ?? 0);
    const consent = body.consent === true || String(body.consent ?? '').toLowerCase() === 'yes' || String(body.consent ?? '').toLowerCase() === 'true';
    const preferred = ['email', 'sms', 'auto'].includes(body.preferredChannel) ? body.preferredChannel : 'auto';

    if (!name || !service || (!email && !phone) || !isValidDateYYYYMMDD(quoteDate) || !Number.isFinite(value) || value < 0) {
      res.status(400).json({ error: 'Invalid quote fields. Include name, service, email or phone, and valid value.' });
      return;
    }
    const dedupKey = buildDedupKey(email, phone, quoteDate, service);
    const existing = db.prepare('SELECT id, status FROM quotes WHERE business_id = ? AND dedup_key = ?').get(bizId, dedupKey) as any;
    let quoteId: number;
    let resultAction: 'created' | 'updated';
    if (existing) {
      db.prepare('UPDATE quotes SET name = ?, value = ?, consent = ?, updated_at = ? WHERE id = ?').run(name, value, consent ? 1 : 0, nowIso, existing.id);
      quoteId = existing.id;
      resultAction = 'updated';
    } else {
      const info = db
        .prepare(`
          INSERT INTO quotes (business_id, name, phone, email, service, quote_date, value, status, consent, preferred_channel, dedup_key, source, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)
        `)
        .run(bizId, name, phone, email, service, quoteDate, value, consent ? 1 : 0, preferred, dedupKey, provider, nowIso, nowIso);
      quoteId = Number(info.lastInsertRowid);
      resultAction = 'created';
      logQuoteEvent(db, bizId, quoteId, 'integration_imported', `Quote added via ${provider}`, nowIso);
    }

    triggerWorkflowsForEvent(db, {
      businessId: bizId,
      trigger: 'quote_ingested',
      quoteId,
      summary: `${provider} ${resultAction} quote "${name}" (${service}, value ${value}).`,
      context: { name, service, value, status: 'open', consent },
    });
    await broadcastIntegrationEvent(db, bizId, 'quote_created', {
      business_id: bizId,
      business_name: biz.name,
      quote_id: quoteId,
      customer_name: name,
      customer_email: email,
      customer_phone: phone,
      service,
      value,
      source: provider,
    }, quoteId);

    res.json({ ok: true, provider, action: resultAction, quote: mapQuoteRow(db.prepare('SELECT * FROM quotes WHERE id = ?').get(quoteId)) });
  });

  // ------------------------------------------------------------------
  // BUILT-IN FREE AUTOMATION WORKFLOWS (zero Docker / always connected)
  // ------------------------------------------------------------------
  app.get('/api/businesses/:id/workflows', (req, res) => {
    const bizId = Number(req.params.id);
    if (!getBusinessById(db, bizId)) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    res.json(listWorkflows(db, bizId));
  });

  app.post('/api/businesses/:id/workflows', (req, res) => {
    const bizId = Number(req.params.id);
    if (!getBusinessById(db, bizId)) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const b = req.body ?? {};
    const name = String(b.name ?? '').trim();
    const trigger = String(b.trigger ?? 'quote_ingested');
    const actionType = String(b.actionType ?? 'create_alert');
    if (!name) {
      res.status(400).json({ error: 'Workflow name is required.' });
      return;
    }
    const nowIso = getNowIso(db);
    const existingCount = (
      db.prepare('SELECT COUNT(*) AS c FROM automation_workflows WHERE business_id = ?').get(bizId) as { c: number }
    ).c;
    const code = `WF-${String(existingCount + 1).padStart(2, '0')}`;
    const conditionField = b.conditionField ? String(b.conditionField).trim() : null;
    const conditionOp = ['any', 'contains', 'gte', 'lte', 'equals'].includes(b.conditionOp) ? b.conditionOp : 'any';
    const conditionValue = b.conditionValue ? String(b.conditionValue).trim() : null;
    const nodes = [
      { id: 'n1', label: `Trigger: ${trigger.replace(/_/g, ' ')}`, kind: 'trigger', detail: 'Automatic event listener' },
      {
        id: 'n2',
        label: conditionField && conditionOp !== 'any' ? `If ${conditionField} ${conditionOp} ${conditionValue}` : 'Any matching event',
        kind: 'condition',
        detail: conditionField ? 'Custom filter rule' : 'No filter applied',
      },
      { id: 'n3', label: actionType.replace(/_/g, ' '), kind: 'action', detail: String(b.actionNote ?? b.actionTitle ?? 'Runs locally for free') },
    ];

    const info = db
      .prepare(`
        INSERT INTO automation_workflows (
          business_id, code, name, description, trigger_event,
          condition_field, condition_op, condition_value,
          action_type, action_config_json, nodes_json,
          is_active, is_system, run_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?, ?)
      `)
      .run(
        bizId,
        code,
        name,
        String(b.description ?? 'Custom free local automation workflow').trim(),
        trigger,
        conditionField,
        conditionOp,
        conditionValue,
        actionType,
        JSON.stringify({
          title: b.actionTitle ?? name,
          message: b.actionNote ?? '',
          note: b.actionNote ?? '',
          status: b.targetStatus ?? 'replied',
        }),
        JSON.stringify(nodes),
        nowIso,
        nowIso
      );

    res.status(201).json(
      mapWorkflowRow(db.prepare('SELECT * FROM automation_workflows WHERE id = ?').get(Number(info.lastInsertRowid)))
    );
  });

  app.put('/api/businesses/:id/workflows/:wfId', (req, res) => {
    const bizId = Number(req.params.id);
    const wfId = Number(req.params.wfId);
    const existing = db
      .prepare('SELECT * FROM automation_workflows WHERE id = ? AND business_id = ?')
      .get(wfId, bizId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    const isActive = req.body?.isActive !== undefined ? (req.body.isActive ? 1 : 0) : existing.is_active;
    db.prepare('UPDATE automation_workflows SET is_active = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
      isActive,
      getNowIso(db),
      wfId,
      bizId
    );
    res.json(mapWorkflowRow(db.prepare('SELECT * FROM automation_workflows WHERE id = ?').get(wfId)));
  });

  app.delete('/api/businesses/:id/workflows/:wfId', (req, res) => {
    const bizId = Number(req.params.id);
    const wfId = Number(req.params.wfId);
    const existing = db
      .prepare('SELECT is_system FROM automation_workflows WHERE id = ? AND business_id = ?')
      .get(wfId, bizId) as { is_system: number } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    if (existing.is_system === 1) {
      res.status(400).json({ error: 'Built-in workflows cannot be deleted (pause them instead).' });
      return;
    }
    db.prepare('DELETE FROM automation_workflows WHERE id = ? AND business_id = ?').run(wfId, bizId);
    res.json({ ok: true });
  });

  app.post('/api/businesses/:id/workflows/:wfId/run', (req, res) => {
    try {
      const run = runSingleWorkflowTest(db, Number(req.params.id), Number(req.params.wfId));
      res.json(run);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Workflow not found.' });
    }
  });

  app.get('/api/businesses/:id/workflow-runs', (req, res) => {
    res.json(listWorkflowRuns(db, Number(req.params.id)));
  });

  // ------------------------------------------------------------------
  // AUTOMATION CONFIG & LOGS (n8n settings per business)
  // ------------------------------------------------------------------
  app.get('/api/businesses/:id/automation', (req, res) => {
    const bizId = Number(req.params.id);
    if (!getBusinessById(db, bizId)) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    res.json(getAutomationConfig(db, bizId));
  });

  app.put('/api/businesses/:id/automation', (req, res) => {
    const bizId = Number(req.params.id);
    if (!getBusinessById(db, bizId)) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const existing = getAutomationConfig(db, bizId);
    const b = req.body ?? {};
    const nowIso = getNowIso(db);

    db.prepare(`
      UPDATE business_automations
      SET n8n_enabled = ?, delivery_mode = ?, n8n_outbound_url = ?, n8n_alert_url = ?,
          n8n_auto_reply_url = ?, n8n_timeout_ms = ?, auto_reply_enabled = ?,
          auto_reply_cooldown_minutes = ?, auto_reply_max_per_quote = ?, updated_at = ?
      WHERE business_id = ?
    `).run(
      b.n8nEnabled !== undefined ? (b.n8nEnabled ? 1 : 0) : existing.n8nEnabled ? 1 : 0,
      b.deliveryMode === 'n8n' ? 'n8n' : b.deliveryMode === 'mock' ? 'mock' : existing.deliveryMode,
      String(b.n8nOutboundUrl ?? existing.n8nOutboundUrl).trim(),
      String(b.n8nAlertUrl ?? existing.n8nAlertUrl).trim(),
      String(b.n8nAutoReplyUrl ?? existing.n8nAutoReplyUrl).trim(),
      Math.max(1000, Math.min(30000, Number(b.n8nTimeoutMs ?? existing.n8nTimeoutMs))),
      b.autoReplyEnabled !== undefined ? (b.autoReplyEnabled ? 1 : 0) : existing.autoReplyEnabled ? 1 : 0,
      Math.max(0, Number(b.autoReplyCooldownMinutes ?? existing.autoReplyCooldownMinutes)),
      Math.max(1, Number(b.autoReplyMaxPerQuote ?? existing.autoReplyMaxPerQuote)),
      nowIso,
      bizId
    );
    res.json(getAutomationConfig(db, bizId));
  });

  app.post('/api/businesses/:id/automation/rotate-secret', (req, res) => {
    const bizId = Number(req.params.id);
    if (!getBusinessById(db, bizId)) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    ensureBusinessAutomationConfig(db, bizId);
    const nextSecret = generateWebhookSecret();
    db.prepare('UPDATE business_automations SET n8n_inbound_secret = ?, updated_at = ? WHERE business_id = ?').run(
      nextSecret,
      getNowIso(db),
      bizId
    );
    res.json(getAutomationConfig(db, bizId));
  });

  app.post('/api/businesses/:id/automation/test-ping', async (req, res) => {
    const bizId = Number(req.params.id);
    const biz = getBusinessById(db, bizId);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const config = getAutomationConfig(db, bizId);
    const targetUrl = String(req.body?.targetUrl ?? config.n8nOutboundUrl).trim();
    const result = await dispatchN8nWebhook(db, {
      businessId: bizId,
      eventType: 'test_ping',
      targetUrl,
      forceSend: true,
      payload: {
        event: 'test_ping',
        business: { id: biz.id, name: biz.name },
        message: 'Hello from Ledger! Your n8n webhook connection is working.',
        at: getNowIso(db),
      },
    });
    res.json(result);
  });

  app.get('/api/businesses/:id/automation/logs', (req, res) => {
    const bizId = Number(req.params.id);
    const rows = db
      .prepare(`
        SELECT al.*, q.name AS quote_name
        FROM automation_logs al
        LEFT JOIN quotes q ON q.id = al.quote_id
        WHERE al.business_id = ?
        ORDER BY al.id DESC
        LIMIT 100
      `)
      .all(bizId) as any[];
    const items: AutomationLogItem[] = rows.map((r) => ({
      id: r.id,
      businessId: r.business_id,
      quoteId: r.quote_id,
      quoteName: r.quote_name,
      direction: r.direction,
      eventType: r.event_type,
      targetUrl: r.target_url,
      requestPayloadJson: r.request_payload_json,
      responseStatus: r.response_status,
      responseBody: r.response_body,
      latencyMs: r.latency_ms,
      status: r.status,
      errorMessage: r.error_message,
      createdAt: r.created_at,
    }));
    res.json(items);
  });

  // ------------------------------------------------------------------
  // AUTO-REPLY RULES & SANDBOX TESTER
  // ------------------------------------------------------------------
  app.get('/api/businesses/:id/auto-reply/rules', (req, res) => {
    const bizId = Number(req.params.id);
    if (!getBusinessById(db, bizId)) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    seedDefaultAutoReplyRules(db, bizId, getNowIso(db));
    res.json(listAutoReplyRules(db, bizId));
  });

  app.post('/api/businesses/:id/auto-reply/rules', (req, res) => {
    const bizId = Number(req.params.id);
    if (!getBusinessById(db, bizId)) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const b = req.body ?? {};
    const name = String(b.name ?? '').trim();
    const pattern = String(b.pattern ?? '').trim();
    const matchType = b.matchType as AutoReplyMatchType;
    const action = b.action as AutoReplyAction;

    if (!name || !pattern) {
      res.status(400).json({ error: 'Rule name and pattern are required.' });
      return;
    }
    if (!VALID_MATCH_TYPES.includes(matchType)) {
      res.status(400).json({ error: 'Invalid matchType.' });
      return;
    }
    if (!VALID_ACTIONS.includes(action)) {
      res.status(400).json({ error: 'Invalid action.' });
      return;
    }

    const nowIso = getNowIso(db);
    const info = db
      .prepare(`
        INSERT INTO auto_reply_rules (
          business_id, name, priority, match_type, pattern, action,
          reply_subject, reply_template, channel_mode, is_active, hit_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `)
      .run(
        bizId,
        name,
        Number.isFinite(Number(b.priority)) ? Number(b.priority) : 50,
        matchType,
        pattern,
        action,
        String(b.replySubject ?? 'Re: Your {service} quote — {business}'),
        String(b.replyTemplate ?? ''),
        ['same', 'preferred', 'email', 'sms'].includes(b.channelMode) ? b.channelMode : 'same',
        b.isActive === false ? 0 : 1,
        nowIso,
        nowIso
      );

    res.status(201).json(
      mapAutoReplyRuleRow(db.prepare('SELECT * FROM auto_reply_rules WHERE id = ?').get(Number(info.lastInsertRowid)))
    );
  });

  app.put('/api/businesses/:id/auto-reply/rules/:ruleId', (req, res) => {
    const bizId = Number(req.params.id);
    const ruleId = Number(req.params.ruleId);
    const existing = db
      .prepare('SELECT * FROM auto_reply_rules WHERE id = ? AND business_id = ?')
      .get(ruleId, bizId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Rule not found.' });
      return;
    }

    const b = req.body ?? {};
    const matchType = (b.matchType ?? existing.match_type) as AutoReplyMatchType;
    const action = (b.action ?? existing.action) as AutoReplyAction;
    if (!VALID_MATCH_TYPES.includes(matchType) || !VALID_ACTIONS.includes(action)) {
      res.status(400).json({ error: 'Invalid matchType or action.' });
      return;
    }

    db.prepare(`
      UPDATE auto_reply_rules
      SET name = ?, priority = ?, match_type = ?, pattern = ?, action = ?,
          reply_subject = ?, reply_template = ?, channel_mode = ?, is_active = ?, updated_at = ?
      WHERE id = ? AND business_id = ?
    `).run(
      String(b.name ?? existing.name).trim(),
      Number.isFinite(Number(b.priority)) ? Number(b.priority) : existing.priority,
      matchType,
      String(b.pattern ?? existing.pattern).trim(),
      action,
      String(b.replySubject ?? existing.reply_subject),
      String(b.replyTemplate ?? existing.reply_template),
      ['same', 'preferred', 'email', 'sms'].includes(b.channelMode) ? b.channelMode : existing.channel_mode,
      b.isActive !== undefined ? (b.isActive ? 1 : 0) : existing.is_active,
      getNowIso(db),
      ruleId,
      bizId
    );

    res.json(mapAutoReplyRuleRow(db.prepare('SELECT * FROM auto_reply_rules WHERE id = ?').get(ruleId)));
  });

  app.delete('/api/businesses/:id/auto-reply/rules/:ruleId', (req, res) => {
    db.prepare('DELETE FROM auto_reply_rules WHERE id = ? AND business_id = ?').run(
      Number(req.params.ruleId),
      Number(req.params.id)
    );
    res.json({ ok: true });
  });

  app.post('/api/businesses/:id/auto-reply/test', (req, res) => {
    const bizId = Number(req.params.id);
    try {
      const result = testAutoReplyMatch(db, bizId, {
        message: String(req.body?.message ?? ''),
        channel: req.body?.channel === 'sms' ? 'sms' : 'email',
        sampleQuote: req.body?.sampleQuote,
      });
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Business not found.' });
    }
  });

  // ------------------------------------------------------------------
  // CONVERSATION INBOX (Two-way threads per quote)
  // ------------------------------------------------------------------
  app.get('/api/businesses/:id/conversations', (req, res) => {
    const bizId = Number(req.params.id);
    const rows = db
      .prepare(`
        SELECT q.*,
          (SELECT COUNT(*) FROM conversation_messages cm WHERE cm.business_id = q.business_id AND cm.quote_id = q.id) AS msg_count,
          (SELECT cm.created_at FROM conversation_messages cm WHERE cm.business_id = q.business_id AND cm.quote_id = q.id ORDER BY cm.id DESC LIMIT 1) AS last_msg_at,
          (SELECT cm.direction FROM conversation_messages cm WHERE cm.business_id = q.business_id AND cm.quote_id = q.id ORDER BY cm.id DESC LIMIT 1) AS last_msg_dir,
          (SELECT cm.body FROM conversation_messages cm WHERE cm.business_id = q.business_id AND cm.quote_id = q.id ORDER BY cm.id DESC LIMIT 1) AS last_msg_body
        FROM quotes q
        WHERE q.business_id = ?
          AND EXISTS (SELECT 1 FROM conversation_messages cm WHERE cm.business_id = q.business_id AND cm.quote_id = q.id)
        ORDER BY last_msg_at DESC
      `)
      .all(bizId) as any[];

    const summaries: ConversationThreadSummary[] = rows.map((r) => ({
      quoteId: r.id,
      quoteName: r.name,
      service: r.service,
      status: r.status,
      email: r.email,
      phone: r.phone,
      preferredChannel: r.preferred_channel,
      value: r.value,
      consent: r.consent === 1,
      isSuppressed: isPersonSuppressed(db, bizId, r.email, r.phone),
      autoRepliesSent: r.auto_replies_sent ?? 0,
      messageCount: r.msg_count,
      lastMessageAt: r.last_msg_at,
      lastMessageDirection: r.last_msg_dir,
      lastMessagePreview: String(r.last_msg_body ?? '').slice(0, 120),
    }));
    res.json(summaries);
  });

  app.get('/api/businesses/:id/quotes/:quoteId/messages', (req, res) => {
    const bizId = Number(req.params.id);
    const quoteId = Number(req.params.quoteId);
    const rows = db
      .prepare(`
        SELECT cm.*, r.name AS matched_rule_name
        FROM conversation_messages cm
        LEFT JOIN auto_reply_rules r ON r.id = cm.matched_rule_id
        WHERE cm.business_id = ? AND cm.quote_id = ?
        ORDER BY cm.id ASC
      `)
      .all(bizId, quoteId) as any[];
    res.json(rows.map(mapConversationMessageRow));
  });

  app.post('/api/businesses/:id/quotes/:quoteId/send-reply', async (req, res) => {
    const bizId = Number(req.params.id);
    const quoteId = Number(req.params.quoteId);
    const biz = getBusinessById(db, bizId);
    const quoteRow = db.prepare('SELECT * FROM quotes WHERE id = ? AND business_id = ?').get(quoteId, bizId) as any;
    if (!biz || !quoteRow) {
      res.status(404).json({ error: 'Business or quote not found.' });
      return;
    }
    const quote = mapQuoteRow(quoteRow);
    const bodyText = String(req.body?.body ?? '').trim();
    if (!bodyText) {
      res.status(400).json({ error: 'Reply body cannot be empty.' });
      return;
    }

    const channel: MessageChannel =
      req.body?.channel === 'sms' && quote.phone
        ? 'sms'
        : req.body?.channel === 'email' && quote.email
        ? 'email'
        : quote.email
        ? 'email'
        : 'sms';
    const recipient = channel === 'email' ? quote.email ?? quote.phone ?? '' : quote.phone ?? quote.email ?? '';
    const subject = channel === 'email' ? String(req.body?.subject ?? `Re: ${quote.service} — ${biz.name}`).trim() : null;
    const nowIso = getNowIso(db);
    const automation = getAutomationConfig(db, bizId);

    if (isPersonSuppressed(db, bizId, quote.email, quote.phone)) {
      res.status(400).json({ error: 'Cannot send reply: contact opted out (STOP) for this business.' });
      return;
    }

    const dispatchRes = await dispatchN8nWebhook(db, {
      businessId: bizId,
      quoteId,
      eventType: 'manual_reply_dispatch',
      targetUrl: automation.n8nOutboundUrl,
      payload: {
        event: 'manual_reply',
        business: { id: biz.id, name: biz.name, ownerEmail: biz.ownerEmail },
        quote: { id: quote.id, name: quote.name, service: quote.service },
        channel,
        recipient,
        subject,
        body: bodyText,
        at: nowIso,
      },
    });

    const msgId = logConversationMessage(db, {
      businessId: bizId,
      quoteId,
      direction: 'outbound_manual',
      channel,
      sender: channel === 'email' ? biz.ownerEmail || biz.name : biz.name,
      recipient,
      subject,
      body: bodyText,
      deliveryMode: automation.n8nEnabled && automation.deliveryMode === 'n8n' ? 'n8n' : 'mock',
      status: dispatchRes.ok ? 'sent' : 'failed',
      createdAt: nowIso,
    });

    logQuoteEvent(
      db,
      bizId,
      quoteId,
      'manual_reply_sent',
      `Manual owner reply sent via ${channel}`,
      nowIso,
      bodyText.slice(0, 200)
    );

    res.status(201).json(
      mapConversationMessageRow(db.prepare('SELECT * FROM conversation_messages WHERE id = ?').get(msgId))
    );
  });

  // ------------------------------------------------------------------
  // DASHBOARD
  // ------------------------------------------------------------------
  app.get('/api/businesses/:id/dashboard', (req, res) => {
    const id = Number(req.params.id);
    const biz = getBusinessById(db, id);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const now = getNow(db);
    const local = getLocalDateAndTime(now, biz.timeZone);
    const inSendingHours = isWithinSendingHours(now, biz.timeZone, biz.sendingHoursStart, biz.sendingHoursEnd);
    const sentToday = getSentTodayCount(db, id, now, biz.timeZone);
    const dueToday = options.pilot ? Number((db.prepare("SELECT COUNT(*) AS c FROM (SELECT quote_id FROM pilot_leads WHERE business_id=? AND converted=0 AND due_at<=? AND stage NOT IN ('won','lost','quoted') UNION SELECT quote_id FROM pilot_deliveries WHERE business_id=? AND state IN ('awaiting_approval','approved','retry','simulated'))").get(id,now.toISOString(),id) as any).c) : getDueTodayCountForBusiness(db, biz, now);
    const automation = getAutomationConfig(db, id);

    const sentTotal = (db.prepare(`SELECT COUNT(*) AS c FROM outbox_messages WHERE business_id = ? AND status = 'sent'`).get(id) as any).c;
    const autoRepliesTotal = (db.prepare(`SELECT COUNT(*) AS c FROM conversation_messages WHERE business_id = ? AND direction = 'outbound_auto_reply' AND status = 'sent'`).get(id) as any).c;
    const deliveryCounts = options.pilot
      ? db.prepare("SELECT COUNT(*) FILTER (WHERE state IN ('failed','bounced')) failed, COUNT(*) FILTER (WHERE state='retry') retrying FROM pilot_deliveries WHERE business_id=?").get(id)
      : db.prepare("SELECT COUNT(*) FILTER (WHERE status='failed') failed, COUNT(*) FILTER (WHERE status='retrying') retrying FROM outbox_messages WHERE business_id=?").get(id);
    const failedTotal = Number(deliveryCounts?.failed ?? 0);
    const retryingTotal = Number(deliveryCounts?.retrying ?? 0);
    const repliesNeedingAction = (db.prepare(`SELECT COUNT(*) AS c FROM alerts WHERE business_id = ? AND type IN ('reply_received', 'escalation') AND is_resolved = 0`).get(id) as any).c;
    const openAlertsCount = (db.prepare(`SELECT COUNT(*) AS c FROM alerts WHERE business_id = ? AND is_resolved = 0`).get(id) as any).c;
    const wonRow = db.prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(value), 0) AS total FROM ${quoteReadTable} WHERE business_id = ? AND status = 'won'`).get(id) as any;
    const openQuotesCount = (db.prepare(`SELECT COUNT(*) AS c FROM ${quoteReadTable} WHERE business_id = ? AND status = 'open'`).get(id) as any).c;
    const suppressedCount = (db.prepare(`SELECT COUNT(*) AS c FROM suppressions WHERE business_id = ?`).get(id) as any).c;
    const activeAutoReplyRules = (db.prepare(`SELECT COUNT(*) AS c FROM auto_reply_rules WHERE business_id = ? AND is_active = 1`).get(id) as any).c;

    const alertRows = db
      .prepare(`
        SELECT a.*, q.name AS quote_name
        FROM alerts a
        LEFT JOIN quotes q ON q.id = a.quote_id
        WHERE a.business_id = ?
        ORDER BY a.is_resolved ASC, a.id DESC
        LIMIT 25
      `)
      .all(id) as any[];

    const alerts: AlertItem[] = alertRows.map((a) => ({
      id: a.id,
      businessId: a.business_id,
      quoteId: a.quote_id,
      quoteName: a.quote_name,
      type: a.type,
      title: a.title,
      message: a.message,
      isResolved: a.is_resolved === 1,
      createdAt: a.created_at,
      resolvedAt: a.resolved_at,
    }));

    const metrics: DashboardMetrics = {
      businessId: id,
      currentTime: now.toISOString(),
      currentLocalDate: local.dateStr,
      currentLocalTime: local.timeStr,
      inSendingHours,
      sentToday,
      dailyCap: biz.dailyCap,
      dueToday,
      sentTotal,
      autoRepliesTotal,
      failedTotal,
      retryingTotal,
      repliesNeedingAction,
      openAlertsCount,
      wonValue: Number(wonRow.total ?? 0),
      wonCount: Number(wonRow.c ?? 0),
      openQuotesCount,
      suppressedCount,
      isPaused: biz.isPaused,
      n8nEnabled: automation.n8nEnabled,
      deliveryMode: automation.deliveryMode,
      autoReplyEnabled: automation.autoReplyEnabled,
      activeAutoReplyRules,
      alerts,
    };

    res.json(metrics);
  });

  // ------------------------------------------------------------------
  // QUOTES (CRUD + CSV Import/Export)
  // ------------------------------------------------------------------
  app.get('/api/businesses/:id/quotes', (req, res) => {
    const id = Number(req.params.id);
    const biz = getBusinessById(db, id);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    let rows = db.prepare(`SELECT * FROM ${quoteReadTable} WHERE business_id = ? ORDER BY quote_date DESC, id DESC`).all(id) as any[];
    if (statusFilter && ['open', 'replied', 'won', 'lost'].includes(statusFilter)) {
      rows = rows.filter((r) => r.status === statusFilter);
    }
    if (search) {
      rows = rows.filter(
        (r) =>
          String(r.name).toLowerCase().includes(search) ||
          String(r.service).toLowerCase().includes(search) ||
          String(r.email ?? '').toLowerCase().includes(search) ||
          String(r.phone ?? '').toLowerCase().includes(search)
      );
    }

    const enriched = rows.map((r) => {
      const q = mapQuoteRow(r);
      const sentCount = (db.prepare(`SELECT COUNT(*) AS c FROM outbox_messages WHERE business_id = ? AND quote_id = ? AND status = 'sent'`).get(id, q.id) as any).c;
      const messageCount = (db.prepare(`SELECT COUNT(*) AS c FROM conversation_messages WHERE business_id = ? AND quote_id = ?`).get(id, q.id) as any).c;
      const isSuppressed = isPersonSuppressed(db, id, q.email, q.phone);
      return { ...q, sentCount, messageCount, isSuppressed };
    });

    res.json(enriched);
  });

  app.post('/api/businesses/:id/quotes', (req, res) => {
    const bizId = Number(req.params.id);
    const biz = getBusinessById(db, bizId);
    if (!biz) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const b = req.body ?? {};
    if (options.pilot && (
      ['name','service','notes','quoteDate'].some(k => k in b && typeof b[k] !== 'string') ||
      ['email','phone'].some(k => k in b && b[k] !== null && typeof b[k] !== 'string') ||
      ('consent' in b && typeof b.consent !== 'boolean') ||
      ('value' in b && (typeof b.value !== 'number' || b.value > 100000000)) ||
      ['name','service'].some(k => typeof b[k] === 'string' && b[k].length > 200) ||
      (typeof b.notes === 'string' && b.notes.length > 10000) ||
      ['email','phone'].some(k => typeof b[k] === 'string' && b[k].length > 254)
    )) return res.status(400).json({error:'Invalid quote fields. Consent must be a boolean.'});
    const name = String(b.name ?? '').trim();
    const service = String(b.service ?? '').trim();
    const email = normalizeEmail(b.email);
    const phone = normalizePhone(b.phone);
    const quoteDate = String(b.quoteDate ?? getLocalDateAndTime(getNow(db), biz.timeZone).dateStr).trim();
    const value = Number(b.value ?? 0);
    const status = (['open', 'replied', 'won', 'lost'].includes(b.status) ? b.status : 'open') as QuoteStatus;
    if (b.consent !== undefined && typeof b.consent !== 'boolean') return res.status(400).json({error:'Consent must be a boolean.'});
    const consent = b.consent === true;
    if (options.pilot && consent && !email) return res.status(400).json({error:'Email consent requires a valid email address.'});
    const preferred = ['email', 'sms', 'auto'].includes(b.preferredChannel) ? b.preferredChannel : 'auto';
    const notes = String(b.notes ?? '').trim();

    if (!name) {
      res.status(400).json({ error: 'Customer name is required.' });
      return;
    }
    if (!service) {
      res.status(400).json({ error: 'Service is required.' });
      return;
    }
    if (!email && !phone) {
      res.status(400).json({ error: 'Provide at least an email or phone number.' });
      return;
    }
    if (email && !isValidEmail(email)) {
      res.status(400).json({ error: 'Invalid email address.' });
      return;
    }
    if (phone && !isValidPhone(phone)) {
      res.status(400).json({ error: 'Invalid phone number.' });
      return;
    }
    if (!isValidDateYYYYMMDD(quoteDate)) {
      res.status(400).json({ error: 'Invalid quote date (use YYYY-MM-DD).' });
      return;
    }
    if (!Number.isFinite(value) || value < 0) {
      res.status(400).json({ error: 'Value must be a non-negative number.' });
      return;
    }

    const nowIso = getNowIso(db);
    const dedupKey = buildDedupKey(email, phone, quoteDate, service);
    const existing = (options.pilot && findDuplicateQuote(db,bizId,email,phone,quoteDate,service)) || db.prepare('SELECT id FROM quotes WHERE business_id = ? AND dedup_key = ?').get(bizId, dedupKey) as any;
    if (existing) {
      res.status(409).json({ error: 'A quote with this contact, date, and service already exists.' });
      return;
    }

    const info = db
      .prepare(`
        INSERT INTO quotes (
          business_id, name, phone, email, service, quote_date, value, status, consent,
          preferred_channel, dedup_key, notes, source, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)
      `)
      .run(bizId, name, phone, email, service, quoteDate, value, status, consent ? 1 : 0, preferred, dedupKey, notes, nowIso, nowIso);
    const quoteId = Number(info.lastInsertRowid);
    if (options.pilot) fireQuoteWorkflow(db,bizId,quoteId,'quote_created');
    logQuoteEvent(db, bizId, quoteId, 'manual_created', `Quote added manually (${status}, consent: ${consent ? 'yes' : 'no'})`, nowIso);
    res.status(201).json(mapQuoteRow(db.prepare('SELECT * FROM quotes WHERE id = ?').get(quoteId)));
  });

  app.put('/api/businesses/:id/quotes/:quoteId', (req, res) => {
    const bizId = Number(req.params.id);
    const quoteId = Number(req.params.quoteId);
    const existing = db.prepare(`SELECT * FROM ${quoteReadTable} WHERE id = ? AND business_id = ?`).get(quoteId, bizId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Quote not found.' });
      return;
    }
    const b = req.body ?? {};
    // Browser editors submit their original revision. Preserve compatibility with
    // older API callers that omit the token, but reject stale editor snapshots.
    if ('expectedVersion' in b) {
      if (typeof b.expectedVersion !== 'string') return res.status(400).json({error:'Invalid quote revision.'});
      if (b.expectedVersion !== quoteEditVersion(mapQuoteRow(existing))) {
        return res.status(409).json({error:'Quote changed while you were editing. Close and reopen it to review the latest details.'});
      }
    }
    if (options.pilot && (
      ['name','service','notes','quoteDate'].some(k => k in b && typeof b[k] !== 'string') ||
      ['email','phone'].some(k => k in b && b[k] !== null && typeof b[k] !== 'string') ||
      ('consent' in b && typeof b.consent !== 'boolean') ||
      ('value' in b && (typeof b.value !== 'number' || b.value > 100000000)) ||
      ['name','service'].some(k => typeof b[k] === 'string' && b[k].length > 200) ||
      (typeof b.notes === 'string' && b.notes.length > 10000) ||
      ['email','phone'].some(k => typeof b[k] === 'string' && b[k].length > 254)
    )) return res.status(400).json({error:'Invalid quote fields. Consent must be a boolean.'});
    const name = String(b.name ?? existing.name).trim();
    const service = String(b.service ?? existing.service).trim();
    const email = b.email !== undefined ? normalizeEmail(b.email) : existing.email;
    const phone = b.phone !== undefined ? normalizePhone(b.phone) : existing.phone;
    const value = b.value !== undefined ? Number(b.value) : existing.value;
    const status = (['open', 'replied', 'won', 'lost'].includes(b.status) ? b.status : existing.status) as QuoteStatus;
    if (b.consent !== undefined && typeof b.consent !== 'boolean') return res.status(400).json({error:'Consent must be a boolean.'});
    const consent = b.consent !== undefined ? b.consent : existing.consent === 1 && email === existing.email && phone === existing.phone;
    const preferred = ['email', 'sms', 'auto'].includes(b.preferredChannel) ? b.preferredChannel : existing.preferred_channel;
    const notes = b.notes !== undefined ? String(b.notes) : existing.notes ?? '';

    if (!name || !service || (!email && !phone) || (email && !isValidEmail(email)) || (phone && !isValidPhone(phone)) || !Number.isFinite(value) || value < 0) {
      res.status(400).json({ error: 'Invalid quote fields.' });
      return;
    }

    if (options.pilot && ((email && !isValidEmail(email)) ||
      (phone && !isValidPhone(phone)) || (consent && !email) ||
      ('quoteDate' in b && !isValidDateYYYYMMDD(b.quoteDate)))) {
      return res.status(400).json({error:'Provide valid contact details, email permission and quote date.'});
    }
    const quoteDate =
      b.quoteDate && isValidDateYYYYMMDD(String(b.quoteDate)) ? String(b.quoteDate) : existing.quote_date;
    let dedupKey=String(existing.dedup_key).startsWith('lead:') ? existing.dedup_key : buildDedupKey(email,phone,quoteDate,service);
    if (options.pilot) {
      dedupKey=db.prepare('SELECT 1 FROM pilot_leads WHERE business_id=? AND quote_id=?').get(bizId,quoteId) ? existing.dedup_key : buildDedupKey(email,phone,quoteDate,service);
      if (findDuplicateQuote(db,bizId,email,phone,quoteDate,service,quoteId) ||
        db.prepare('SELECT 1 FROM quotes WHERE business_id=? AND dedup_key=? AND id<>?').get(bizId,dedupKey,quoteId))
        return res.status(409).json({error:'A quote with this contact, date, and service already exists.'});
    } else if (db.prepare('SELECT 1 FROM quotes WHERE business_id=? AND dedup_key=? AND id<>?').get(bizId,dedupKey,quoteId)) {
      return res.status(409).json({error:'A quote with this contact, date, and service already exists.'});
    }
    const nowIso = getNowIso(db);
    db.prepare(`
      UPDATE quotes
      SET name = ?, phone = ?, email = ?, service = ?, quote_date = ?, value = ?, status = ?, consent = ?,
          preferred_channel = ?, notes = ?, dedup_key = ?, updated_at = ?
      WHERE id = ? AND business_id = ?
    `).run(name, phone, email, service, quoteDate, value, status, consent ? 1 : 0, preferred, notes, dedupKey, nowIso, quoteId, bizId);

    logQuoteEvent(db, bizId, quoteId, 'manual_updated', 'Quote details updated manually', nowIso);
    if (options.pilot && status!==existing.status) {
      if (status==='won') { emitPilotEvent(db,bizId,'won',{quoteId}); fireQuoteWorkflow(db,bizId,quoteId,'quote_won'); }
      if (status==='replied') { emitPilotEvent(db,bizId,'reply',{quoteId}); fireQuoteWorkflow(db,bizId,quoteId,'reply_received'); }
    }
    res.json(mapQuoteRow(db.prepare('SELECT * FROM quotes WHERE id = ?').get(quoteId)));
  });

  app.delete('/api/businesses/:id/quotes/:quoteId', (req, res) => {
    db.prepare('DELETE FROM quotes WHERE id = ? AND business_id = ?').run(
      Number(req.params.quoteId),
      Number(req.params.id)
    );
    res.json({ ok: true });
  });

  app.get('/api/businesses/:id/quotes/sample-csv', (req, res) => {
    const business=getBusinessById(db,Number(req.params.id));
    if(!business)return res.status(404).json({error:'Business not found.'});
    // Always available in a clean release. Real workspaces get a blank import
    // template, never fictional customer records from a local file.
    if(!options.pilot){
      const samplePath=path.resolve(process.cwd(),'data','sample-quotes.csv');
      if(fs.existsSync(samplePath)){res.set('Content-Disposition','attachment; filename="sample-quotes.csv"');return res.type('text/csv').send(fs.readFileSync(samplePath,'utf-8'));}
    }
    const example=business.isSample?'\r\nDemo import, ,template@example.test,Sample service,'+getLocalDateAndTime(new Date(),business.timeZone).dateStr+',250,open,no,email':'';
    res.set('Content-Disposition','attachment; filename="ledger-quote-template.csv"');
    res.set('Cache-Control','no-store');
    return res.type('text/csv').send(quoteCsvHeader+example+'\r\n');
  });

  app.get('/api/businesses/:id/quotes/export-csv', (req, res) => {
    const bizId = Number(req.params.id);
    const rows = db.prepare(`SELECT * FROM ${quoteReadTable} WHERE business_id = ? ORDER BY quote_date DESC, id DESC`).all(bizId) as any[];
    const headers = ['name', 'phone', 'email', 'service', 'quote date', 'value', 'status', 'consent', 'preferred channel', 'source', 'notes'];
    const lines = [
      headers.join(','),
      ...rows.map((r) =>
        [
          r.name,
          r.phone ?? '',
          r.email ?? '',
          r.service,
          r.quote_date,
          r.value,
          r.status,
          r.consent === 1 ? 'yes' : 'no',
          r.preferred_channel,
          r.source ?? 'manual',
          r.notes ?? '',
        ]
          .map(escapeCsvCell)
          .join(',')
      ),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="quotes-business-${bizId}.csv"`);
    res.send(lines.join('\n'));
  });

  app.post('/api/businesses/:id/quotes/import', (req, res) => {
    const id = Number(req.params.id);
    if (!getBusinessById(db, id)) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const csvText = String(req.body?.csvText ?? '');
    if (!csvText.trim()) {
      res.status(400).json({ error: 'CSV content is empty.' });
      return;
    }
    if(req.body?.preview!==undefined&&typeof req.body.preview!=='boolean')return res.status(400).json({error:'Preview flag must be boolean.'});
    const preview=req.body?.preview===true;
    // Preview uses the actual import's duplicate/validation logic, rolls back
    // all row changes, and skips workflow execution. Commit is transactional.
    if(!options.pilot&&!preview)return res.json(importQuotesFromCsv(db,id,csvText));
    res.set('Cache-Control','no-store');
    db.exec('BEGIN IMMEDIATE');
    try{
      const result=importQuotesFromCsv(db,id,csvText,{preview});
      db.exec(preview?'ROLLBACK':'COMMIT');
      res.json(result);
    }catch{
      db.exec('ROLLBACK');
      res.status(400).json({error:'Import could not be completed. No changes were saved.'});
    }
  });

  app.get('/api/businesses/:id/quotes/:quoteId/history', (req, res) => {
    const bizId = Number(req.params.id);
    const quoteId = Number(req.params.quoteId);
    const events = db
      .prepare(`
        SELECT id, business_id AS businessId, quote_id AS quoteId, event_type AS eventType,
               summary, details, created_at AS createdAt
        FROM quote_events
        WHERE business_id = ? AND quote_id = ?
        ORDER BY id DESC
      `)
      .all(bizId, quoteId);
    res.json(events);
  });

  app.post('/api/businesses/:id/quotes/:quoteId/status', (req, res) => {
    const bizId = Number(req.params.id);
    const quoteId = Number(req.params.quoteId);
    const status = String(req.body?.status ?? '') as QuoteStatus;
    if (!['open', 'replied', 'won', 'lost'].includes(status)) {
      res.status(400).json({ error: 'Invalid status. Use open, replied, won, or lost.' });
      return;
    }
    const existing = db.prepare(`SELECT * FROM ${quoteReadTable} WHERE id = ? AND business_id = ?`).get(quoteId, bizId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Quote not found.' });
      return;
    }
    const nowIso = getNowIso(db);
    db.prepare('UPDATE quotes SET status = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
      status,
      nowIso,
      quoteId,
      bizId
    );
    logQuoteEvent(db, bizId, quoteId, `status_${status}`, `Status changed from ${existing.status} to ${status}`, nowIso);
    if (options.pilot && status==='won' && existing.status!=='won') { emitPilotEvent(db,bizId,'won',{quoteId}); fireQuoteWorkflow(db,bizId,quoteId,'quote_won'); }
    if (options.pilot && status==='replied' && existing.status!=='replied') {
      emitPilotEvent(db,bizId,'reply',{quoteId}); fireQuoteWorkflow(db,bizId,quoteId,'reply_received');
    }
    res.json(mapQuoteRow(db.prepare('SELECT * FROM quotes WHERE id = ?').get(quoteId) as any));
  });

  app.post('/api/businesses/:id/quotes/:quoteId/simulate-reply', async (req, res) => {
    const bizId = Number(req.params.id);
    const quoteId = Number(req.params.quoteId);
    const message = String(req.body?.message ?? 'Thanks, please call me tomorrow afternoon.').trim();
    const channel: MessageChannel | undefined =
      req.body?.channel === 'sms' ? 'sms' : req.body?.channel === 'email' ? 'email' : undefined;
    try {
      const outcome = await processInboundReply(db, {
        businessId: bizId,
        quoteId,
        message,
        channel,
        source: 'ui_simulator',
      });
      res.json(outcome);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Quote not found.' });
    }
  });

  app.post('/api/businesses/:id/quotes/:quoteId/simulate-stop', (req, res) => {
    const bizId = Number(req.params.id);
    const quoteId = Number(req.params.quoteId);
    const message = String(req.body?.message ?? 'STOP').trim();
    try {
      const nowIso = getNowIso(db);
      applyStopOptOut(db, bizId, quoteId, message, nowIso);
      const quote = mapQuoteRow(db.prepare('SELECT * FROM quotes WHERE id = ?').get(quoteId));
      logConversationMessage(db, {
        businessId: bizId,
        quoteId,
        direction: 'inbound_reply',
        channel: quote.phone ? 'sms' : 'email',
        sender: quote.phone ?? quote.email ?? quote.name,
        recipient: 'Business',
        subject: null,
        body: message,
        deliveryMode: 'mock',
        status: 'received',
        createdAt: nowIso,
      });
      res.json({ optOut: true, quote });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Quote not found.' });
    }
  });

  // ------------------------------------------------------------------
  // OUTBOX (Follow-ups + Auto-Replies + Manual Replies)
  // ------------------------------------------------------------------
  app.get('/api/businesses/:id/outbox', (req, res) => {
    const id = Number(req.params.id);
    const typeFilter = typeof req.query.type === 'string' ? req.query.type : 'all';

    const followUpRows = db
      .prepare(`
        SELECT o.*, q.name AS quote_name
        FROM outbox_messages o
        JOIN quotes q ON q.id = o.quote_id
        WHERE o.business_id = ?
        ORDER BY o.id DESC
        LIMIT 200
      `)
      .all(id) as any[];

    const followUps: OutboxMessage[] = followUpRows.map((r) => ({
      id: r.id,
      businessId: r.business_id,
      quoteId: r.quote_id,
      quoteName: r.quote_name,
      stepNumber: r.step_number,
      messageType: 'followup',
      deliveryMode: ['resend','smtp','n8n'].includes(r.delivery_mode) ? r.delivery_mode : 'mock',
      channel: r.channel,
      recipient: r.recipient,
      subject: r.subject,
      body: r.body,
      status: r.status,
      attemptCount: r.attempt_count,
      maxAttempts: r.max_attempts,
      nextRetryAt: r.next_retry_at,
      errorReason: r.error_reason,
      sentAt: r.sent_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));

    const replyRows = db
      .prepare(`
        SELECT cm.*, q.name AS quote_name
        FROM conversation_messages cm
        JOIN quotes q ON q.id = cm.quote_id
        WHERE cm.business_id = ? AND cm.direction IN ('outbound_auto_reply', 'outbound_manual')
        ORDER BY cm.id DESC
        LIMIT 100
      `)
      .all(id) as any[];

    const replies: OutboxMessage[] = replyRows.map((r) => ({
      id: 1_000_000 + r.id,
      businessId: r.business_id,
      quoteId: r.quote_id,
      quoteName: r.quote_name,
      stepNumber: null,
      messageType: r.direction === 'outbound_auto_reply' ? 'auto_reply' : 'manual',
      deliveryMode: ['resend','smtp','n8n'].includes(r.delivery_mode) ? r.delivery_mode : 'mock',
      channel: r.channel,
      recipient: r.recipient,
      subject: r.subject,
      body: r.body,
      status: r.status === 'failed' ? 'failed' : r.status === 'blocked' ? 'blocked' : 'sent',
      attemptCount: 1,
      maxAttempts: 1,
      nextRetryAt: null,
      errorReason: null,
      sentAt: r.status === 'sent' ? r.created_at : null,
      createdAt: r.created_at,
      updatedAt: r.created_at,
    }));

    let merged = [...followUps, ...replies];
    if (typeFilter === 'followup' || typeFilter === 'auto_reply' || typeFilter === 'manual') {
      merged = merged.filter((m) => m.messageType === typeFilter);
    }
    merged.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    res.json(merged.slice(0, 200));
  });

  app.get('/api/businesses/:id/suppressions', (req, res) => {
    const id = Number(req.params.id);
    const rows = db
      .prepare(`
        SELECT id, business_id AS businessId, contact_type AS contactType,
               contact_value AS contactValue, reason, created_at AS createdAt
        FROM suppressions
        WHERE business_id = ?
        ORDER BY id DESC
      `)
      .all(id);
    res.json(rows);
  });

  app.post('/api/businesses/:id/alerts/:alertId/resolve', (req, res) => {
    const bizId = Number(req.params.id);
    const alertId = Number(req.params.alertId);
    db.prepare(`UPDATE alerts SET is_resolved = 1, resolved_at = ? WHERE id = ? AND business_id = ?`).run(
      getNowIso(db),
      alertId,
      bizId
    );
    res.json({ ok: true });
  });

  // ------------------------------------------------------------------
  // MONTHLY REPORT (+ CSV export)
  // ------------------------------------------------------------------
  const buildReport = (id: number, monthParam?: string): MonthlyReport | null => {
    const biz = getBusinessById(db, id);
    if (!biz) return null;
    const now = getNow(db);
    const defaultMonth = getLocalDateAndTime(now, biz.timeZone).monthStr;
    const month = monthParam && /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : defaultMonth;

    const sentRows = db
      .prepare(`SELECT quote_id, sent_at FROM outbox_messages WHERE business_id = ? AND status = 'sent' AND sent_at IS NOT NULL`)
      .all(id) as Array<{ quote_id: number; sent_at: string }>;

    const chasedQuoteIds = new Set<number>();
    let messagesSent = 0;
    for (const row of sentRows) {
      if (getLocalDateAndTime(new Date(row.sent_at), biz.timeZone).monthStr === month) {
        chasedQuoteIds.add(row.quote_id);
        messagesSent++;
      }
    }

    const autoReplyRows = db
      .prepare(`SELECT created_at FROM conversation_messages WHERE business_id = ? AND direction = 'outbound_auto_reply' AND status = 'sent'`)
      .all(id) as Array<{ created_at: string }>;
    let autoRepliesSent = 0;
    for (const r of autoReplyRows) {
      if (getLocalDateAndTime(new Date(r.created_at), biz.timeZone).monthStr === month) {
        autoRepliesSent++;
      }
    }

    const replyRows = db
      .prepare(`SELECT DISTINCT quote_id, created_at FROM quote_events WHERE business_id = ? AND event_type IN ('reply_received','customer_replied')`)
      .all(id) as Array<{ quote_id: number; created_at: string }>;
    const repliedQuoteIds = new Set<number>();
    for (const r of replyRows) {
      if (getLocalDateAndTime(new Date(r.created_at), biz.timeZone).monthStr === month) {
        repliedQuoteIds.add(r.quote_id);
      }
    }

    const optOutRows = db
      .prepare(`SELECT quote_id, created_at FROM quote_events WHERE business_id = ? AND event_type = 'opt_out_stop'`)
      .all(id) as Array<{ quote_id: number; created_at: string }>;
    let optOuts = 0;
    for (const r of optOutRows) {
      if (getLocalDateAndTime(new Date(r.created_at), biz.timeZone).monthStr === month) {
        optOuts++;
      }
    }

    const quoteRows = db
      .prepare(`SELECT id, status, value, quote_date, updated_at FROM ${quoteReadTable} WHERE business_id = ?`)
      .all(id) as Array<{ id: number; status: string; value: number; quote_date: string; updated_at: string }>;

    let jobsWon = 0;
    let valueWon = 0;
    let jobsLost = 0;
    for (const q of quoteRows) {
      const updatedMonth = getLocalDateAndTime(new Date(q.updated_at), biz.timeZone).monthStr;
      if (q.status === 'won' && updatedMonth === month) {
        jobsWon++;
        valueWon += Number(q.value ?? 0);
      } else if (q.status === 'lost' && updatedMonth === month) {
        jobsLost++;
      }
    }

    return {
      businessId: id,
      month,
      quotesChased: chasedQuoteIds.size,
      messagesSent,
      autoRepliesSent,
      replies: repliedQuoteIds.size,
      jobsWon,
      valueWon,
      jobsLost,
      optOuts,
    };
  };

  app.get('/api/businesses/:id/report', (req, res) => {
    const report = buildReport(Number(req.params.id), typeof req.query.month === 'string' ? req.query.month : undefined);
    if (!report) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    res.json(report);
  });

  app.get('/api/businesses/:id/report/export-csv', (req, res) => {
    const report = buildReport(Number(req.params.id), typeof req.query.month === 'string' ? req.query.month : undefined);
    if (!report) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    const csv = [
      'month,quotes_chased,follow_up_messages_sent,auto_replies_sent,replies,jobs_won,value_won,jobs_lost,opt_outs',
      [
        report.month,
        report.quotesChased,
        report.messagesSent,
        report.autoRepliesSent,
        report.replies,
        report.jobsWon,
        report.valueWon,
        report.jobsLost,
        report.optOuts,
      ].join(','),
    ].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="report-${report.month}.csv"`);
    res.send(csv);
  });

  if (options.pilot) {
    app.use('/api',(_req,res)=>res.status(404).json({error:'Endpoint not found.'}));
    app.use((err:unknown,_req:express.Request,res:express.Response,next:express.NextFunction)=>{
      if (res.headersSent) return next(err);
      const status=typeof (err as any)?.status==='number' && (err as any).status>=400 && (err as any).status<500 ? (err as any).status : 500;
      console.error('[pilot request]',res.locals.requestId,'status',status);
      return res.status(status).json({error:status===400?'Invalid request.':'Request could not be completed.',requestId:res.locals.requestId});
    });
  }

  // Serve built client in production
  const clientDist = path.resolve(process.cwd(), 'dist', 'client');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return app;
}
