# Ledger client pilot

Ledger is a managed enquiry and quote follow-up workspace for UK trade businesses. Use **Enquiries** to capture missed calls, assign an owner, schedule a callback or reviewed email, record replies and convert an enquiry into a quote. The inbox includes activity history and rolling 7- and 30-day reporting with CSV export.

The pilot uses one administrator account for all businesses. Business API keys are scoped to a single business. Client self-service accounts and distributed hosting are not implemented.

Ledger manages quote follow-ups for one managed client pilot. The existing React, Vite, Express and SQLite application remains in place. The app owns scheduling and Resend delivery. n8n and Zapier submit records or consume signed events through the API. They must not send customer follow-ups.

## Current safeguards

- New businesses start in test mode. The global live switch is also off by default.
- An administrator must approve each due message before the scheduler can send it. Test previews cannot be approved.
- Only open, consented email quotes and due enquiries are eligible. Phone-only enquiries require a manual callback. Replies, opt-outs and bounced or failed addresses stop future follow-ups. SMS and automatic replies are disabled.
- Business API keys are random, hashed at rest and scoped to one business. Rotating a key revokes the old one.
- Mutating API calls require an idempotency key. Requests are rate limited to 120 per minute per key.
- Provider sends use a stable Resend idempotency key. Ambiguous sends are not retried after 23 hours. Review failed deliveries before taking further action.
- Outgoing event signatures use a per-business secret encrypted with the server master key. Delivery is retried with backoff and recorded in the event log.
- One administrator account manages all businesses in this pilot. Client self-service accounts and a distributed database are outside this pilot.

## Local setup

Use Node.js 24 or newer. The application uses the built-in SQLite module.

1. Run `npm ci`.
2. Run `npm run pilot:setup`. This creates `.env.pilot.local` if it does not exist. Open that file locally to find the generated administrator password. Keep the file private.
3. Run `npm run dev` and open http://localhost:5175.
4. Sign in, select or create the business, and open Reports & Settings → Settings & Templates. The pilot controls show the delivery mode.
5. Use Approvals to review test previews. No customer email is sent in test mode. The scheduler checks every 30 seconds during the configured business sending hours.

For a local production build, run `npm run build` followed by `npm start`. The app serves its UI on port 4317 (or port 3000 when `NODE_ENV=production` or `PORT` is set). The local setup does not configure a public domain or email provider.

## Configure Resend and go live

Use a dedicated Resend sending and receiving setup for the pilot. Verify the sending domain and configure the receiving domain's DNS according to Resend's instructions. A reply address is generated per delivery, such as reply+TOKEN@your-receiving-domain. Verify that your receiving setup accepts plus-addressed mail.

Set these variables in the private environment file or hosting secret manager.

| Variable | Purpose |
| --- | --- |
| LEDGER_ADMIN_PASSWORD | Strong administrator password, at least 12 characters |
| LEDGER_MASTER_KEY | 32 random bytes encoded in base64, used to encrypt webhook signing secrets |
| LEDGER_PUBLIC_URL | Exact public HTTPS origin, with no trailing path |
| LEDGER_REPLY_DOMAIN | Verified Resend receiving domain |
| RESEND_API_KEY | Resend key with sending and receiving access |
| RESEND_FROM | Verified sender, for example Ledger <followups@example.com> |
| RESEND_WEBHOOK_SECRET | Signing secret for the Resend webhook, beginning with whsec_ |
| LEDGER_WEBHOOK_HOSTS | Comma-separated exact HTTPS hostnames allowed for outgoing webhooks |
| LEDGER_ALERT_EMAIL | Administrator address for operational failure alerts |
| LEDGER_ALLOW_LIVE | Set to 1 only after configuration and verification |
| LEDGER_DB_PATH | Optional persistent SQLite file path |

For provider contact unsubscribe events, enter the client's Resend audience ID in Settings. Each audience belongs to one Ledger business. Keep that audience in sync with your authorised contact management process. Unsubscribe links in Ledger emails work independently of audience sync.

In Resend, register `https://YOUR-HOST/api/provider/resend` for `email.received`, `email.delivered`, `email.bounced`, `email.complained`, `email.suppressed`, `email.failed` and `contact.updated`. Copy its signing secret into the server environment and restart. Ledger verifies the raw request signature and timestamp. A reply is matched using the generated reply address and the original customer email. Unsubscribe links support a confirmation page and one-click POST.

Read the privacy and consent requirements for the client's use case before importing real contacts. Record consent only when it has actually been obtained. Verify the sender, reply routing, suppression and alert delivery with controlled addresses before enabling live mode.

After verification, set `LEDGER_ALLOW_LIVE=1`, restart the app, and use the business's Delivery mode control to enable live mode. The two switches are independent. Due messages then enter Approvals. Approve each message explicitly. Switching back to test mode revokes pending approvals. An already in-flight provider request cannot be recalled.

## HTTPS hosting and backups

The included deployment targets a single persistent Docker host. SQLite requires a persistent writable volume and one application instance. Do not run multiple app replicas or deploy this SQLite scheduler to ephemeral serverless storage.

1. Point the chosen hostname's DNS at the host and allow inbound TCP 80 and 443.
2. Copy the environment example to a private file named `.env.pilot.local` or use the generated local file. Set `LEDGER_HOST`, `LEDGER_PUBLIC_URL` and the provider values. Keep `LEDGER_ALLOW_LIVE=0` initially.
3. Run `docker compose --env-file .env.pilot.local -f compose.pilot.yml up -d --build`.
4. Caddy obtains and renews HTTPS certificates. Check `https://YOUR-HOST/api/health` and sign in through HTTPS.
5. Configure an external uptime monitor for the HTTPS health URL. Configure `LEDGER_ALERT_EMAIL` for scheduler, email and webhook failure alerts. Check container logs with `docker compose -f compose.pilot.yml logs app backup`.
6. The backup service creates a consistent SQLite backup daily in the separate backup volume and retains 14 days. Copy backups to encrypted off-host storage and test a restore before live use. A volume on the same host does not protect against host loss.

For a one-off local backup, run `npm run backup`. Set `LEDGER_DB_PATH` and `LEDGER_BACKUP_DIR` when using non-default paths. To restore, stop the app, copy a verified backup to a new database path, point the app at that path and start it in test mode. Preserve the original database and master key. Check the restored data before switching live.

## Business API

Generate a key in Integrations for the selected business. Copy it immediately. Send it as `Authorization: Bearer YOUR_KEY`. Never put the key in a URL. The key determines the business and no business ID is accepted from the request.

All mutations require an `Idempotency-Key` of 8–128 letters, numbers, dots, underscores, colons or hyphens. Reuse the same key for retries of the same request. A different request with the same key returns 409. Use a stable source record ID to construct the key. A duplicate quote with the same email or phone, service and quote date returns 409.

| Method | Path | Body |
| --- | --- | --- |
| POST | /api/v1/quotes | name, service, quoteDate, optional email, phone, value, consent, externalId, source, notes, hot |
| GET | /api/v1/quotes/:id | None |
| PATCH | /api/v1/quotes/:id | Any quote fields listed above |
| POST | /api/v1/quotes/:id/status | {"status":"won"} or {"status":"lost"} |
| POST | /api/v1/quotes/:id/reply | {"body":"Customer response"} |
| POST | /api/v1/quotes/:id/opt-out | {} |

Dates use YYYY-MM-DD. Consent and hot are booleans. A hot flag on creation or transition to true emits a hot_lead event. Replies and opt-outs stop follow-ups. The API returns 401 for invalid keys, 404 for another business's quote, 409 for conflicting idempotency keys, 429 for rate limits and 400 for invalid input.

Example request body

~~~json
{
  "name": "Pilot Test",
  "email": "pilot@example.com",
  "service": "Boiler service",
  "quoteDate": "2026-12-23",
  "value": 150,
  "consent": false,
  "externalId": "source-001",
  "source": "n8n",
  "hot": true
}
~~~

## Signed outgoing events

In Integrations, enter an HTTPS webhook URL on an allowlisted public hostname and save it. Copy the signing secret immediately. Saving again rotates the secret. Events include `hot_lead`, `reply`, `failed_send` and `won`. Events generated in test mode remain simulated and are not delivered.

The JSON envelope contains `id`, `type`, `createdAt`, `businessId` and `data`. The receiver must verify `X-Ledger-Signature` as the lowercase hex HMAC-SHA256 of `X-Ledger-Timestamp + "." + raw request body` using the signing secret. Reject timestamps more than five minutes old and compare signatures in constant time. Deduplicate on `X-Ledger-Event-Id`. Return a 2xx response after accepting the event. Non-2xx responses are retried up to six attempts. Outgoing targets require a public IPv4 DNS resolution and redirects are rejected.

## n8n

Import `n8n/pilot/ledger-quote-intake.json`. It contains a manual test trigger, example data and an HTTP Request node. Replace the URL with the public Ledger URL. In the HTTP Request node, select a Header Auth credential with name `Authorization` and value `Bearer YOUR_KEY`. Run the test with consent set to false. Replace the example trigger and map fields from the actual source. Keep the Idempotency-Key stable for each source record. Activate only after checking the test result.

For outgoing events, create an n8n Webhook trigger with raw body access. Verify the HMAC and timestamp before processing, and persist the event ID to prevent duplicate processing. Set its production HTTPS URL in Ledger. Do not add email, schedule or follow-up sending nodes. The old files under `n8n/workflows` are disabled historical examples and must not be activated. Disable any previously imported Ledger sender or scheduler in your existing n8n instance.

## Zapier

1. Create a Zap with the source event as its trigger.
2. Add Webhooks by Zapier → Custom Request. Set method POST and URL `https://YOUR-HOST/api/v1/quotes`.
3. Set `Authorization` to `Bearer YOUR_KEY`, `Content-Type` to `application/json`, and `Idempotency-Key` to a stable value such as `zap:SOURCE_RECORD_ID`. Use a private connection and restrict access to task history.
4. Map name, email, service, quoteDate and consent into JSON. Test with consent false. For updates, use PATCH on the quote ID returned by Ledger. Use the status, reply and opt-out routes for the corresponding actions.
5. For incoming events, use a Catch Raw Hook and preserve the raw body and headers. Verify the HMAC and timestamp before any action. Use a trusted verification endpoint if your Zap cannot safely store the signing secret. Deduplicate by event ID in a durable store. Allowlist the receiver hostname in Ledger and save the URL in Integrations.
6. Publish only after testing. Do not add email actions or scheduling steps.

Zapier features and task limits depend on the account plan.

## Verification and remaining work

Run `npm run lint`, `npm test` and `npm run build`. Tests use isolated SQLite databases and simulated provider responses. They cover login, business isolation, API idempotency, approval, retries, reply suppression, signature checking and webhook delivery retries. The existing legacy tests remain available for regression coverage.

Before the pilot, verify all of the following with real infrastructure.

- HTTPS, DNS, certificate renewal and persistent storage on the chosen host
- Resend domain verification, real delivery, inbound reply routing, bounces and unsubscribe events
- Real n8n and Zapier credentials, raw-body signature verification and duplicate handling
- External uptime alerts, operational email alerts and off-host backup restoration
- Client consent, sending hours, templates and the initial quote import

Docker deployment and external provider integrations require your accounts and have not been verified by the local automated tests. Legacy n8n instances cannot be disabled by changing files in this repository. Check and disable any previously imported sending workflows in the running n8n account before going live.

## Security notes

Keep the environment file, database and backups private. The database contains customer contact information and message content. Use a host firewall and restrict administrator access. Rotate leaked API keys immediately. Preserve the master key with the backup because changing it makes existing webhook secrets unreadable. Review failed deliveries manually before retrying outside the provider's idempotency window.


## Enquiry intake and follow-ups

Open Enquiries and select Add enquiry. Capture the source, service, contact details, location, priority and owner. Set a due time for a callback or a reviewed email. Email requires recorded permission and a valid address. A phone-only enquiry stays in the inbox for a manual callback. Mark it Quoted and enter the quote value to move it into the quote register. Record customer replies or opt-outs in the enquiry details. Replies stop pending follow-ups. Notes and stage changes appear in the activity timeline.

The app checks due work every 30 seconds. Test mode creates previews only. Live customer emails require the global live switch, a live business, configured Resend credentials and individual approval. Sending respects business hours, daily caps, suppression and minimum gaps. Rejecting a draft prevents it from being recreated until the enquiry is rescheduled or edited. Review approvals under Approvals. The business owner can configure new-enquiry and due notifications under Reports & Settings → Settings & Templates. Owner emails require live mode and a configured owner email address. In-app alerts remain available in test mode.

## Missed calls with n8n or Zapier

Import `n8n/pilot/ledger-missed-call-intake.json` into n8n. It is inactive and uses a manual test with a fictional phone number and no email permission. Set the URL to your HTTPS Ledger host and select an HTTP Header Auth credential with header name `Authorization` and value `Bearer YOUR_BUSINESS_KEY`. Generate the key in Ledger Integrations. Run the manual test and check Enquiries. Replace the manual trigger and example node with your phone provider's missed-call trigger and a mapping step. Use the provider's stable call ID as `externalId` and preserve the same idempotency key on retries. Map only real, permitted contact information. Do not enable the legacy dispatcher or auto-reply workflows.

In Zapier, create a trigger for the phone provider's missed call or your website form. Add a Webhooks by Zapier custom POST to `https://YOUR-HOST/api/v1/leads` with JSON content type, an Authorization bearer header and an Idempotency-Key header derived from the stable source ID. Store the business key in the integration's secure connection where supported. Check Zapier's plan and credential handling before connecting a client. Test with a fictional record and keep the business in test mode. Retry 429 and transient 5xx responses with backoff and the original key. A 409 indicates a conflicting or duplicate record to review. Only Ledger schedules and sends follow-ups.

Example JSON

```json
{
  "name": "Pilot Test",
  "phone": "07700900123",
  "service": "Boiler repair",
  "source": "Missed call",
  "details": "Callback requested",
  "externalId": "call-12345",
  "consent": false
}
```

The API supports `GET /api/v1/leads`, `GET /api/v1/leads/:id`, `POST /api/v1/leads`, `PATCH /api/v1/leads/:id`, and `POST /api/v1/leads/:id/reply` or `/opt-out`. Mutations require an idempotency key. A reply body is `{"body":"Please call tomorrow"}`. A schedule update uses an ISO timestamp with an explicit time zone, such as `{"dueAt":"2026-12-28T10:00:00Z"}`. Pass `{"stage":"quoted","quoteValue":425}` to convert. Supported stages are new, contacted, quoted, follow_up_required, won and lost. Use `hot: true` for priority. A key cannot read another business's records.

Signed outgoing events include hot_lead, reply, failed_send, won, follow_up_scheduled, follow_up_due and quote_follow_up_triggered. Verify the signature against the raw body using the per-business secret and deduplicate by event ID. Test-mode events are simulated and are never delivered to external endpoints. Check the event log in Integrations for delivery failures.

## Optional OpenAI assistance

Set `OPENAI_API_KEY` and `OPENAI_MODEL` on the server to enable the suggestion button in an enquiry. Choose a model that supports structured outputs. The operator must confirm sharing the service and enquiry notes with OpenAI. Notes may contain personal information, so review your privacy obligations first. The response contains a suggested category, summary and draft. It can be copied to an internal note. It is never sent to a customer automatically. API usage can incur charges. Leave these variables unset to disable the feature.

## Pilot verification

Run `npm run lint`, `npm test` and `npm run build`. Automated tests use isolated databases and a fake email transport. They cover scoped API access, duplicate intake, conversion, approval, retries, reply/opt-out suppression and notification behaviour. Real phone-provider triggers, Resend delivery and inbound routing, OpenAI responses, HTTPS, backup restoration and external alert delivery require client-specific configuration and a controlled live test. Keep the business in test mode until those checks pass.

