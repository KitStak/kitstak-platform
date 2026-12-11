# Execution log

**Status: Live.** What has been done and what is in progress, newest first. A session that stops mid-task writes the
exact state and the next step here before it ends, so the next session can resume without repeating work.

## Current state

- **Phase:** 1 (execution under ADR-008). T-03 stage 1, AF-33, AF-34 and the first T-00 slices (embedded Postgres
  on Windows, AF-28, AF-30) are in review as PRs #208 to #213; the T-01, T-02 and T-04 fixes follow below.
- **Next task:** the PRs below are open (owner: "Yes then continue"). `/security-review` on #212 and #213 found no
  issue (one robustness fix pushed to #212). T-01 slice 1 (AF-06) is open as F-108,
  [#216](https://github.com/KitStak/kitstak-platform/pull/216), with `/security-review` clean. T-01 slice 2 (AF-23) is open as F-109, [#217](https://github.com/KitStak/kitstak-platform/pull/217), `/security-review` clean. T-02 in progress: AF-24 is F-111 ([#218](https://github.com/KitStak/kitstak-platform/pull/218), `/security-review` clean); AF-25's role limit was dropped by the owner (tokens never exceed their creator's role) and its manager bug is F-112 ([#219](https://github.com/KitStak/kitstak-platform/pull/219)); AF-07 is F-110 ([#221](https://github.com/KitStak/kitstak-platform/pull/221); owner chose to give Supervisor the 5 Warehouse Clerk permissions and keep its role management; the first `/security-review` found a restriction bypass, fixed, the second was clean); AF-27 is F-113 ([#220](https://github.com/KitStak/kitstak-platform/pull/220)). New finding AF-35 (WMS `sql.raw` with session warehouse ids). AF-26 is F-114 ([#222](https://github.com/KitStak/kitstak-platform/pull/222); security review clean; a read-only pre-deploy check lists users who would lose access). Every T-02 finding now has a fix in review or an owner decision. T-04: AF-04 is F-115 ([#223](https://github.com/KitStak/kitstak-platform/pull/223)); AF-05 is by design per the Crew spec, and the owner chose a workspace setting (ADR-010), now F-116 ([#225](https://github.com/KitStak/kitstak-platform/pull/225)). T-24 (AF-32) is F-117 ([#224](https://github.com/KitStak/kitstak-platform/pull/224)). Phase A has started: the T-15 entity registry is drafted and under independent review. Next: T-15 with the B-07 decisions, then T-16 to T-21.
- **Open blockers:** B-02 to B-06 in [`BLOCKERS.md`](BLOCKERS.md). B-07 is decided provisionally by T-15 and awaits the
  owner (ADR-011 proposed, OR-08 to OR-13); B-05 keeps only the deal to WMS order question.
- **Local database:** embedded Postgres on 5544 (`pnpm --filter kitstak-crm db:start`), migrated and seeded by
  `deploy/ci/db-setup.sh`, plus the Crew and Ledger seeds. The CI environment for checks is in V-001.

## 2026-12-10: T-15 entity registry

- **Branch:** `mike/t15-entity-registry`, stacked on `mike/architecture-baseline`.
- **Done:**
  - [`ENTITY_REGISTRY.md`](ENTITY_REGISTRY.md): 28 shared entities, each with owner today, target owner, permitted
    writers, consumers, id and cross-app key, validation, lifecycle, history and gaps, every claim cited to file and
    line; the data ownership matrix across Core and the seven apps; two to four options per RC row with a
    recommendation; consequences for T-10, T-16, T-17 and T-21.
  - An independent fact-check checked about 90 citations: "accept with fixes". Its corrections were applied and
    re-checked in the code (the customer re-entry and delete FK failures, the reachable CRM signup path, the vendor
    archive asymmetry, the existing work order link types, the Crew row guards already in Pulse). Six entities were
    added after it: tasks, CRM project boards, payment terms, wages and labor rates, carriers, subscriptions and
    entitlements.
  - Decisions recorded as OR-08 to OR-13 in [`OWNER_REVIEW.md`](OWNER_REVIEW.md) and ADR-011 in
    [`DECISIONS.md`](DECISIONS.md). RC-03 keeps WMS reads on `wms.clients` (its hot path reasoning in `core-sync.ts`)
    and adds a WMS extension row for every core customer; RC-06 gives CRM a thin quote with the Ledger estimate as its
    priced extension.
  - New findings AF-36 to AF-45 in [`CURRENT_STATE.md`](CURRENT_STATE.md); AF-02 and AF-03 extended with the Ledger
    FK failures. B-07 decided provisionally (awaiting the owner), B-05 narrowed. Compliance matrix: ME-09 to ME-11 audited (MISSING), findings and
    decisions noted on the ME and DOM rows, PROC-06 at 4 of 16.
- **Review fixes (2026-12-11):** B-07, ADR-011 and OR-08 to OR-13 marked provisional; OR-08 and OR-09 name the DOM
  rows they deviate from and what the owner must confirm; `TARGET.md` is amended only after that. The validation rules
  for Crew people, Pulse jobs and CRM contacts were read on `origin/main` and filled in; DB-02 coverage is stated in
  section 2.1; the P-n to AF id wording made consistent.
- **Not done:** no code changed. Still unverified: whether the pm-bridge task checks match the Projects app's own
  task rules; whether Pulse forecasts read payment terms; whether Ledger bills use the `carrier` vendor kind;
  whether a Crew wage edit after the hand-off to Pulse reaches Pulse. AF-44 and AF-45 were checked only by the author.

## 2026-12-10: first fixes

- **Branches:** one per PR below, opened 2026-12-10 after the owner said "Yes then continue". This program's docs are
  on `mike/architecture-baseline`.
- **Done:** see V-001 in [`VERIFICATION.md`](VERIFICATION.md) and the evidence indexes
  [`evidence/cross-application/T-03.md`](evidence/cross-application/T-03.md) and
  [`evidence/platform-core/T-00.md`](evidence/platform-core/T-00.md). Owner decision ADR-009 (a deleted customer's
  code stays reserved). New findings AF-33 and AF-34.
- **Not done:** no merged PR or CI result yet, so no VERIFIED COMPLETE row; the compliance matrix is unchanged until
  then. The fix list entries (F-102 to F-107) come in one separate PR, as #207 did, so the six PRs do not all edit it.
  Not run: builds, Playwright, screenshots, the whole `deploy/dev/db-setup.sh` (not possible on Windows).

**PR split.** One fix per PR, in this order. Each runs its own app checks; the two that touch tenancy get
`/security-review` (root `CLAUDE.md`).

| #   | PR                                                                                                                             | Files                                                                                                                                                                                                                               | Notes                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | [#208](https://github.com/KitStak/kitstak-platform/pull/208) F-102: Embedded Postgres on Windows                               | `apps/crm/src/server/db/embedded.ts`                                                                                                                                                                                                | T-00                                                                                                                                                                                  |
| 2   | [#209](https://github.com/KitStak/kitstak-platform/pull/209) F-103: AF-30: WMS rate card test order                            | `apps/wms/tests/unit/billing-round6/rate-card-audit.test.ts`                                                                                                                                                                        | T-00                                                                                                                                                                                  |
| 3   | [#210](https://github.com/KitStak/kitstak-platform/pull/210) F-104: AF-34: Ledger seed on every date                           | `apps/ledger/src/server/db/seed/volume.ts`, `volume-runs.ts`, `volume-runs.test.ts`                                                                                                                                                 | Before 4                                                                                                                                                                              |
| 4   | [#211](https://github.com/KitStak/kitstak-platform/pull/211) F-105: AF-28: dev setup seeds Crew and Ledger                     | `deploy/dev/db-setup.sh`, `lib.sh`, `app-start.sh`, `docs/billing/DEV.md`                                                                                                                                                           | Test plan: run the whole script on macOS or Linux, fresh and on an old database                                                                                                       |
| 5   | [#212](https://github.com/KitStak/kitstak-platform/pull/212) F-106: AF-02, AF-03: shared customers never deleted (T-03)        | `apps/wms/src/server/repositories/core-sync.ts`, `clients.ts`, `apps/wms/tests/unit/catalog/core-sync.test.ts`, `apps/ledger/src/server/domain/customers.ts`, `customer-codes.db.test.ts`, `apps/portal/src/server/search-hints.ts` | `/security-review`. Test plan: the read-only pre-deploy query (in the evidence index), run on production by a person before the merge; a screenshot of the client wizard's code check |
| 6   | [#213](https://github.com/KitStak/kitstak-platform/pull/213) F-107: AF-33: Projects links only live customers of the workspace | `apps/projects/src/server/domain/projects.ts`, `links.ts`, `customer-link.db.test.ts`                                                                                                                                               | `/security-review`                                                                                                                                                                    |
| 7   | Architecture program docs                                                                                                      | `docs/architecture/`, `docs/README.md`                                                                                                                                                                                              | Can go first                                                                                                                                                                          |

## 2026-12-10: architecture brief reconciled

- **Branch:** `mike/architecture-baseline` (PR #214).
- **Done:**
  - Added the owner's brief as [`BRIEF.md`](BRIEF.md): text verbatim, tables and code rebuilt, the ten figures
    transcribed (all ten were viewed). Resolved B-01 (ADR-006, replacing ADR-003).
  - [`TARGET.md`](TARGET.md): the brief is the governing source; 85 new requirement ids (CORE-15 to CORE-18, ME, DOM,
    CAP, EVT, DB, FB, LIFE, UX-08, UX-09, MAINT-09, MAINT-10, AZ-21 to AZ-23, CFG, PROC) and six reconciliation rows
    (RC-01 to RC-06) where the brief's ownership differs from the code.
  - Recorded the brief's section 16 restriction as ADR-007 and blocker B-08; added B-07 for the RC decisions.
  - [`COMPLIANCE_MATRIX.md`](COMPLIANCE_MATRIX.md): 85 rows added, totals recounted from the table (182 rows).
  - [`ROADMAP.md`](ROADMAP.md): Phase A for the section 16 deliverables (T-15 to T-21); new code tasks T-22 to T-26.
  - New finding AF-32 (invoices keep no address snapshot), checked in the Ledger schema. Also checked for the new rows:
    no boundary lint rules exist; `core` has no contacts, employees, facilities or addresses; WMS owns `work_orders`;
    Pulse owns `jobs` and `time_punches`.
- **Not done:** no code changed. New rows marked NOT REVIEWED (21 in all) still need an audit pass, mostly the FB rows
  in T-18.

## 2026-12-10: baseline audit

- **Branch:** `mike/architecture-baseline` from `main` `51ca1c85`.
- **Done:**
  - Added the directive (`DIRECTIVE.md`) and the tracking docs in this folder.
  - Ran the baseline checks (V-000 in [`VERIFICATION.md`](VERIFICATION.md)).
  - Four parallel read-only audits: licensing and entitlements, identity and authorization, data, and UX with
    boundaries and test infrastructure. Results folded into [`CURRENT_STATE.md`](CURRENT_STATE.md) and
    [`COMPLIANCE_MATRIX.md`](COMPLIANCE_MATRIX.md).
  - Re-read the code for five findings before recording them: AF-02, AF-03, AF-04, AF-05 and AF-07 (marked
    "checked"), and diagnosed AF-30.
- **Not done:** no code changed; no requirement verified; no screenshots (needs T-00).
- **Limits:** the audits sampled routes and queries rather than sweeping all of them; unchecked findings need
  confirmation before a fix is built on them.
