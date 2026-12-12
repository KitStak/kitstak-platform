# Overhead: one view of what it costs to keep the doors open

Status: plan of 2026-12-04, built on branch `mike/overhead-view`. Owner: platform.

Goal: a customer sees all of their overhead (rent, utilities, equipment, insurance, salaried staff, other, and what repeats every month) in one
place, whichever KitStak apps they have. Pulse and Ledger are sold apart, so each app shows overhead from its own data and the bridge only adds to
it when a customer has both.

---

## 1. Decisions

| #   | Decision                                                                                                                                                                                                                 | Why                                                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O1  | Overhead uses the company cost categories both apps already share: `rent`, `utilities`, `equipment`, `salaried_staff`, `insurance`, `other` (`COMPANY_COST_CATEGORIES`, `packages/ledger-bridge/src/pulse-feed.ts`).     | One list means one layout and totals that agree between the apps.                                                                                                                                                     |
| O2  | Pulse gets an **Overhead** page at `/overhead`, in the More menu (the eight main items stay as they are).                                                                                                                | Pulse already holds company costs, the overhead per hour and the overhead gap, but only shows them inside Month close.                                                                                                |
| O3  | Ledger gets an **Overhead** report at `/reports/overhead`, from posted journal lines on accounts whose `pulse_cost_category` is in the company list.                                                                     | A Ledger only customer has everything in the books already: bills, expenses and payroll runs.                                                                                                                         |
| O4  | Ledger gets **recurring bills** (`/bills/recurring`), modelled on recurring invoices. The tick makes a **draft** bill on each run date. A recurring bill never posts or approves on its own and never sends email.       | Rent, software and insurance show up every month without typing. A person still checks each one.                                                                                                                      |
| O5  | Pulse gets **repeating company costs**, only for customers without Ledger. When Ledger is connected (`ledgerReady`), Pulse stops making them and the page says Ledger's recurring bills do that job.                     | A Pulse only customer still needs costs that repeat, and with both apps the cost must come from one place.                                                                                                            |
| O6  | The Ledger feed to Pulse also sends **payroll run lines** on accounts in the company list (in practice Office salaries, `salaried_staff`).                                                                               | Salaried staff were never reaching Pulse: payroll comes into Ledger as journal entries and the feed only read bills and expenses. Labor accounts have no category, so hourly wages still never reach Pulse as a cost. |
| O7  | The Pulse Overhead page flags a month and category that has both a typed cost and one from Ledger.                                                                                                                       | The spec already promised this check (Pulse SPEC 4.7, Ledger SPEC 9.4) and it was never built.                                                                                                                        |
| O8  | The Portal Ask box answers "What was our overhead last month?" from Pulse when the org has Pulse, else from Ledger, else says neither app is on the plan.                                                                | The Portal is the only place that sees every app.                                                                                                                                                                     |
| O9  | A salaried person's pay counts in one place only. When their pay is overhead (company costs), they should not also sit in a labor class whose wage feeds a job rate. The Overhead page says so in its "How we got this". | Pulse SPEC 4.1: "Put each cost in one place only."                                                                                                                                                                    |

---

## 2. Which customer sees what

| Customer has | Overhead lives in                        | Numbers come from                                                                     | Repeating costs                                   |
| ------------ | ---------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Ledger only  | Ledger, Reports, Overhead                | Posted bills, expenses, payroll runs and journal entries on company category accounts | Ledger recurring bills                            |
| Pulse only   | Pulse, More, Overhead                    | Company costs typed, imported, or made by a repeating cost; Crew time not on a job    | Pulse repeating costs                             |
| Both         | Pulse leads, Ledger's report still works | Ledger feeds Pulse (bills, expenses, payroll runs)                                    | Ledger recurring bills; Pulse repeating costs off |

---

## 3. Pulse

**Page** `/overhead` (`src/features/overhead`), money right needed to see dollars (`seesMoney`), `cost:manage` to add or change, `rate:manage`
to change overhead per hour (links to Labor, Rates).

- Month range: the last 12 full months plus this month, newest first.
- **By category table**: one row per company category, one column per month, a total column and a 3 month average column. Each month column
  picks that month, and the company costs of the picked month show below the table (the same `CostLedger` as Month close, where costs are
  added and changed). A row's tooltip says where the money came from (typed, imported, repeating, Ledger). A company cost typed under a kind
  that is not in the company list (supplies, freight) counts under Other, so the rows add up to the month total.
- **Overhead per hour**: the overhead per hour in the default labor class today, the suggested one (`suggestOverheadPerHour` over the last
  3 full months) and a link to Labor, Rates.
- **Covered or not**: per month, company costs, overhead absorbed by the hourly rate, and the gap ("Overhead your hourly rate did not cover"),
  the same numbers as `getCompanyBridge` for that month.
- **Time not on a job**: hours and cost per month (`indirectHours`, `indirectCents`), which are overhead too but are already costed through
  the time not on a job rule.
- **Repeating costs**: list, add, edit, pause and start again. When Ledger is connected the list stays (pause still works) with a note, add
  and edit are hidden, and `saveRecurringCost` refuses with a conflict.
- **How we got this**: the rules above in plain words, including O9 (a salaried person's pay counts in one place only).
- Month close links here: the "Company costs" tab and the "Overhead your hourly rate did not cover" step of the bridge.
- **Things to fix**: typed cost and Ledger cost in the same month and category.

**Data.**

- `pulse.recurring_costs` (migration `0019_overhead.sql`, RLS like 0007): `id`, `org_id`, `site_id` null, `category` (company list), `amount_cents`
  bigint, `vendor`, `note`, `day_of_month` 1 to 28 or null for the last day, `starts_on`, `ends_on` null, `active`, `created_by`, `updated_by`,
  timestamps, `version`.
- The tick (`tickOrg`) makes each due month's cost row through `saveCost` as source `system`, `source_ref = repeat:<id>:<YYYY-MM>`, dated the run
  day of that month, never ahead of today, never in a closed month (counted and skipped), never when Ledger is connected. A run that already made
  its row does nothing, and a month whose row was deleted is not made again. A closed month does not use up the catch up limit of 12 runs per
  tick. Pause logs `repeating_cost.paused`, start again logs `repeating_cost.resumed`.
- Who makes them (F-130, migration `0023_repeats_handover.sql`): every run records on `pulse.settings` whether Ledger made them
  (`repeats_made_by`, written only when it changes, with or without a repeating cost). When a run first finds Ledger not making them
  after it did (Ledger view only or locked), `repeats_pulse_since` becomes that day. Pulse makes no month before the one that day
  falls in (the takeover month), so a month Ledger's recurring bills covered is never made twice. In the takeover month it makes a
  repeating cost's run only when no live Ledger cost (`source = 'ledger'`, company scope) of the same category counts in that month:
  whether Ledger covered it depends on Ledger's run day, not Pulse's, so the month is decided by what counts in it. The limit: any
  other Ledger bill of that category in the takeover month holds the run back too, and the check never reaches past that one month.
  Months after it are made as usual. Back at full access Pulse stops again and keeps the months it made; the day stays until the
  next time Ledger stops. A workspace where Ledger never made them has no day, and Pulse makes every month from the first, as before.
  Pulse reads the two columns as JSON of the settings row, not through the Drizzle table, so before 0023 runs every page and the
  tick work as before the hand over (no day, nothing written): the migration can run before or after the deploy.
- `getOverhead(ctx, { months })` (scoped) returns per month and category cost and source counts, absorbed overhead, indirect hours and cost,
  the duplicates, and whether Ledger is connected. `GET /api/v1/overhead`. Months are newest first. A month's covered or not numbers follow the
  whole month rule of `getCompanyBridge` (with no company costs the gap is null).
- `pulse-bridge` gains `getOverheadSummary(db, who, { from, to })` for the Portal: `PulseOverheadSummary` (`available`, `moneyHidden`, `from`,
  `to`, `totalCents`, `byCategory` with all six categories in order, zeros included, `path: '/overhead'`) or the unavailable shape of the other
  reads. Every company cost dated in the range counts, whatever its source; other kinds count under `other`. A bad range falls back to this month
  (`cleanRange`), money is null without the money right, any error answers not installed.

## 4. Ledger

**Report** `/reports/overhead` (right `money:read`, CSV `export:run`): months as columns (the last 12 full months and this month), the company
categories as rows, from `journal_lines` joined to `journal_entries` and `accounts` (expense net = debit minus credit), sample entries left out.
Only **expense** accounts count (an asset account given a category, like a truck, is not overhead), grouped by `period_month` like the P&L, with
a total and a 3 month average of the newest full months. `?through=YYYY-MM` picks the newest month.
Under it each account in a category, and the recurring bills with their next run date and amount. "How we got this" says which accounts count
and how to put an account in a category (Settings, Chart of accounts).

**Recurring bills** `/bills/recurring` and `/bills/recurring/[id]` (change with `bill:enter`, read with `ap:read` or `bill:enter`):

- `ledger.recurring_bills` (vendor, name, cadence like recurring invoices, next run date, end date, terms, memo, active) and
  `ledger.recurring_bill_lines` (description, account, amount), migration `0016_recurring_bills.sql`, RLS and grants like 0014.
- The tick step `makeDueRecurringBills(ctx, today)` makes each due run as a draft bill with `createBillInTx`, `draftOnly: true`, source
  `recurring`, `source_ref = rbill:<id>:<runDate>`; a run already made is skipped (even if its bill was deleted since); a run date in a closed
  month is skipped and counted. Bills tie to their template by that `source_ref` prefix only: no `recurring_bill_id` column on `ledger.bills`.
- Back at full access after a view only time the run catches up every missed run date (the next run date does not move while view
  only). A run for a month in which Pulse's own repeating costs already counted a cost of the same company category (read through
  `@kitstak/pulse-bridge` `getRepeatingCostMonths`, the `read` use) is still made as a draft, so the books stay whole, and is flagged
  (F-130): `checks.pulseRepeat` on the bill, a warning on the bill page (read live from Pulse, so it goes once Pulse's cost is
  deleted) and a note after Make due bills now. A draft never reaches Pulse, so each month counts once there until a person approves
  one of the two or deletes one.
- No email anywhere on this path. Bills only make in app notifications.

**Feed to Pulse**: `feedForPulse` adds posted payroll lines (`journal_entries.source_type = 'payroll'`) on company category accounts as company
costs, `source_ref = ledger:journal-line:<lineId>` (expense accounts only, not sample, not reversed, amount = debit minus credit). Pulse's
sync-ledger takes these rows as they are: no Pulse change is needed.

`ledger-bridge` gains `getOverheadSummary(db, who, { from, to })` for the Portal, fail soft, money hidden without `money:read`. `from` and `to`
are `YYYY-MM-DD` days, inclusive, on the entry date; a bad, reversed or longer than 1200 day range answers unavailable. Amounts are numbers of
cents; `byCategory` lists all six categories in order, zeros included; `path` is `/reports/overhead`.

## 5. Portal

The Ask box knows a second question: overhead ("overhead", "fixed costs", "company costs"). It answers with the total for the period, one row
per category and a link to the Overhead page of the app the numbers came from: Pulse when the org has Pulse, else Ledger.

## 6. Tests

- Pulse: `overhead.db.test.ts` (by category and month, source counts, the same numbers as `getCompanyBridge`, suggested per hour, duplicates,
  money hidden, repeating cost runs once a month, never after today, skips a closed month, does not remake a deleted month, catch up limit, stops
  when Ledger is connected); `src/lib/overhead.test.ts` for the month grid, run dates and the category list matching Ledger's.
- pulse-bridge: `getOverheadSummary` in `bridge.db.test.ts` (totals, order, other kinds, money hidden) and `bridge.test.ts` (fail soft).
- Ledger: `recurring-bills.db.test.ts` (two ticks make one draft, never posts, closed month skipped); `overhead.db.test.ts` (report totals equal
  the P&L lines for those accounts; payroll lines in the feed).
- Portal: parse and answer tests for the overhead question.
