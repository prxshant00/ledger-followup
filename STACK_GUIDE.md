# Ledger Unified System Architecture (Free & Low-Cost Stack)

Ledger is a single system where **every tool has one clear job**. Only **Ledger** stores customer records, checks consent, schedules follow-ups, requires human approval, and sends emails. External automation tools (Zapier, n8n) must **never** send customer follow-ups or run their own timers.

## 1. Clear Responsibility Map

| Component | Tier | Role in System | Status |
| --- | --- | --- | --- |
| **Ledger App** (`src/`) | Self-hosted | Source of truth (SQLite DB), approval queue, scheduler, consent/STOP enforcement, reporting, API keys, signed events | Built & tested (`30/30` unit, `13/13` E2E) |
| **GitHub + Actions** | Free tier | Source control (`prxshant00/ledger-followup`) & CI (`lint`, `test`, `build`, `zapier:test`) | Connected & passing |
| **Zapier** | Free tier (100 tasks/mo) | Intake trigger (forms, missed calls) → `POST /api/v1/leads` or `/api/v1/quotes`; optional Catch Raw Hook (`hooks.zapier.com`) | Allowlisted in `.env.pilot.local`; paste Zap URL in UI |
| **n8n** | Self-hosted (free) | Optional intake workflows using `n8n/pilot/ledger-missed-call-intake.json` & `ledger-quote-intake.json` | Blueprints ready (inactive by default) |
| **Resend** | Free tier (3,000 emails/mo) | Outbound approved emails, inbound reply routing (`reply+TOKEN@...`), delivery/bounce/unsubscribe webhooks | Awaiting your account keys |
| **OpenAI** | Low-cost pay-as-you-go | Optional enquiry category, summary & reply draft (`gpt-4.1-nano`); never sends email automatically | Model set to `gpt-4.1-nano`; awaiting your API key |
| **Docker + Caddy** | Free HTTPS | Single persistent host (`compose.pilot.yml`) with auto-TLS and daily 14-day SQLite backups | Ready to deploy |

## 2. Data Flow

```text
[Missed Call / Website Form]
       │
       ├──► Zapier (Free) ──POST /api/v1/leads or /quotes──┐
       │                                                   ▼
       └──► n8n (Self-hosted) ──POST /api/v1/...──► [ Ledger App ] ──► [ SQLite DB ]
                                                     │   │   │
                        ┌────────────────────────────┘   │   └──────────────────────┐
                        ▼                                ▼                          ▼
              [Human Approval UI]               [Optional OpenAI]        [Signed Outgoing Events]
                        │                        (gpt-4.1-nano)          (hot_lead, reply, won,
                        ▼                        draft note only          failed_send, due)
              [Resend Free Tier]                                                    │
                        │                                                           ▼
             Customer Email / Reply ◄──────────────────────────► Zapier Catch Raw Hook / n8n
             (replies & bounces stop all future follow-ups)
```

## 3. Environment Variables by Tool (`.env.pilot.local`)

Run `npm run configure:integrations` to enter these interactively with validation, or edit `.env.pilot.local` directly. Never commit `.env.pilot.local`.

- **Core (already generated locally)**
  - `LEDGER_ADMIN_PASSWORD` — Admin login password (>= 12 chars)
  - `LEDGER_MASTER_KEY` — 32-byte base64 key encrypting webhook signing secrets
  - `LEDGER_ALLOW_LIVE` — Keep `0` (test mode) until Resend and domain checks pass
  - `LEDGER_PUBLIC_URL` — Exact public HTTPS origin (e.g. `https://ledger.yourdomain.com`)
- **Resend (Free tier)**
  - `RESEND_API_KEY` — API key with sending & receiving access
  - `RESEND_FROM` — Verified sender (e.g. `Ledger <followups@yourdomain.com>`)
  - `LEDGER_REPLY_DOMAIN` — Verified receiving domain (e.g. `reply.yourdomain.com`)
  - `RESEND_WEBHOOK_SECRET` — Webhook secret (`whsec_...`) for `https://YOUR-HOST/api/provider/resend`
  - `LEDGER_ALERT_EMAIL` — Admin email for operational failure alerts
- **Zapier (Free tier)**
  - `LEDGER_WEBHOOK_HOSTS=hooks.zapier.com` *(already configured locally)*
- **OpenAI (Low-cost)**
  - `OPENAI_MODEL=gpt-4.1-nano` *(already configured locally; alternative: `gpt-4.1-mini`)*
  - `OPENAI_API_KEY` — Your OpenAI API key (optional; feature stays disabled if empty)

## 4. Safe Go-Live Checklist

1. Create free/low-cost accounts for the services you want to use (Resend, Zapier, optional OpenAI).
2. Run `npm run configure:integrations` to save and validate keys into `.env.pilot.local`.
3. Run `npm run check:config -- --strict` to confirm every required value is green.
4. Start the server (`npm start` locally, or `docker compose --env-file .env.pilot.local -f compose.pilot.yml up -d --build` on your host).
5. In Ledger → **Integrations**, generate a business API key (`ldg_...`) and connect Zapier or n8n (see [zapier/README.md](zapier/README.md) and [n8n/README.md](n8n/README.md)).
6. Test with a synthetic `consent: false` record:
   ```bash
   node scripts/zapier-verify.mjs --url https://YOUR-HOST --key ldg_YOUR_KEY --type lead
   ```
7. Only after verifying inbound reply routing, bounces, and unsubscribe links, set `LEDGER_ALLOW_LIVE=1`, restart Ledger, and toggle the business to Live mode in **Settings**.
