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
- **Access**: the preview gate is `orgLedgerAccess` in `src/server/entitlements.ts` (SPEC 3.1). Roles and rights come from `@kitstak/ledger-bridge`; pages
  gate with `ledgerPage(path, nav)`, routes with `apiRoute(handler, { rights })`, actions in the domain with `requireRight`.
- **Words**: no em or en dashes, no double dashes, and never "billing" or "subscription" on screen (`copy-rules.test.ts`). Debit and credit only on the
  Journal, the chart of accounts and reports.
- **Migrations**: `drizzle/README.md`. **Seed**: `pnpm -F kitstak-ledger db:seed <org-slug>` (wipes the org's Ledger rows, then setup, customers and vendors, invoices, collections, bills, expenses, bank).

Phase status: Phase 0 (scaffold), Phase 1 (customers and vendors), Phase 2 (invoices and posting), Phase 3 (collections), Phase 4 (bills and payments), Phase 5 (expenses) and Phase 6 (bank import and matching) done. Phase 1: customers on `core.customers` with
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
behind `POST /api/v1/attachments` and `GET /api/v1/attachments/[id]`, bytes in the database); duplicates (vendor reference key, look alike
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
recorded, written to `test-results/seed-statements/`, brought in twice, every suggestion confirmed by finance@ but the 3 planned lines.
Other routes render their gate and empty state; screens fill in by phase (SPEC 13).

Browser flows: `e2e/` (Playwright, 4 projects: 1440 and 390 wide, light and dark). Start a dev server with the seed loaded, then
`E2E_BASE_URL=http://localhost:3700 npx playwright test`. Each flow reseeds the kitstak org's Ledger rows first, so they run one at a time and only
against a local database. A second dev server beside another one: `NEXT_DIST_DIR=.next-e2e` plus `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL` and
`TRUSTED_ORIGINS` for its port.
