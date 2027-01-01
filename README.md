# Ledger · Revenue recovery for service businesses

Ledger is a focused revenue recovery workspace for quote-driven service businesses. Keep your existing lead sources and quoting tools: capture enquiries and open estimates, use the **Recovery Desk** to find records that need action, plan the next internal quote review with an owner/date, and run a fixed-cohort **14-day recovery pilot** to compare recorded outcomes with the starting audit. Use **Enquiries** to assign owners, plan callbacks, record replies, and convert enquiries to quotes. Actual quote values and observed win transitions are reported as estimates and evidence, never guaranteed recovered revenue.

One administrator manages all businesses. You can run Ledger entirely as an agency or invite individual clients into their own business. Each client login and each business API key has access to one business. There is no public registration or subscription billing.

Ledger uses React, Vite, Express and SQLite. The app owns scheduling and email delivery. n8n and Zapier submit records or consume signed events through the API. They must not send customer follow-ups.

## Try the product safely

- In an administrator session, select **Add Business → Open safe demo workspace → Open Recovery Desk**. This isolated fictional workspace contains a missed-call reminder and two quote cases with recorded estimated value. Demo workspaces cannot enable live delivery and their values are excluded from real portfolio totals.
- Start a **14-day recovery pilot**, work the daily review queue, record quote outcomes, and finish to freeze an aggregate-only report. New arrivals keep flowing into the desk but never inflate the starting cohort.
- For a real client, download the quote CSV template and **Preview import** before confirming valid rows. Preview writes nothing; mismatched currencies, invalid contacts and stale consent are handled safely. Configure a real intake source only with client authorization.
- [Pilot launch and validation guide](PILOT_LAUNCH.md) · [Recovery Desk playbook](RECOVERY_DESK_PLAYBOOK.md) · [Production readiness and remaining launch gates](PRODUCTION_READINESS.md).

## Current safeguards

- New businesses start in test mode. The global live switch is also off by default.
- An administrator must approve each due message before the scheduler can send it. Test previews cannot be approved.
- Only open, consented email quotes and due enquiries are eligible. Phone-only enquiries require a manual callback. Replies, opt-outs and bounced or failed addresses stop future follow-ups. SMS and automatic replies are disabled.
- Business API keys are random, hashed at rest and scoped to one business. Rotating a key revokes the old one.
- Mutating API calls require an idempotency key. Requests are rate limited to 120 per minute per key.
- Provider sends use a stable Resend idempotency key. Ambiguous sends are not retried after 23 hours. Review failed deliveries before taking further action.
- Outgoing event signatures use a per-business secret encrypted with the server master key. Delivery is retried with backoff and recorded in the event log.
- Client access is optional. The server checks the session, business and permitted operation for every client workspace request. Account passwords use salted scrypt. Invitations and session tokens are stored as digests.
- The application runs on one persistent host. Use Resend for automatic reply and bounce processing. An SMTP-only setup requires manual reply handling. Failed or interrupted SMTP sends need manual review to avoid a duplicate message.

## Client access

1. As the administrator, choose a business, then open **Reports & Settings → Client access**. Each email address can belong to one business. Multiple people can join one business.
2. Enter the client’s email and select **Create invitation**. Share the private link directly with the intended person through a trusted channel. Ledger does not email it. A localhost link is for testing on the same machine. Create external invitations on the public HTTPS host.
3. The client opens the link, enters the invited address and creates a password of 12–256 characters. The link is single-use and expires after 24 hours. If the page is refreshed during setup, reopen the original link. For later visits, select **Client** on the sign-in page.
4. Sessions last eight hours. Clients can change passwords under **Account**. This signs out their other devices. **Reset access** immediately invalidates the old password, existing sessions and earlier setup links. **Remove** revokes access and leaves customer records in place.

| Capability | Client | Administrator |
| --- | --- | --- |
| Capture and assign enquiries, schedule follow-ups, record replies, opt-outs and notes | Own business | All businesses |
| Convert enquiries to quotes, review conversations and mark outcomes | Own business | All businesses |
| View drafts, Recovery Desk and recovery pilot evidence; export reports | Own business | All businesses |
| Start and finish a recovery pilot; import quote CSV | No | Yes |
| Approve emails, run the scheduler, change delivery or automation settings | No | Yes |
| Manage client accounts, API keys, AI assistance, webhooks and businesses | No | Yes |

All members of a business can read its customer and conversation history, including internal notes. Invite trusted staff only. Avoid putting private agency information in an enquiry note.

### Existing installations

Back up the database and preserve the master key before updating. Start with live sending off. The app adds account/session tables, delivery safeguards and additive recovery pilot tables; existing business and quote records are retained. Existing businesses require no new accounts. Test with a fictional customer and a separate browser profile for the client. Confirm that signing out, resetting access and removing the client work before enabling customer delivery. Use the restore command below to disable old credentials and pending work on the restored copy.

## Local setup

Use Node.js 24 or newer. The application uses the built-in SQLite module.

1. Run `npm ci`.
2. Run `npm run pilot:setup`. This creates `.env.pilot.local` if it does not exist. Open that file locally to find the generated administrator password. Keep the file private.
3. Run `npm run dev` and open http://localhost:5175.
4. Sign in, select or create the business, and open Reports & Settings → Settings & Templates. The pilot controls show the delivery mode.
5. Use Approvals to review test previews. No customer email is sent in test mode. The scheduler checks every 30 seconds during the configured business sending hours.

For a local production build, run `npm run build` followed by `npm start`. The app serves its UI on port 4317 (or port 3000 when `NODE_ENV=production` or `PORT` is set). The local setup does not configure a public domain or email provider. Keep NODE_ENV unset for local HTTP. Production startup requires a valid HTTPS origin, administrator password, master key, absolute database path and compiled UI. Production also checks the database and attempts to decrypt existing integration credentials. Preserve the original master key across releases.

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
| LEDGER_BACKUP_KEY | Separate random 32-byte base64 key; required for the pilot backup container |
| LEDGER_DB_PATH | Absolute path to persistent SQLite storage in production, set by Compose |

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
6. The backup service verifies a consistent SQLite snapshot, encrypts it with AES-256-GCM using a separate `LEDGER_BACKUP_KEY`, writes a `.db.enc` archive and retains 14 days. Transfer completed `.db.enc` files only to your authorised off-host storage and test a restore before live use. A volume on the same host does not protect against host loss. Use the optional `compose.offhost.yml` overlay for verified ciphertext replication to an independently mounted destination; configure remote retention and verify the mount separately.

### Release checks

Run `npm ci`, `npm run lint`, `npm test`, `npm run build`, `node scripts/production-smoke.mjs`, `npm run zapier:test` and `npm audit --omit=dev`. Run `npx playwright install --with-deps chromium` and `npm run test:ui` after the build for a browser-based sign-in, quote and responsive viewport check. To use an already-installed Chromium binary, set `LEDGER_CHROMIUM_PATH`. The smoke test runs the built server with disposable credentials and a temporary database, checks a duplicate submission, backs up the open database and signs back into a restored copy. The Zapier command checks a sample signature locally. Verify real integrations separately with controlled addresses.

Compose enables `LEDGER_TRUST_PROXY=1` for a single Caddy proxy. Keep port 3000 internal. Direct deployments must leave this setting off unless a trusted reverse proxy is the only route to the server. The application health check returns 503 until the scheduler has completed a cycle, if the latest cycle failed, if none has completed for five minutes, or if the database cannot be read. Monitor the HTTPS endpoint and the backup service's container health. A backup older than 26 hours fails its health check. Investigate unhealthy containers even if the process is still running.

### Restoring a backup

For a one-off local backup, run `npm run backup`. Set `LEDGER_DB_PATH` and `LEDGER_BACKUP_DIR` when using non-default paths. Pass `LEDGER_BACKUP_KEY` in the environment to encrypt the archive; without it this standalone command writes a plaintext `.db` (local-only compatibility). Pilot Compose **requires** an independent backup key. Fresh setups generate it; for existing deployments generate and securely add a new value with `openssl rand -base64 32` (never reuse the master key). Use secret storage, not source control. The backup job verifies integrity and foreign keys before publishing each snapshot. Keep both the backup key and original master key separately from the archives; lost backup keys make encrypted snapshots unrecoverable. Retain old keys securely until their snapshots expire. After upgrading, review old plaintext backups and remove them according to your retention policy; never send them off-host unencrypted.

1. For a recovery, stop the application and backup writer, keep the original files and set `LEDGER_ALLOW_LIVE=0`. Keep the site private during reconciliation.
2. Run `node scripts/restore.mjs SNAPSHOT NEW_DATABASE` using a fresh target path. With Compose, run `docker compose --env-file .env.pilot.local -f compose.pilot.yml run --rm --no-deps backup node scripts/restore.mjs /backups/SNAPSHOT.db.enc /app/data/recovered.db`. Use the real snapshot filename and its matching backup key. A tampered snapshot or wrong key fails authentication before any database is published. Legacy plaintext snapshots remain restorable. The restore leaves the source untouched and refuses to replace a database.
3. Point **both** the app and backup service at the new database path. For Compose, change both LEDGER_DB_PATH settings in compose.pilot.yml. Restart with the original master key and a fresh administrator password. Verify access, record counts and reports.
4. Restoring disables business delivery, API keys, client logins, invitations, sessions and pending sends on the copy. Reconcile replies, bounces, opt-outs, changed permissions and deliveries since the backup with the provider before reconnecting integrations. Reset access for authorised clients and issue fresh keys. Check webhook destinations. Perform a controlled delivery and reply test before permitting customer email.
5. For rollback, stop both writers and use the previous image with its matching pre-upgrade database in isolation. Keep live delivery off and reconcile intervening writes and provider activity before reopening.

CSV exports prefix formula-like text (including international phone numbers starting with `+`) with an apostrophe for spreadsheet safety. Treat exports as reports, not a lossless database backup.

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

The app checks due work every 30 seconds. Test mode creates previews only. Live customer emails require the global live switch, a live business, a configured delivery provider and individual approval. Sending respects business hours, daily caps, suppression and minimum gaps. Rejecting a draft prevents it from being recreated until the enquiry is rescheduled or edited. Review approvals under Approvals. The administrator can configure new-enquiry and due notifications under Reports & Settings → Settings & Templates. Owner emails require live mode, a configured owner email address and Resend. In-app alerts remain available in test mode.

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


## Pilot release audit and encrypted off-host recovery

See [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) for the hardening summary, operator checklist, encrypted remote backup overlay, rollback/recovery steps and remaining pilot gates.

For a repeatable customer onboarding and value-review process, see [Managed revenue-recovery service](MANAGED_SERVICE_GUIDE.md).
