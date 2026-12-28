import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/server/db.js';
import { initPilot } from '../src/server/pilot-core.js';
import {
  callZapierMcpTool,
  getZapierConfig,
  initPilotZapier,
  isValidZapierChatbotUrl,
  isValidZapierMcpUrl,
  listZapierMcpTools,
  saveZapierConfig,
} from '../src/server/pilot-zapier.js';

function fixture() {
  process.env.LEDGER_MASTER_KEY = Buffer.alloc(32, 9).toString('base64');
  const db = openDatabase(':memory:');
  initPilot(db);
  initPilotZapier(db);
  const now = new Date().toISOString();
  const biz = Number(
    db
      .prepare(
        "INSERT INTO businesses(name,time_zone,sending_hours_start,sending_hours_end,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at) VALUES ('Zapier Test','UTC','00:00','23:59','[0]',0,'s','b','s',?,?)"
      )
      .run(now, now).lastInsertRowid
  );
  return { db, biz };
}

test('Zapier URL validation blocks non-Zapier and insecure URLs', () => {
  assert.equal(isValidZapierMcpUrl('https://mcp.zapier.com/api/mcp/s/secret'), true);
  assert.equal(isValidZapierMcpUrl('http://mcp.zapier.com/api/mcp/s/secret'), false);
  assert.equal(isValidZapierMcpUrl('https://evil.example/mcp'), false);

  assert.equal(isValidZapierChatbotUrl('https://my-bot.zapier.app'), true);
  assert.equal(isValidZapierChatbotUrl('https://zapier.com/chatbots/123'), true);
  assert.equal(isValidZapierChatbotUrl('https://evil.example/embed'), false);
  assert.equal(isValidZapierChatbotUrl('http://my-bot.zapier.app'), false);
});

test('Zapier MCP URL is encrypted at rest and never exposed on GET', async () => {
  const { db, biz } = fixture();
  try {
    const secretUrl = 'https://mcp.zapier.com/api/mcp/s/super-secret-token-123';
    const saved = saveZapierConfig(db, biz, {
      mcpUrl: secretUrl,
      mcpEnabled: true,
      chatbotUrl: 'https://demo-bot.zapier.app',
    });
    assert.equal(saved.status, 200);
    const json = JSON.stringify(getZapierConfig(db, biz));
    assert.ok(!json.includes('super-secret-token-123'));
    assert.equal(getZapierConfig(db, biz).mcpConfigured, true);
    assert.equal(getZapierConfig(db, biz).chatbotUrl, 'https://demo-bot.zapier.app');

    const fakeFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body || '{}'));
      if (req.method === 'tools/list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: { tools: [{ name: 'slack_send_message', description: 'Send a Slack message' }] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { ok: true, sent: true } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const listed = await listZapierMcpTools(db, biz, fakeFetch);
    assert.equal(listed.status, 200);
    assert.equal((listed.body as any).tools[0].name, 'slack_send_message');

    const called = await callZapierMcpTool(db, biz, 'slack_send_message', { text: 'Hi' }, fakeFetch);
    assert.equal(called.status, 200);
    assert.equal((called.body as any).result.ok, true);
  } finally {
    db.close();
  }
});
