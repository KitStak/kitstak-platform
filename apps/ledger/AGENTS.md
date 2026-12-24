<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## KitStak Ledger rules

Spec: `docs/ledger/SPEC.md` (source of truth). Stack and layering copy `apps/pulse`. Dev port 3700.

- **Money**: whole cents in `bigint` (`src/lib/money.ts`), rounded once per line, half away from zero. Cents leave the server as decimal strings. No floats.
- **One writer of the books**: only `src/server/domain/posting.ts` inserts journal rows (ESLint rule plus `posting-writer.test.ts`). Rules are pure in
  `posting-rules.ts`, one builder per row of SPEC 4.4, each unit tested.
- **Database guard (R13)**: every domain export is `scoped(...)`; `asSystem(reason, fn)` callers are listed in `src/server/db-guard.test.ts`. Tests run
  with `LEDGER_DB_GUARD=1`.
- **Access**: the plan gate is `orgLedgerAccess` in `src/server/entitlements.ts` (the `ledger` entitlement, like Pulse, since the launch on 2026-12-02) and `assertPlanAllows` in `src/server/plan-gate.ts` (SPEC 3.1). Roles and rights come from `@kitstak/ledger-bridge`; pages
  gate with `ledgerPage(path, nav)`, routes with `apiRoute(handler, { rights })`, actions in the domain with `requireRight`.
- **Words**: no em or en dashes, no double dashes, and never "billing" or "subscription" on screen (`copy-rules.test.ts`). Debit and credit only on the
  Journal, the chart of accounts and reports.
- **Migrations**: `drizzle/README.md`. **Seed**: `pnpm -F kitstak-ledger db:seed <org-slug>` (wipes the org's Ledger rows, then setup, customers and vendors, invoices, collections, bills, expenses, bank, close, and checks QuickBooks is not connected).
  `db:seed ledger-only` makes the `ledger-only` org first (its owner owner@ledger-only.example and bookkeeper books@ledger-only.example, password
  `SEED_PASSWORD` or the WMS seed's dev default, 4 typed customers) and then 12 typed invoices (one open in each aging bucket), 1 recurring
  template, 10 bills from 3 vendors, 6 card expenses and a CSV checking statement (`seed/ledger-only-org.ts`, `seed/ledger-only.ts`).
  Fail soft without any sibling app: `npx tsx scripts/ledger-only-db.ts` builds `kitstak_ledger_only` (core, `@kitstak/db` and Ledger only), then
  `DATABASE_URL=.../kitstak_ledger_only npx vitest run src/server/domain/ledger-only.db.test.ts` (skipped on a database with a sibling schema).

Phase status: Phase 0 (scaffold), Phase 1 (customers and vendors), Phase 2 (invoices and posting), Phase 3 (collections), Phase 4 (bills and payments), Phase 5 (expenses), Phase 6 (bank import and matching), Phase 7 (close) and Phase 8 (QuickBooks Online sync) done. Phase 1: customers on `core.customers` with
`ledger.customer_profiles`, vendors on `core.vendors` with `ledger.vendor_profiles` (`ledger_kinds`: never drop a kind another app added
unasked; archiving a temp agency needs the Crew yes), items, tax rates, terms, the chart of accounts and source mappings with their
Settings pages, and CSV in and out for the five setup streams (`src/server/csv`, `src/server/domain/setup-csv.ts`, `setup-import.ts`).
Phase 2: drafts in `domain/invoices.ts`, everything that posts in `invoice-posting.ts` (number taken inside the posting transaction), one document
DTO (`invoice-document.ts`) behind the PDF (`src/server/pdf`), the email (`src/server/mail`) and `/i/[token]`; `ledger.emails` is written in the send
transaction and delivered after it (the outbox locally, so no mail leaves the machine; a view link token is never stored); recurring drafts run on
the tick; the Journal, manual entries and the trial balance.
Phase 3: payments with the apply grid, credits applied later, applications removed, refunds and deposits in `domain/payments.ts` and
`deposits.ts`; write offs (limit and approval), disputes and promises in `collections.ts`; stored balances refreshed from their rows in
`receivable-core.ts`; aging as of any date (`lib/calc/aging.ts`, `domain/aging-reads.ts`; buckets less credit notes equal AR on every date,
unapplied payments equal Customer credits, property tested in `collections.db.test.ts`); reminders on the tick (`lib/calc/reminders.ts`,
`domain/reminders.ts`, unique per invoice and offset in the database); statements (`domain/statements.ts`, `pdf/statement.ts`); the
Collections, Payments, AR aging and Customer statement screens, Settings Reminders, Home "Needs you" and notifications. Each Needs you item
lands on a Collections list it is acted on from (`domain/collections-attention.ts`, `features/collections/attention-panels.tsx`: write offs
waiting with Approve and Turn down, missed promises with the follow up buttons, open disputes).
Phase 4: bills and vendor credits entered as numbered drafts with the photo or PDF (`domain/bills.ts`, files in `domain/attachments.ts`
behind `POST /api/v1/attachments` and `GET /api/v1/attachments/[id]`, kept by `@kitstak/documents`); duplicates (vendor reference key, look alike
asks with `fields.duplicate`); approval, send back, void, schedule and vendor credits in `bill-approval.ts`; the approve vs pay rule and auto
approve are pure in `lib/calc/bills.ts` (two approvers: enterer never approves, approver never pays; one approver: off); payments, the pay
run (one payment per vendor) and void payment in `bill-payments.ts`; stored amounts refreshed from applications in `bill-core.ts`; AP aging
(`lib/calc/ap-aging.ts`, `domain/payables-reads.ts`, equals Bills to pay on every date, property tested in `bills.db.test.ts`); the WMS
receipt match (`lib/calc/bill-checks.ts`, `domain/wms-purchase-orders.ts`, the org's own warehouse schema, fail soft); the agency check is
pure (`agencyCheck`, the 412 vs 396 example) and reads "Connect Crew" until Crew shares approved hours (Phase 9). Screens: Bills list, new
and edit, bill page, Pay bills, vendor page money, AP aging report and CSV, Settings Approvals, the bookkeeper "Approves bills" switch,
Home bill facts and Needs you items, the Bills badge (waiting for you), notifications. Seed step 5 (`seed/bills.ts`).
Phase 5: expenses (card or own money, numbered EXP- on entry) in `domain/expenses.ts` (only the person it belongs to changes it, lines must
add up to the receipt, the receipt rule at `settings.receipt_required_above_cents`), approve, send back and void in `expense-approval.ts`
(card: Dr lines, Cr the card; own money: Cr Owed to people), paying people back several at once in one payment (RP-) and void payment in
`reimbursements.ts`; who sees what in one place, `expense-core.ts` (`ap:read` all, an approver their own and their queue, a submitter only
their own; receipts follow the expense in `attachments.ts`); rules pure in `lib/calc/expenses.ts`; Pulse job tags read fail soft in
`domain/pulse-jobs.ts`. Screens: Expenses list (Mine, Waiting for approval, To pay back, All by right), New expense camera first, expense
page, Pay people back (`/expenses/pay`), the receipt limit in Settings Approvals, Home Needs you items, the Expenses badge, notifications,
`GET /api/v1/expenses` and `/api/v1/expenses/[ref]`. Seed step 6 (`seed/expenses.ts`, Owed to people $51.75 after RP-1001).
Phase 6: statements in as CSV, OFX or QFX (`lib/bank-statement.ts`, `lib/ofx.ts`; dedupe key the bank id, else a hash of the account, date,
amount, description and how many identical lines came before it in the file) through `POST /api/v1/bank/statements` (`mode=check`, then
`import`) in `domain/bank-import.ts`; suggestions pure in `lib/calc/match.ts` (every 4.9 window, sets of up to 6 from the 20 nearest, check
number wins, one record to one line), records per account in `domain/bank-core.ts`; confirm, create from a line (customer payment, vendor
payment, transfer, other money as a journal entry), not ours and undo in `domain/bank-match.ts`, every write by a signed in person (KL008: a
match row needs `confirmed_by`; KL009: a line reads matched exactly when it has live matches); a set of waiting payments becomes a deposit in
the same step (`makeDepositInTx`, the gap as its fee); transfers and their void in `transfers.ts`; rules and account details in
`bank-settings.ts`; reconcile (`lib/calc/reconcile.ts`, `domain/reconciliations.ts`: matched and not ours lines after the starting balance
date, finish only at $0.00, finished lines locked, an admin reopens the latest while its month is open). Screens: `/bank`, `/bank/[id]`
(views, filter, bulk confirm of close matches, Pick another, Create from this line, rules), `/bank/[id]/reconcile`, the unmatched bank lines
report and CSVs, Home cash and Needs you, the Bank badge. Seed step 7 (`seed/bank.ts`): last month's statements made from what Ledger
recorded, written to `seed-statements/` in the e2e results folder (system temp, outside the repo, `seed/output-dir.ts`), brought in twice, every suggestion confirmed by finance@ but the 3 planned lines.
Phase 7: the month end close. A closed month locks its documents in the database (0009, KL003 on the OLD and NEW date of every
posted invoice, payment, application, write off, deposit, bill, bill payment and application, expense, payment to people, transfer, and every
line of a posted invoice, bill or expense; derived fields stay writable, drafts are free) and months close in order with only the latest
reopening (KL010). Checklist steps read live in `domain/close-checks.ts` (bank accounts are checked from their first statement month; WMS
bills not invoiced and Pulse's own month read fail soft from `wms-purchase-orders.ts` and `pulse-jobs.ts`); ticks, the accrual review, tasks,
Close and Reopen in `domain/close.ts` (one transaction: re check, book the accrual and its reversal through `posting.ts`, replacing an earlier
close's accrual, save the snapshot); the template in `close-template.ts`; pure rules in `lib/calc/close.ts` and `lib/calc/accrual.ts` (the
Apex example). Profit and loss (whole months from `account_month_totals`) and the balance sheet (as of any date, year profit in equity) in
`domain/financial-statements.ts` and `lib/calc/statements.ts`; the snapshot and the live reports use the same builders. Screens: `/close`,
`/close/[month]`, Settings Close checklist, reports Profit and loss, Balance sheet and Close pack (with CSVs), closed month banners on
invoice, bill, expense, payment and entry pages, Home Needs you (your close tasks due, last month not closed). Seed step 8 (`seed/close.ts`):
every month before last closed in order (the month before last books the 3,500.00 Apex accrual), last month left open and blocked by the
bank lines. Pulse's same transaction lock and its blocking checks arrive with the Pulse bridge (Phase 9); without it the Pulse step is a
warning that reads whether Pulse closed the month.
Phase 8: QuickBooks Online sync (SPEC 8). Provider neutral `SyncDoc`s built from Ledger rows in `server/sync/docs.ts`; the provider
interface and `needsOf` in `server/sync/provider.ts`; QuickBooks only in `server/sync/providers/` (`qbo.ts` HTTP with request ids, Id and
SyncToken updates, void or delete, CDC, TrialBalance as monthly movement, 500 a minute and 10 at once per company; `qbo-map.ts` the objects
per document type, tax as its own non taxable line on a tax item or through a clearing account plus a journal entry, a refund as a journal
entry, what each object does per account, the owned fields hash). Pure rules in `server/sync/rules.ts` (request id sha256 cut to 50, retries
1, 5, 15, 60 minutes then 6 hours, the 8th parks, webhook HMAC, the totals check), `crypto.ts` (AES-256-GCM under `LEDGER_INTEGRATION_KEY`),
`matching.ts` (number, name, role; name, email; "Name (vendor)"), `errors.ts` (QuickBooks faults in plain words). The outbox: `postEntry`
queues in its own transaction (`domain/sync-outbox.ts`; never `opening`; a manual or payroll entry by its entry id; a payment again when a
credit is applied later; credit note and vendor credit applications by hand). Worker `domain/sync-worker.ts` (lease with SKIP LOCKED,
setup records made on the way, unchanged not sent, stale token refetch, conflicts, parking, `needs_reconnect`; on the tick and in `after()` of
every action). Connect, pause, disconnect and start fresh in `sync-connection.ts` (signed OAuth state plus an http only nonce cookie);
the wizard in `sync-mapping.ts`; Send again in `sync-resend.ts`; webhook, change feed, conflicts, bring in and ignore in `sync-remote.ts`;
the totals check in `sync-parity.ts` (the `sync_clear` close step needs nothing waiting, failed or in conflict for the month and a passing
check after the last send); page reads, the document chip and Home's Needs you in `sync-reads.ts`. Routes: `/api/v1/oauth/qbo/start`,
`/api/v1/oauth/qbo/callback`, `/api/v1/webhooks/qbo` (signature checked). Screens: `/settings/accounting`, `/settings/accounting/map`,
the chip on invoice, bill and expense pages, the Journal filtered by account. Tests run against recorded answers
(`server/sync/providers/__fixtures__/qbo`) and a QuickBooks test company in memory (`src/test/qbo-sandbox.ts`) through the real provider;
`qbo.live.test.ts` runs against a real sandbox only with `QBO_*` secrets; it repeats: it uses a month the sandbox's TransactionList
shows empty (A/R, A/P and Undeposited Funds are shared by every run) and makes its tagged accounts inactive at the end (QuickBooks
caps active accounts; it will not retire about 3 per run that hold a balance). Seed step 9 (`seed/sync.ts`): not connected, outbox empty.
Other routes render their gate and empty state; screens fill in by phase (SPEC 13).

Browser flows: `e2e/` (Playwright, 4 projects: 1440 and 390 wide, light and dark, 1 worker). `npx playwright test` from `apps/ledger`
starts what it needs on ports 3700, 3701 (gated Ledger), 3000 (WMS), 3300 (Portal) and 3100 (CRM), or reuses a server already
answering there, so stop your own dev servers on those ports first (global setup fails when the Ledger on 3700 is not on the e2e
database). Rerun only the failures with `npx playwright test --last-failed`. A failed flow keeps a trace with DOM snapshots but no
screencast (`E2E_TRACE=full` records it too; it makes the run about a third slower).

- Database: the flows never touch the dev database. `e2e/support/e2e-db.ts` clones it into `<dev name>_e2e` (`kitstak_crewledger_e2e`;
  `E2E_DATABASE_URL` for another) the first time and whenever the dev schema has columns the copy lacks: every app's migrations, then the
  rows through `postgres_fdw`, without the `ledger-load-fixture` org (about 50 s). A rebuild needs no connection on the e2e database.
  Global setup puts back the last run's snapshot. When that snapshot was taken today from the same Ledger code, packages and e2e
  support files it stops there (about 2 s); otherwise it runs `pnpm db:seed kitstak` (dated today), grants Ledger for the plan check,
  checks the seed is whole and copies every app table into the `e2e_snapshot` schema (about 50 s; `E2E_RESEED=1` forces it). A statement trigger on each table notes what a
  flow wrote; `resetToSeed()` (start of every flow) puts back only those tables and the sequences in one transaction, about a second,
  with no dropped connection, so the servers' pools are never cut. `core.session` is never put back. Tables a flow creates at runtime
  (a new WMS tenant schema) are not covered.
- Servers: `E2E_SERVERS=prod` (default) serves production builds through `e2e/support/serve.ts`: `next build` into `.next/prod`
  (`.next/gateprod` for the gated Ledger) only when a file of that app or of the shared packages (by content, so a commit alone does not count; other apps,
  `e2e/` and `playwright.config.ts` do not count) or a `NEXT_PUBLIC_` value changed (1 to 3 minutes per build, 3 at a time;
  `E2E_REBUILD=1` forces them), then `next start`. `E2E_SERVERS=dev` runs `next dev` as
  before (pages compile on first visit; on Windows start `pnpm dev` first and let Playwright reuse it). Either way every server gets
  `DATABASE_URL` of the e2e database and the WMS scheduler is off (`SCHEDULER_ENABLED=0`). The wms, portal and crm configs honour
  `NEXT_DIST_DIR` the way the Ledger's does. Production mode keeps mail queued (no Resend key: provider `none`).
  Integration flow 3 (`e2e/integrations.spec.ts`) clicks Send to Ledger on the real WMS bill page (`E2E_WMS_URL` for another port); the
  localhost session cookie signs the Ledger owner in to both. Flow 4 drives Pulse through `@kitstak/pulse-bridge` on the same database.
  Seed step 10 (`seed/integrations.ts`) drafts every approved WMS bill not exported to accounting (a bill is invoiced in one
  place only, F-125; the WMS seed exports none of Apex's and Harbor's), sends 4 invoices from Pulse Ready to bill and 2 program invoices.
  The seed keeps Pulse in step (`seed/pulse-sync.ts`): right after the wipe and again at the end it runs Pulse's own Ledger sync
  (`pnpm -F kitstak-pulse ledger:sync <slug>`, `runLedgerSync`), which takes Pulse's billed and cost rows for the wiped books out of open
  months through Pulse's delete path (job stats redone) and brings the fresh ones in. Ledger never writes Pulse rows; `billed_source` is
  left as it was (the seed stops if the wipe moved it). Without Pulse in the database it says so and goes on. Flow 4 first makes sure
  Summit Trail has Pulse work ready to bill (`ensurePulseWork`, `pnpm -F kitstak-pulse ledger:work kitstak SMT 42500`: one earned fee
  row through Pulse's `saveRevenue`, only when none of its jobs is ahead of what was billed).
  CRM accounts become customers through Add from CRM on the customer list (`domain/crm-accounts.ts`, SPEC 9.6, fail soft without the CRM).

Phase 10: polish and proof (SPEC 13). Reports list and filters (`features/reports/more-reports.tsx`, `report-filters.tsx`, pure math in
`lib/calc/report-math.ts`), the audit log at `/reports/audit-log` and `/settings/audit` (`audit-rows.tsx`). The move from QuickBooks (7.2) at
`/import/opening` (`domain/opening.ts`, migration `0013_ledger_opening.sql`): opening date, trial balance (no AR or AP rows), open invoices and
bills checked against the old books' totals to the cent, then Finish closes Before Ledger for good. Every stream in the import center
(`server/csv/doc-streams.ts`, `domain/doc-import.ts`: invoices, bills, expenses, payroll runs plus the 4 opening streams; all or nothing;
a second run is unchanged) and Export everything as one zip (`/api/v1/export/everything.zip`, streamed through `@kitstak/export-archive`). Settings General (name, address,
remit text, time zone, working days, PDF footer, logo through `/api/v1/attachments?for=logo`) in `domain/general-settings.ts`; Sample data
load and clear in `domain/sample.ts`. Seed step 3 (`seed/opening.ts`); `pnpm db:seed <slug> --fresh` stops after setup (flow 11 uses it on
`ledger-only`). Flow 11 `e2e/migration.spec.ts`, flow 15 `e2e/axe.spec.ts` (WCAG 2.1 A and AA, no serious or critical issue on 13 screens).
Every spec imports `test` from `e2e/support/test.ts`, not `@playwright/test`: it holds back the dev socket's `reloadPage` and
`serverComponentChanges` messages, because a fresh Turbopack server could send "HMR hash mismatch" reloads without end (flow 4 looped
1,059 times). Contexts made by hand use `newFlowContext`. Traces, shots, the session and the seed statements go to `E2E_RESULTS_DIR`
(default a folder in the system temp dir, `seed/output-dir.ts`), never under the repo, where Turbopack watches every file.
Flow 2 `e2e/invoices.spec.ts` (a hand made invoice with a taxed line, preview, send, PDF totals, the view link with no login).
Flows 13 and 14 `e2e/gate.spec.ts` run with the plan check enforced: `playwright.config.ts` starts a second Ledger on 3701 (`.next-gate`) and the
Portal (3300) and CRM (3100) with `ENTITLEMENTS_DEV_ALLOW_ALL=0` (`GATE_ENV` in `e2e/support/env.ts`); global setup grants `ledger` to kitstak
and ledger-only with the `@kitstak/entitlements` grant CLI and revokes any open Ledger row of northwind-robotics (`setUpLedgerEntitlements`
in `e2e/support/db.ts`). Northwind sees the plan lock screen in Ledger, no Ledger tile or money cards on the Portal home, a locked
"Open Ledger" in the Portal palette and a locked Ledger row in the CRM switcher. Flow 13 signs northwind people in with the CRM seed's password. Flow 12 finds nav links by test id (`nav-<id>`,
`mobile-nav-<id>`), never by name. Flow 10 deletes the seed step 10 WMS draft dated in the reopened month from the drafts step before
closing, and reads the accrual Pulse prefills before adding the Apex row. Full run 2026-12-02: 68 tests in 4 projects pass (a Windows
worker crash, 0xC0000409, can take one test down; rerun that file).
Performance (SPEC 14): `pnpm db:load-fixture` builds a throwaway org `ledger-load-fixture` with 20,000 invoices, 60,000 payments and
10,000 bills over 3 years, all posted through `posting.ts` (about 15 minutes once; `--fresh` rebuilds, `--drop` removes it). Then
`LEDGER_PERF=1 npx vitest run src/server/domain/perf.db.test.ts` (median of 5 after a warm up; `LEDGER_PERF_REPORT=<file>` writes JSON).
Measured 2026-12-02 on the dev laptop against local Postgres: Home 196 ms (target 400), Invoices open 33 ms and all 47 ms (400), aging as
of today 178 ms, 90 days ago 213 ms, 1 year ago 168 ms, 2 years ago 109 ms (500), invoice send 40 ms (800), a 5,000 line statement imported
and suggested 1,090 ms (10 s), a month closed 165 ms (10 s). Aging reads only documents with something left as of the date
(`agingInputs`); before that change it took 1,747 ms on this fixture.
The `/ledger` site screenshots (`apps/web/src/components/ledger/ledger-shots.ts`, `apps/web/public/ledger/shots/`) are real screens of
the seeded kitstak org.

Polish round 3 (2026-12-03, migration `0015_ledger_estimates_mileage.sql`): `/invoices/estimates` and `/invoices/estimates/[ref]` are
record routes in `route-missing.ts` (a full page load no longer 404s); estimates keep a discount (`estimate_lines.source_ref`, like invoices)
and files (`attachments.entity_type = 'estimate'`, ticked ones go with the estimate email), both copied by Turn into invoice; a blank or
$0.00 estimate cannot be sent or marked sent. Mileage: "Miles I drove" on a new expense, miles times `settings.mileage_rate` (Settings,
Approvals) on the travel account (6700, or `settings.mileage_account_id`), the rate kept on the expense, no receipt needed
(`lib/calc/mileage.ts`). Seed step 6b (`seed/volume.ts`) adds paid fulfillment invoices so every finished month lands at 10 to 25% profit
after the close step's accrual. Flow 16 `e2e/estimates.spec.ts`; DB tests `round3.db.test.ts`.

Site promises (`apps/web/src/components/ledger/ledger-content.ts`, `apps/web/content/docs/ledger/*`) and the screen that keeps each:

- [x] Invoices from WMS bill lines: Send to Ledger on the WMS bill page, drafts on `/invoices` (flow 3).
- [x] Invoices from Pulse Ready to bill and from a program price card (`pulse-bridge`, `program-invoices.ts`, flow 4).
- [x] Terms, sales tax rate table, credits, recurring invoices: `/settings/terms`, `/settings/tax`, `/invoices/recurring`.
- [x] PDF and email: Send on `/invoices/[ref]` (PDF route, the shared mail service).
- [x] Aging in 5 buckets, reminders on a schedule, promises, disputes on a line, partial payments and write offs: `/collections`, invoice page.
- [ ] Pay links through Stripe: not built; the site already says when they arrive is still being decided.
- [x] Vendor bills, approve, schedule, pay: `/bills`, `/bills/pay`; match to what arrived (receipt check on the bill).
- [x] Temp agency check against Crew hours: the bill page check (`crew-hours.ts`); reads "Connect Crew" until Crew shares approved hours.
- [x] Receipt photos, categories, job or client tags counting as Pulse cost, reimbursements: `/expenses`.
- [ ] Bank and card feeds that come in on their own: statements come in as CSV, OFX or QFX files on `/bank`; no live feed yet.
- [x] Matched to invoices and bills, what does not match flagged: `/bank/[id]` matching and reconcile.
- [x] Close checklist with owners, accruals, lock with a logged reason to reopen, Pulse checks as a step: `/close`, `/close/[month]`.
- [x] CRM shows balance, oldest open invoice and days past due (`ledger-bridge`, CRM balance column); Add from CRM on customers.
- [x] Projects tasks for collection follow ups and close items (`projects-task-dialog.tsx`).
- [x] Docs pages (what is Ledger, invoices, collections, bills, expenses, bank reconciliation, close, connected apps) map to the screens above.
