import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { openDatabase } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import {
  resendConfigured,
  smtpConfigured,
  emailProviderName,
  liveReady,
  runPilotScheduler,
} from '../src/server/pilot-core.js';

const SAVED_KEYS = [
  'LEDGER_ADMIN_PASSWORD',
  'LEDGER_MASTER_KEY',
  'LEDGER_ALLOW_LIVE',
  'LEDGER_PUBLIC_URL',
  'LEDGER_REPLY_DOMAIN',
  'RESEND_API_KEY',
  'RESEND_FROM',
  'RESEND_WEBHOOK_SECRET',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_FROM',
] as const;

function withEnv(vars: Record<string, string | undefined>, fn: () => void | Promise<void>) {
  const prev: Record<string, string | undefined> = {};
  for (const k of SAVED_KEYS) {
    prev[k] = process.env[k];
    if (k in vars) {
      if (vars[k] === undefined) delete process.env[k];
      else process.env[k] = vars[k];
    }
  }
  const restore = () => {
    for (const k of SAVED_KEYS) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  };
  try {
    const out = fn();
    if (out && typeof (out as Promise<void>).finally === 'function') {
      return (out as Promise<void>).finally(restore);
    }
    restore();
  } catch (err) {
    restore();
    throw err;
  }
}

const BASE_LIVE = {
  LEDGER_ADMIN_PASSWORD: 'test-admin-password-123',
  LEDGER_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
  LEDGER_ALLOW_LIVE: '1',
  LEDGER_PUBLIC_URL: 'https://ledger.example.com',
};

test('SMTP relay enables liveReady when Resend reply domain is missing', () => {
  withEnv(
    {
      ...BASE_LIVE,
      LEDGER_REPLY_DOMAIN: undefined,
      RESEND_API_KEY: undefined,
      RESEND_FROM: undefined,
      RESEND_WEBHOOK_SECRET: undefined,
      SMTP_USER: 'owner@gmail.com',
      SMTP_PASS: 'abcdefghijklmnop',
    },
    () => {
      assert.equal(resendConfigured(), false);
      assert.equal(smtpConfigured(), true);
      assert.equal(emailProviderName(), 'smtp');
      assert.equal(liveReady(), true);
    }
  );
});

test('liveReady stays false without Resend domain or SMTP_PASS, and prefers Resend when both are configured', () => {
  withEnv(
    {
      ...BASE_LIVE,
      LEDGER_REPLY_DOMAIN: undefined,
      RESEND_API_KEY: 're_test',
      RESEND_FROM: 'Ledger <onboarding@resend.dev>',
      RESEND_WEBHOOK_SECRET: 'whsec_' + Buffer.alloc(32, 9).toString('base64'),
      SMTP_USER: 'owner@gmail.com',
      SMTP_PASS: '',
    },
    () => {
      assert.equal(resendConfigured(), false);
      assert.equal(smtpConfigured(), false);
      assert.equal(emailProviderName(), '');
      assert.equal(liveReady(), false);
    }
  );

  withEnv(
    {
      ...BASE_LIVE,
      LEDGER_REPLY_DOMAIN: 'reply.example.com',
      RESEND_API_KEY: 're_test',
      RESEND_FROM: 'Ledger <hello@example.com>',
      RESEND_WEBHOOK_SECRET: 'whsec_' + Buffer.alloc(32, 9).toString('base64'),
      SMTP_USER: 'owner@gmail.com',
      SMTP_PASS: 'abcdefghijklmnop',
    },
    () => {
      assert.equal(resendConfigured(), true);
      assert.equal(smtpConfigured(), true);
      assert.equal(emailProviderName(), 'resend');
      assert.equal(liveReady(), true);
    }
  );
});

test('queue-draft blocks duplicates (409) and dispatches approved step >= 100 drafts in live mode', async () => {
  await withEnv(
    {
      ...BASE_LIVE,
      LEDGER_REPLY_DOMAIN: 'reply.example.com',
      RESEND_API_KEY: 're_test',
      RESEND_FROM: 'Ledger <hello@example.com>',
      RESEND_WEBHOOK_SECRET: 'whsec_' + Buffer.alloc(32, 9).toString('base64'),
      SMTP_USER: undefined,
      SMTP_PASS: undefined,
    },
    async () => {
      const db = openDatabase(':memory:');
      const app = createApp(db, { pilot: true });
      const now = new Date().toISOString();
      const bizId = Number(
        db
          .prepare(
            "INSERT INTO businesses(name,time_zone,sending_hours_start,sending_hours_end,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at) VALUES (?,'UTC','00:00','23:59','[14]',14,'Quote for {service}','Hi {name}','Hi {name}',?,?)"
          )
          .run('Aurelia Demo', now, now).lastInsertRowid
      );
      const server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;

      try {
        const login = await fetch(url + '/api/pilot/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://ledger.example.com' },
          body: JSON.stringify({ password: process.env.LEDGER_ADMIN_PASSWORD }),
        });
        const cookie = login.headers.get('set-cookie')!.split(';')[0];
        const req = (path: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) =>
          fetch(url + path, {
            method,
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://ledger.example.com',
              Cookie: cookie,
              ...extra,
            },
            body: body === undefined ? undefined : JSON.stringify(body),
          });

        const keyRes = await req(`/api/pilot/businesses/${bizId}/key`, 'POST', {});
        const apiKey = ((await keyRes.json()) as { key: string }).key;

        await req(`/api/pilot/businesses/${bizId}/live`, 'POST', { live: true });

        const createRes = await req(
          '/api/v1/leads',
          'POST',
          {
            name: 'Meera Nair',
            email: 'meera@example.com',
            service: 'Couple Spa',
            source: 'website',
            consent: true,
            hot: true,
          },
          { Authorization: `Bearer ${apiKey}`, 'Idempotency-Key': 'smtp-draft-lead-01' }
        );
        assert.equal(createRes.status, 201);
        const leadId = ((await createRes.json()) as { id: number }).id;

        const draft = { subject: 'Your Couple Spa enquiry', body: 'Hi Meera, we have slots this Saturday.' };
        const q1 = await req(`/api/pilot/businesses/${bizId}/leads/${leadId}/queue-draft`, 'POST', draft);
        assert.equal(q1.status, 201);
        const q1Body = (await q1.json()) as { id: number; state: string; step: number };
        assert.equal(q1Body.state, 'awaiting_approval');
        assert.ok(q1Body.step >= 100);

        const qDup = await req(`/api/pilot/businesses/${bizId}/leads/${leadId}/queue-draft`, 'POST', draft);
        assert.equal(qDup.status, 409);

        const sentPayloads: string[] = [];
        const mockSend = (async (_url: string | URL | Request, opts?: RequestInit) => {
          sentPayloads.push(String(opts?.body ?? ''));
          return new Response(JSON.stringify({ id: 'resend-manual-1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }) as typeof fetch;

        // Before approval, nothing should be sent.
        const before = await runPilotScheduler(db, bizId, mockSend);
        assert.equal(before.sent, 0);
        assert.equal(sentPayloads.length, 0);

        // Approve the draft, then scheduler dispatches step >= 100.
        const approve = await req(`/api/pilot/businesses/${bizId}/approvals/${q1Body.id}`, 'POST', { approve: true });
        assert.equal(approve.status, 200);

        const after = await runPilotScheduler(db, bizId, mockSend);
        assert.equal(after.sent, 1);
        assert.equal(sentPayloads.length, 1);
        assert.match(sentPayloads[0], /Your Couple Spa enquiry/);

        const delivery = db.prepare('SELECT state, provider_id FROM pilot_deliveries WHERE id=?').get(q1Body.id) as {
          state: string;
          provider_id: string;
        };
        assert.equal(delivery.state, 'accepted');
        assert.equal(delivery.provider_id, 'resend-manual-1');

        // Running scheduler again must not double-send.
        const repeat = await runPilotScheduler(db, bizId, mockSend);
        assert.equal(repeat.sent, 0);
        assert.equal(sentPayloads.length, 1);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
        db.close();
      }
    }
  );
});
