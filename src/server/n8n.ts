import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BusinessAutomationConfig, N8nWorkflowMeta } from '../shared/types.js';
import type { AppDatabase } from './db.js';
import { ensureBusinessAutomationConfig, logAutomationEvent } from './db.js';
import { getNowIso } from './time.js';

export interface WebhookDispatchResult {
  ok: boolean;
  status: 'delivered' | 'failed' | 'simulated';
  httpStatus: number | null;
  responseBody: string | null;
  latencyMs: number;
  errorMessage: string | null;
}

export const N8N_WORKFLOW_CATALOG: N8nWorkflowMeta[] = [
  {
    id: '01-scheduled-followup-dispatcher',
    filename: '01-scheduled-followup-dispatcher.json',
    name: 'Scheduled Follow-Up Dispatcher',
    description:
      'Runs every 15 minutes in n8n and calls Ledger /api/webhooks/n8n/scheduler-tick to trigger due follow-ups and retries.',
    triggerType: 'Schedule Trigger (15 min)',
    direction: 'n8n -> Ledger',
  },
  {
    id: '02-outbound-message-router',
    filename: '02-outbound-message-router.json',
    name: 'Outbound Email & SMS Router',
    description:
      'Receives follow-up and auto-reply webhooks from Ledger, branches by channel (Email vs SMS), and posts delivery status back.',
    triggerType: 'Webhook (/webhook/ledger-outbound)',
    direction: 'Bidirectional',
  },
  {
    id: '03-inbound-reply-auto-responder',
    filename: '03-inbound-reply-auto-responder.json',
    name: 'Inbound Reply & Auto-Responder',
    description:
      'Captures customer email/SMS replies, forwards them to Ledger to evaluate Auto-Reply Rules + STOP, and routes the generated auto-reply.',
    triggerType: 'Webhook (swappable w/ Gmail or Twilio)',
    direction: 'Bidirectional',
  },
  {
    id: '04-quote-intake-sync',
    filename: '04-quote-intake-sync.json',
    name: 'Quote Intake Sync (Forms / Sheets -> Ledger)',
    description:
      'Accepts new quotes from web forms, Tally, or Google Sheets, normalizes fields, and upserts them into Ledger via signed webhook.',
    triggerType: 'Webhook (/webhook/new-quote)',
    direction: 'n8n -> Ledger',
  },
  {
    id: '05-owner-alerts-digest',
    filename: '05-owner-alerts-digest.json',
    name: 'Owner Alerts Router (Replies / Failures / STOP)',
    description:
      'Receives alert events from Ledger and routes replies needing action, permanent send failures, and STOP opt-outs to email/Slack.',
    triggerType: 'Webhook (/webhook/ledger-alert)',
    direction: 'Ledger -> n8n',
  },
];

export function signWebhookPayload(payloadJson: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payloadJson).digest('hex');
}

export function verifyN8nRequest(
  rawBody: string,
  headers: Record<string, string | string[] | undefined>,
  secret: string
): boolean {
  if (!secret) return false;
  const providedSecret = headers['x-ledger-secret'];
  const providedSig = headers['x-ledger-signature'];

  if (typeof providedSecret === 'string' && providedSecret.length > 0) {
    const a = Buffer.from(providedSecret.trim(), 'utf-8');
    const b = Buffer.from(secret.trim(), 'utf-8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }

  if (typeof providedSig === 'string' && providedSig.length > 0) {
    const cleanSig = providedSig.replace(/^sha256=/i, '').trim();
    const expected = signWebhookPayload(rawBody, secret);
    const a = Buffer.from(cleanSig, 'utf-8');
    const b = Buffer.from(expected, 'utf-8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }

  return false;
}

export function getAutomationConfig(db: AppDatabase, businessId: number): BusinessAutomationConfig {
  return ensureBusinessAutomationConfig(db, businessId, getNowIso(db));
}

export async function dispatchN8nWebhook(
  db: AppDatabase,
  params: {
    businessId: number;
    quoteId?: number | null;
    eventType: string;
    targetUrl: string;
    payload: Record<string, unknown>;
    forceSend?: boolean;
  }
): Promise<WebhookDispatchResult> {
  const config = getAutomationConfig(db, params.businessId);
  const nowIso = getNowIso(db);
  const url = (params.targetUrl || '').trim();

  if (!params.forceSend && (!config.n8nEnabled || config.deliveryMode !== 'n8n')) {
    logAutomationEvent(db, {
      businessId: params.businessId,
      quoteId: params.quoteId ?? null,
      direction: 'outbound',
      eventType: params.eventType,
      targetUrl: url || null,
      requestPayload: params.payload,
      responseStatus: null,
      responseBody: 'Skipped live HTTP dispatch (running in local mock mode).',
      latencyMs: 0,
      status: 'simulated',
      createdAt: nowIso,
    });
    return {
      ok: true,
      status: 'simulated',
      httpStatus: null,
      responseBody: 'Simulated in local mock mode',
      latencyMs: 0,
      errorMessage: null,
    };
  }

  if (!url) {
    const errorMessage = `No n8n webhook URL configured for "${params.eventType}".`;
    logAutomationEvent(db, {
      businessId: params.businessId,
      quoteId: params.quoteId ?? null,
      direction: 'outbound',
      eventType: params.eventType,
      targetUrl: null,
      requestPayload: params.payload,
      status: 'failed',
      errorMessage,
      createdAt: nowIso,
    });
    return {
      ok: false,
      status: 'failed',
      httpStatus: null,
      responseBody: null,
      latencyMs: 0,
      errorMessage,
    };
  }

  const bodyJson = JSON.stringify(params.payload);
  const signature = signWebhookPayload(bodyJson, config.n8nInboundSecret);
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, config.n8nTimeoutMs || 5000));

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ledger-Event': params.eventType,
        'X-Ledger-Business-Id': String(params.businessId),
        'X-Ledger-Secret': config.n8nInboundSecret,
        'X-Ledger-Signature': `sha256=${signature}`,
      },
      body: bodyJson,
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;
    const responseText = (await res.text().catch(() => '')).slice(0, 2000);
    const ok = res.ok;

    logAutomationEvent(db, {
      businessId: params.businessId,
      quoteId: params.quoteId ?? null,
      direction: 'outbound',
      eventType: params.eventType,
      targetUrl: url,
      requestPayload: params.payload,
      responseStatus: res.status,
      responseBody: responseText,
      latencyMs,
      status: ok ? 'delivered' : 'failed',
      errorMessage: ok ? null : `Webhook returned HTTP ${res.status}`,
      createdAt: nowIso,
    });

    return {
      ok,
      status: ok ? 'delivered' : 'failed',
      httpStatus: res.status,
      responseBody: responseText,
      latencyMs,
      errorMessage: ok ? null : `Webhook returned HTTP ${res.status}`,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const errorMessage =
      err instanceof Error
        ? err.name === 'AbortError'
          ? `Webhook timed out after ${config.n8nTimeoutMs}ms`
          : err.message
        : String(err);

    logAutomationEvent(db, {
      businessId: params.businessId,
      quoteId: params.quoteId ?? null,
      direction: 'outbound',
      eventType: params.eventType,
      targetUrl: url,
      requestPayload: params.payload,
      responseStatus: null,
      responseBody: null,
      latencyMs,
      status: 'failed',
      errorMessage,
      createdAt: nowIso,
    });

    return {
      ok: false,
      status: 'failed',
      httpStatus: null,
      responseBody: null,
      latencyMs,
      errorMessage,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function getN8nWorkflowFileContent(workflowId: string): { filename: string; content: string } | null {
  const meta = N8N_WORKFLOW_CATALOG.find((w) => w.id === workflowId);
  if (!meta) return null;
  const filePath = path.resolve(process.cwd(), 'n8n', 'workflows', meta.filename);
  if (!fs.existsSync(filePath)) return null;
  return {
    filename: meta.filename,
    content: fs.readFileSync(filePath, 'utf-8'),
  };
}
