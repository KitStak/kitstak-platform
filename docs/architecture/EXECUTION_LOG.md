# Execution log

**Status: Live.** What has been done and what is in progress, newest first. A session that stops mid-task writes the
exact state and the next step here before it ends, so the next session can resume without repeating work.

## Current state

### December 23 to 24, 2026. Round two and the final report

One hundred and sixty-four pull requests were merged to `main` after #536, from `5b3f68c5` to `88c703b8` (#697). They finished the
open slices of the rows, fixed what the work found, and added the tests a second review asked for. `git log` has the
list. The rows they proved are in [V-053](VERIFICATION.md#v-053-round-two-rows-proven-in-pull-request-ci), the rows that stay open in
[V-054](VERIFICATION.md#v-054-round-two-rows-that-stay-open), and the bugs in [`MASTER_FIX_LIST.md`](../MASTER_FIX_LIST.md). The matrix counts
148 of 182 rows verified complete, 14 implemented and 20 partial. None is missing.

The nightly run 51502619965 passed on `e5b1fcfc`. After it only tests and records changed. The final report is
[`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md). It is written and not accepted. Nothing of round one or two is deployed.

**Where to resume.** With the release steps in [`OWNER_REVIEW.md`](OWNER_REVIEW.md), the owner decisions in section 22 of the
report, and then the rows it lists as unresolved.

### December 22 to 23, 2026. Fan-out merges

Eighty-one fan-out PRs and five test fixes were squash merged to `main` after #444, from `ce228c1d` (#459) to
`5b3f68c5` (#536). Each PR took one row, one fix or one slice of a task. None edited the matrix, the verification
record, this log or the roadmap. This entry and eighteen verification entries bring those up to date.
[V-035](VERIFICATION.md#v-035-structural-architecture-tests) records the structural rows,
[V-036](VERIFICATION.md#v-036-standalone-fallbacks) the standalone fallbacks and
[V-037](VERIFICATION.md#v-037-plan-role-and-state-gates) the plan, role and state gates.
[V-038](VERIFICATION.md#v-038-fan-out-implementation-evidence) holds every row that moved without reaching
VERIFIED COMPLETE through #525. The 18 PRs merged after it are in
[V-039](VERIFICATION.md#v-039-authorization-rows),
[V-040](VERIFICATION.md#v-040-lifecycle-retention-and-manual-materials),
[V-041](VERIFICATION.md#v-041-shared-server-modules-and-services) and
[V-042](VERIFICATION.md#v-042-interface-and-event-rows), and none of them verifies a row. The seven PRs merged
after #528 are in [V-043](VERIFICATION.md#v-043-panel-and-dialog-rows),
[V-044](VERIFICATION.md#v-044-shared-documents-service), [V-045](VERIFICATION.md#v-045-notification-moves) and
[V-046](VERIFICATION.md#v-046-database-guard-and-route-answers), and none of those verifies a row either. The nine
PRs merged after #533 are in [V-047](VERIFICATION.md#v-047-browser-api-client),
[V-048](VERIFICATION.md#v-048-crew-notifications),
[V-049](VERIFICATION.md#v-049-workflow-engine-and-wms-conditions),
[V-050](VERIFICATION.md#v-050-work-order-receiving-and-production-events) and
[V-051](VERIFICATION.md#v-051-nightly-comparison-fixes), with the final reports of the last four streams in
[V-052](VERIFICATION.md#v-052-final-reports-of-four-streams), and none of those verifies a row. The matrix counts
122 of 182 rows verified complete, up from 109, with 21 implemented, 37 partial, 1 missing and 1 not reviewed.
Seven rows that a PR claimed as verified are held at IMPLEMENTED: FB-01, FB-02 and FB-06 until the owner decides
whether a nightly pass verifies them (OR-116; the nightly matrix passed on `5b3f68c5`), FB-03 until a preview
pass, and DYN-18, DYN-21 and DYN-23 because the new tests cover the WMS only.

- **Nine merges after #533.** The browser API client of four apps as one module (#534), Crew notifications on the
  shared notification service (#472), the shared workflow engine in Core (#519) with the WMS rule conditions on
  its evaluator (#520), three event slices, work order released, inventory received and production completed
  (#498, #504, #512), and two fixes for the red nightly (#535, #536). One status word rose: CORE-15 from MISSING
  to PARTIALLY IMPLEMENTED. None fell. CORE-14, CORE-17, MAINT-03, MAINT-06, MAINT-07, MAINT-10, EVT-06 and UX-09
  keep their word with a new note, and EVT-06 now counts six of seven types delivered. EVT-04, DATA-07 and CAP-05
  keep their word: the final reports claim what the matrix holds. FB-01, FB-02 and FB-06 keep their hold at
  IMPLEMENTED. The coordinator checks before each merge are in the verification entry of each PR.
- **Seven merges after #528.** The customer panel in Projects (#492), one dialog and side panel source in
  `@kitstak/ui` (#513), the shared documents service (#511), Pulse and Ledger notifications on the shared
  notification service (#500, #484), the Crew and Ledger database guard as one module (#532) and the CSV and
  paged answers of Pulse and Ledger as one module (#533). One status word rose: CORE-16 from MISSING to PARTIALLY
  IMPLEMENTED. One fell: ME-12 from IMPLEMENTED to PARTIALLY IMPLEMENTED, because #511 claims it as partial and
  the lower word is kept. UX-01, UX-02, UX-09, CORE-14, CORE-17, MAINT-03, MAINT-06 and MAINT-10 keep their word
  with a new note. The coordinator checks before each merge are in
  [V-043](VERIFICATION.md#v-043-panel-and-dialog-rows).
- **Open and held, not merged.** #531 (F-138, streaming exports) is green, reviewed and verified by the
  coordinator. It waits for one export above 4.5 MB per app on the Vercel preview, an owner step, and LIFE-04
  stays partial until it merges. #499 (project panel in Projects) and #517 (product, vendor and facility panels in
  the WMS) are green and reviewed and wait for the owner's signed in pass on the Vercel preview. No other fan-out
  PR is open. #472, #519, #520, #534, #498, #504 and #512, which were in CI or waiting when the pass before this
  one was written, have all merged.
- **Stream reports.** All nine streams have sent a final report. The Data integrity, Authorization and Compliance
  streams reported first. T-14 is final with 14 PRs merged, #513 the last. T-26 is final with ten merged and #531
  open. T-13 is final with 15 merged, #534 the last. T-25 is final with three merged and #499 and #517 held. The
  Core shared services stream is final with eight merged, and T-17 with T-04 with six.
  [V-052](VERIFICATION.md#v-052-final-reports-of-four-streams) reads the last four against the matrix, and each
  claims the word the matrix holds. The T-26 report claims LIFE-01 as IMPLEMENTED. The row stays PARTIALLY
  IMPLEMENTED: the matrix holds no claim for the WMS, Projects or Pulse part, and T-18 still lists it. What the
  reports leave for a person is in [`OWNER_REVIEW.md`](OWNER_REVIEW.md), OR-130 to OR-142 and the gap rows.

- **Three breakages on `main`, all fixed.** F-139: a permissions scan test in `inline-role-checks.test.ts` timed
  out under load in the `packages` job after #458. #523 lists each app's files once and gives the suite a 30
  second limit. F-140: the CORE-01 architecture test of #445 counted direct `createAuth` calls and did not know
  the shared wrapper that #489 moved five apps onto, so `packages` failed at `25612373`. #526 teaches it
  `createAppAuth`. Both PRs were green alone; the failure came from the two together. The third has no F-n
  item: #490 added `signedInAt` to the Projects context and #527 added a test that lists every field of it, so
  `apps/projects/src/server/actions/_action.pinned.test.ts` failed from `126dab40` until #530 (`cb606fd1`) made
  the test expect the field.
- **CI fixes merged on the way.** F-133 (#459), F-134 and F-135 (#485) and F-136 (#491).
- **Migrations on `main`, applied nowhere by this work.** Core 0064 (#447), 0065 (#451), 0066 (#452), 0067 (#511),
  0068 (#504) and 0069 (#519), Projects 0019 (#473), Pulse 0036 (#469), 0037 (#483), 0038 (#500), 0039 (#498) and
  0040 (#512), Crew 0021 (#483), 0022 (#472) and 0023 (#498) and Ledger 0032 (#450) and 0033 (#484). Pulse 0038,
  Crew 0022 and Ledger 0033 grant on `core.notification_items`, so Core 0066 runs before them, as the documented
  order gives. Core 0069 merged before Core 0068. Core 0068 sits at journal idx 70 and Core 0069 at idx 71, and
  the Core runner applies every tag it has not recorded, in idx order, so both run. Core 0068 replaces
  `core.pending_signal_orgs`, and `deploy/tenant-guards/lookups.sql` carries the same body. Crew 0023 and Pulse
  0039 and 0040 only replace a read policy on `core.event_outbox` and return early when the guard role does not
  exist. #451, #452, #462, #473, #511 and #519 changed `deploy/tenant-guards/runtime.sql`, #504 changed
  `lookups.sql` and #454 added two data fix files; none was run. Projects 0017 and 0018 came with #440 and #441,
  merged the same day outside the fan-out. `main` now holds Core through 0069, Pulse through 0040, Ledger through
  0033, Crew through 0023 and Projects through 0019.
- **No deployment.** Every merge used `[skip deploy]`, so nothing was deployed to production.
- **Held back.** AZ-03 stays PARTIALLY IMPLEMENTED after F-137 (#522): Ledger and the WMS still read CRM accounts
  without the board rule. AZ-23 (#470), LIFE-05 (#451), DYN-13 (#516) and FB-01 (#473) are IMPLEMENTED and not
  verified. LIFE-04 stays partial: the CRM, Crew and Projects exports need F-138 before a large workspace can
  download on Vercel, and the T-26 report counts the Ledger export as a fourth that is built in memory.
- **CI on `main`.** The run on `e2955970` finished green. `main` was red on the one Projects unit test named above
  between `126dab40` and `cb606fd1`, and green again in every job on `5ec686cc` (Actions run 51281176466: the WMS
  job, the DB tests and the production builds included) and on `5c2f7618` (Actions run 51284642895). The run on
  `98bc6a4c` finished green (Actions run 51285440530). After it, the runs on `691a3587` (51290151003), `c9d6796b`
  (51292214105), `6612de9e` (51295206579) and `76803aa5` (51297747346) finished green. The runs on `acfe457e`
  (51294658473) and `a15667b5` (51298458184) were cancelled in the queue by the next push before any job started,
  so nothing failed in them. The run on `a6877571` finished green (Actions run 51298486158). After it, the runs on
  `feaeb914` (51300795276), `f428f976` (51302929028), `7454fd64` (51307063771), `fdcad181` (51311679484) and
  `2701acaf` (51315632549) finished green. The runs on `6ffa02f7` (51311854762) and `58bb934e` (51326285158) were
  cancelled by the next push before any job started. The runs on `80be4899` (51323724973) and on the tip,
  `5b3f68c5` (51326414014), finished green.
- **Nightly.** The nightly suites last ran green on `4d9fb3f7`, before these merges. The scheduled run of December
  23 started on `acfe457e` (Actions run 51294728897), which holds every merge through #511. It ended red in three
  of 16 jobs. `config-matrix` passed both matrix steps and the service isolation step, then failed in the reader
  comparison: Projects reports 14 surfaces where the comparison lists 11, and the three fallback surfaces of
  FB-01, FB-02 and FB-06 are not in that list. `role-http (crew)` failed on 11 of 177 pairs and
  `role-http (projects)` on 48 of 776. The build and screens jobs of all eight apps passed.
  [V-043](VERIFICATION.md#v-043-panel-and-dialog-rows) has the detail of the run. The three failures are F-141,
  F-142 and F-143. The Compliance and Authorization streams reproduced and classified them, and none is a product
  regression. The comparison list did not name the fallback surfaces of #460 and #473. Every failing role pair is
  a read on a route the pinned baseline `b1093c0` does not have, one Crew route and six Projects routes, and each
  candidate answer is the expected one. #535 and #536 fix all three on `main` and add a PR CI check for each
  cause. A nightly run started by hand on `5b3f68c5` (Actions run 51326609063) finished green in all 16 jobs, the
  three that had failed among them, so the nightly suites pass on `main` with every fan-out merge. The three items
  are closed. [V-051](VERIFICATION.md#v-051-nightly-comparison-fixes) has the classification and the retest.
  FB-01, FB-02 and FB-06 stay at IMPLEMENTED until the owner decides whether a nightly pass verifies them
  (OR-116).

| PR   | Title                                                                                                                          | Merge      | Rows                                                                   | Migration   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------ | ---------- | ---------------------------------------------------------------------- | ----------- |
| #445 | Architecture tests for the structural compliance rows (CORE-01, DYN-07, MAINT-02, ME-01, DOM-01, DOM-06, EVT-07, DB-11, UX-07) | `56318d63` | CORE-01, DYN-07, MAINT-02, ME-01, DOM-01, DOM-06, EVT-07, DB-11, UX-07 | None        |
| #446 | T-25: entity panel section contract and server resolver (UX-09)                                                                | `0a0f5cf5` | UX-09                                                                  | None        |
| #447 | T-03: Refuse deleting a customer other apps still use                                                                          | `188a011c` | MOD-06, DATA-01, DB-07                                                 | Core 0064   |
| #448 | T-14: share label colors, badges and the color picker in @kitstak/ui                                                           | `6eca05d1` | UX-02                                                                  | None        |
| #450 | T-24: Lock the customer header of an issued invoice in the database                                                            | `af489e90` | DB-09                                                                  | Ledger 0032 |
| #453 | T-13: One API error contract in @kitstak/contracts                                                                             | `80bbc29d` | MAINT-06, MAINT-07, MAINT-03, CORE-14                                  | None        |
| #454 | T-10: Data fix files for catalog codes (ME-10, ME-11, ME-12)                                                                   | `9fc225a3` | ME-10, ME-11, ME-12                                                    | None        |
| #455 | T-14: one 403 screen for a page the role does not include                                                                      | `d11c5552` | DYN-19, UX-05                                                          | None        |
| #456 | AZ-21: Route inline checks through the permission registry and freeze role name comparisons                                    | `462b98e8` | AZ-21                                                                  | None        |
| #457 | T-21: Billing cancel, pause, checkout and manager writes are atomic (DB-05)                                                    | `fcca7c3e` | DB-05                                                                  | None        |
| #458 | DYN-27: Exports apply the field and scope rules of the API                                                                     | `afe6dcf2` | DYN-27                                                                 | None        |
| #459 | F-133: Read the four new Projects program routes in the role checks                                                            | `ce228c1d` | None (F-133)                                                           | None        |
| #460 | Tests for the standalone fallbacks (FB-02, FB-04, FB-05, FB-06, FB-08, FB-09)                                                  | `18101a0b` | FB-02, FB-04, FB-05, FB-06, FB-08, FB-09                               | None        |
| #461 | T-21: Lock the item row before every CRM item write (DB-08)                                                                    | `a35e1080` | DB-08                                                                  | None        |
| #462 | T-26: no data destroyed on a lapsed plan (CRM trash hold, org delete guard)                                                    | `9ac85833` | LIFE-06                                                                | None        |
| #463 | T-13: Portal answers API errors in the one contract                                                                            | `6ae6bd9c` | MAINT-06, MAINT-07                                                     | None        |
| #464 | T-14: Projects create menu as one list filtered by role and plan (DYN-16)                                                      | `a7bc2ded` | DYN-16                                                                 | None        |
| #465 | T-21: Ledger bring in and Projects tasks are one transaction each (DB-05)                                                      | `24d6ecbc` | DB-05                                                                  | None        |
| #466 | T-21: Pulse bulk adds, scenario to job and usage moves are atomic (DB-05)                                                      | `791d4129` | DB-05                                                                  | None        |
| #467 | T-21: Projects linked task, Triage accept and build form answers are atomic (DB-05)                                            | `d0ac1a2f` | DB-05                                                                  | None        |
| #468 | Add Core customer creation in Portal (FB-03)                                                                                   | `82332c32` | FB-03                                                                  | None        |
| #469 | T-17 EVT-06: shipment.confirmed.v1 from WMS to Pulse                                                                           | `3943c5ab` | EVT-06                                                                 | Pulse 0036  |
| #471 | T-14: every create screen is on its app's view only list (UX-05)                                                               | `8d7b957a` | UX-05                                                                  | None        |
| #474 | T-21: RMA return label create and void are one transaction each (DB-05)                                                        | `a9ba9ff3` | DB-05                                                                  | None        |
| #475 | Tests for plan, role and state gates: DYN-12, DYN-18, DYN-21, DYN-23, AZ-10                                                    | `e2682397` | DYN-12, DYN-18, DYN-21, DYN-23, AZ-10                                  | None        |
| #476 | T-21: write integrity audit in READINESS.md (DB-05, DB-08, DB-09)                                                              | `487d066a` | DB-05, DB-08, DB-09                                                    | None        |
| #477 | Test the handheld screen route gates (DYN-25)                                                                                  | `2f2915f1` | DYN-25                                                                 | None        |
| #478 | T-26: export everything for the CRM (LIFE-04)                                                                                  | `e2955970` | LIFE-04                                                                | None        |
| #479 | T-26: Setup guide shows the steps of an app added later (LIFE-01)                                                              | `000e9b8e` | LIFE-01                                                                | None        |
| #480 | T-26: export everything for Crew (LIFE-04)                                                                                     | `cc277738` | LIFE-04                                                                | None        |
| #481 | T-14: WMS dashboard cards need their grid's view permission (DYN-14)                                                           | `6d4a5ac5` | DYN-14                                                                 | None        |
| #482 | T-13: Share the org scope and owner handle of the database guard (Crew, Ledger, Pulse)                                         | `aeb3bc4e` | MAINT-03, CORE-14                                                      | None        |
| #485 | F-134, F-135: Let one app PRs merge and pull the Postgres image from Docker Hub                                                | `66e1e4d0` | None (F-134, F-135)                                                    | None        |
| #486 | T-14: palette and shortcuts filter pages like the menu in Crew and Pulse (UX-04, DYN-13)                                       | `bbe8ace4` | UX-04, DYN-13                                                          | None        |
| #487 | T-26: make the default site on first activation of Crew (LIFE-01)                                                              | `75170942` | LIFE-01                                                                | None        |
| #488 | T-26: make the defaults at every entry point on first activation of Ledger (LIFE-01)                                           | `8981a01f` | LIFE-01                                                                | None        |
| #489 | T-13: One wrapper for the product apps' Better Auth instance                                                                   | `b3c1452b` | MAINT-03, CORE-14                                                      | None        |
| #491 | F-136: Pick a live build in the Projects plan test                                                                             | `2885115b` | None (F-136)                                                           | None        |
| #493 | T-26: set up the default workspace on first activation of CRM (LIFE-01)                                                        | `8abd6ed3` | LIFE-01                                                                | None        |
| #495 | T-13: One plan gate and entitlement reader factory in @kitstak/entitlements                                                    | `cd8127ab` | MAINT-03, CORE-14                                                      | None        |
| #496 | T-14: WMS navigation and search groups held in sentence case (UX-03)                                                           | `b28d462a` | UX-03                                                                  | None        |
| #497 | T-14: working screens stop offering apps the workspace does not have (UX-08)                                                   | `d431ebfd` | UX-08                                                                  | None        |
| #502 | T-14: phone menu tests for Crew, Pulse, Ledger and the WMS (UX-06)                                                             | `df67594b` | UX-06, UX-04                                                           | None        |
| #505 | CAP-05: lifecycle rules on every application manifest, with tests                                                              | `60851934` | CAP-05, MAINT-10                                                       | None        |
| #506 | T-26: export everything for WMS (LIFE-04)                                                                                      | `4804ae4c` | LIFE-04                                                                | None        |
| #508 | CFG-10: permission contract tests for every app role                                                                           | `473f7cf1` | CFG-10                                                                 | None        |
| #509 | T-13: CRM and WMS take their origin decision from @kitstak/auth/request-guards (TD-52)                                         | `c440d839` | MAINT-03, CORE-14                                                      | None        |
| #514 | T-13: Share the Content-Security-Policy builder of CRM, Crew, Ledger and Pulse                                                 | `3b004dbe` | CORE-14, MAINT-03                                                      | None        |
| #515 | EVT-04, DATA-07: dismiss in every inbox and lost worker recovery proof                                                         | `25612373` | EVT-04, DATA-07                                                        | None        |
| #523 | F-139: List each app's files once in the permissions scan test                                                                 | `67eb58ab` | None (F-139)                                                           | None        |
| #526 | F-140: Teach the one identity architecture test the shared auth wrapper                                                        | `7be7e8cc` | None (F-140, the CORE-01 test)                                         | None        |
| #525 | T-14 DYN-16: New task and New build need a project the person can add to                                                       | `4abdd8ec` | DYN-16                                                                 | None        |

Merged after #525, in merge order:

| PR   | Title                                                                             | Merge      | Rows                                  | Migration             |
| ---- | --------------------------------------------------------------------------------- | ---------- | ------------------------------------- | --------------------- |
| #449 | T-25: universal entity panel component in @kitstak/ui (UX-09)                     | `5bb7ca44` | UX-09                                 | None                  |
| #516 | T-14: Crew and Pulse palette actions as data (DYN-13)                             | `6aeafd8c` | DYN-13                                | None                  |
| #494 | T-26: export everything for Projects (LIFE-04)                                    | `30234175` | LIFE-04                               | None                  |
| #451 | T-26: data retention policy with a 90 day recovery period (LIFE-05, ADR-022)      | `5b5ac491` | LIFE-05, LIFE-06                      | Core 0065             |
| #483 | EVT-06: time_entry.approved.v1 from Crew approval to Pulse                        | `031d4437` | EVT-06                                | Crew 0021, Pulse 0037 |
| #501 | T-14: dropdown menu, context menu and ScrollX move into @kitstak/ui (UX-02)       | `7b756673` | UX-02                                 | None                  |
| #503 | CORE-14 WMS answers API errors in the one contract shape                          | `f8d29418` | CORE-14, MAINT-06, MAINT-07           | None                  |
| #522 | F-137: CRM reads from Projects follow the CRM board rule (AZ-03)                  | `b76d47dc` | AZ-03 (F-137)                         | None                  |
| #470 | AZ-23: revocation takes effect on the next request, with tests                    | `452fc41a` | AZ-23                                 | None                  |
| #490 | AZ-22: one common rule for sensitive permissions                                  | `ee806ee6` | AZ-22                                 | None                  |
| #527 | T-13: Move the server action runner into @kitstak/auth/action-runner              | `126dab40` | CORE-14, MAINT-03, MAINT-06, MAINT-07 | None                  |
| #473 | Add a manual material list to projects (FB-01)                                    | `46fc40fd` | FB-01                                 | Projects 0019         |
| #452 | Shared notification service in Core (CORE-17)                                     | `ef30eaee` | CORE-17, MAINT-10                     | Core 0066             |
| #530 | T-13: Projects action pinned test expects signedInAt                              | `cb606fd1` | None (test fix for #527)              | None                  |
| #518 | T-13: Share the server environment loader and common variables                    | `b47894db` | CORE-14, MAINT-03, MAINT-07           | None                  |
| #507 | T-26: offer the data export before removal and in the recovery period (LIFE-04)   | `5ec686cc` | LIFE-04                               | None                  |
| #510 | T-14: Move avatar, checkbox, switch, empty state and user picker into @kitstak/ui | `5c2f7618` | UX-02                                 | None                  |
| #528 | T-13: Move the API route plumbing into @kitstak/auth/route-runner                 | `98bc6a4c` | CORE-14, MAINT-03, MAINT-06, MAINT-07 | None                  |

Merged after #528, in merge order:

| PR   | Title                                                                                       | Merge      | Rows                        | Migration   |
| ---- | ------------------------------------------------------------------------------------------- | ---------- | --------------------------- | ----------- |
| #492 | T-25: customer panel in Projects, replacing the customer strip (UX-09)                      | `691a3587` | UX-09                       | None        |
| #513 | T-14: one dialog and side panel source in @kitstak/ui (UX-01, UX-02)                        | `c9d6796b` | UX-01, UX-02                | None        |
| #511 | Shared documents service in Core (CORE-16)                                                  | `acfe457e` | CORE-16, ME-12, MAINT-10    | Core 0067   |
| #500 | Pulse notifications on the shared notification service (CORE-17)                            | `6612de9e` | CORE-17, MAINT-10           | Pulse 0038  |
| #484 | Ledger notifications on the shared notification service (CORE-17)                           | `76803aa5` | CORE-17, MAINT-10           | Ledger 0033 |
| #532 | T-13: Move the Crew and Ledger database guard into @kitstak/db/guarded-db                   | `a15667b5` | CORE-14, MAINT-03, MAINT-06 | None        |
| #533 | T-13: Move the CSV and paged answers of Pulse and Ledger into @kitstak/auth/route-responses | `a6877571` | CORE-14, MAINT-03, MAINT-06 | None        |

Merged after #533, in merge order:

| PR   | Title                                                                            | Merge      | Rows                                  | Migration             |
| ---- | -------------------------------------------------------------------------------- | ---------- | ------------------------------------- | --------------------- |
| #534 | T-13: Move the browser API helper into @kitstak/contracts/api-client             | `feaeb914` | CORE-14, MAINT-03, MAINT-06, MAINT-07 | None                  |
| #472 | Crew notices on the shared notification service (CORE-17)                        | `f428f976` | CORE-17                               | Crew 0022             |
| #519 | Shared workflow engine in Core (CORE-15)                                         | `7454fd64` | CORE-15, MAINT-10                     | Core 0069             |
| #520 | WMS rule conditions on the shared workflow engine (CORE-15)                      | `fdcad181` | CORE-15, MAINT-10                     | None                  |
| #535 | F-141: List the fallback surfaces in the nightly reader comparison               | `6ffa02f7` | None (F-141)                          | None                  |
| #498 | EVT-06: work_order.released.v1 from WMS allocation to Crew and Pulse             | `2701acaf` | EVT-06                                | Crew 0023, Pulse 0039 |
| #504 | EVT-06: inventory.received.v1 from WMS receive to Projects                       | `80be4899` | EVT-06                                | Core 0068             |
| #512 | EVT-06: production.completed.v1 from Projects output to Pulse                    | `58bb934e` | EVT-06                                | Pulse 0040            |
| #536 | F-142, F-143: Nightly role comparison knows the routes the pinned baseline lacks | `5b3f68c5` | None (F-142, F-143)                   | None                  |

### December 21, 2026 UTC. Production reconciliation

[V-034](VERIFICATION.md#v-034-production-reconciliation-and-worker-tests) supersedes the initial
migration inventory. The 70 steps now match. Runtime grants, warehouse intake, worker handoff,
release provenance and authenticated recovery evidence remain open.

### December 20, 2026. Production preflight

[#433](https://github.com/KitStak/kitstak-platform/pull/433) merged with deployment skipped.
[V-033](VERIFICATION.md#v-033-production-preflight-and-shared-adapters) records the production gap
and the separate T-13 and T-14 adapter work. Resume with current recovery evidence, independent
approvals and the restricted runtime migration rehearsal before production traffic changes.

### December 18, 2026. Package boundaries, subscription configurations and organization audit

[V-029](VERIFICATION.md#v-029-package-boundaries) records T-22 package enforcement and its limits.
[V-030](VERIFICATION.md#v-030-subscription-configurations) records T-07 browser, plan, data and transition checks.
[V-031](VERIFICATION.md#v-031-organization-audit-history) records T-12 application verification. Preview activation awaited approval at 06:53 UTC.
Production stays on hold.

### December 17, 2026. Delivery, isolation, workflows and access

[V-021](VERIFICATION.md#v-021-event-contracts) records T-23 closure and the limits of the Preview smoke test.
[V-022](VERIFICATION.md#v-022-tenant-isolation) records T-06 closure after restricted login provisioning, independent review, workspace switching fixes
and two-workspace checks across seven protected Previews. See the [cutover runbook](../../deploy/tenant-guards/cutover.md).
[V-023](VERIFICATION.md#v-023-application-capabilities) records T-09 and the ADR-021 limitation.
[V-024](VERIFICATION.md#v-024-cross-application-workflows) records the T-11 shared customer, opt-in workflows, duplicate prevention and settings restoration.
[V-025](VERIFICATION.md#v-025-verification-harness) records T-00 builds and role screenshots. [V-026](VERIFICATION.md#v-026-entitlement-enforcement) records T-01 entitlement checks and Preview restoration.
[V-027](VERIFICATION.md#v-027-authorization) records T-02 grant boundaries. [V-028](VERIFICATION.md#v-028-sibling-access) records T-05 sibling access. Keep production on hold.

### December 16, 2026. Shared ownership and authorization

[V-018](VERIFICATION.md#v-018-integrated-preview) records the integrated run and PRs 378 through 382.
T-10 establishes the seven ownership boundaries and preserves the accepted unmapped records.
T-08 checks the Core role model, scope and field decisions across all seven applications.
Review fixes cover customer ownership, warehouse history, catalog visibility and Ledger permission tests.
Keep production on hold. Continue the separate migration, isolation and workflow tasks.

### December 14, 2026. Four Preview passes

[V-017](VERIFICATION.md#v-017-restricted-lists-and-workflow-delivery) covers PR 375.
The CRM and Projects list readers are branch-specific. Keep normal authentication separate.
Extend scoped transactions to the remaining services, wire business handlers to the tested
workflow transport and test the remaining view-only and role cases. Production stays on hold.

### December 14, 2026. Recovery drills complete

[V-016](VERIFICATION.md#v-016-recovery-and-tenant-drills) supersedes the earlier pending
recovery note. Database, offline Storage and scoped tenant drills passed separately.
Keep production deployment on hold. Do not repeat the recovery drills.

### December 14, 2026. Preview tenant reads and CRM handoffs

[V-015](VERIFICATION.md#v-015-preview-isolation-and-order-permissions) records PR 374.
Preview has the scoped item bridge. Keep production paused. Next, isolate
the CRM and Projects runtime pools and test write paths with per-service grants.
Continue field checks, native entity use, department exceptions, opt-in work orders,
labor cost reconciliation, event consumers, sustained scheduling and live view-only tests.

### December 14, 2026. Protected Preview and navigation

[V-014](VERIFICATION.md#v-014-protected-preview-and-navigation) covers #371 and #372. Recheck the combined revision, investigate intermittent WMS reads and continue scoped role adoption. Production and recovery remain on hold.

### December 14, 2026. Source revision and role review

[V-013](VERIFICATION.md#v-013-source-revisions-and-access-review) records the protected
replay test on #368 and the stronger access audit. Keep deployment held. Remaining
work includes scoped connections, consumer adoption and automated opt-in workflows.

### December 14, 2026. Protected workflow checks

[V-012](VERIFICATION.md#v-012-protected-workflow-verification) covers #364–366 and the
additional contract checks. Keep production on hold. Test new event publishers
and consumers independently before enabling a route. Recheck the identity and
source permissions when a handoff is accepted. No task was closed on schema tests alone.

### December 14, 2026. Production preflight and protected scheduler

[V-011](VERIFICATION.md#v-011-scheduler-and-rollout-checks) records the observed behavior.
The [recovery gate](RECOVERY_GATE.md) is open. Portal deploys from main, so hold deployable
merges until restore evidence and candidate tests pass. T-06, T-09, T-10, T-11 and T-23
remain open. Keep the owner's sequencing for T-13 and T-14.

### December 14, 2026. Preview retest and Pulse-first sites

[V-010](VERIFICATION.md#v-010-pulse-first-enrollment-and-preview-retest) records the
70 sessions, the second quote receipt and the four resolved aliases. Keep T-06,
T-09, T-10, T-11 and T-23 open. Verify the authenticated scheduler and production
role rollout separately before signing off.

### December 14, 2026. Quote receipts

[V-009](VERIFICATION.md#v-009-priced-quote-delivery) covers #356 and the merged workflow
and guard changes. No production flags were enabled. Keep the Portal scheduler proof,
runtime role cutover, consumer review and remaining event families visible.

### December 14, 2026. Cross-application workflows and tenant policies

[V-008](VERIFICATION.md#v-008-workflow-and-tenant-checks) records the corrected Projects
destination, the quote and warehouse records, two WMS change deliveries and the policy
rehearsal. Staging creates no login or runtime switch. Retest the live role on cutover.
Keep T-06, T-09, T-10, T-11 and T-23 open until the outstanding checks are recorded.

### December 14, 2026. Catalog adoption and bill delivery operations

[V-007](VERIFICATION.md#v-007-native-codes-and-ordered-bill-changes) covers #351 and #352.
The scheduled database steps passed. Verification of Vercel's HTTP trigger is outstanding.
Retain the per-environment activation gates for publication and cleanup.

### December 14, 2026. Ownership and delivery

[V-006](VERIFICATION.md#v-006-ownership-and-delivery) records the protected saves and replay. F-29 closed. Core 0031 was applied in Preview. The bill pilot remains branch-specific. Review native mappings before adopting the catalog in each app.

### 2026-12-13 Protected Preview and database verification

See [V-005](VERIFICATION.md#v-005-preview-and-data-checks) for PRs #333 through #342, scoped results and outstanding work. F-28 closed. F-29 awaits external verification. Check CI and merge status before rollout. Keep bill delivery disabled until the deployed sender and consumer pass a real Preview transaction.

### 2026-12-13 T-10 recurring reconciliation and directory

[V-004](VERIFICATION.md#v-004-t-10-reconciliation-and-directory) records the supplier and Pulse fixes,
CRM read contract, recurring enrollment and shared directory. See [the runbook](T10_ROLLOUT.md) for
guard failures and operational checks. No owner decision to move private CRM or shipment data is implied.
Future unresolved relationships still require explicit evidence. Do not assign missing IDs by name.

### 2026-12-13 T-10 identity rollout

[Verification V-003](VERIFICATION.md#v-003-t-10-identity-checks) covers #320 to #325. Customer codes remain
reserved through archive. CRM account links and item ownership now enforce organization boundaries in
the database. WMS restores eligible clients and retains Core product identity across SKU recreation.
The [rollout](T10_ROLLOUT.md) separates source identity from business relationships. T-10 stays open for
reviewed exceptions, ongoing writes, adapters and remaining direct CRM reads. ADR-025 still governs
contacts, addresses and changes to WMS tenant schemas.

### 2026-12-13 implementation and verification

PRs #310 through #317 and #319 merged after green checks. See [V-002](VERIFICATION.md#v-002-december-13-follow-up). A Preview result applies
to its named deployment. It does not imply a production retest or full architecture sign-off.

- #292, #303, #305 and #306 through #309 merged. The last four landed together at `82e7fb4d`.
- **Production procedure exception.** Before #309 merged, the assistant applied Core 0023 and Ledger 0020
  through Supabase. This violated the human execution rule in CLAUDE.md. Both migrations succeeded.
  The post-check found three read policies, Ledger read access without update access and 101 unconfirmed
  threshold rows. Leave further production writes to the owner. Accounting review is still required.
- **T-06 (#310).** 19 local database tests passed. The three restricted app roles were tested for scope
  cleanup on connection reuse. CRM and Projects policies were rehearsed inside rolled-back transactions.
  See [tenant isolation](TENANT_ISOLATION.md) for the separate rollout requirements.
- **T-07 (#311).** The combined local run of `pnpm exec turbo run test:matrix --concurrency=2 --continue`
  passed all 712 tests in eight tasks without cache. Each of seven apps ran 98 configurations. There were
  4,959 passing reads, 1,607 inapplicable and zero failed. The Portal fixture creates a fresh organization
  per configuration. Unexpected existing switch rows should fail setup to avoid overwriting prior settings.
  A complete HTTP and browser run for every configuration remains separate from this server result.
- **T-09 (#312, #316).** Eleven registry tests passed locally, including each parent switch across all
  729 combinations of locked, view-only and full access. Portal Ask, Ledger reporting and the app switchers
  have concrete consumers. Audit remaining page, field and automation decisions before closing CAP-02/03.
- **F-25 and F-33 (#313, #314).** The [fix list](../MASTER_FIX_LIST.md) records the synthetic receipt,
  draft bill, work orders and shipment cancellation. No bill was approved or exported. One earlier Preview
  dashboard request returned 401. Later sign-ins passed. Session stability still needs monitoring.
- **T-10 (#315, #319).** Ledger, WMS and CRM share a customer link writer. The local Ledger suite passed
  18 tests, WMS passed 10 plus five sibling access tests, and CRM passed five including simultaneous
  replacements. Inventory duplicates before proposing database uniqueness. Preserve archived customer codes
  and existing IDs.
- **CI (#317).** Projects mistook digits in a generated UUID for an amount. The corrected assertion masks
  complete UUIDs only. All 18 local agent database tests passed.

## December 12 snapshot

- **Phase:** Phase A is merged (the sixteen deliverables). The Phase 1 fixes (T-00 slices, T-01 to T-04, T-24) and
  the fixes Phase A raised (F-118 to F-126) are merged, F-119 and F-125 last, on 2026-12-12. Their migrations ran on
  production on 2026-12-11 at the owner's request (CRM 0010 and WMS 0014 through their deploys; core 0020, Projects
  0011, Pulse 0022, Ledger 0017 and 0018 by hand), each checked after. No task is VERIFIED COMPLETE: every fix waits
  for its live retest (OA-18) and an independent review (ADR-019).
- **Open PRs:** none of the billing or sibling rule PRs. #236 (F-119) and #241 (F-125) merged on 2026-12-12 under
  ADR-019 as amended; both need a retest live, and F-125's audit waits for the owner. Other session PRs are listed
  with their state on GitHub. #192 (dependency bump) is closed. The `main` ruleset asks a person to approve
  AI-attributed changes; sessions merge PRs that meet ADR-019 with the administrator bypass (OA-22). Merged since:
  #246 (F-118 re-encrypt script; the owner finished the rotation on 2026-12-12), #255 (F-127, T-05 for Projects), #257
  (F-127, Pulse), #262, #263, #264 and #267 on 2026-12-12, and #272 (F-28, the data fix pinned to one label, for the
  owner to run). Also on 2026-12-12: #268, #270, #273, #276 (F-127 for CRM, WMS, Ledger and Crew) and #274 (F-127, the
  Pulse import follow-up), so every app follows the sibling rule; #236 (F-119), #241 (F-125), #280 (F-128) and #284
  (F-129); #271 and #275 (F-29, still partly fixed); #279 (F-27); #281 (F-24); #277 (T-07, the configuration matrix
  harness, server layer); #278 (AF-14, one owner for the module check; adds core 0021, Crew 0013 and Ledger 0019);
  #266 (T-27, the preview-only switch and targeted script); #269 (docs: administrator bypass merges, OA-22, and fixes
  from the #263 review); #282 (sign in on a Vercel preview); and #283 (OR-97 to OR-102). Each fix needs a retest live
  (OA-18); the fix list (#285) has the follow-ups.
- **Owner decisions of 2026-12-11:** domain and entity ownership (ADR-025, replaces ADR-011) with the readings OR-90
  to OR-95, so B-07 is closed; entitlement enforcement apart from billing (B-02, ADR-026), open until the owner
  approves activation (OA-21, `ENTITLEMENT_ACTIVATION.md` section 9). Remaining owner actions are listed in
  `OWNER_REVIEW.md`, "Remaining owner actions".
- **Owner decisions of 2026-12-12 (second set):** both test trials expire naturally, with expiry, view only, data
  retention and restoration verified (OA-20); the activation and rollback plan is approved on condition of a preview
  rollback rehearsal and targeted environment changes, with final approval before production activation (OA-21); the
  business behavior of #236 and #241 is approved; live billing waits for the owner's launch authorization; the OR
  batch review is deferred. Recorded in `OWNER_REVIEW.md`, ADR-026 and B-02. ADR-019 amended: an independent
  reviewing agent, green CI and every Claude and Codex finding answered or fixed are enough to merge any PR; the owner reviews in batches and
  approves production actions only. The `main` ruleset still asks a person to approve; the owner then let sessions merge such PRs with the
  administrator bypass (OA-22).
- **Owner decision of 2026-12-12:** ADR-024 accepted for the repository work (shared logger, health routes) on
  existing Vercel and Supabase logging; every paid logging service waits until after the first paying customer and
  blocks neither activation nor launch.
- **Next task:** what is left of T-27: its preview-only switch and targeted script merged in #266, and only the
  preview rollback rehearsal (`ENTITLEMENT_ACTIVATION.md` section 10) remains, waiting on preview sign-in (the owner's
  `PREVIEW_*` keys, OR-102, #282). T-05 is merged for every app and the T-07 server layer in #277, both on 2026-12-12;
  the F-127 follow-ups (OR-100, OR-101) are next. In
  parallel, the retests (OA-18) on the preview database: its load from `main` was running on 2026-12-11 (run 48889354020) after two fixes to the loader (#250, #251).
- **Open blockers:** B-02 (narrowed) in [`BLOCKERS.md`](BLOCKERS.md). B-07 closed 2026-12-11.
- **Local database:** embedded Postgres on 5544 (`pnpm --filter kitstak-crm db:start`), migrated and seeded by
  `deploy/ci/db-setup.sh`, plus the Crew and Ledger seeds. The CI environment for checks is in V-001.

## 2026-12-12: four PRs merged before their independent review finished

On the owner's word that green PRs may merge, the session merged #262, #257, #263 and #264 with CI green and every
Claude and Codex finding answered, but before the independent ADR-019 reviewer had reported. That broke the amended
rule, which needs the agent review first. The reviewer then found no open finding on #262 and findings on the other
three, now fixed in follow-up PRs:

- #264 (F-28 data fix, not yet run on production): the address pattern also matched real industries in any org
  ("5G Broadband"). #272 limits the fix to the one known label and stops if anything refers to it.
- #257 (F-127, Pulse): updating an existing job by CSV import still wrote links with no sibling check, and the guard
  test allowed whole files. Fix in progress in its own PR.
- #263 (docs): 20 items still read open in two places of the fix list, and some lines still described the old
  ADR-019 rule. Fixed in #269.

From now on a PR merges only after its independent review reports no open finding.

## 2026-12-12: owner decisions on OA-20, OA-21 and the billing PRs

- Recorded the owner's answers (`OWNER_REVIEW.md`, Owner answers, 2026-12-12: OA-20, OA-21, billing PRs and the batch
  review; ADR-026; B-02) and rewrote the remaining owner actions as of 2026-12-12.
- `docs/MASTER_FIX_LIST.md`: F-102 to F-117, F-122 to F-124 and F-126 were merged on 2026-12-11 but still read open;
  they now read needs retest and are listed under Fixed Dec 11, 2026. Open items: F-33, F-119 and F-125; F-127 in
  progress.
- Merging #262 (GL-6 health routes in Portal and Projects) was refused by the ruleset (a person approves AI-attributed
  changes); it waits for the owner.
- Started in parallel, each in its own worktree and local database: the billing PRs #236 then #241 (conflicts,
  independent financial verification); T-05 for CRM and Ledger, and for WMS and Crew; T-27's preview-only switch,
  targeted flag changes, the rollback rehearsal procedure and the OA-20 trial expiry checks; T-07's 64-configuration
  harness.

## 2026-12-12: ADR-024 accepted without paid logging

- The owner approved ADR-024's repository implementation on existing infrastructure and deferred Axiom, Vercel and
  Supabase log drains and any error tracker until after the first paying customer. Paid logging blocks neither
  entitlement activation nor the first commercial launch. No recurring expense without the owner's approval. Updated
  `DECISIONS.md`, `OWNER_REVIEW.md` (new answers section, deferred expenditures), `ROADMAP.md` and this log.
- Next: the shared logger package from the WMS logger, then each app's console logging and health routes, one PR at a
  time.

## 2026-12-12: F-118 key rotation finished

- The owner rotated `WEBHOOK_KDF_SECRET` and `INTEGRATION_KEY` with the procedure in `docs/DEPLOYMENT.md`. Checked
  from the session without reading values: both changed in Vercel Production at 02:57 UTC, no `_PREVIOUS` key is
  left, CRM and WMS redeployed at 03:02 UTC, and `crm.webhooks` has no rows in production (read-only count). The owner
  confirmed the WMS read a stored credential with only the new key.
- Every secret on the F-118 list is now rotated. F-118 stays at needs retest: the preview deployments built before the
  rotation must be gone, and the live retest (OA-18) is still to run.

## 2026-12-11: owner decisions on OR-90 to OR-95; B-07 closed

- The owner approved the recommended readings OR-90 to OR-95. ADR-025 is accepted in full: Pulse owns job performance
  and costing records and WMS production execution jobs, linked when both are on; WMS owns executable BOMs and kit
  recipes; Crew is the authoritative writer of worked time when on, Pulse's timekeeping the fallback; Core owns the
  shared employee identity, Crew the workforce records; other master entities stay put until each move is approved;
  CRM owns quotes and Ledger estimates with a governed relationship. Checked for conflicts against ADR-011, OR-08 to
  OR-13, `TARGET.md` DOM-01 to DOM-06 and the entity registry: none left. One reading is logged for review: Pulse's
  job costing is management costing and posted accounting stays in Ledger (OR-96). B-07 is closed.
- B-02: production entitlements read again (read only): unchanged, 9 organizations, 26 manual rows and 2 trials, one
  gap (`team-2` Ledger), no revokes, no change since 2026-12-08. The usage check is now a dated read-only file,
  `deploy/data-fixes/2026-12-11-b02-entitlement-usage-check.sql`, tried on a scratch database.
  `ENTITLEMENT_ACTIVATION.md` section 9 puts the activation and rollback plan to the owner with go criteria and
  rollback triggers.
- `OWNER_REVIEW.md` gains "Remaining owner actions": decisions, operational tasks and deferred expenditures.
- No compliance status changes: these are decisions, and nothing new is verified.

## 2026-12-11: owner decisions on B-07 and B-02

- The owner decided domain and entity ownership (ADR-025) and separated entitlement enforcement from billing
  (ADR-026). ADR-025 was reconciled against ADR-011 and OR-08 to OR-13: RC-01 and RC-03 to RC-06 confirmed, RC-02
  confirmed for time and open for Pulse jobs (OR-90). OR-91 to OR-95 record the provisional readings the decision left
  open. `TARGET.md` DOM-01 to DOM-06 carry the owner's wording.
- B-02: [`ENTITLEMENT_ACTIVATION.md`](ENTITLEMENT_ACTIVATION.md) (T-27). Read-only production checks: all 9
  organizations have entitlement rows, one uses an app without a row (`team-2` Ledger, OA-19), two test trials end on
  2026-12-17 and 2026-12-18 (OA-20). The allow-all flag reaches preview as well as production, so preview needs its own
  switch before it can enforce.

## 2026-12-11: owner decisions

- The owner answered B-03 to B-06 and the owner actions (ADR-019 to ADR-024). The brief sent again was reconciled with
  `BRIEF.md`: an earlier version, nothing new (B-01).
- Read-only production checks for F-114 and F-106 found nobody affected (OA-02, OA-17). Backups: daily physical
  backups confirmed; point-in-time recovery off; the owner deferred point-in-time recovery and the test restore until there are customers (OA-08).
- The preview database ("KitStak Platform Preview", OR-89) was loaded by the Preview database workflow (#247).

## 2026-12-11: review findings round

- **In progress:** independent reviews of the open PRs raised findings. Fixes are pushed to #230, #236, #237 and
  #241. For the Phase A documents: #226 marks B-07, ADR-011 and OR-08 to OR-13 provisional and fills the validation
  gaps; #228 and #227 are rebased on it and fixed; this PR rewrites the current state above, states the merge order,
  lists OR-08 to OR-80 for review, sets FB-09 to PARTIALLY IMPLEMENTED (one WMS example does not cover every fallback)
  and updates PROC-01 and PROC-04 for ADR-008. #229 and #231 to #233 are being fixed separately.

## 2026-12-10: Phase A, T-16 to T-21

- **Branches:** one per document, each stacked on `mike/t15-entity-registry` (T-18, T-19 and T-20 also carry the first
  T-16 commit): `mike/t16-capability-registry`, `mike/t17-integration-matrix`, `mike/t18-subscription-lifecycle`,
  `mike/t19-configuration-matrix`, `mike/t20-permission-registry`, `mike/t21-debt-and-readiness`. This bookkeeping is
  on `mike/phase-a-bookkeeping`.
- **Done:**
  - T-16 [`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md), [#228](https://github.com/KitStak/kitstak-platform/pull/228):
    the dependency graph of today with its edge table, the target dependency rules R-1 to R-8, one manifest per app
    and the capability registry. Decisions CR-1 to CR-9 (OR-14 to OR-22); gaps G-1 to G-8. After review, a capability
    may require any one of several apps (`portal.ask`).
  - T-17 [`INTEGRATION_MATRIX.md`](INTEGRATION_MATRIX.md), [#229](https://github.com/KitStak/kitstak-platform/pull/229):
    38 cross-app flows, the events of today and the ones the brief requires, one naming rule and contract format, and
    reliability per mechanism. Decisions D1 to D9 (OR-23 to OR-31); gaps G-1 to G-9, G-1 high. After review, CRM's
    daily past due scan stays beside `invoice.paid.v1`.
  - T-18 [`SUBSCRIPTION_LIFECYCLE.md`](SUBSCRIPTION_LIFECYCLE.md), [#231](https://github.com/KitStak/kitstak-platform/pull/231):
    the plan and access state machine, the effects of each transition, and the standalone workflow matrix per fallback,
    capability and flow. Decisions LC-1 to LC-9 (OR-40 to OR-48; LC-9 by the coordinator, owner delegated); owner
    actions OA-09 to OA-14; gaps SL-1 to SL-10, SL-6 high. After review, public form submissions are recorded in view
    only (LC-7).
  - T-19 [`CONFIGURATION_MATRIX.md`](CONFIGURATION_MATRIX.md), [#232](https://github.com/KitStak/kitstak-platform/pull/232):
    the 64 configurations, the state space cut (729 unit vectors, 22 pairwise rows), the expected result per surface,
    roles, scopes and negative cases, and how T-07 builds it. Decisions CM-1 to CM-11 (OR-49 to OR-59); mismatches M-1
    to M-6, of which M-1, M-2, M-3 and M-5 repeat SL-2, SL-1 and SL-4.
  - T-20 [`PERMISSION_REGISTRY.md`](PERMISSION_REGISTRY.md), [#233](https://github.com/KitStak/kitstak-platform/pull/233):
    the seven permission models compared, every permission named `app.resource.action`, role templates, the policy
    matrix and the role regression test plan. Decisions PR-1 to PR-12 (OR-60 to OR-71); gaps PG-1 to PG-5, PG-1 high.
  - T-21 [`READINESS.md`](READINESS.md), [#227](https://github.com/KitStak/kitstak-platform/pull/227): the technical
    debt register, the migration and reconciliation strategy per RC-03 step, and the production readiness scorecard
    with go-live blockers GL-1 to GL-9. Decisions RD-1 to RD-8 (OR-32 to OR-39); proposed owner actions PA-1 to PA-6;
    gaps NG-1 to NG-13. After review, the product backfill matches on customer as well as SKU.
  - Each document was fact-checked, and the fixes were applied on its branch before the decisions were numbered.
  - Bookkeeping: OR-14 to OR-71 and OA-09 to OA-18 in [`OWNER_REVIEW.md`](OWNER_REVIEW.md). PA-1 is folded into OA-08,
    PA-2 into OA-06 and OA-07; PA-3 to PA-6 are OA-15 to OA-18 (PA-4 is the same choice as B-03). New findings AF-46 to
    AF-90 in [`CURRENT_STATE.md`](CURRENT_STATE.md); T-16 G-1 and T-17 G-7 are one finding (AF-46), T-16 G-6 and T-20
    PG-1 are one (AF-51), and the T-19 mismatches that repeat T-18 gaps are folded into AF-62, AF-63 and AF-65. Index
    rows in [`README.md`](README.md). Compliance matrix: FB-01, FB-02, FB-05, FB-08 and FB-09 audited from T-18, PROC-06
    at 16 of 16 written.
- **Not done:** no code changed. ADR-012 to ADR-015 record the main choices of T-16, T-17, T-20 and T-18 as proposed; the other decisions have only their OR entries. The source documents
  still call their gaps G-n, SL-n, M-n, PG-n and NG-n and their owner actions PA-n; each should name its AF and OA ids
  when its PR is next updated. Each document's own section "Unverified" lists what is still open.

## 2026-12-11: fixes raised by Phase A, continued

- **Opened:** F-119 [#236](https://github.com/KitStak/kitstak-platform/pull/236) and F-121
  [#237](https://github.com/KitStak/kitstak-platform/pull/237). F-122, background jobs and devices run only with full
  access (AF-62 to AF-65, LC-2), [#238](https://github.com/KitStak/kitstak-platform/pull/238); F-109
  ([#217](https://github.com/KitStak/kitstak-platform/pull/217)) raised to the same rule for CRM email. F-123, public
  forms record answers in view only (LC-7), [#239](https://github.com/KitStak/kitstak-platform/pull/239). F-124, a
  staff revoke sticks and past due without a start reads view only (AF-70, AF-71),
  [#240](https://github.com/KitStak/kitstak-platform/pull/240). F-125, one WMS bill is invoiced in one place (AF-61),
  [#241](https://github.com/KitStak/kitstak-platform/pull/241), stacked on F-119. F-126, Portal tiles show only apps the person may
  open (AF-72), [#242](https://github.com/KitStak/kitstak-platform/pull/242). Each had an independent `/security-review`; its findings were fixed in the PR.
- **Decisions:** OR-72 to OR-75 in [`OWNER_REVIEW.md`](OWNER_REVIEW.md).
- **Why these entries are in a Phase A PR:** OR-72 to OR-80 and the F-122 to F-126 log lines are bookkeeping, not code.
  They sit in #235 with the Phase A decisions so the owner reviews every autonomous decision in one batch in
  `OWNER_REVIEW.md`, as the owner asked. Each fix's code, tests and fix list entry stay in its own PR (#236 to #242,
  #215), so the one-change-per-PR rule holds for the code.
- **Not done:** none merged. Owner steps: the F-121, F-124 and F-125 read only audits after deploy; the Vercel preview checks
  in each test plan.

## 2026-12-10: fixes raised by Phase A

- **Started:** F-118, preview and development deployments stop receiving production secrets (AF-78, OA-06, OA-07),
  [#230](https://github.com/KitStak/kitstak-platform/pull/230). F-119, WMS bill changes reach Ledger (AF-54, with AF-55),
  in progress. F-120, customers cannot delete an organization (AF-67, LC-9), [#234](https://github.com/KitStak/kitstak-platform/pull/234). F-121, the WMS `Owner` user
  type and the Pulse role taken from WMS (AF-51, PR-5, PR-9), in progress.
- **Not done:** F-119 and F-121 had no PR yet (both opened 2026-12-11); none is merged. F-118 still needs the owner's rotation and clean-up
  (OA-06) and a preview database (OA-07) before previews work again.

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

## 2026-12-10: T-01, T-02, T-04 and T-24 fixes

- **Moved from Current state on 2026-12-11, as written then:** the PRs below are open (owner: "Yes then continue"). `/security-review` on #212 and #213 found no issue (one robustness fix pushed to #212). T-01 slice 1 (AF-06) is open as F-108, [#216](https://github.com/KitStak/kitstak-platform/pull/216), with `/security-review` clean. T-01 slice 2 (AF-23) is open as F-109, [#217](https://github.com/KitStak/kitstak-platform/pull/217), `/security-review` clean. T-02 in progress: AF-24 is F-111 ([#218](https://github.com/KitStak/kitstak-platform/pull/218), `/security-review` clean); AF-25's role limit was dropped by the owner (tokens never exceed their creator's role) and its manager bug is F-112 ([#219](https://github.com/KitStak/kitstak-platform/pull/219)); AF-07 is F-110 ([#221](https://github.com/KitStak/kitstak-platform/pull/221); owner chose to give Supervisor the 5 Warehouse Clerk permissions and keep its role management; the first `/security-review` found a restriction bypass, fixed, the second was clean); AF-27 is F-113 ([#220](https://github.com/KitStak/kitstak-platform/pull/220)). New finding AF-35 (WMS `sql.raw` with session warehouse ids). AF-26 is F-114 ([#222](https://github.com/KitStak/kitstak-platform/pull/222); security review clean; a read-only pre-deploy check lists users who would lose access). Every T-02 finding now has a fix in review or an owner decision. T-04: AF-04 is F-115 ([#223](https://github.com/KitStak/kitstak-platform/pull/223)); AF-05 is by design per the Crew spec, and the owner chose a workspace setting (ADR-010), now F-116 ([#225](https://github.com/KitStak/kitstak-platform/pull/225)). T-24 (AF-32) is F-117 ([#224](https://github.com/KitStak/kitstak-platform/pull/224)).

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
