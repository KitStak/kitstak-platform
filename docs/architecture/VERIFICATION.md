# Verification

**Status: Live.** Verification results and acceptance evidence, newest first. Each entry names the revision it applies
to; evidence for an older revision does not approve a changed implementation. Binary evidence lives on the PR or as a
CI artifact (ADR-002); the per-task index is in [`evidence/`](evidence/).

## V-001: First fixes (T-00 slices, T-03, AF-33, AF-34)

- **Date:** 2026-12-10 · **Revision:** working tree of `mike/architecture-baseline` on `main` `51ca1c85`, later split
  into PRs #208 to #213 without changing the files checked here (#212 also adds the read-only check SQL, run
  separately below) · **Environment:** Windows 11 laptop, Node 26.13.0, pnpm 10.18.1, embedded Postgres on 5544 (started by
  `pnpm --filter kitstak-crm db:start`, migrated and seeded by `deploy/ci/db-setup.sh`)
- **Commands:** with the CI environment (`CI=true`, `TZ=UTC`, `PERF_BUDGET_SCALE=2`, the CI auth values and
  `DATABASE_URL`), `pnpm format:check` and `pnpm --filter kitstak-<app> typecheck|lint|test` for each app touched.
  `CI=true` makes a database test fail rather than skip when it cannot connect.
- **Purpose:** checks for the changes indexed in [`evidence/cross-application/T-03.md`](evidence/cross-application/T-03.md)
  and [`evidence/platform-core/T-00.md`](evidence/platform-core/T-00.md). Not acceptance: each PR's own CI run is still
  needed before any row moves to VERIFIED COMPLETE.

| App        | Typecheck | Lint (errors, warnings) | Test files passed | Tests passed | Skipped                 | Failed |
| ---------- | --------- | ----------------------- | ----------------: | -----------: | ----------------------- | -----: |
| `wms`      | Pass      | 0, 240 (baseline 240)   |               406 |        3,283 | 0                       |      0 |
| `projects` | Pass      | 0, 2 (baseline 2)       |               104 |          718 | 0                       |      0 |
| `portal`   | Pass      | 0, 1 (baseline 1)       |                54 |          607 | 0                       |      0 |
| `crm`      | Pass      | 0, 3 (baseline 3)       |               104 |        1,049 | 0                       |      0 |
| `ledger`   | Pass      | 0, 0                    |                60 |          690 | 4 files, 24 tests (see) |      0 |

Prettier passes on the whole repo. The last run of each app was on its final code: Projects and Ledger were rerun
after the last fixes from review; WMS, Portal and CRM had no changes after their run.

**Ledger skips.** All by design: `perf.db.test.ts` (needs `LEDGER_PERF`), `ledger-only.db.test.ts` (needs a database
with no sibling apps), `qbo.live.test.ts` (needs QuickBooks secrets) and `wms-bills.db.test.ts` (needs the full
kitstak seed with an approved WMS bill; the CI setup seeds less). Confirmed by running the four alone.

**Tests against the old code.** With the six changed source files of T-03 and AF-33 put back to `51ca1c85`, 11 of
the 16 new tests fail and 5 pass; the 5 check behavior that should not change. With the Ledger seed put back, the
Ledger seed fails on this date (August at -40%) and passes with the fix.

**Other runs.**

- Crew and Ledger migrate (none pending) and seed with the dev setup's commands: both Crew orgs and all 10 Ledger
  steps pass.
- The read-only pre-deploy query for T-03 found 0 conflicts locally, found exactly 1 when one was planted in a
  transaction that was rolled back, and 0 again after.

**Not run:** builds, Playwright, `deploy/dev/db-setup.sh` as a whole (it cannot run on Windows), screenshots.

## V-000: Baseline checks

- **Date:** 2026-12-10 · **Revision:** `main` `51ca1c85` · **Environment:** Windows 11 laptop, Node 26.13.0, pnpm
  10.18.1, no local Postgres (database tests skip locally; in CI they run against Postgres 16)
- **Commands:** `pnpm install --frozen-lockfile`, `pnpm -r --no-bail typecheck`, `pnpm -r --no-bail lint`,
  `TZ=UTC pnpm -r --no-bail test`, `pnpm format:check`
- **Purpose:** the directive's baseline (section 1.4, item 8). Not acceptance of any requirement.

| Check     | Result                                                                                                      |
| --------- | ----------------------------------------------------------------------------------------------------------- |
| Install   | Pass                                                                                                        |
| Typecheck | Pass in all 8 apps and the 10 packages that have the script (`@kitstak/ui` and `@kitstak/config` have none) |
| Lint      | 0 errors in the 7 apps and 1 package that have the script. Warnings: WMS 240, CRM 3, Projects 2, Portal 1   |
| Prettier  | Pass after setting LF line endings on this clone (see note)                                                 |
| Tests     | 1 failure (WMS, AF-30), everything else passes; table below                                                 |
| Main CI   | `ci.yml` green on `51ca1c85` (GitHub Actions, 2026-12-10)                                                   |

Unit test results (skipped = database tests with no local database):

| Package or app             | Files passed | Files skipped | Tests passed | Tests skipped | Failed |
| -------------------------- | -----------: | ------------: | -----------: | ------------: | -----: |
| `apps/wms`                 |          405 |             0 |        3,272 |             4 |      1 |
| `apps/crm`                 |           96 |             8 |          953 |            96 |      0 |
| `apps/pulse`               |           85 |            43 |          857 |           339 |      0 |
| `apps/web`                 |           17 |             0 |          644 |            18 |      0 |
| `apps/portal`              |           54 |             0 |          607 |             0 |      0 |
| `apps/projects`            |           88 |            15 |          593 |           120 |      0 |
| `apps/ledger`              |           38 |            24 |          446 |           260 |      0 |
| `apps/crew`                |           50 |            20 |          426 |           211 |      0 |
| `packages/billing`         |           26 |            19 |          531 |           240 |      0 |
| `packages/programs-engine` |           16 |             0 |          378 |             0 |      0 |
| `packages/ui`              |           15 |             0 |          152 |             0 |      0 |
| `packages/mail`            |            2 |             0 |           50 |             0 |      0 |
| `packages/db`              |            6 |             2 |           45 |            37 |      0 |
| `packages/entitlements`    |            3 |             1 |           45 |             3 |      0 |
| `packages/crew-bridge`     |            3 |             1 |           43 |             2 |      0 |
| `packages/auth`            |            6 |             0 |           38 |             0 |      0 |
| `packages/pm-bridge`       |            5 |             2 |           38 |             9 |      0 |
| `packages/pulse-bridge`    |            3 |             2 |           25 |            14 |      0 |
| `packages/ledger-bridge`   |            2 |             1 |           20 |            13 |      0 |

**The one failure.** `apps/wms/tests/unit/billing-round6/rate-card-audit.test.ts:324` expects fees in creation order.
`auditRateCards` orders fees by `createdAt`, then `id` (`apps/wms/src/server/repositories/billing-audit.ts:269`). Both
test fees can share a timestamp, so the random uuid decides. It passes in CI on Linux and failed here. Logged as AF-30.

**Line endings.** The clone had `core.autocrlf=true` and the repo has no `.gitattributes`, so every file checked out
with CRLF and Prettier (LF) flagged all of them. Setting `core.autocrlf=false` on the clone fixed it. A
`.gitattributes` with `* text=auto eol=lf` would stop this for every Windows contributor (part of T-00).

**Not run at baseline:** builds, Playwright, database tests, screenshots. They need the T-00 harness.
