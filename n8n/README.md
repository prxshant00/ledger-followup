# n8n Automation Setup for Ledger

Ledger works cleanly in **Local Mock mode** out of the box, AND connects directly to a local **n8n** instance for automated scheduling, outbound Email/SMS routing, inbound reply handling, quote intake sync, and owner alerts.

## 1. Start n8n Locally (Docker)
From the project root (`followup1`):

```bash
docker compose up -d
```

Then open **http://localhost:5678** and finish creating your local n8n owner account.

## 2. Import the 5 Ready-Made Workflows
In n8n, open **Workflows -> Add workflow -> Import from File**, or download them directly inside Ledger under **n8n Automations**:
1. `01-scheduled-followup-dispatcher.json` — Calls Ledger every 15 minutes to run follow-ups & retries.
2. `02-outbound-message-router.json` — Receives follow-ups/auto-replies, splits Email vs SMS, reports delivery status back.
3. `03-inbound-reply-auto-responder.json` — Sends inbound replies to Ledger to run STOP + Auto-Reply Rules.
4. `04-quote-intake-sync.json` — Upserts quotes from web forms/Google Sheets into Ledger.
5. `05-owner-alerts-digest.json` — Routes replies needing action, escalations, STOP opt-outs, and failures.

## 3. Connect Ledger <-> n8n
1. Open Ledger (**http://localhost:3000**) -> **n8n Automations**.
2. Copy the business's **Shared Webhook Secret** and paste it into the `X-Ledger-Secret` header inside your imported n8n workflows (and replace `YOUR_BUSINESS_ID` with the numeric ID shown on that screen).
3. Toggle **Enable n8n Integration** ON and click **Test Webhook Ping**.
4. Switch **Delivery Mode** to **n8n Webhook** when you want follow-ups & auto-replies dispatched live to n8n.

> Tip: Outbound webhooks are signed with HMAC-SHA256 (`X-Ledger-Signature: sha256=...`) and include `X-Ledger-Secret` so both simple secret checks and cryptographic verification work out of the box.
