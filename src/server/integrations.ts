import { isPilot } from './pilot-mode.js';
import type { BusinessIntegration, IntegrationProvider } from '../shared/types.js';
import type { AppDatabase } from './db.js';
import {
  ensureBusinessAutomationConfig,
  ensureDefaultIntegrations,
  logAutomationEvent,
} from './db.js';
import { signWebhookPayload } from './n8n.js';
import { getNowIso } from './time.js';

export const INTEGRATION_PROVIDERS: Array<{
  provider: IntegrationProvider;
  name: string;
  freeTier: string;
  placeholderUrl: string;
  shortHint: string;
}> = [
  {
    provider: 'zapier',
    name: 'Zapier',
    freeTier: 'Free: 100 tasks / month',
    placeholderUrl: 'https://hooks.zapier.com/hooks/catch/123456/abcdef/',
    shortHint: 'Create a Zap -> Trigger: Webhooks by Zapier -> Catch Hook -> paste URL here.',
  },
  {
    provider: 'make',
    name: 'Make.com',
    freeTier: 'Free: 1,000 ops / month',
    placeholderUrl: 'https://hook.eu1.make.com/xxxxxxxxxxxxxxxx',
    shortHint: 'Create a Scenario -> Webhooks -> Custom Webhook -> paste URL here.',
  },
  {
    provider: 'n8n',
    name: 'n8n',
    freeTier: 'Free forever (self-hosted)',
    placeholderUrl: 'http://localhost:5678/webhook/ledger-outbound',
    shortHint: 'Import any of the 5 free JSON workflows below and paste your Webhook URL.',
  },
  {
    provider: 'ifttt',
    name: 'IFTTT',
    freeTier: 'Free tier included',
    placeholderUrl: 'https://maker.ifttt.com/trigger/ledger_event/with/key/YOUR_KEY',
    shortHint: 'Use Webhooks -> Receive a web request to trigger emails, sheets, or alerts.',
  },
  {
    provider: 'pipedream',
    name: 'Pipedream',
    freeTier: 'Free credits every month',
    placeholderUrl: 'https://eo12345.m.pipedream.net',
    shortHint: 'Create a workflow -> New HTTP / Webhook trigger -> paste URL here.',
  },
  {
    provider: 'webhook',
    name: 'Any Webhook / Google Sheets',
    freeTier: '100% Free',
    placeholderUrl: 'https://script.google.com/macros/s/.../exec',
    shortHint: 'Connect Pabbly, Activepieces, Google Apps Script, Slack, or Discord webhooks.',
  },
];

export const ALL_INTEGRATION_EVENTS = [
  'followup_sent',
  'auto_reply_sent',
  'inbound_reply',
  'quote_created',
  'quote_won',
  'send_failed',
  'opt_out',
] as const;

export function mapIntegrationRow(row: any): BusinessIntegration {
  let events: string[] = [...ALL_INTEGRATION_EVENTS];
  try {
    const parsed = JSON.parse(row.events_json);
    if (Array.isArray(parsed)) events = parsed.map(String);
  } catch {
    events = [...ALL_INTEGRATION_EVENTS];
  }
  return {
    id: row.id,
    businessId: row.business_id,
    provider: row.provider,
    label: row.label,
    webhookUrl: row.webhook_url ?? '',
    isEnabled: row.is_enabled === 1,
    events,
    lastTriggeredAt: row.last_triggered_at ?? null,
    lastStatus: row.last_status ?? null,
    lastError: row.last_error ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listIntegrations(db: AppDatabase, businessId: number): BusinessIntegration[] {
  ensureDefaultIntegrations(db, businessId, getNowIso(db));
  const rows = db
    .prepare('SELECT * FROM business_integrations WHERE business_id = ? ORDER BY id ASC')
    .all(businessId) as any[];
  return rows.map(mapIntegrationRow);
}

export function updateIntegration(
  db: AppDatabase,
  businessId: number,
  provider: IntegrationProvider,
  patch: { webhookUrl?: string; isEnabled?: boolean; events?: string[]; label?: string }
): BusinessIntegration {
  ensureDefaultIntegrations(db, businessId, getNowIso(db));
  const existingRow = db
    .prepare('SELECT * FROM business_integrations WHERE business_id = ? AND provider = ?')
    .get(businessId, provider) as any;
  if (!existingRow) throw new Error('Integration provider not found.');
  const existing = mapIntegrationRow(existingRow);
  const nowIso = getNowIso(db);

  const nextUrl = patch.webhookUrl !== undefined ? patch.webhookUrl.trim() : existing.webhookUrl;
  const nextEnabled = patch.isEnabled !== undefined ? patch.isEnabled : existing.isEnabled;
  const nextEvents = Array.isArray(patch.events) && patch.events.length > 0 ? patch.events : existing.events;
  const nextLabel = patch.label ? patch.label.trim() : existing.label;

  db.prepare(`
    UPDATE business_integrations
    SET label = ?, webhook_url = ?, is_enabled = ?, events_json = ?, updated_at = ?
    WHERE business_id = ? AND provider = ?
  `).run(nextLabel, nextUrl, nextEnabled ? 1 : 0, JSON.stringify(nextEvents), nowIso, businessId, provider);

  return mapIntegrationRow(
    db.prepare('SELECT * FROM business_integrations WHERE business_id = ? AND provider = ?').get(businessId, provider)
  );
}

/**
 * Broadcasts a flat, Zapier/Make/IFTTT-friendly JSON payload to every enabled
 * integration subscribed to this event.
 */
export async function dispatchToIntegration(
  db: AppDatabase,
  integration: BusinessIntegration,
  eventName: string,
  flatPayload: Record<string, unknown>,
  quoteId?: number | null
): Promise<{ ok: boolean; status: number | null; latencyMs: number; error: string | null }> {
  const nowIso = getNowIso(db);
  const url = integration.webhookUrl.trim();
  if (!url) {
    return { ok: false, status: null, latencyMs: 0, error: 'Webhook URL is empty.' };
  }

  const cfg = ensureBusinessAutomationConfig(db, integration.businessId, nowIso);
  const bodyJson = JSON.stringify({ event: eventName, timestamp: nowIso, ...flatPayload });
  const sig = signWebhookPayload(bodyJson, cfg.n8nInboundSecret);
  const started = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(2000, cfg.n8nTimeoutMs || 5000));

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ledger-Event': eventName,
        'X-Ledger-Provider': integration.provider,
        'X-Ledger-Secret': cfg.n8nInboundSecret,
        'X-Ledger-Signature': `sha256=${sig}`,
      },
      body: bodyJson,
      signal: controller.signal,
    });
    const latencyMs = Date.now() - started;
    const responseText = (await res.text().catch(() => '')).slice(0, 1000);
    const ok = res.ok;
    const errText = ok ? null : `HTTP ${res.status}`;

    db.prepare(`
      UPDATE business_integrations
      SET last_triggered_at = ?, last_status = ?, last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(nowIso, ok ? 'delivered' : 'failed', errText, nowIso, integration.id);

    logAutomationEvent(db, {
      businessId: integration.businessId,
      quoteId: quoteId ?? null,
      direction: 'outbound',
      eventType: `${integration.provider}:${eventName}`,
      targetUrl: url,
      requestPayload: { event: eventName, timestamp: nowIso, ...flatPayload },
      responseStatus: res.status,
      responseBody: responseText,
      latencyMs,
      status: ok ? 'delivered' : 'failed',
      errorMessage: errText,
      createdAt: nowIso,
    });

    return { ok, status: res.status, latencyMs, error: errText };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const errMsg = err instanceof Error ? (err.name === 'AbortError' ? 'Timed out' : err.message) : String(err);
    db.prepare(`
      UPDATE business_integrations
      SET last_triggered_at = ?, last_status = 'failed', last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(nowIso, errMsg, nowIso, integration.id);

    logAutomationEvent(db, {
      businessId: integration.businessId,
      quoteId: quoteId ?? null,
      direction: 'outbound',
      eventType: `${integration.provider}:${eventName}`,
      targetUrl: url,
      requestPayload: { event: eventName, timestamp: nowIso, ...flatPayload },
      latencyMs,
      status: 'failed',
      errorMessage: errMsg,
      createdAt: nowIso,
    });

    return { ok: false, status: null, latencyMs, error: errMsg };
  } finally {
    clearTimeout(timeout);
  }
}

export async function broadcastIntegrationEvent(
  db: AppDatabase,
  businessId: number,
  eventName: string,
  flatPayload: Record<string, unknown>,
  quoteId?: number | null
): Promise<number> {
  if (isPilot(db)) return 0;
  const integrations = listIntegrations(db, businessId).filter(
    (i) => i.isEnabled && i.webhookUrl.trim().length > 0 && i.events.includes(eventName)
  );
  if (integrations.length === 0) return 0;

  let delivered = 0;
  for (const integ of integrations) {
    const res = await dispatchToIntegration(db, integ, eventName, flatPayload, quoteId);
    if (res.ok) delivered++;
  }
  return delivered;
}

export function buildGoogleSheetsAppsScript(origin: string, businessId: number, secret: string): string {
  return `// Paste into Google Sheets -> Extensions -> Apps Script (100% Free)
// Adds a menu item "Send Rows to Ledger" to push new quotes automatically.
const LEDGER_URL = '${origin}/api/integrations/webhook/${businessId}/action?secret=${secret}';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Ledger')
    .addItem('Send Selected Row to Ledger', 'sendSelectedRow')
    .addToUi();
}

function sendSelectedRow() {
  const sheet = SpreadsheetApp.getActiveSheet();
  const row = sheet.getActiveRange().getRow();
  const vals = sheet.getRange(row, 1, 1, 8).getValues()[0];
  const payload = {
    action: 'create_quote',
    name: vals[0],
    phone: vals[1],
    email: vals[2],
    service: vals[3],
    quoteDate: vals[4] || new Date().toISOString().slice(0, 10),
    value: Number(vals[5] || 0),
    consent: String(vals[6] || 'yes').toLowerCase() === 'yes',
    preferredChannel: String(vals[7] || 'auto').toLowerCase()
  };
  UrlFetchApp.fetch(LEDGER_URL, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload)
  });
  SpreadsheetApp.getActive().toast('Sent quote to Ledger!');
}`;
}


