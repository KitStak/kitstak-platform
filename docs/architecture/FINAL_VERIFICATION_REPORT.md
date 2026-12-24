# Final verification report

**Status: written, not accepted.** Written December 24, 2026 at `main` `88c703b8`, in the order the directive asks for (section 3.3).
Every claim points to its entry in [`VERIFICATION.md`](VERIFICATION.md) or to its row in
[`COMPLIANCE_MATRIX.md`](COMPLIANCE_MATRIX.md).

The directive accepts the initiative only when every requirement is verified or has a limitation the owner accepted, so
it is **not declared complete**. 34 of 182 requirements are not verified, and production still runs
`4d9fb3f7` (#444, December 22). Nothing merged after it has been deployed.

## 1. Executive summary

148 of 182 requirements are VERIFIED COMPLETE. 14 are IMPLEMENTED and not fully verified, 20 are PARTIALLY
IMPLEMENTED, and none is missing or in conflict with the target. The six applications and the Portal run on one
Core: sign in, organizations, permissions, subscriptions, master records, events and audit history. Notifications are
shared by every application but the WMS, and new files by the CRM, Projects, Crew and Ledger. Each application works alone, and each combination of the six is tested.

What stands between this report and acceptance is a list of owner decisions, a list of owner steps on hosted
environments, and some code. Section 22 has all three.

| Word               | Meaning here                                                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Verified           | VERIFIED COMPLETE in the matrix: a named test or a recorded check. The rows of round two were also read by someone who did not build them, older rows only where their entry names a reviewer (ACC-08) |
| Partially verified | IMPLEMENTED in the matrix: built and tested in part, or waiting for a step no test can take                                                                                                            |
| Unverified         | Named as "not tried", "not tested" or "not covered" in an evidence entry                                                                                                                               |
| Blocked            | Waits for a decision or a step that only the owner can take                                                                                                                                            |
| Unresolved         | PARTIALLY IMPLEMENTED in the matrix, or an open item of the fix list                                                                                                                                   |

## 2. Compliance matrix

[`COMPLIANCE_MATRIX.md`](COMPLIANCE_MATRIX.md) is the matrix. Per area:

| Area                                       | Rows | Verified | Implemented | Partial |
| ------------------------------------------ | ---: | -------: | ----------: | ------: |
| Independent and integrated operation (MOD) |    6 |        6 |           0 |       0 |
| Shared data (DATA)                         |    8 |        7 |           0 |       1 |
| Platform core (CORE)                       |   18 |       14 |           0 |       4 |
| Dynamic screens (DYN)                      |   25 |       24 |           0 |       1 |
| Authorization (AZ)                         |   23 |       19 |           0 |       4 |
| User experience (UX)                       |    9 |        4 |           3 |       2 |
| Maintainability (MAINT)                    |   10 |        6 |           0 |       4 |
| Master entities (ME)                       |   12 |        9 |           2 |       1 |
| Domain ownership (DOM)                     |    8 |        8 |           0 |       0 |
| Capabilities (CAP)                         |    5 |        4 |           1 |       0 |
| Events (EVT)                               |    7 |        7 |           0 |       0 |
| Database (DB)                              |   11 |        9 |           0 |       2 |
| Standalone fallbacks (FB)                  |    9 |        6 |           3 |       0 |
| Subscription lifecycle (LIFE)              |    6 |        4 |           2 |       0 |
| Configurations (CFG)                       |   10 |       10 |           0 |       0 |
| Process (PROC)                             |    6 |        4 |           1 |       1 |
| Acceptance (ACC)                           |    9 |        7 |           2 |       0 |

## 3. Verified current state

- One Postgres database. `core` is shared, each application has its own schema, and the WMS gives every organization
  its own schema (DB-11, [V-035](VERIFICATION.md#v-035-structural-architecture-tests)).
- Core owns organizations, people, customers, vendors, items, facilities, contacts, addresses, units and the catalog
  codes. The applications bind to those ids ([V-019](VERIFICATION.md#v-019-canonical-entities),
  [`ENTITY_REGISTRY.md`](ENTITY_REGISTRY.md)).
- Applications reach each other through bridge packages, versioned events and a capped list of direct table reads, never through each other's code
  ([V-029](VERIFICATION.md#v-029-package-boundaries), [V-021](VERIFICATION.md#v-021-event-contracts)).
- [`CURRENT_STATE.md`](CURRENT_STATE.md) is the audit from before the work and is kept as the starting point.

## 4. Implementation by application

| Application | What round one and two built or changed                                                                                                                                                 |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal      | Role editor on the Core registry, delivery inbox with Retry and Dismiss, history of the workspace, "Export everything" links before a removal, search that follows each person's access |
| CRM         | Quotes with approval, client panel, files on the shared service, the board rule shared with other applications, a stream that stops when access is removed                              |
| WMS         | One schema per organization, customer limits on lists, prints and exports, work order events, locked client names on approved bills, sentence case navigation                           |
| Projects    | Material list without the WMS, typed hours without Crew, panels for six entity types, files and notifications on the shared services                                                    |
| Pulse       | Production events, client names from Core, cash collected from Ledger, streamed export, the shared database guard                                                                       |
| Crew        | Approved hours that keep their wage, department codes, kiosk gates, files and notifications on the shared services                                                                      |
| Ledger      | Posting and reversal checks, bills with the vendor name of the approval, `invoice.paid.v1`, reports that leave out bills for a role without that right                                  |

Pull requests per row are in [V-053](VERIFICATION.md#v-053-round-two-rows-proven-in-pull-request-ci) and
[V-054](VERIFICATION.md#v-054-round-two-rows-that-stay-open), and per task in [`ROADMAP.md`](ROADMAP.md).

## 5. Architectural decisions

ADR-001 to ADR-030 in [`DECISIONS.md`](DECISIONS.md). The ones that shape the platform: Core master data and
ownership per domain (ADR-025, which replaced ADR-011), and enforcement kept apart from billing go-live (ADR-026). The
capability registry (ADR-012), one event outbox (ADR-013), central permissions (ADR-014) and view only then archive
(ADR-015) are built, and their records still say proposed, pending owner review. Choices taken in
round two that can be undone are listed for the owner in [`OWNER_REVIEW.md`](OWNER_REVIEW.md).

## 6. Deficiencies removed

The audit named findings AF-01 to AF-90. The matrix links 76 of them to a row, and those are closed when the
row is verified. The other 14 (AF-21, 29, 30, 33, 34, 35, 38, 41, 44, 45, 84, 85, 88 and 90) are in section 7 of
[`CURRENT_STATE.md`](CURRENT_STATE.md), and this report did not check their state again. The fix list ([`MASTER_FIX_LIST.md`](../MASTER_FIX_LIST.md)) holds 232 items: 24 closed, 193 need a retest, 15 open. "Need a
retest" means the fix is merged and nobody has tried it on the live site yet.

## 7. Screenshots

The nightly job "build and screens" opens each of the seven applications in a browser and publishes the pictures with a
manifest. Run [51502619965](https://github.com/KitStak/kitstak-platform/actions/runs/51502619965) has them for `e5b1fcfc`. GitHub deletes them 90 days after the run, on March 24, 2027, although ADR-023 asks for 12 months, so that part of ADR-023 is not met. The earlier bundles are in V-025 and V-030. **Not kept in the repository**,
by its own rule.

## 8. Applications that work alone

Each application signs in, stores and reports with every other application absent from the plan. The suite of section 9
runs each one alone. The fallbacks:

| Application      | Alone it uses                                                                                                | Evidence                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Projects         | A material list by hand without the WMS, typed hours without Crew, its own reports without Pulse             | FB-01, FB-02, FB-06, V-053, V-054                                        |
| WMS              | Orders by hand without the CRM or Projects, its own user list without Crew, a charge workbook without Ledger | FB-04, FB-05, FB-08, [V-036](VERIFICATION.md#v-036-standalone-fallbacks) |
| Ledger           | Its own customers and reports                                                                                | FB-06, V-053                                                             |
| CRM              | An approved quote is exported by hand                                                                        | FB-07, [V-024](VERIFICATION.md#v-024-cross-application-workflows)        |
| Portal           | A Core customer added with no CRM, WMS or Ledger                                                             | FB-03, V-036, not yet tried on a hosted preview                          |
| CRM, Pulse, Crew | No table of another application's engine                                                                     | FB-09, V-036                                                             |

## 9. The 64 subscription configurations

The configuration suite runs all 64 sets of the six applications, 22 mixed plans, six view only and six locked overlays,
98 in total, once with the earlier permission reader and once with the Core reader, and compares the two
([V-030](VERIFICATION.md#v-030-subscription-configurations), CFG-01 to CFG-08, ACC-01). It runs nightly. Run 51502619965 at `e5b1fcfc`: 24 of 24 jobs passed.

## 10. Standalone and integrated pictures

The browser suite covers 19 of the 64 sets for owners, viewers and custom roles, with view only and locked plans. The
other 45 sets are tested without a browser. This is a sample by design.

## 11. Screens that follow the role

- Menus, home cards, create menus, palettes and shortcuts follow the role, each with a test per role (DYN-13, DYN-14,
  DYN-16, UX-04, V-053). Limits: the Projects navigation is the same for every role, DYN-16 covers Projects, and Home is
  tested as a page in Pulse and Projects only.
- Search, fields and actions follow the grants of the person (DYN-15, DYN-17, DYN-20,
  [V-020](VERIFICATION.md#v-020-central-authorization)).
- Entity panels show a section only when plan, right and place allow it (UX-09, V-053).
- Ten seeded people were compared on seven applications on Preview (DYN-03, V-020).

## 12. Permission enforcement

- One registry of permissions named `app.resource.action`, with templates and custom roles per organization (AZ-01, AZ-06
  to AZ-08, AZ-21, V-020, V-053).
- Every page with a record in its address is opened without the right in the six applications (DYN-19, with its limits in V-053). Lists,
  workflow steps, reports, exports and printouts are tested without the right in each application, where a few stand for
  the rest (DYN-18, DYN-21, DYN-23, DYN-27, V-053).
- Money, wage and private fields are left out of pages, exports and API answers (AZ-02, AZ-12, V-020), except
  the `rate` column of the WMS billing charges file, which stays until the owner decides (DYN-27, OR-107).
- Open: AZ-03, AZ-10 and AZ-22, in section 22.

## 13. Tenant isolation

On Preview each application signs in to the database with its own restricted login, and row policies or a schema per organization
hold the line behind it ([V-022](VERIFICATION.md#v-022-tenant-isolation), CORE-05, AZ-18, AZ-19, DB-01, CFG-09, ACC-06).
Checked on Preview on December 17, 2026: all 28 attempts to read or switch to another workspace were refused. The nightly
repeats the isolation suite on a disposable database. **Not verified on production.**

## 14. One record across applications

One customer was followed from a CRM quote through Projects, the WMS and Pulse on Preview
([V-024](VERIFICATION.md#v-024-cross-application-workflows), DATA-05, ACC-05). Deleting a customer, item or code that is
still used is refused (DATA-01, DB-07). Limit: some columns hold a Core id with no foreign key (V-053).

## 15. Workflows across applications

All seven event types run from their source to a consumer (EVT-01 to EVT-07). Quote to project to order, approved hours
to job cost, and invoice payment to Pulse are tested on a database. The whole chain was not walked by a person on one
hosted revision after round two.

## 16. Turning applications on and off

Records and ids stay the same through add, trial end, removal and return (MOD-06, LIFE-02, LIFE-03, CFG-08). First open by
a workspace that exists already is tested (LIFE-01). Export before removal works in all six (LIFE-04). Automatic deletion
does not exist: the end of the recovery period is only reported (LIFE-05).

## 17. Role and access changes

A removed role, membership or application is refused on the next request (AZ-23), and an open CRM stream stops before the
next event. Assignments keep their history (CORE-12, DYN-28). Limit: the MCP server signs in with one shared read role.

## 18. Schema and migrations

Migration files at this revision: CRM 15, WMS 14, Core 75, Projects 22, Pulse 35, Crew 27, Ledger 38. The WMS also has 18 tenant migrations kept in code, which run on
every warehouse schema. CI builds the whole schema from nothing in the release order for every pull request that needs a
database, and the seeds of the CRM, WMS, Projects and Pulse run on it. **None of the migrations of round one and
two has run on production.** They are listed in step 1 of both lists of release steps in [`OWNER_REVIEW.md`](OWNER_REVIEW.md).

## 19. Build, lint and types

Typecheck, lint, the production build of every application and the Prettier check run on every pull request that touches them and must pass before a merge. The `mcp` job runs too and is not a required check yet. The last runs passed: `1700ef29` ([#697](https://github.com/KitStak/kitstak-platform/pull/697)) for the six product applications, the marketing
site and the shared packages, and `03eb57ef` ([#694](https://github.com/KitStak/kitstak-platform/pull/694)) for the Portal and the MCP server, which #697 did not touch. Only browser tests of the Portal
changed in between.

## 20. Automated tests

| Suite                                            | Passed | Skipped |
| ------------------------------------------------ | -----: | ------: |
| CRM                                              |   1725 |       0 |
| WMS                                              |   4112 |       3 |
| Projects                                         |   1632 |       1 |
| Pulse                                            |   1875 |       5 |
| Crew                                             |   1154 |       2 |
| Ledger                                           |   1347 |      25 |
| Portal                                           |    853 |       0 |
| Marketing site                                   |    644 |      18 |
| Shared packages (job `packages`)                 |   3229 |      88 |
| Core services in `packages/platform` (five jobs) |    217 |       0 |
| MCP server                                       |    114 |       0 |
| Deployment scripts and records (job `format`)    |    147 |       0 |

No test failed. The counts are from the two runs of section 19. The Core services are capabilities 84, events 62, workflow 32,
notifications 21 and documents 18, from #694. The job `contracts` repeats a suite of `packages` and is not counted twice.

A skipped test is not a pass. The nightly configuration run covers the skipped tenant guard suites of the shared packages
and of Projects. These did not run in CI or in the nightly: the live QuickBooks and Stripe sandbox suites, the Ledger
speed test, the Ledger suites on a database with no other application and on the warehouse bills of the seed (TD-18 in
[`READINESS.md`](READINESS.md)), the Pulse import of the Ledger seed, the WMS sign in of its restricted login, and two
Crew bridge suites. The 18 of the marketing site belong to the state before Pulse opened.

## 21. Integration and browser tests

Run [51502619965](https://github.com/KitStak/kitstak-platform/actions/runs/51502619965) at `e5b1fcfc`: 24 of 24 jobs passed.

| Browser suite | Passed | Flaky | Skipped |
| ------------- | -----: | ----: | ------: |
| Portal        |     91 |     0 |       0 |
| CRM           |    108 |     1 |       0 |
| WMS           |    254 |     0 |       0 |
| Projects      |     16 |     0 |       0 |
| Pulse         |     62 |     0 |       0 |
| Crew          |     55 |     0 |       4 |
| Ledger        |     76 |     0 |       0 |

The flaky test, on API tokens in the CRM, failed once and passed on its retry. Its cause is the test, which leaves the
page before the server has answered. The four skipped ones are one Crew test, the locked screen of a workspace without
Crew, in four browser setups. The nightly does not run it.

Requests per role over HTTP, each pair compared with the approved answer: Crew 200, CRM 601, Ledger 144, Projects 784,
Pulse 690 and WMS 1,206, each in three plan states, and Portal 16. None differed.

## 22. Limitations and known risks

**Blocked: waits for the owner**

- Decisions named as open after round two: OR-07, OR-106, OR-109, OR-116, OR-117, OR-120 to OR-125, OR-133, OR-134, OR-137 to OR-140, OR-143 to
  OR-145.
- Steps: a backup and the migrations on production, `deploy/tenant-guards/runtime.sql` after them, the seeded account
  audit and fix, the account link data fix (F-168), and the subscription enforcement switch (T-27, AZ-04).
- Asked on December 23 and with no answer recorded: OR-108, OR-110, OR-111, OR-112, OR-115, OR-118, OR-119 and OR-127.
- Confirmations: ADR-008 as the review of the plan (PROC-01), the 15 vendor links (PROC-05), and a review of the 1099
  threshold by an accountant (MAINT-04, ADR-021).

**Unresolved: rows that are PARTIALLY IMPLEMENTED**

- **DATA-07.** The hosted lost worker check, an owner step.
- **CORE-14.** Some file answers are still built per app.
- **CORE-15.** No rule is stored in the engine and no rule table has moved: the WMS, the CRM and Projects still run their own four engines (`CAPABILITY_REGISTRY.md` 8.3).
- **CORE-16.** The WMS keeps its files per warehouse schema, with generated files over the 25 MB of the shared table. CRM and Projects files from before the move stay where they are, and expired files are hidden, not deleted.
- **CORE-17.** The WMS keeps its table per warehouse schema, and its move needs a data step on production. The old tables of Crew, Pulse and Ledger go in a later release.
- **DYN-25.** Handheld picking is not built, an owner decision (OR-109).
- **AZ-03.** Ledger lists every CRM account (OR-125), OR-124 and the live retest.
- **AZ-04.** T-27 activation remains on hold.
- **AZ-10.** Build or remove the permissions nothing checks yet, an owner decision (OR-109).
- **AZ-22.** OR-120 to OR-123, and no test proves that every sensitive action writes an audit record (`PERMISSION_REGISTRY.md` 5.7).
- **UX-02.** Inputs, select, combobox, date picker and table in the CRM and Projects, and the toast, drawer and page header of the WMS.
- **UX-03.** The WMS report, rule, billing and permission grids, and nothing proves one set of layouts and interactions across the suite.
- **MAINT-03.** File answers built outside the shared module in the CRM, WMS, Portal, Pulse and Projects (ZIP exports, CSV templates, printouts, the invoice PDF, program downloads).
- **MAINT-06.** The WMS keeps its older keys, and CORS and the origin rule of download routes differ per app.
- **MAINT-07.** The WMS query client and its own codes, the kiosks, the sign in forms and the MCP server decide by hand.
- **MAINT-10.** The domain, integration and master data groups of `TARGET.md` do not exist as packages. Domain logic stays in the apps, and whether that counts as complete is a reading for the owner.
- **ME-12.** No app but Projects binds, and what the row counts is the choice of the owner (OR-134).
- **DB-05.** The seat count has no lock, and two billing paths call the gateway inside a transaction (`READINESS.md` 9.1).
- **DB-09.** Statements, aging, estimates and exports read live names (OR-07), and CRM quotes store the total without the lines.
- **PROC-01.** The owner confirms that ADR-008 counts as the review.

**Partially verified: rows that are IMPLEMENTED**

- **UX-01.** The sweep of the wizards was by reading, and the browser Back button does not ask in the CRM, Projects and Ledger.
- **UX-05.** Loading, empty and error states have no test across the apps, and the browser check runs nightly only.
- **UX-06.** The pass at phone widths was by hand on localhost.
- **ME-10.** CRM, Projects and Ledger, the consumers the row names, hold no service code. Owner data step: OR-106.
- **ME-11.** Projects, Pulse and Ledger hold no department code. Owner data step: OR-106.
- **CAP-05.** Each app's own plan gate is tested in that app, not in the capabilities suite. The Core shared services final report claims the same word ([V-052](VERIFICATION.md#v-052-final-reports-of-four-streams)).
- **FB-01.** WMS inventory reservations, the other half of the row, do not exist (OR-116).
- **FB-02.** Approved Crew time in a project, the other half of the row, is planned (OR-116).
- **FB-03.** Held at IMPLEMENTED until the browser step is run on a Vercel preview; it ran on a local production build.
- **LIFE-05.** Waits for the owner to approve the policy and the terms text (OR-117), and for 0065 to be applied.
- **LIFE-06.** Waits for the owner to apply `deploy/tenant-guards/runtime.sql` to production.
- **PROC-05.** A person opens the 15 vendor links.
- **ACC-08.** Rows from before round two are reviewed only where their entry names a reviewer, and no person has reviewed the evidence.
- **ACC-09.** Not verified: that the entry supports the row. A reviewer took ten of 67 older rows, found several under the wrong entry, and those links were moved. Fifteen verified rows have no task and name a pull request.

**Risks**

- Production is behind `main` by everything named here. The first release carries many migrations at once.
- Production has a fault that this work did not cause and does not fix: the wave rule task of the WMS scheduler runs into its time limit in one warehouse, every three minutes. The scheduled tasks of every other warehouse wait behind it (F-232). The cause was found after this report was written, and the fix is in #PRNUM, not released yet.
- Until T-27, production opens every application to every workspace by design (B-02 in [`BLOCKERS.md`](BLOCKERS.md)).
- The Core permission reader is tested beside the earlier one and is off unless `KITSTAK_CORE_ROLE_APPS` names the
  application. Turning it on in production is on hold (V-018).
- Open items of the fix list besides F-232, all P3 or P4: F-189, F-192, F-203, F-204, F-209, F-210, F-216, F-219 to F-223,
  F-230 and F-231. Another 193 items wait for a retest on the live site.
- Ledger lists every CRM account without the board rule of the CRM (AZ-03, OR-125).
- Two invites at the same moment can pass the seat limit (DB-05).
- Limits of single rows are written next to them in V-053, V-054 and the matrix.

## 23. Independent review

An agent started fresh, that built none of it, read every row proposed for round two on `aed80aeb` against its wording,
the tests and CI logs. It refused four rows and asked for a stated limit on most of the others. The four, with FB-01
and FB-02, stay open. A second agent read some rows again, refused DYN-19 and accepted it after more tests
(#697). The limits of both are in V-053. The first ran no tests and checked nothing on production, and neither did the third agent, which read this
report against the records. Its corrections are in the text. The coordinator read only the deployment list and the error log of Vercel (December 24). Rows verified before round two carry the reviewer named in their own entry. **No person has reviewed the
evidence yet.** ADR-019 asks for the owner's approval of the release as a whole.

## 24. Revision

`main` at `88c703b8`. The combined run of every suite before the last merges was made on the merged tree of each
batch. The nightly run in section 7 is on `e5b1fcfc`.

## 25. Acceptance

| Condition                                                              | Met                                                                                          |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Every requirement verified, or accepted with a limitation by the owner | No, 34 rows are open                                                                         |
| Pull request CI green on the revision                                  | Not on the revision itself. Green on `1700ef29` and `03eb57ef`, the two heads of section 19  |
| Nightly suites green on the revision                                   | Not on the revision itself. Green on `e5b1fcfc`, and only tests and records changed after it |
| Independent review of the evidence                                     | Yes for round two, by an agent                                                               |
| Migrations applied and checked on production                           | No                                                                                           |
| Owner approval                                                         | No                                                                                           |

**Determination: not accepted yet.** The code is ready for a release decision by the owner. The architecture work is
complete when the open rows are verified or accepted in writing.
