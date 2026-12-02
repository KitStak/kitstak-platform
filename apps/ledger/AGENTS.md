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
- **Migrations**: `drizzle/README.md`. **Seed**: `pnpm -F kitstak-ledger db:seed <org-slug>` (wipes the org's Ledger rows, then setup, customers and vendors, invoices).

Phase status: Phase 0 (scaffold), Phase 1 (customers and vendors), Phase 2 (invoices and posting) and Phase 3 (collections) done. Phase 1: customers on `core.customers` with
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
Other routes render their gate and empty state; screens fill in by phase (SPEC 13).

Browser flows: `e2e/` (Playwright, 4 projects: 1440 and 390 wide, light and dark). Start a dev server with the seed loaded, then
`E2E_BASE_URL=http://localhost:3700 npx playwright test`. Each flow reseeds the kitstak org's Ledger rows first, so they run one at a time and only
against a local database. A second dev server beside another one: `NEXT_DIST_DIR=.next-e2e` plus `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL` and
`TRUSTED_ORIGINS` for its port.
