import type { AppDatabase } from './db.js';
import { decryptSecret, encryptSecret, iso } from './pilot-core.js';

export function initPilotZapier(db: AppDatabase) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS pilot_zapier_config (' +
      'business_id INTEGER PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE, ' +
      'mcp_url_enc TEXT, ' +
      'mcp_enabled INTEGER NOT NULL DEFAULT 0, ' +
      "chatbot_url TEXT NOT NULL DEFAULT '', " +
      'updated_at TEXT NOT NULL);'
  );
}

export function isValidZapierMcpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      u.hostname.toLowerCase() === 'mcp.zapier.com'
    );
  } catch {
    return false;
  }
}

export function isValidZapierChatbotUrl(raw: string): boolean {
  if (!raw) return true;
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      (host === 'zapier.com' || host.endsWith('.zapier.app'))
    );
  } catch {
    return false;
  }
}

export function getZapierConfig(db: AppDatabase, businessId: number) {
  initPilotZapier(db);
  const row = db
    .prepare('SELECT mcp_url_enc, mcp_enabled, chatbot_url, updated_at FROM pilot_zapier_config WHERE business_id=?')
    .get(businessId) as { mcp_url_enc?: string | null; mcp_enabled?: number; chatbot_url?: string; updated_at?: string } | undefined;

  return {
    mcpConfigured: Boolean(row?.mcp_url_enc),
    mcpEnabled: Boolean(row?.mcp_enabled && row?.mcp_url_enc),
    chatbotUrl: row?.chatbot_url || '',
    updatedAt: row?.updated_at || null,
  };
}

export function saveZapierConfig(
  db: AppDatabase,
  businessId: number,
  body: { mcpUrl?: string; mcpEnabled?: boolean; chatbotUrl?: string }
) {
  initPilotZapier(db);
  const existing = db
    .prepare('SELECT mcp_url_enc, mcp_enabled, chatbot_url FROM pilot_zapier_config WHERE business_id=?')
    .get(businessId) as { mcp_url_enc?: string | null; mcp_enabled?: number; chatbot_url?: string } | undefined;

  let mcpUrlEnc = existing?.mcp_url_enc ?? null;
  if (typeof body.mcpUrl === 'string') {
    const trimmed = body.mcpUrl.trim();
    if (!trimmed) {
      mcpUrlEnc = null;
    } else {
      if (!isValidZapierMcpUrl(trimmed)) {
        return {
          status: 400,
          body: { error: 'MCP Server URL must be an HTTPS URL on mcp.zapier.com.' },
        };
      }
      try {
        mcpUrlEnc = encryptSecret(trimmed);
      } catch {
        return { status: 500, body: { error: 'Server master key is required to store the MCP URL securely.' } };
      }
    }
  }

  let chatbotUrl = existing?.chatbot_url ?? '';
  if (typeof body.chatbotUrl === 'string') {
    const trimmed = body.chatbotUrl.trim();
    if (!isValidZapierChatbotUrl(trimmed)) {
      return {
        status: 400,
        body: { error: 'Chatbot URL must be an HTTPS URL on *.zapier.app or zapier.com.' },
      };
    }
    chatbotUrl = trimmed;
  }

  const mcpEnabled =
    mcpUrlEnc === null
      ? 0
      : typeof body.mcpEnabled === 'boolean'
      ? Number(body.mcpEnabled)
      : Number(existing?.mcp_enabled ?? 1);

  db.prepare(
    'INSERT INTO pilot_zapier_config(business_id,mcp_url_enc,mcp_enabled,chatbot_url,updated_at) VALUES (?,?,?,?,?) ' +
      'ON CONFLICT(business_id) DO UPDATE SET mcp_url_enc=excluded.mcp_url_enc, mcp_enabled=excluded.mcp_enabled, chatbot_url=excluded.chatbot_url, updated_at=excluded.updated_at'
  ).run(businessId, mcpUrlEnc, mcpEnabled, chatbotUrl, iso());

  return { status: 200, body: getZapierConfig(db, businessId) };
}

function getDecryptedMcpUrl(db: AppDatabase, businessId: number): string | null {
  initPilotZapier(db);
  const row = db
    .prepare('SELECT mcp_url_enc, mcp_enabled FROM pilot_zapier_config WHERE business_id=?')
    .get(businessId) as { mcp_url_enc?: string | null; mcp_enabled?: number } | undefined;
  if (!row?.mcp_url_enc || !row.mcp_enabled) return null;
  try {
    const url = decryptSecret(row.mcp_url_enc);
    return isValidZapierMcpUrl(url) ? url : null;
  } catch {
    return null;
  }
}

async function mcpRpc(url: string, method: string, params: Record<string, unknown>, send: typeof fetch = fetch) {
  const response = await send(url, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method,
      params,
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error(`Zapier MCP returned HTTP ${response.status}.`);
  }

  const contentType = response.headers.get('content-type') || '';
  const raw = await response.text();
  if (contentType.includes('text/event-stream')) {
    const dataLine = raw
      .split(/\r?\n/)
      .find((line) => line.startsWith('data:'));
    if (!dataLine) throw new Error('Invalid SSE response from Zapier MCP.');
    return JSON.parse(dataLine.slice(5).trim());
  }
  return JSON.parse(raw);
}

export async function listZapierMcpTools(db: AppDatabase, businessId: number, send: typeof fetch = fetch) {
  const url = getDecryptedMcpUrl(db, businessId);
  if (!url) {
    return { status: 400, body: { error: 'Connect and enable a Zapier MCP Server URL first.' } };
  }
  try {
    const rpc = await mcpRpc(url, 'tools/list', {}, send);
    if (rpc.error) {
      return { status: 502, body: { error: 'Zapier MCP reported an error. Review the tool connection.' } };
    }
    const tools = Array.isArray(rpc.result?.tools)
      ? rpc.result.tools.map((t: any) => ({
          name: String(t.name || ''),
          description: String(t.description || '').slice(0, 300),
        }))
      : [];
    return { status: 200, body: { tools } };
  } catch (err) {
    return {
      status: 502,
      body: { error: 'Unable to reach Zapier MCP. Check the connection securely.' },
    };
  }
}

export async function callZapierMcpTool(
  db: AppDatabase,
  businessId: number,
  toolName: string,
  args: Record<string, unknown>,
  send: typeof fetch = fetch
) {
  const url = getDecryptedMcpUrl(db, businessId);
  if (!url) {
    return { status: 400, body: { error: 'Connect and enable a Zapier MCP Server URL first.' } };
  }
  const cleanName = String(toolName || '').trim();
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(cleanName)) {
    return { status: 400, body: { error: 'Invalid tool name.' } };
  }
  try {
    const rpc = await mcpRpc(url, 'tools/call', { name: cleanName, arguments: args || {} }, send);
    if (rpc.error) {
      return { status: 502, body: { error: 'Zapier tool reported an error. Review the tool connection.' } };
    }
    return { status: 200, body: { tool: cleanName, result: rpc.result ?? null } };
  } catch (err) {
    return {
      status: 502,
      body: { error: 'Unable to execute Zapier MCP tool. Check the connection securely.' },
    };
  }
}
