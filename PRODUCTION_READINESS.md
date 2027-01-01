# Ledger managed-pilot readiness

Assessment: 1 January 2027. Basis: `release/production-readiness` at `ceb32cc` (main at `394eaff`). This is a tested development candidate, not a deployed or certified production service.

## Verified in Node.js 24

| Check | Result |
|---|---|
| TypeScript lint | Pass |
| Automated unit and API/integration tests | 63 passed, 0 failed |
| Vite and server production build | Pass |
| Production smoke | Pass: health, access, intake deduplication, persistence, clean shutdown, SQLite backup and restore |
| Encrypted recovery smoke | Pass: AES-256-GCM, wrong-key and tampered archive rejection, legacy restore, revoked access on recovery |
| Zapier signed event self-test | Pass (local, no external provider calls) |
| GitHub Actions (application and container jobs, commit `f098f52`) | Pass: browser smoke at 1280px/390px, application checks, Docker build/start and encrypted backup health |
| npm dependency audit (all dependencies) | 0 known vulnerabilities reported at time of check |

Tests use synthetic records, private temporary databases and simulated provider calls. No live emails, paid API calls or actual customer data were used.

## Changes in this development branch

- Recompute the quote deduplication key on ordinary quote edits and reject collisions before updating. Preserve existing converted-enquiry intake identities. Normalize phone-only quote intake and validate contact details.
- Require typed consent, reset implicit existing consent when contact details change, default new quote forms to unchecked consent and reset the checkbox on contact edits.
- Neutralize formula-like text in quote and enquiry CSV exports. CSV reports are not lossless backup files.
- Encrypt pilot backup archives with an independent, required AES-256-GCM key; support legacy plaintext recovery for backward compatibility. Verify archive authentication before publishing restored storage. Separate encryption/restore code, setup, container configuration, CI and operational documentation.

## Go-live gates

- [x] Lint, unit/API/integration, production build and recovery smoke
- [x] Authentication/business scope, duplicate submissions, consent, approved sends, retry, reply and unsubscribe tests in simulated delivery
- [x] Current dependency audit
- [x] Browser-rendered quote workflow at desktop and phone viewport sizes (Playwright CI passed). This is a targeted smoke test, not a complete accessibility audit.
- [ ] Review remaining screens with assistive technologies and real pilot users.
- [x] Docker image build, Compose configuration, health/start and encrypted backup container checks passed in GitHub Actions.
- [ ] Expanded container restart and authenticated restoration check added to CI; verify the new workflow result.
- [ ] Configure the HTTPS domain, firewall, environment and monitor; verify with live test-only infrastructure.
- [ ] Transfer encrypted archives to authorised off-host storage, configure its retention and validate a restore after host loss; keys must be separately protected.
- [ ] Verify real outbound delivery and authenticated inbound reply/opt-out routing with controlled, explicitly authorised test accounts. SMTP alone requires manual reply handling; do not promise automated reply detection without a supported inbound integration.
- [ ] Verify configured n8n/Zapier endpoints using synthetic data and check optional AI provider behaviour and privacy configuration if enabled.
- [ ] Complete operational review of access, privacy/retention and lawful contact practices for the pilot, including UK data protection and electronic-marketing obligations. This is not a legal compliance certification.
- [ ] Review historical duplicates/dedup keys and old plaintext backup inventory before migration; no customer data migration was run.
- [ ] Confirm operational rollback, owner/admin training and approval for a controlled pilot.

Do not enable live delivery or deploy publicly until the remaining gates are reviewed. See README for setup, restoration and rollback procedures.
