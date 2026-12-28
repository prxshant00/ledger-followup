# Zapier + Low-Cost OpenAI Setup Guide

Ledger owns scheduling and email delivery. Zapier only submits enquiries/quotes or reacts to signed outgoing events from Ledger. Do **not** add email-sending or delay/scheduling steps in Zapier.

## 1. Check your local config first

```bash
npm run check:config
```

This checks `.env.pilot.local` without printing any secret values. Add these lines to `.env.pilot.local` (or your host's secret manager):

```env
# Allow Zapier Catch Raw Hook for outgoing signed events
LEDGER_WEBHOOK_HOSTS=hooks.zapier.com

# Optional low-cost OpenAI enquiry suggestions (disabled unless both are set)
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4.1-nano
```

Low-cost OpenAI model options (structured outputs supported):
- `gpt-4.1-nano` — lowest cost for short enquiry summaries/drafts
- `gpt-4.1-mini` — slightly better drafting quality, still very low cost
- `gpt-4o-mini` — low-cost alternative

Restart the Ledger server after updating `.env.pilot.local`.

## 2. Zapier: Send Missed Calls or Form Leads into Ledger

1. Trigger: Phone provider missed call, Google Forms, Typeform, etc.
2. Action: **Webhooks by Zapier** → **Custom Request**
   - **Method**: `POST`
   - **URL**: `https://YOUR-LEDGER-DOMAIN/api/v1/leads`
   - **Headers**:
     - `Authorization`: `Bearer ldg_YOUR_BUSINESS_KEY` (generate in Ledger → **Integrations**)
     - `Content-Type`: `application/json`
     - `Idempotency-Key`: `zap:{{source_record_id}}` (8–128 chars: letters, numbers, `.`, `_`, `:`, `-`)
   - **Data (JSON)**:

```json
{
  "name": "Pilot Test",
  "phone": "07700900123",
  "service": "Boiler repair",
  "source": "Missed call",
  "details": "Callback requested",
  "externalId": "{{source_record_id}}",
  "consent": false
}
```

Test first with `consent: false`. Verify it appears in **Enquiries** inside Ledger.

## 3. Zapier: Send Quotes into Ledger

Same setup, pointing to `POST https://YOUR-LEDGER-DOMAIN/api/v1/quotes`:

```json
{
  "name": "Pilot Test",
  "email": "pilot@example.com",
  "service": "Boiler service",
  "quoteDate": "2026-12-28",
  "value": 150,
  "consent": false,
  "externalId": "{{source_record_id}}",
  "source": "Zapier"
}
```

## 4. Zapier: Receive Signed Outgoing Events from Ledger

1. Trigger: **Webhooks by Zapier** → **Catch Raw Hook** (gives you `hooks.zapier.com/...` URL and raw request body).
2. Confirm `LEDGER_WEBHOOK_HOSTS=hooks.zapier.com` is set in `.env.pilot.local` and restart Ledger.
3. In Ledger → **Integrations**, paste your Zapier Catch Raw Hook URL and click **Save webhook and rotate signing secret**. Copy the signing secret immediately.
4. Verify the signature in a **Code by Zapier (Run JavaScript)** step **before** taking any action:

```javascript
const crypto = require('crypto');

const secret = 'PASTE_SIGNING_SECRET'; // Store safely in a private Zap or verification endpoint
const timestamp = inputData.timestamp; // Header: X-Ledger-Timestamp
const signature = inputData.signature; // Header: X-Ledger-Signature
const rawBody = inputData.rawBody;     // Catch Raw Hook raw body

const ageSeconds = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
if (!Number.isFinite(ageSeconds) || ageSeconds > 300) {
  throw new Error('Expired Ledger webhook timestamp');
}

const expected = crypto
  .createHmac('sha256', secret)
  .update(`${timestamp}.${rawBody}`)
  .digest('hex');

const a = Buffer.from(signature || '', 'hex');
const b = Buffer.from(expected, 'hex');
if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
  throw new Error('Invalid Ledger webhook signature');
}

return JSON.parse(rawBody);
```

Supported event types: `hot_lead`, `reply`, `failed_send`, `won`, `follow_up_scheduled`, `follow_up_due`, `quote_follow_up_triggered`. Deduplicate using `X-Ledger-Event-Id` in Zapier Storage or your target CRM.

## 5. Run the Verification Helper

Test HMAC signature generation locally:

```bash
npm run zapier:test
```

Test a live intake endpoint with a synthetic `consent: false` record:

```bash
node scripts/zapier-verify.mjs --url https://YOUR-LEDGER-DOMAIN --key ldg_YOUR_KEY --type lead
```
