# Ledger — the revenue recovery desk for quote-driven service businesses

For the complete 14-day fixed-cohort workflow, safe demo, onboarding steps and result-based offer, see [Pilot launch guide](PILOT_LAUNCH.md).

## The product, in one sentence
Ledger helps a busy service business find enquiries and quotes that are falling through the cracks, assign the next action, follow up only where permitted, and show what happened — without replacing the tools the business already uses.

This is **not** a general CRM, an AI receptionist, a lead-generation agency, or a guarantee of incremental revenue. It is a focused, managed sales-process recovery layer. Start with UK plumbing/heating, electrical, roofing, landscaping and other quote-driven firms that already have inbound demand and a backlog of estimates. Initial buyer: owner, office manager or operations manager responsible for converting enquiries into jobs.

### Why this problem is worth testing

- [BT Business/Censuswide (Oct 2026)](https://newsroom.bt.com/ai-from-bt-launched-to-help-uk-firms-adopt-ai-with-confidence-targeting-37-billion-lost-through-missed-calls/) surveyed 1,500 UK SME decision-makers; 67% reported missing at least one potentially valuable call on an average day. This is commercial survey evidence, not independently measured lost revenue. Their aggregate revenue-loss estimate is modelled from respondents' estimates, so do not use it to forecast individual client results.
- [HomeServe/Opinium (Mar 2023)](https://www.homeserve.co.uk/about/homeserve-media-centre/Ghosted-Tradespeople) surveyed 2,000 UK adults; 41% reported having been ignored by a tradesperson. Quote requests were a common point where communication stopped. This is consumer self-report, not a conversion study.
- [Housecall Pro’s 2025 customer service report](https://www.housecallpro.com/resources/home-service-customer-service-report-trends-statistics/) describes a US homeowner survey in which response time and clear pricing affected hiring. US results are directional for the UK, not UK market sizing.

Established competitors offer phone answering, CRMs and automated follow-up. The positioning difference to test is the **audit → prioritized next action → controlled execution → outcome evidence** loop in one lightweight workspace; do not claim no competing product offers any of these features.

## The wedge: run a recovery audit before selling software

1. Ask a prospect where new enquiries arrive and where quotes live. How many actual customer enquiries and estimates are received weekly? Who is accountable for callbacks and unresolved quotes? What is their normal response and follow-up window? Ask what happened in a recent missed enquiry.
2. Show a synthetic workspace first (test mode). Do not ingest real personal data until the prospect agrees to the scope and the required privacy/data-handling arrangements. Never assume marketing permission based on an existing enquiry.
3. With the correct authorization, import existing quotes using the current quote CSV import; capture enquiries manually or via the signed/API integration. No phone answering or automatic SMS has been newly connected. Reconcile duplicates, consent, opt-outs, current quote dates/statuses and currencies.
4. On the Home screen (admin) or Recovery desk tab (client), see current waiting enquiries, overdue callbacks, draft approvals, unresolved replies, due quote follow-ups, completed sequences needing outcome review, missing ownership and unscheduled next actions. One record can have several reasons; the recorded quote value is counted once.
5. Review individual records using the desk links. Assign the owner and next review time, record a callback or reply, or update quote outcome. Use existing approved email pipeline where the client has authorized live delivery. An opted-out record is internal-only. A flag never grants contact permission.
6. Export the aggregate leak audit CSV. It contains no names, IDs, contact details, or message bodies. It is a point-in-time audit for the client, not a claimed revenue loss.
7. Compare the same audit again after 7 and 30 days. Keep denominators (new captured enquiries, active open quotes) and any changes in capture coverage alongside it. Use existing 7/30-day enquiry reports for actual recorded won quote values and follow-up associations. Ask the client to reconcile collected sales from accounting; Ledger does not prove causation.

### Example demo (fictional, not actual customer results)
A heating installer has a callback overdue, a website enquiry with no owner, and a £1,250 estimate marked replied. The Recovery Desk groups these in one internal review list, with reasons and links to exact records. An operator assigns the enquiry, reviews the callback record, and confirms the quote status. On the following audit, the completed records leave the review queue when their **recorded state** no longer meets the review rules. Show the actual changed outcome, not a projected conversion lift.

## The initial offer
Offer an implementation and managed recovery workflow, not another subscription dashboard: an agreed capture path, quote import/reconciliation, one person responsible for the daily desk, safe review/draft rules and a weekly aggregate recovery audit. Pricing and willingness to pay are not verified yet. Run 3–5 direct owner discovery conversations, then one 14-day controlled pilot before committing to a price or broad acquisition campaign. A suitable pilot has recurring lead and quote volume, documented permission, an owner willing to record outcomes, and a pain point it actually wants fixed.

Success measures: share of recorded new enquiries with first accepted email or independently recorded response, time-to-first-recorded contact (elapsed clock time, coverage reported), due callbacks completed, unresolved quotes reviewed, documented quote wins, and associated won value. Compare baseline and follow-up windows; don't infer sales saved from the value of open quotes.

## Engineering and launch constraints
- Read-only business-scoped recovery endpoint; no new API provider, background sender, database migration or dependency.
- Review threshold is 15 elapsed minutes for new open enquiries with no matching accepted email or reached callback recorded. This does not measure all offline communication, business-hour service levels, nor delivery receipt.
- Follow-up review uses quote schedule and gap; a 7-day closeout review after all recorded scheduled steps were accepted prompts an outcome decision, not more sending.
- A current quote estimate is not loss, profit, cash collected or a guarantee. Missing/zero quote values are shown separately.
- Live delivery disabled during validation. Existing authentication, workspace isolation, approval and suppression controls remain authoritative.
- Promote only after tests, branch review, and a separately authorized production rollout with database backup and rollback.
