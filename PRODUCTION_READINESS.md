# Ledger — managed pilot readiness, 1 January 2027

## Release model and scope

This audit uses the exact release snapshot `ceb32ccb92e5cb7fade462e8e981827e3f6fd66c`. The main snapshot at `394eaff35b922f82c0060bb4696eba80c8c5cfa8` is its ancestor (release is two commits ahead, zero behind). The application remains React/Vite, Express and Node 24 with a single persistent SQLite database. The intended deployment is one controlled host, not multiple replicas or self-service SaaS.

This change is a **pilot hardening candidate**, not a certification of production readiness. Start in test mode. Do not import real customers, enable live delivery, execute external tools or deploy without the owner's permission and the checklist below. No real customer email, external provider credentials, production data or production host is needed to run the tests.

## Changes in this release candidate

- Administrator credential rotation permanently revokes stale administrator sessions, including after credential reuse. Existing admin sessions will need one new sign-in on upgrade; client sessions remain independent. Synthetic multi-account tests exercised isolation and independent revocation.
- Quote editor saves only changed fields, validates a revision token, and rejects stale concurrent edits instead of reopening a replied quote or re-enabling consent. Lead edits clear permission when either contact field changes and require a valid email for permission.
- Manual and API quotes use validated contact fields and normalized duplicate checks, including converted enquiries. Email permission no longer silently carries over to a changed address if permission is omitted; the quote editor resets permission when editing an email, and new quotes default to no permission. Permission changes are logged and old pending approvals are blocked on a recorded reply. Existing records need an operator review of historic permissions and duplicates; stale keys are rejected safely rather than overwriting a mismatched contact.
- Quote CSV downloads neutralize spreadsheet formula cells. API idempotency replays return 410 if the associated record has been deleted or the full cached response is over 30 days old. An operation identity/hash remains until the business is deleted so an old retry cannot reapply an operation. Integration clients must not retry 410 with a new key automatically.
- A provider delivery callback that arrives while the sending record is still unresolved asks for a retry. Reply matching uses the historical delivery recipient; suppression follows the actual reply address. Do not re-send after an in-flight ambiguous failure if consent, recipient, status or pause/live controls changed. SMTP errors are kept generic; inspect the relay securely.
- Automation-agent test events stay simulated, including with live configuration; explicit negations do not run or create drafts. Multi-trigger workflows start at the matching event. The visual workflow engine receives database-backed events from enquiry intake, quote creation/conversion, replies, won transitions and due work. Due event identities are recorded to avoid repeating on each scheduler tick. Queue for Approval creates a real draft only for an eligible open record (or references an existing pending draft), never dispatches directly. Dry runs do not create customer messages. AI, appointment, invoice and review-request nodes are explicitly **internal review tasks**, not integrations that generate or schedule actual additional emails. The model feature remains optional and individually confirmed. Do not configure an external sending workflow.
- The Zapier direct execution route requires both live switches, an exact operator-approved allowlist and explicit confirmation; default configuration disables execution. The signed n8n/Zapier event and business intake API remain unchanged. Allow only actions that cannot send customer follow-ups; Ledger cannot verify all behaviour of remote tools. Listing tools can contact the configured Zapier server but cannot run a tool.
- Mobile quote cards expose edit, status, history and messaging controls without horizontal scrolling; the desktop table remains. Forms default to opt-in rather than prechecking consent. Added error feedback and destructive-action confirmation. Browser tests exercise administrator login, enquiry capture, conversion and quote creation at 1280px and 390px.
- Authenticated encrypted local backups and optional encrypted off-host backup replication with a separate key, read-back verification, health checks and encrypted restore. Local backup continues even when the remote copy fails; the loop retries the remote copy every five minutes. Health checks authenticate the latest available archive and reject corrupt, stale, wrong-key or aliased destinations, rather than trusting age alone.

- Managed revenue-recovery reporting snapshots observed won quote values and separates recorded real sends, recorded replies and signed-provider reply evidence; it never claims collected revenue or causation. A no-API qualification checklist and standard reply draft support operator review without a paid AI call. Aggregate CSV reporting avoids customer details.

## Verified audit results

- Main: exact reconstructed tree hash matched GitHub; lint/build pass, all 47 tests pass using the direct Node test runner (the original tsx launcher hit an executor IPC restriction).
- Release: exact ZIP tree matched GitHub; 61 tests, lint/build, production smoke and signed integration self-test pass locally. Its [baseline GitHub CI run](https://github.com/prxshant00/ledger-followup/actions/runs/53151523159) reports success for both verify and Docker container jobs.
- Integrated candidate: 90/90 unit/integration/API tests and 8/8 real Chromium desktop/mobile browser tests passed. TypeScript lint, production build, encrypted recovery smoke, simulated signed Zapier integration self-test, local restart/restore smoke and temporary pilot setup checks passed. A synthetic database upgrade from the previous application build preserved existing quotes and correctly excluded historical wins without tracked evidence. npm audit reported 0 known advisories on 1 January 2027. The browser run used a locally provisioned Chromium binary. Docker is not installed locally; the integrated candidate requires a fresh GitHub Actions container run before deployment.

## Verify in a clean checkout

```sh
npm ci
npm run lint
npm test
npm run build
node scripts/production-smoke.mjs
npm run zapier:test
npm audit --audit-level=high
npx playwright install --with-deps chromium
npm run test:e2e
```

The smoke script uses a disposable open SQLite database, an isolated production subprocess (live delivery disabled), temporary credentials, a local directory simulating off-host storage, and checks encrypted backup, wrong-key/corruption rejection, access revocation, no-overwrite restore and restart. It does not prove a remote backup mount or a real mail provider works.

## Configure a managed host (only after approval)

1. Choose a supported Linux host, private administrator access and a firewall allowing HTTPS and the necessary Caddy certificate challenge traffic. Restrict DB and backup volumes. One application process only. Enable disk encryption and log rotation at the host.
2. Use the new audit branch/PR only after review and green CI. On the host, use the existing `.env.pilot.local` configuration flow in README. Set a strong unique admin password and random 32-byte base64 master key outside Git. Set exact HTTPS `LEDGER_PUBLIC_URL`, matching `LEDGER_HOST`, `LEDGER_ALLOW_LIVE=0`. Do not expose the app port; Caddy is the trusted proxy.
3. Configure local/off-host backups below. Preserve both the app master key and separate backup key securely outside Git and off the application host. The keys serve different purposes. Do not put them in an exported onboarding pack or in support tickets.
4. From the checked-out build, run `docker compose --env-file .env.pilot.local -f compose.pilot.yml config --quiet`. After deployment approval, run `docker compose --env-file .env.pilot.local -f compose.pilot.yml up -d --build`. With off-host enabled, append `-f compose.offhost.yml` before the subcommand and set the host mount variable.
5. Check `https://YOUR-HOST/api/health`, certificate renewal, container status, log rotation, external uptime alerts and backup age. Check `docker compose -f compose.pilot.yml logs --tail 100 app backup` without copying private data into tickets.
6. In test mode, use fictional customer data and separate administrator/client sessions. Verify the workspace cannot access another business, invitations expire and reset revokes sessions, quotes convert correctly, duplicates return 409, and unapproved previews cannot send. Confirm outgoing n8n/Zapier connections validate signatures and do not send mail.
7. Use Resend for automatic inbound replies/bounces. Configure the verified sending/receiving domains, DNS and webhook signature secret as described in README. With explicit permission, validate delivery, replies, bounces and unsubscribe using only controlled test addresses. SMTP-only is outbound delivery: manual reply or a separately verified business API intake is required; interrupted SMTP sends cannot safely be retried automatically. Do not enable a new external sending route.

### Encrypted off-host backup

- Provision an independent remote filesystem or a storage gateway with an encrypted connection and restricted service identity. Ensure the remote mount persists over reboot, is writable by the container's non-root user, and **fails closed rather than silently falling back to the local directory**. Configure and test the host's mount and monitor connectivity. A second directory on the same host does not qualify.
- Use the **separate** `LEDGER_BACKUP_KEY` in the protected `.env.pilot.local` (mode 0600). Fresh setups generate one; for existing deployments generate with `openssl rand -base64 32` and securely preserve prior keys. Do not commit it. Compose passes the key only to the backup service.
- Set `LEDGER_OFFHOST_HOST_DIR` to the verified mounted directory. Check that it is actually remote (for example, using the host's mount inspection), then use the two Compose files:

  ```sh
  docker compose --env-file .env.pilot.local -f compose.pilot.yml -f compose.offhost.yml config --quiet
  docker compose --env-file .env.pilot.local -f compose.pilot.yml -f compose.offhost.yml up -d --build backup
  ```

- Completed local backups in Compose are encrypted, mode 0600 and retained for 14 days. The versioned AES-256-GCM envelope uses a random nonce and authentication tag; the ciphertext is authenticated against the verified SQLite snapshot before publishing, then copied off-host and read back to verify the bytes. Remote retention/versioning and deletion protection are the host operator's responsibility; use an agreed retention schedule and restrict restore access. Backup health authenticates the latest eligible local snapshot and, when configured, the recent encrypted copy. The container allows 60 seconds for streaming validation. It fails for invalid or aliased destinations. Health is not proof of physical remoteness: monitor the actual mount and perform a restore drill.
- To restore an encrypted snapshot, stop the application, keep live delivery off, preserve the original DB and master key, provide the backup key securely and run the existing restore command against a **new** target:

  ```sh
  node scripts/restore.mjs /path/to/snapshot.db.enc /path/to/recovered.db
  ```

  The original snapshot and target DB are not overwritten. Restore rejects wrong keys and corrupted data, revokes previous sessions and API keys, disables live mode, blocks previously pending deliveries, and disables Zapier MCP. Reconcile provider receipts and suppression/opt-outs received after the snapshot before enabling live mode. Legacy plaintext backups remain restorable but need encrypted disk storage and controlled access.

### Rollback and incident response

Keep the previous reviewed image/tag plus a verified pre-upgrade backup. If the new release is unhealthy, disable live delivery and stop the single application container. Preserve the current failing DB as evidence. Prefer reverting the app image only if schema compatibility is confirmed; otherwise restore a verified pre-upgrade backup to a new path. Keep original keys. Start the recovered app in test mode, verify readiness and tenant access, re-establish integrations and reconcile any email accepted, replies or opt-outs since the backup before re-enabling sending. Do not apply a destructive schema downgrade on the live database.

If a credential leaks, revoke affected API keys, reset client access, rotate the affected provider credentials, and review operations. Preserve the master key until encrypted integration secrets have been migrated or reconfigured; a blind key rotation makes existing values unreadable. If a send is ambiguous, inspect provider logs, rather than manually reissuing the same message. Do not send real customer details in operational alerts or error reports.

## UK data protection and marketing review

Ledger uses a conservative permission gate; this is a technical safeguard, not a legal determination that a message is permitted. Document a lawful basis and the applicable PECR analysis, that permission was actually obtained (who/when/source and wording), identity and opt-out information, and any applicable customer relationship. Never mark consent by default or import guessed permission. An opt-out overrides permission and must be reconciled after a restore. Restrict marketing and transactional use to appropriate purposes; a quote enquiry is not a blanket marketing permission.

The business and operator must agree controller/processor responsibilities, processing agreements and subprocessors (email, AI and integrations), retention/deletion schedules, incident procedures and customer access/erasure processes before real data is used. Cached idempotency responses are scrubbed, but customer records, message histories, integrations, logs and backups still require a defined retention and deletion process. The application does not implement a complete automated GDPR rights workflow or evidence register. Review ICO guidance, noting it may change:

- [ICO: Electronic mail marketing (PECR)](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guide-to-pecr/electronic-and-telephone-marketing/electronic-mail-marketing/)
- [ICO: Storage limitation](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/data-protection-principles/a-guide-to-the-data-protection-principles/storage-limitation/)

## Pilot gate checklist

- [x] Both baseline trees verified against GitHub; main: 47 direct Node-run tests; release: 61 tests, lint/build/smoke and signature checks.
- [x] New simulated regression tests and production recovery script; review exact candidate CI/test results in PR.
- [x] Scope, session, CSRF origin, signature, duplicate, permission, opt-out and retry safeguards reviewed; changes cover identified defects.
- [x] Integrated desktop/mobile browser suite passed locally.
- [ ] Exact integrated candidate Docker build and GitHub CI. The Docker runtime was unavailable locally.
- [ ] Real host, HTTPS/DNS, monitored backups/restore from independent off-host destination, restart and rollback rehearsal.
- [ ] Verified Resend delivery, reply routing, provider events and unsubscribe using explicitly approved controlled addresses. SMTP fallbacks require manual reply handling.
- [ ] Client-specific n8n/Zapier trigger/signature/duplicate checks; no external customer sender or previously imported legacy n8n sender.
- [ ] Review customer permissions, UK privacy and electronic-marketing controls with the operator; agree data retention and recovery reconciliation.
- [ ] Confirm administrator access, client invite/revocation and no cross-business data leakage on targeted infrastructure.
- [ ] Explicit approval to enable live delivery.

Residual risks include single-host availability, shared host/operator access, real provider timing and network behaviour, unreviewed historic data, external integrations and dependency advisories disclosed after the audit. This is a source review and automated test pass, not an independent penetration test. Avoid representing "0 known vulnerabilities" from a dependency scan as absence of security defects.
