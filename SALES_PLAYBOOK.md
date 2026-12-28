# Ledger Repeatable Product & Client Launch Playbook

Ledger is built to be sold as a **repeatable, low-cost lead management and quote follow-up system** for local trade businesses. You run **one system** and spin up each new client in **under 5 minutes** using **Industry Blueprints** or **1-click Client Cloning** — with zero customer data mixing between clients.

## 1. What You Sell (Core Offer)
- **Missed Call & Enquiry Capture** — Central inbox capturing missed calls, website forms, and referrals with owner assignment and stage tracking.
- **Automated Quote Follow-Up Engine** — Business-hours-aware, daily-capped follow-up cadence with explicit **human approval** before sending and hard `STOP` / bounce / reply suppression.
- **Visual Workflows & Agent Studio** — Pre-built workflows (*Missed Call Triage*, *High-Value Quote → Zapier/n8n*, *Consent-Gated Follow-Up*) editable per client visually or through **Agent Chat**.
- **Low-Cost Integrations** — Per-client scoped API keys (`ldg_...`), signed HMAC-SHA256 outgoing webhooks for Zapier/n8n, downloadable n8n JSON blueprints, and optional PII-redacted low-cost AI drafts (`gpt-4.1-nano`).
- **Proof of ROI Reporting** — 7- and 30-day enquiry/conversion reports with CSV export + monthly won-value reports.

## 2. What Stays Standardized vs. Customized Per Client
| Standardized (Never Rebuild) | Customized Per Client (~5 fields) |
| --- | --- |
| Auth, SQLite isolation, API idempotency | Business name & owner email |
| Approval gate & STOP suppression | Time zone & sending hours |
| Scheduler, retries & Resend webhook logic | Services & follow-up template wording |
| 3 core Visual Workflows & Agent Chat | High-value quote threshold (£) |
| Docker/Caddy HTTPS & 14-day backups | Client's Zapier / n8n webhook URL |

## 3. 10-Minute New Client Onboarding Flow
1. **Provision the client**: Click **+ Add** (or **Add Your First Business**) in Ledger.
   - Choose an **Industry Blueprint** (*Plumbing & Heating*, *Roofing & Exterior*, *Electrical & Solar*, *HVAC & Heat Pumps*), **OR** choose **Clone Existing Client** to duplicate a proven setup (zero customer records copied).
   - Enter the client's name, owner email, time zone, optional services override, and high-value quote threshold.
   - Click **Create Client & Launch Kit**.
2. **Save the Client Launch Kit**: Copy the one-time **API key** (`ldg_...`) and intake URLs (`POST /api/v1/leads`, `POST /api/v1/quotes`).
3. **Connect the client's lead source** (keep in **Test Mode** first):
   - *Zapier*: Connect their form or missed-call trigger → Webhooks by Zapier (`POST`) with `Authorization: Bearer ldg_...` and `Idempotency-Key: zap:{{id}}`.
   - *n8n*: Download the pre-filled JSON blueprint from **Automations → Visual Workflows → n8n** and attach their API key.
4. **Verify end-to-end in Test Mode**:
   - Run a synthetic `consent: false` intake test using `node scripts/zapier-verify.mjs --url https://YOUR-HOST --key ldg_CLIENT_KEY --type lead`.
   - Confirm the lead appears in **Enquiries** and the enabled **Visual Workflows** ran and logged a trace.
5. **Back up the client config**: Click **Export Client Pack** inside **Automations** to download a sanitized JSON snapshot (templates + workflows, zero secrets or customer PII).
6. **Go Live (only after verification)**:
   - Confirm Resend sending/receiving domain, DNS, webhooks, and `LEDGER_ALLOW_LIVE=1` are green (`npm run check:config -- --strict`).
   - Switch the client to **Live mode** in **Reports & Settings → Settings & Templates**.

## 4. Unit Economics (Why Margins Stay High)
- **Ledger hosting**: 1 single persistent Docker host running `compose.pilot.yml` (handles many small trade businesses).
- **Resend**: Free tier up to 3,000 emails/mo (very low cost beyond that).
- **Zapier / n8n**: Client uses free Zapier tier (or your self-hosted n8n instance at near \$0 marginal cost per client).
- **OpenAI (`gpt-4.1-nano`)**: Cached + PII-redacted + capped at 450 output tokens — pennies per month per client.
- **GitHub + CI**: Free tier (`prxshant00/ledger-followup`).

## 5. Honest Scope Boundaries
- Ledger excels as a **focused enquiry & quote follow-up product**, not a full GoHighLevel clone.
- Two-way SMS/WhatsApp/voice calling, websites/funnels, payment processing, and client self-service logins are intentionally outside this v1 pilot — sell the clear, high-trust promise of **never losing an enquiry or forgetting a quote follow-up**.
