# Ledger — Recovery Pilot launch guide

## The problem and the customer
Busy quote-driven service firms do not necessarily need another CRM. The owner needs to know that the enquiries already arriving, and quotes already sent, are being handled consistently. A missed caller, an unowned enquiry or an unanswered estimate can quietly disappear while technicians are working.

Start with small UK heating/plumbing, electrical, roofing or property-maintenance teams that (a) receive regular inbound enquiries, (b) quote work, (c) have no consistent owner/next step for each opportunity, and (d) can supply an authorized snapshot of existing quotes. A business with little inbound demand or no quoting process is not a fit for this offer.

### Evidence, and what it does not prove
- [BT/Censuswide (October 2026)](https://newsroom.bt.com/ai-from-bt-launched-to-help-uk-firms-adopt-ai-with-confidence-targeting-37-billion-lost-through-missed-calls/) surveyed 1,500 UK SME decision-makers; 67% reported missing at least one potentially valuable call on an average day. The national revenue-loss estimate in the report is self-reported/modelled, not measured revenue recovered by any particular tool.
- [HomeServe/Opinium (March 2023)](https://www.homeserve.co.uk/about/homeserve-media-centre/Ghosted-Tradespeople) asked 2,000 UK adults about being ignored by tradespeople. 41% reported experiencing it. This supports enquiry/quote communication as a real frustration, not a conversion-rate forecast.
- Existing products already do a lot: [Jobber](https://www.getjobber.com/features/quotes/) provides automatic follow-up and online quote approval; [Tradify](https://www.tradifyhq.com/uk/features/customer-enquiry-software-app) captures enquiries and connects them to jobs, invoices and reminders; [ServiceTitan](https://help.servicetitan.com/docs/follow-up-on-opportunities-1) manages unsold estimates and opportunities. Do not claim automated quote follow-up, ownership or dashboards are exclusive to Ledger.

## The distinctive offer
**Find the jobs hiding in your existing pipeline — without replacing your current systems.**

Sell a managed, low-friction **14-day recovery pilot**, not an all-in-one CRM or a promise of new leads. The system's specific workflow is:
1. Capture/import existing enquiries and quotes into an isolated business workspace.
2. Run a Recovery Desk audit: group evidence-based reasons for review and count each quoted value once.
3. Start the fixed-cohort pilot; the starting list and recorded amount become a benchmark.
4. Work the same daily desk. Assign the enquiry owner, record the real callback/reply or next review, and give open/replied quotes an explicit internal review owner and date. The upcoming review list returns the quote to the desk when due or after a new reply or material change. This never changes approved customer-send schedules or grants contact permission. Use existing approval-gated follow-ups where authorized, then reconcile quote outcomes.
5. Show how many starting records are currently won/lost, still flagged, no longer flagged but open, or removed. For currently won starting records with an observed transition during the pilot, show the recorded quote value at that transition (not a claim of caused revenue).
6. Finish the pilot, freeze the aggregate evidence, and share the report. Continue working the desk for new arrivals throughout.

This is an outcome-accountability workflow; the advantage to test is **speed of first value, working alongside existing tools, and defensible evidence for a managed service**. It is a positioning hypothesis, not proof that no incumbent could replicate it. Price only after piloting with real qualified businesses.

## Five-minute sales demo (no real customer data)
On an administrator account:
1. Add Business → **Open safe demo workspace**; then **Open Recovery Desk**. The workspace is marked fictional, with a missed-call reminder, an overdue £1,250 estimate and a £750 quote whose fictional customer reply status is recorded.
2. Start the recovery pilot. The deal-value benchmark is £2,000 and three review items; figures are fictional. The demo cannot enable live delivery even if production credentials exist.
3. Select the missed call and show the existing owner, qualification, callback outcome and next review controls. Record a fictional callback outcome. Never call the sample contacts.
4. Review the replied quote and mark **Won**. Return Home: the active cohort reflects the recorded win value and remaining review items.
5. Finish the pilot and export the final evidence CSV. It contains aggregate counts and observed values only.
6. Demonstrate the client account separately if needed; clients can view and export their own evidence, but only the administrator starts or finishes a pilot. The admin controls approvals and live delivery.

If revisiting the existing demo, the records may reflect earlier fictional actions. Create another *isolated demo workspace* via the provisioning checkbox rather than clearing or inventing real records. Do not import into a fictional workspace. Demo workspaces are labelled, excluded from real portfolio totals, and cannot go live. Real workspaces remain separate.

## First actual customer
**Before data:** ask where their genuine new enquiries arrive, how many and what they cost, who follows them up today, which estimates are left open, and the normal response window. Ask them to check their own recent call/quote records. Do not use a survey percentage as their loss estimate. Ask for a limited trial only if they can name a real recent case and want it fixed.

**Setup:** create the real workspace with the relevant blueprint, no demo data, verified timezone, reviewed templates, and start in test mode. Download the always-available blank CSV template, import authorized open quotes through the non-writing preview and confirmation, then manually log initial enquiries or configure the existing signed/API intake for one current source. A phone connector/receptionist, SMS or WhatsApp is not included by default. Reconcile duplicates, contact permission, suppressions and actual statuses before any send. Import values in the workspace currency using a decimal point; mismatched currencies and ambiguous separators are rejected. Re-import cannot grant previously missing or changed-contact email permission; document fresh permission individually.

**Daily operation:** use Home Recovery Desk (administrator) or Today’s work / Recovery desk (client, opens on sign-in), resolve the highest-priority customer reply / new enquiry / callback, assign owner and next review, and review drafts. Both roles can open a new enquiry directly from their home screen. Pending approvals are prioritised above collapsed, unsent test previews; clients can view but not approve. An operator still has to handle calls and decide what to do. Do not interpret a review flag as permission to contact; suppressed contacts remain internal-only.

**Evidence:** take the baseline after the client verifies the input, not from a partial import. Export the 14-day cohort, weekly lead report and final aggregate snapshot. Record a quote as won only if actually agreed by the client; reconcile money collected from accounting separately. Avoid counting demo figures, untracked, changed-currency or reopened outcomes as recovered revenue. New arrivals work through the daily desk but don't alter the pilot cohort.

**Decision:** review evidence together at day 14. Did the desk save time? Did response and ownership become more consistent? Were actual opportunities won, lost or still open? Ask whether the client would pay for the ongoing value *before* expanding to the next business. No guaranteed conversion or revenue claims.

## Safe release and operations
- New database structures are additive; active cohort references have business scope and are removed when finished. Deleted quotes become unavailable records; no customer names, email bodies, phone numbers or addresses are copied into pilot snapshots. Business deletion cascades.
- Start and finish require an authenticated admin and explicit confirmation. Client accounts get only scoped read/export access. No provider or new send operation is added by the pilot.
- Sample workspaces use permanently test-only delivery; existing production send gates still apply, with no SMS/calendar integration added.
- Portfolio totals exclude sample workspaces and show separate currency buckets rather than summing GBP, INR, USD, etc.
- A real deployment needs stable hosting, HTTPS, local and independent recovery backups, tested restore, configured credentials, controlled approved-provider tests and monitoring. The existing laptop host is single-host availability, not an always-on guarantee.
- Do not roll back a database with newly accepted writes without reconciling them; keep consistent snapshots. No live customer messaging can be enabled merely by releasing code.
