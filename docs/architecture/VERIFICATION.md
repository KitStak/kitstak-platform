# Verification

**Status: Live.** Verification results and acceptance evidence, newest first. Each entry names the revision it applies
to; evidence for an older revision does not approve a changed implementation. Binary evidence lives on the PR or as a
CI artifact (ADR-002); the per-task index is in [`evidence/`](evidence/).

## V-054 Round two, rows that stay open

December 24, 2026. What moved and what is still missing. No row is verified complete on this entry.

- **UX-03.** #496, #619 and #690. `sentence-case.test.ts`, `sentence-case-settings.test.ts` and
  `sentence-case-grids.test.ts` hold the WMS navigation, search groups, settings and the count, inventory, kit, work
  order, return and import screens. The row asks for one set of layouts, terms and interactions in the whole suite. The
  WMS report, rule, billing and permission labels followed later, held by the same `sentence-case-grids.test.ts`. The
  downloaded report files keep their headings (`screen-label.ts`). Stored values such as "Work Order" or "Ready to Ship"
  are shown as they are stored.
- **ACC-08, ACC-09.** #599 and #680. An agent that built none of it read the rows of round two, and Claude reviews every
  pull request. Rows from before round two were read only where their entry names a reviewer. `deploy/records.test.mjs`
  checks that a verified row is named by an entry it cites, not that the entry supports it. Of 67 rows from before round
  two that no entry named, a reviewer took ten and found several under the wrong entry. The rows of T-08 and T-10
  now point to V-020 and V-019, and to V-004 and V-010 where those hold the proof. The other 57 were not read again.
- **ME-10, ME-11, ME-12.** #539. `catalog.db.test.ts`, `native-catalog.db.test.ts`, `native-service.db.test.ts` (Pulse),
  `native-department.db.test.ts` (Crew) and `native-document.db.test.ts` (Projects) prove the catalog and one consumer of
  each kind. The rows name more consumers (`TARGET.md`), which hold no code yet (`ENTITY_REGISTRY.md`). OR-134 is open.
- **FB-01, FB-02.** #572. `standalone-fallbacks.db.test.ts` (Projects) runs the fallbacks in pull request CI. The other
  half of FB-01 (WMS reservations) and of FB-02 (approved Crew time) is not built. OR-116 stays open for them.
- **AZ-03.** #522, #656 and #694. Creating a program and adding a link check the CRM record first. Links, program
  clients, history, notices, recipe history and the export of Projects show "CRM record" to a person who cannot open the
  record (OR-126, F-195, F-199, F-200), held by `crm-link-visibility.db.test.ts`. Ledger lists and
  adds only CRM accounts on boards the person can open and change (OR-125, F-256, `crm-accounts.db.test.ts`), as the WMS
  does (F-179). A person with no CRM role sees "CRM record" (OR-124). The live retest is open.
- **AZ-22.** #490 and #654. `sensitive-paths.test.ts` and `sensitive-rule.db.test.ts`. `sensitive-audit.test.ts` holds
  that an action behind a sensitive right leaves a record, and found four that did not (F-262). A few role and kiosk PIN
  functions of Pulse and Ledger do not ask for a person themselves; only signed in screens call them today. The
  role editors of the earlier role model and the billing manager path skip the newer rules (OR-122, OR-123).
- **DATA-07.** #515 and #543 with F-152, F-153 and F-154. `lost-worker.test.ts`, `feed-delivery.db.test.ts` and the
  lease tests of Crew and Pulse. The hosted lost worker check is an owner step (`INTEGRATION_MATRIX.md` 5.2, D9).
- **DB-05.** #618 and #655. `sync-pair.db.test.ts` (Ledger) and `label-writes.test.ts` (WMS). The seat count takes
  its turn, and `seat-race.db.test.ts` (billing) sends two requests for the last seat. A refund of a second plan
  that failed half way is finished by the next event (F-261, `atomic-writes.db.test.ts`). Two labels bought for one order at the same moment are both kept. Projects `closeMonth` and Ledger `draftPeriod`
  write in a loop (`READINESS.md`).
- **DB-09.** #583, #617, #620, #624, #631, #642 and #670. `bill-vendor.db.test.ts`, `bill-client-name.test.ts`,
  `wage-lock.db.test.ts`, `approval-race.db.test.ts` and `sales-workflows.integration.test.ts`. A record approved before
  its migration holds the name as of the day the migration ran. A quote keeps the lines of its Ledger estimate (CRM 0015, the
  same quote suite). OR-07 was answered: statements, aging and estimates show the name of today.
- **DYN-25.** #477 and #590. `scanner-gates.test.ts` and `kiosk-gates.db.test.ts`. Handheld picking is OR-109.
- **AZ-10.** #475 and #579. `unenforced.test.ts`, `unchecked-permissions.test.ts` and `role-editor-unchecked.test.tsx`.
  OR-109 was answered on December 30, 2026: the 76 WMS keys that nothing asked for are removed (two of them with F-263), and five keys stay marked.
- **LIFE-05.** #451. `retention.db.test.ts`, `retention.test.ts` and `retention-words.test.ts`. An owner step: OR-117
  and Core 0065.
- **LIFE-06.** #451 and #462. `org-delete-paths.test.ts`, `org-delete-guard.test.ts` and `org-delete-closed.test.ts`.
  An owner step: the tenant guard script on production.
- **PROC-01, PROC-05.** Each waits for a person: the owner on ADR-008, and someone who opens the 15 vendor links of
  `REFERENCE_INTELLIGENCE.md`.
- **CORE-14, MAINT-03, MAINT-06, MAINT-07.** #544, #553, #557, #577, #580, #649, #650 and #673. `app-readers.test.ts`,
  `route-responses.test.ts`, `api-client.test.ts` (`packages/contracts`), `api-error.test.ts` and the pinned tests of
  each app. Since December 30, 2026 every app sends its files through `route-responses.ts`, held by "CORE-14, MAINT-03: apps
  send files through @kitstak/auth/route-responses" in `packages/config/architecture.test.mjs`. Since the same day no product app
  sends CORS headers, and the route runner takes no route without a request guard (`route-runner.ts`, the `api.pinned.test.ts`
  of each app). For MAINT-07 the WMS tells an
  outdated save in one function (`outdated-save.test.ts`), and every sign in form takes its sentence from `auth-error-message.ts`
  (`auth-error-message.test.ts` in `packages/auth`, `form-parts.test.ts` in the Portal).
- **UX-01, UX-02, UX-05, UX-06.** #633, #634, #641, #644, #651, #657, #662 to #664, #671, #678 and #681.
  `unsaved-changes.test.tsx` (`packages/ui`), `typed-work.test.tsx` (CRM, Projects), `mapping-wizard.test.tsx` (Ledger),
  `drawer-cancel.test.tsx` (WMS) and `view-only-controls.test.tsx` per app. These rows also ask how a screen looks, which
  pull request CI does not see. The browser suites run nightly.
- **UX-02, December 30, 2026.** The ten copied files of the CRM and Projects (inputs, select, combobox, date picker,
  table) are bindings over `packages/ui/src/primitives`. `field-primitives.test.tsx` covers what they added: Escape that
  keeps the text, and the first day of the week (Sunday in the CRM, Monday elsewhere). The UX-02 test in
  `packages/config/architecture.test.mjs` refuses a new copy in the CRM, Projects, Pulse, Crew and Ledger.
- **CORE-16, CORE-17.** #559, #573, #591, #665, #666 and #691. `documents.test.ts` and `notifications.test.ts` in the
  packages, `files.db.test.ts` and `files.integration.test.ts`, `notices.db.test.ts`, `notifications.db.test.ts` and
  `notifications.integration.test.ts` in the apps. Each app test also shows that the restricted login reads only its own
  rows. The WMS uses neither service. The copies of existing rows have not run on production.
- **MAINT-10.** #452, #505, #511, #519 and #520. `architecture.test.mjs` and the lint boundaries hold the package rules. No
  test compares the folders with `TARGET.md`.

## V-053 Round two, rows proven in pull request CI

December 24, 2026. The rows below move to VERIFIED COMPLETE. Every test named here is on `main` and runs in the pull
request CI job of its app or in `packages`, unless the entry says otherwise. The coordinator read each diff and ran
the suites of all apps and the shared packages on the merged tree before the merges. No database was migrated and
nothing ran against production.

**Independent review.** An agent started fresh, that wrote none of this, read each row against its wording, the tests
and real pull request CI logs on `aed80aeb` (ADR-019). It ran no tests and checked nothing on production. It refused
UX-03, ME-10, ME-11 and ME-12, and asked for a stated limit on most of the others. Those four, FB-01 and FB-02 are in
[V-054](#v-054-round-two-rows-that-stay-open), and the limits it named are written below. A second agent read DYN-14,
DYN-19, ACC-09, PROC-04 and a sample of the rest on `a9966607`. It confirmed DYN-14 with limits and refused DYN-19. The same agent read #697
on `1700ef29` with its CI logs, and UX-09 and LIFE-04 again after #672 and #682. It accepted all three with the limits below.

- **MOD-06.** #537. `packages/billing/src/server/subscription-history.db.test.ts` walks a workspace through adding,
  trial end, removal and return, and compares every seeded record and the ids of `core.entitlements` with the first
  copy after each step. With `customer-delete-guard.db.test.ts` and `master-delete-guard.db.test.ts` (Core 0064 and
  0071, #447, #560). Limits: the WMS record in the
  first test is a table made by the test, and its plan gate is built there with `createPlanGate`. The gates of the apps
  have their own tests.
- **AZ-21.** #456 and #677. `registry.test.ts`, `wrappers.test.ts`, `golden.test.ts` and `inline-role-checks.test.ts`
  in `packages/permissions/test`, with one list per app in `role-names/`. Limits: pages, screens and shared packages are not read (`packages/*-bridge/src/access.ts`
  compares roles), 138 role name comparisons remain on the lists, 51 of them access rules with no permission id, and a
  role name in a `switch` or compared through a constant is not found.
- **AZ-23.** #470, #561, #563 and #564. The revocation tests of all seven apps, with `sse.test.ts`,
  `revocation.integration.test.ts` and `admin-token-auth.test.ts` in the CRM. Limit: the MCP server uses one shared
  read role.
- **CFG-10.** #508 and #667. `role-contract.test.ts` in all seven apps, the `scoped-users` tests, `revocation.db.test.ts`
  (Pulse, Crew, Ledger, Projects), `other-workspace.db.test.ts` (Pulse, Ledger), `cron-secret.test.ts` and
  `search-hints-scope.db.test.ts` (Portal). Limits: only the role contract runs in all seven apps, N-3 and N-4 rest on the matrix
  suite and the N-2 screens on the nightly, field access is proven through the money sight roles, N-15 covers the earlier
  role path, the Pulse N-8 test replaces the
  plan answer, and the search scope test uses organization roles only.
- **DATA-01, DB-07.** #447 and #560. `master-writers.test.ts` pins one Core writer set per master table, and the two
  delete guard tests above refuse each kind of reference. Limit: `wms.products`, `pm.program_variants`, `pulse.items`,
  `crew.skills` and `pulse.invoice_collections` hold a Core id with no foreign key, and a WMS client id equals its Core
  customer id with none, so no guard sees them.
- **DB-08.** #461, #547, #551, #571 and #618. `item-concurrency.integration.test.ts` (CRM),
  `task-concurrency.db.test.ts` (Projects), `two-writers.db.test.ts` (Ledger) and `role-editor.db.test.ts` (Portal),
  with the stale version cases of `products-commands.test.ts` and `po-lifecycle.test.ts` (WMS),
  `production-day.db.test.ts` (Pulse), `schedule.db.test.ts` and `people.db.test.ts` (Crew). Accepted: of two CRM edits
  of the same field at once, the last one wins with no warning (`READINESS.md` 9.2).
- **DYN-13.** #586, #601 and #608. `shell-menus.test.tsx` (Projects), `top-bar.test.tsx` (Crew, Pulse, Ledger) and
  `menus-by-role.test.tsx` (CRM, WMS) render the menus once per role. Limits: the
  Projects navigation is one list for everyone, and only its create entries read the plan.
- **DYN-16.** #525, #538, #541, #555 and #586. `create-menu.test.ts`, `quick-add-doors.test.ts`,
  `move-targets.test.ts`, `palette-rules.test.ts` and `shell-menus.test.tsx`, all in Projects, the app the row was open for. On
  a view only plan New task, New build and Invite stay offered and are refused by the server, which is pinned.
- **DYN-18, DYN-21, DYN-23.** #475 for the WMS and #575 for the other six apps. `gates.db.test.ts` in Portal,
  Projects, Pulse, Crew and Ledger and `gates.integration.test.ts` in the CRM call the real route handlers and server
  actions on a migrated database. The test
  names start with their row id. Limits: a few lists, workflows and reports per app stand for the rest, and the Portal
  has no plan gate, so its cases cover the role only.
- **DYN-14.** #481, #570, #584, #592 and #687. `role-pages.db.test.ts` opens Home on a database per role in Pulse and
  Projects. In Crew and Ledger `home.db.test.ts` tests the read behind Home, not the page. `personal-access.integration.test.ts`
  (CRM) and `dashboard-permissions.test.ts` (WMS) test the reads behind theirs. Limits: Ledger tests one figure, "You
  owe", in an empty workspace with a stubbed custom role. The CRM dashboards are covered under DYN-23. A test sees what
  the page or the read returns, not what a nested server component reads by itself.
- **DYN-19.** #646, #687, #688 and #697. `record-pages.db.test.ts` (Crew, Ledger, Pulse, Projects),
  `record-pages.integration.test.ts` (CRM) and `record-pages.test.ts` (WMS) open every page with a value in its address:
  6, 18, 13, 30, 11 and 24 pages. A person without the right gets nothing of the record, a control with it does, and a
  missing record is answered as missing. A list per app fails on a page that is not in it. Limits: 15 Projects pages
  and some CRM and WMS reads prove the refusal, not what the control sees. Not tested: the Portal invoice page without
  the billing right, a WMS record of another warehouse or client for every record type, the secondary routes of a
  screen, and page titles. Records opened by a query or in a drawer are not on the lists.
- **DYN-27.** #458 and #540. `print-export-rules.test.ts` covers the WMS print, label and document routes, with
  `export-rules.integration.test.ts` (CRM), `approvals.db.test.ts` (Crew) and `print-template-scope.test.ts` for the
  customer rule (F-162, F-169, F-171, F-172). Limits: the cross customer case is tested on some WMS routes, not on the
  shipping, packing and return labels, and the Ledger and Portal PDFs are not part of this entry.
- **EVT-04.** #515, #549, #569, #581 and #648. `inbox-recovery.db.test.ts` (Portal), `delivery-operations.db.test.ts`
  (`packages/db`), `parked.db.test.ts` in Crew, Pulse, Ledger and Projects and `parked.integration.test.ts` in the CRM.
  Retry and Dismiss stay in Portal, and the lists inside the apps only read. The WMS has no list, because Portal takes
  its feeds in. The 30 day limit is off until `KITSTAK_PARKED_LIMIT=1`, which waits for the tenant guard script.
- **EVT-06.** #607. `invoice-events.db.test.ts` (Ledger) and `invoice-paid-events.db.test.ts` (Pulse) are the seventh
  event. The other six are in [V-042](#v-042-interface-and-event-rows) and
  [V-050](#v-050-work-order-receiving-and-production-events). No Pulse screen shows the collected amount yet.
- **FB-06.** #572 and #682. `standalone-fallbacks.db.test.ts` in Projects and Ledger runs with Pulse in full, view only,
  locked and absent. The Ledger one reads the amounts of a posted entry. This answers OR-116 for this row.
- **LIFE-01.** #546. Limit: the optional processing of history is built for some flows only
  (`SUBSCRIPTION_LIFECYCLE.md`). `first-activation.db.test.ts` (Pulse, Projects), `first-activation.test.ts` (WMS) and
  `setup-model.test.ts` (Portal), with the Crew `setup.db.test.ts`, the Ledger `first-activation.db.test.ts` and the
  CRM `default-workspace.integration.test.ts` that were there.
- **LIFE-04.** #494, #507, #531, #568, #670, #674, #676 and #682 (`export-offer.pages.test.tsx`, Portal). `export-everything.integration.test.ts` (CRM),
  `export-everything.test.ts` and `everything-tables.test.ts` (WMS), `export-everything.db.test.ts` (Projects, Pulse,
  Crew, Ledger), `export-readme.test.ts` (Pulse) and `data-export.test.ts` (Portal). The CRM, Projects, Crew and Ledger
  downloads were also tried on a protected Preview with more than 4.5 MB, the Pulse one was not. Not tested: a file near
  the 3.5 GB limit. The links in Portal Billing show no message when a download is refused. The link on Billing
  home in the recovery period is tested as a rule, not on the page. The plan and cancel pages are tested with the CRM
  and WMS only, and with sign in, the plan read and the forms stubbed.
- **UX-04.** #486, #502, #554, #555, #566 and #621. `palette-actions.test.ts` and `mobile-nav.test.tsx` (Crew, Pulse,
  Ledger), `shortcuts.test.ts` (Ledger), `palette-rules.test.ts` (Projects), `shell-access.test.tsx` (CRM) and
  `goto-shortcuts-access.test.tsx` (WMS), each with a case per role. Limits: only Projects also reads the plan,
  Ledger decides not to, and the controls inside pages are other rows.
- **UX-08.** #497, #585, #588, #593 and #622. `offers.test.ts` (Projects), `reports-for.test.ts` (Ledger),
  `rule-kinds.test.ts` (Pulse) and `coming-soon.test.ts` (CRM and WMS), which searches for that phrase. The Crew change of
  #497 has no test.
- **UX-09.** #446, #449, #492, #499, #517, #562, #574, #589, #605, #623 and #672. `entity-panel.test.ts` and
  `entity-panel.test.tsx` cover the contract and the component. Each host covers a person with and without access:
  `customer-panel.db.test.ts` and `project-panel.db.test.ts` (Projects), `panels.test.ts` and
  `client-reads.db.test.ts` (WMS), `account-panel.integration.test.ts` (CRM), `panels.db.test.ts` (Ledger, Crew) and
  `client.db.test.ts` (Pulse). A section with no read in its host is left out, not shown empty: Pulse labor and
  Projects work of a person, the Crew site of a facility and Ledger billing of a project in every app, CRM and
  Warehouse of a customer in Ledger and Pulse, Financials and Profit of a customer in Projects, Purchasing of a
  vendor in Ledger and Crew, and Payables of a vendor in the WMS and Crew. The WMS product, vendor and facility panels are
  tested on stubbed reads.
- **PROC-04.** A reviewer compared the merge dates with figure 9 of the brief. The audit, the roadmap (#214) and the design
  documents (#226 to #229, #231 to #233) merged on December 11, before the code of T-06 to T-14. Shared permissions,
  entities, capabilities and events merged before most of the app consolidation of December 23. Not in the order of the
  figure: capabilities (#308) before the entity code, events (#387) and the configuration checks (#410 to #421) before
  the shared services were done, and some Projects features (#385, #440 to #442) in between. The owner accepted the order as it was on December 24, 2026 (ADR-030).
- **PROC-03, PROC-06.** #599. `deploy/records.test.mjs` reads `packages/README.md` against the code and the sixteen
  deliverables against the brief. PROC-03 is held for whole packages, not for each export inside one.

## V-052 Final reports of four streams

December 23, 2026. The final reports of the T-13, T-25, Core shared services and T-17 with T-04 streams, read
against the matrix. No row is verified complete on this entry, and no status word changes on a report. A report is
the claim of the stream that did the work. Each word in the matrix rests on the code on `main` and on the tests
named in V-047 to V-051, and where a report and the matrix differ the lower word is kept. No test ran for this
entry. The owner decisions and the gaps the reports name are in [`OWNER_REVIEW.md`](OWNER_REVIEW.md), OR-135 to
OR-142 and the gap rows.

- **T-13.** Fifteen PRs merged, #534 the last: #453, #463, #482, #489, #495, #503, #509, #514, #518, #527, #528,
  #530, #532, #533 and #534. No migration. The report claims CORE-14, MAINT-03, MAINT-06 and MAINT-07 as partial,
  the word the matrix holds. By the report these now live in a package with a thin binding per app: `errors.ts`,
  `plan-gate.ts`, `log.ts`, `env.ts`, `http/csp.ts`, the action runner, the route runner, the agent endpoint,
  `db/scope.ts`, `params.ts`, the Crew and Ledger `db.ts` guard, the Pulse and Ledger response helpers, the
  browser API client, `session.ts` and the origin and CORS guards. That list is the report's. This pass checked
  the #534 part of it on `main` and no other.
- **T-13 · what stays local, with the report's reason.** The Pulse `server/db.ts`, whose guard is stricter
  (OR-132). Crew `csvRoute` and `apiFileRoute` and Projects `apiFileRoute`, where sharing would change what people
  download (OR-135). `page.ts`, `request-permission.ts`, the agent `guarded.ts`, `operation-checks.ts` and
  `imports.ts`, which the report calls app logic and not copies. `corsPreflight` and `readJson`, a few binding
  lines. The CRM and WMS origin checks, which behave differently (#509, OR-112). The client helpers of the WMS,
  Portal and the CRM. `server/auth.ts`, which is configuration over `createAuth`.
- **T-13 · not done.** No screen branches on the `kind` or `recovery` of an error. The report counts about 700
  error reads that screens parse by hand, a number this pass did not check. The CRM client and the MCP server
  (`tools/kitstak-mcp/src/app-api.ts`) do not use `readApiError`. The route wrapper bodies still differ per app.
- **T-25.** #446, #449 and #492 merged. #499 and #517 are open and held for the owner's signed in pass on a Vercel
  preview (OR-131). No migration. The report claims UX-09 as PARTIALLY IMPLEMENTED, the word the matrix holds. It
  counts the customer, project, product, vendor and facility panels once the held two merge. On `main` one entity
  type has a host, the customer panel in Projects. Remaining by the report: the employee panel, which needs Crew
  as its host, panels in the other host apps, sibling sections whose bridge read does not exist (vendor payables
  from Ledger, the CRM and WMS reads in Projects through a bridge, the TEES program in the customer panel) and
  deep links into the WMS vendor and warehouse pages.
- **Core shared services.** Eight PRs merged: #452, #505, #511, #500, #484, #472, #519 and #520. The report claims
  CORE-17, CORE-16, CORE-15 and MAINT-10 as PARTIALLY IMPLEMENTED and CAP-05 as IMPLEMENTED. The matrix holds the
  same five words after this pass. CORE-15 is the one that moved, on
  [V-049](#v-049-workflow-engine-and-wms-conditions). Migrations of the stream: Core 0066, 0067 and 0069, Crew
  0022, Ledger 0033 and Pulse 0038. None has run on production or on a preview database. Left undone by the
  report: the remaining notification moves, every app's move to the documents service, the workflow rule tables
  and runners, and the drop of the old Crew, Ledger and Pulse notification tables.
- **Core shared services · one difference.** The report names the CRM and Projects as the notification moves that
  are left. [`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) section 8.1 on `main` lists three, the WMS with
  them, whose notification tables sit in each warehouse schema. The matrix keeps all three.
- **Core shared services · the trigger probe.** The stream ran the same probe as the coordinator in
  [V-045](#v-045-notification-moves): the copy forward triggers pass under the restricted logins on a local
  database. The production login check stays an owner step (`OWNER_REVIEW.md`, release step 8).
- **T-17 and T-04.** Six PRs merged: #469, #483, #515, #498, #504 and #512. The report claims EVT-06 as PARTIALLY
  IMPLEMENTED, EVT-04 as IMPLEMENTED and DATA-07 as PARTIALLY IMPLEMENTED, the words the matrix holds. It counts
  five of six event types where the matrix counts six of seven, and
  [V-050](#v-050-work-order-receiving-and-production-events) explains the difference. Migrations of the stream:
  Pulse 0036, 0037, 0039 and 0040, Crew 0021 and 0023 and Core 0068. Not done: `invoice.paid.v1`, which waits for
  an owner decision (OR-142), and a contract for `work_order.completed.v1`. Left for a person: the hosted lost
  worker check under D9, the OR-31 choices (OR-113) and the release of the migrations.
- **What the reports do not prove.** Each report lists findings outside its stream. They are recorded as gap rows
  in `OWNER_REVIEW.md` on the word of the stream. This pass checked none of them unless the row says so, and the
  Core shared services report itself marks most of its own as unverified.

## V-051 Nightly comparison fixes

December 23, 2026. F-141, F-142 and F-143, the three red jobs of the nightly run on `acfe457e` (Actions run
51294728897, described in [V-043](#v-043-panel-and-dialog-rows)). No requirement row changes status. None of the
three was a product regression. In each, the comparison did not know something a fan-out PR had added. All three
items are closed in `docs/MASTER_FIX_LIST.md`. The retest is a nightly run on `main`: the run started by hand on
`5b3f68c5` (Actions run 51326609063) passed all 16 jobs. The state of CI on `main` is in
[V-047](#v-047-browser-api-client).

- **Why the failures are new.** The nightly before it, a manual run on `4d9fb3f7` (Actions run 51224400311), was
  green. The three failures therefore come from the fan-out merges between the two.
- **F-141 · the reader comparison.** #535 `6ffa02f7`. #460 and #473 added fallback surfaces to the Projects and
  Ledger matrix suites. The reviewed surface list in `packages/config-matrix/src/reader-comparison.ts` was not
  updated, and the comparison runs only in the nightly, so both PRs were green. The Compliance stream reproduced
  it on a fresh local Postgres 16 built with `deploy/ci/db-setup.sh` on `f428f976`: both matrix runs passed, then
  `compare-readers.ts` failed with `14 !== 11`. The list, now exported as `SURFACES_BY_APP`, gains
  `fallback:FB-01 manual materials`, `fallback:FB-02 manual hours` and `fallback:FB-06 own report` for Projects
  and `fallback:FB-06 own report` for Ledger, which would have failed next. With the fix the stream's comparison
  passes for all seven apps on the same results.
- **F-141 · the new PR check.** `packages/config-matrix/src/matrix-surfaces.test.ts`, 2 tests, runs in the
  `packages` job of PR CI: "lists every surface each matrix suite names, and nothing a suite does not report" and
  "catches a surface added to a suite and a listed surface a suite dropped". It reads source and needs no
  database. Its limit: a surface built from a `cap:` template is matched by pattern, so a new capability probe
  added through an existing template is still caught only by the nightly.
- **F-141 · the skipped step.** The nightly skipped "T-06 request isolation on recycled connections" after the
  failure. The stream ran that step locally the same way: the seven tenant guard SQL files in one transaction,
  exit 0, then `@kitstak/db` 29 tests, Projects `quote-project.db.test.ts` 2, `@kitstak/auth` 7 and
  `@kitstak/billing` 2. That is a local run by the stream and not a nightly result.
- **F-142 · Crew.** The Authorization stream reproduced the job on `f428f976` against the pinned baseline
  `b1093c0` with `deploy/ci/role-http.sh` on a disposable loopback database: 531 pairs, 33 failed. That is 11
  accounts in each of three plan states, the 11 of 177 the nightly reports per state. All 33 are one route,
  `GET /api/v1/export/everything.zip`, added by #480. The baseline has no such route and answers the Next missing
  page. The candidate answers by role, and each answer is the expected one: 200 for the owner and the admin, 403
  for the two supervisors and payroll, 404 for the viewers, the lead, the members and the account with no role,
  and 402 for every account when the plan is locked.
- **F-143 · Projects.** The same reproduction: 2,328 pairs, 144 failed. That is six routes for eight accounts in
  each of three plan states, the 48 of 776 the nightly reports per state. The routes are the work order list and
  one work order of a program (#440, read added by #459), the production lines and the day plan (#441, read added
  by #459), the workspace archive (#494) and the customer panel (#492). The baseline has none of them. The
  candidate answers 404 `NOT_FOUND` for the absent record on five of the six, 200 for the owner and the admin and
  403 for the other six accounts on the archive, and 402 for every account when the plan is locked. No pair on a
  route that both revisions have differs.
- **F-142, F-143 · the fix.** #536 `5b3f68c5`. `absentAtBaseline` in
  `packages/config-matrix/scripts/approved-http.ts` is one fixed list of the routes the pinned baseline lacks,
  eight entries on `main`: the Projects production dashboard, which the suite already handled inline in
  `paired.ts`, the Crew archive and the six Projects routes, each with the PR that added it. The baseline revision
  is not moved and no expected answer changes. For a listed route the baseline must answer the HTML 404 and the
  candidate must meet the normal role and plan expectation.
- **F-142, F-143 · the new PR check.** `packages/config-matrix/src/baseline-routes.test.ts`, 3 tests, with
  `baseline-routes.txt`, the 1,057 route handlers of the pinned revision: "reads the handler list of the pinned
  revision", "lists every compared route the baseline lacks as absent, and nothing else" and "keeps each absent
  entry equal to its row in the route table". `approved-http.test.ts` gains "lists each route once, with the pull
  request that added it" and "does not cover the Ledger archive, which the baseline has". Both run in the
  `packages` job, so a read added for a route the baseline lacks now fails in the PR and not first in the nightly.
- **F-142, F-143 · the stream's rerun.** With the fix as candidate (`c82960bc`, on `main` at `7454fd64`): Crew 531
  pairs, 0 failed, 33 marked absent at the baseline. Projects 2,328 pairs, 0 failed, 168 marked, the six routes
  and the production dashboard. The files of the change are the same on the merged head `02abad4e`.
- **Coordinator checks.** #535 on `fdcad181`: `@kitstak/config-matrix`, 29 files and 254 tests. #536 on
  `80be4899`: `@kitstak/config-matrix`, 30 files and 279 tests, with typecheck, lint and the Prettier check. On
  #536 the Claude review found no issues, and the security review had no findings on `c82960bc`, with the PR's own
  files unchanged since.
- **The nightly retest.** The `config-matrix` and `role-http` jobs run only in the nightly on `main`, so neither
  PR could run the job it fixes. A run was started by hand on `5b3f68c5` (Actions run 51326609063) after the
  merges and finished green in all 16 jobs: `config-matrix`, the seven `role-http` jobs and the eight build and
  screens jobs. In `config-matrix` both matrix steps, "Compare both reader modes for every app and plan" and "T-06
  request isolation on recycled connections" passed, the last with the tenant guards over the new Core tables.
  `role-http (crew)` and `role-http (projects)` passed. F-141, F-142 and F-143 are closed on that run.
- **What this does not prove.** The reproductions and reruns above are local runs by the streams. The nightly
  proves the suites on one commit of `main`, on seeded data, and nothing about a hosted database. The Crew
  Playwright suite is not part of the nightly, so it has still not run since #472; the nightly ran the Crew
  screens job only.
- **FB-01, FB-02, FB-06.** They stay IMPLEMENTED. The body of #535 lists them as "No change (VERIFIED COMPLETE)".
  The matrix never held that word for them: their per configuration check runs only in the nightly, which is the
  reason for the hold. That check has now passed on `main` in run 51326609063. Whether a nightly pass is enough to
  call the three verified is the owner's choice (OR-116), and the lower word stands until then.

## V-050 Work order, receiving and production events

December 23, 2026. EVT-06, from task T-17. No row is verified complete on this entry and no status word changes.
EVT-06 stays PARTIALLY IMPLEMENTED, now with six of seven types delivered. The state of CI on `main` is in
[V-047](#v-047-browser-api-client). Every test named here runs in PR CI.

- **EVT-06 · work order released.** #498 `2701acaf`, with Crew 0023 and Pulse 0039. WMS `allocateWorkOrderWith`
  publishes `work_order.released.v1` when a work order with picking moves to In Process, last in that transaction.
  The warehouse has no Released status, so allocation is the release.
  `apps/wms/tests/unit/events/work-order-released.test.ts`, 3 tests: "one event per release, for Crew and Pulse
  only", "a shortage releases nothing" and "an organization without the consumers gets no event, and the work
  order is still released". `apps/crew/src/server/integrations/work-order-events.db.test.ts`, 5 tests: "stores a
  released work order once for the event, a repeat and a later pull", "closes the event without a pull when the
  plan does not let Crew use the warehouse", "keeps the event when the warehouse check failed, and pulls once it
  answers", "waits while Crew is view only and runs once access is back (D5)" and "a pull that cannot start is
  tried again, not lost". `apps/pulse/src/server/domain/work-order-events.db.test.ts`, 2 tests: "one warehouse
  pull answers a release and its repeat, and another workspace keeps its own" and the same view only wait. The
  Portal tick test `signal-access.db.test.ts` gains "holds, frees and closes Crew's workflow deliveries with its
  access (D5)". Crew and Pulse each answer with their warehouse pull, and one pull answers a burst. Crew 0023 lets
  `crew_app` read this kind on `core.event_outbox` (policy `crew_workflow_inbox`), and Pulse 0039 adds the kind to
  the Pulse read policy.
- **EVT-06 · inventory received.** #504 `80be4899`, with Core 0068. WMS `receivePurchaseOrder` publishes
  `inventory.received.v1` once per receive, last in that transaction, for the receive screen, the API and Receive
  all. Returns and kit builds publish nothing. `apps/wms/tests/unit/events/inventory-received.test.ts`, 2 tests:
  "one event per receive, for Projects only, with the touched lines as they stand" and "an organization without
  Projects gets no event, and the receive still commits".
  `apps/projects/src/server/integrations/received-events.db.test.ts`, 3 tests: "one recipe run answers a burst,
  and a second drain runs nothing", "a recipe run that fails keeps the event for the next drain" and "the cron
  lookup wakes Projects for this kind". Projects answers with its warehouse recipes, and a recipe claims a
  purchase order once in `pm.record_trigger_runs`. Core 0068 replaces `core.pending_signal_orgs` so the Projects
  cron also finds a workspace with a pending event of this kind, by organization id only.
  `deploy/tenant-guards/lookups.sql` carries the same function body.
- **EVT-06 · production completed.** #512 `58bb934e`, with Pulse 0040. Projects `logOutput` publishes
  `production.completed.v1` once per build written, in that transaction, with the build's whole unit total for the
  day. A build linked to a warehouse work order publishes nothing (D7).
  `apps/projects/src/server/domain/programs/production-events.db.test.ts`, 3 tests: "publishes nothing while the
  workspace has no destination, and the output still saves", "one event per write, for Pulse only, with the day as
  it now stands" and "a build the warehouse feeds publishes nothing (D7)".
  `apps/pulse/src/server/domain/production-events.db.test.ts`, 2 tests: "one Projects pull answers logged output
  and its correction, and another workspace keeps its own" and the view only wait. Pulse answers with its Projects
  pull and does not apply the payload. Pulse 0040 adds the kind to the Pulse read policy, which now lists four
  kinds.
- **EVT-06 · the route and the contract.** `packages/platform/events/test/workflows.test.ts` and
  `packages/contracts/src/events/workflow.test.ts` run the same cases for each type: the source and workspace are
  checked before publishing, a record that does not fit the contract publishes nothing, and delivery follows the
  consumer's access (D5). For a type with no live route they assert that it cannot be published or delivered. On
  `main` five types have a live destination list in `packages/contracts/src/events/registry.ts`: work order
  released to Crew and Pulse, production completed to Pulse, inventory received to Projects, shipment confirmed to
  Pulse and approved hours to Pulse.
- **The count.** The PRs and the T-17 report count five of six types, the six that the event work added. The
  matrix counts the seven events of EVT-06 in `TARGET.md`, quote approval among them (V-009), so it reads six of
  seven. The one that is left is the same in both: `invoice.paid.v1` has a contract and no live route, and Ledger
  does not publish it. No consumer stores anything a payment would change, so which app should store payment state
  is an owner decision (OR-142, [`INTEGRATION_MATRIX.md`](INTEGRATION_MATRIX.md) section 9.3).
- **Coordinator checks.** For each of the three, on the merge of the PR head with `main` at the time, all seven
  migration sets in the documented order and the tenant guard scripts on a fresh database, each ending with
  exit 0. #498 (`9c93cd08` with `7454fd64`): `@kitstak/events` 37, `@kitstak/contracts` 21, the Crew work order
  events test 5, the Pulse one 2, Portal `signal-access.db.test.ts` 2, the WMS events tests 6,
  `architecture.db.test.ts` 3, and typecheck and lint in 12 tasks, checked again on `6ffa02f7`. #504
  (`7cd8b41d` with `2701acaf`): `core.pending_signal_orgs` names `inventory.received.v1`, keeps EXECUTE for
  `kitstak_auth` and `kitstak_projects` only and differs from the Core 0058 function by that one kind,
  `lookups.sql` carries the same line, `@kitstak/events` 42, `@kitstak/contracts` 21, the Projects received
  events and events access tests 7, the WMS events tests 8, `architecture.db.test.ts` 3, and typecheck and lint
  in 10 tasks. #512 (`91db02b7` with `80be4899`): the policy `pulse_workflow_read` lists all four kinds,
  `@kitstak/events` 47, the Projects production events test 3, the Pulse production and work order events tests
  4, `architecture.db.test.ts` 3, and typecheck and lint in 8 tasks. On each PR the Claude review found no
  issues. The security reviews found no high or medium finding: #498 on `7454fd64..9c93cd08`, #504 on
  `d0124e77` with the slice diff unchanged since, and #512 on the slice diff, whose tree is identical to the
  merged head.
- **CI notes.** No CI run started on the earlier #498 head `8ec521b9`, because the PR base was changed after that
  push. The stream merged `main` to get a real run and did not push an empty commit. The T-17 report says CI
  served the WMS unit test step from the Turbo cache in one second on two stacked heads, `497a333d` and
  `56fa15a6`. The later heads, the merged ones among them, ran the WMS job in full.
- **What it does not prove.** No migration has run anywhere and nothing was deployed, so no event of these three
  kinds has crossed a hosted database. Until Crew 0023 and Pulse 0039 and 0040 run, a guarded role cannot read the
  new kinds and the delivery waits, and the existing pulls keep the apps current. Until Core 0068 runs, only the
  cron lookup waits, and an event is drained on a page load or the next sweep. Three destinations in the contracts
  store no effect and are not live: Projects for a released work order, Ledger for a receipt and Ledger and the
  WMS for completed production (`INTEGRATION_MATRIX.md` 9.2). `work_order.completed.v1` has no contract, so a
  build linked to a warehouse work order is announced by neither side and reaches Pulse by the pulls alone. Closed
  workflow deliveries have no retention job. The hosted lost worker check of DATA-07 is not part of this entry.

## V-049 Workflow engine and WMS conditions

December 23, 2026. CORE-15 and MAINT-10, from the Core shared services stream (T-16 in the matrix). No row is
verified complete on this entry. CORE-15 moves from MISSING to PARTIALLY IMPLEMENTED: the shared engine exists
with tests and one app reads its conditions through it. It goes no higher, because no rule is stored in the engine
and no rule table has moved. The state of CI on `main` is in [V-047](#v-047-browser-api-client). Every test named
here runs in PR CI.

- **CORE-15 · the engine.** #519 `7454fd64`, with Core 0069. `packages/platform/workflow/test/workflow.test.ts`,
  32 tests, runs in its own `workflow` CI job on the migrated database: "keeps both tables closed: row level
  security on, nothing for PUBLIC, only the organization locks", "never shows or changes a rule of another
  organization or another app", "lets a rule meet a record once: the second claim gets nothing until the run is
  forgotten", "stops rules from setting each other off without end: never twice in a chain, never past the depth",
  "shows what a rule would do and leaves nothing behind (dry run)" and "gives a role nothing until its app grants
  it, and then only its organization". `@kitstak/workflow`, `core.workflow_definitions` and `core.workflow_runs`
  exist. Row level security is on, nothing is granted, and a restrictive policy keeps any role inside the
  organization its session is scoped to. `deploy/tenant-guards/runtime.sql` names both tables and takes back any
  grant to the shared logins. The engine checks no permission: who may make a rule, what a rule may reach and the
  plan check stay in the app.
- **CORE-15 · the WMS conditions.** #520 `fdcad181`, no migration.
  `apps/wms/tests/unit/foundation/domain/conditions-characterization.test.ts`, 5 tests, with four snapshots
  recorded before the move: "answers every comparator, fact and value the same as before", "reads relative dates
  against a given moment the same as before", "joins lists and groups the same as before", "answers every grid
  filter the same as before" and "reads a stored condition with no value as the empty value".
  `apps/wms/src/server/domain/conditions.ts` evaluates through `@kitstak/workflow/conditions`, and it is the only
  WMS source file that imports the package. That covers every place the WMS reads a saved condition list:
  workflows, allocation and putaway algorithms, job conditions, wave filters and billing fee rules. One difference
  is intended: the shared evaluator reads only the facts the app gave it, so a condition on a field named like
  something every object has, such as `constructor`, now reads as empty. The grid filter grammar and the date
  presets stay in the WMS.
- **Coordinator checks.** #519, on the merge of `11f69e37` with `f428f976`: `@kitstak/config` 10 tests,
  permissions 127, config-matrix 252, the four `@kitstak/db` scan tests 13, `deploy/*.test.mjs` 136, typecheck and
  lint in 14 tasks and the Prettier check. All seven migration sets and the tenant guard scripts ended with exit 0
  on a fresh database. `@kitstak/workflow` 32, `@kitstak/documents` 15, `@kitstak/notifications` 18 and
  `architecture.db.test.ts` 3. The Claude review found no issues. The security review was clean on `e2b61ea`, with
  only a test line and merges of `main` since. #520, on `7454fd64`: the shared evaluator was read against the WMS
  code it replaces. The logic is the same apart from the intended difference, and the date code is identical.
  Typecheck and lint in 6 tasks. The characterization test and the WMS suites that use the evaluator, 25 files and
  201 tests. The PR's own run of those suites counts 26 files and 205 tests. The Claude review found no issues,
  and the security review was clean on `1c7ab71`, with the PR's own files unchanged since. The body of #520 leaves
  its CI item unticked. The check runs on its merged head `3d08ee38` were read for this entry: 19 passed and 1 was
  skipped.
- **The tenant guards and `pm_app`.** On a database with the tenant guards applied, the workflow test "gives a
  role nothing until its app grants it, and then only its organization" failed before the merge: `pm_app` has no
  USAGE on schema `core` there, where `crew_app`, `ledger_app` and `pulse_app` hold it from their own migrations.
  PR CI did not show it, because `deploy/ci/db-setup.sh` does not apply the guards. The test now grants USAGE
  inside its own transaction, and the 32 tests pass with and without `stage.sql` and `runtime.sql` applied. The
  first app that adopts a Core service under `pm_app` needs that grant in its own migration (OR-139).
- **Journal order.** Core 0069 sits at journal idx 71 and merged before Core 0068 (#504), which sits at idx 70.
  `packages/db/scripts/db-migrate.ts` sorts the journal by idx and applies every tag it has not recorded, so both
  run, 0068 first, on a database that has neither. Neither has run anywhere.
- **What it does not prove.** No screen or behavior changed with the engine. The WMS, CRM and Projects rule tables
  are where they were, and the four engines still run the rules. Those tables sit behind the tenant guard runner,
  the work queue function `core.workspaces_due` reads three of them by name and `@kitstak/pm-bridge` reads
  `pm.record_triggers`, so a move changes the guard runner, the work queue and a bridge in one release (OR-140,
  [`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) section 8.3). Not built: a rule builder in common, cross app
  actions, and retry of a failed run beyond forgetting the run. Three lower notes of the security review are open
  (OR-141).
- **MAINT-10.** Status unchanged. The new shared code is `packages/platform/workflow`, with its tables in `core`
  under the `workflow_` prefix, and #520 replaces one app copy with it.

## V-048 Crew notifications

December 23, 2026. CORE-17 and MAINT-10, from the Core shared services stream (T-16 in the matrix). No row is
verified complete on this entry and no status word changes. CORE-17 stays PARTIALLY IMPLEMENTED: three of six apps
are on the shared service. The state of CI on `main` is in [V-047](#v-047-browser-api-client). Every test named
here runs in PR CI. The Crew browser suite does not, and it was not run.

- **CORE-17 · Crew.** #472 `f428f976`, with Crew 0022. `apps/crew/src/server/domain/notices.db.test.ts`, 7 tests.
  Three pinned the behavior before the change and pass unchanged: "keeps one notice per subject for a reader",
  "shows an older notice with the very same words once" and "takes a time off ask off every list once one
  supervisor decides it". Four are new: "stores a notice as a Crew row of the organization, with its subject",
  "lets crew_app reach only Crew rows of the active organization", "copies forward what an earlier release still
  writes to crew.notifications" and "copies the rows that existed once, keeps their ids, and is safe to run
  again". The Crew bell, the My work notices and every notice the domain adds go through `@kitstak/notifications`
  with `app = 'crew'`. The screens, the `/api/v1/notifications` answer and the wording are the same. The tidy
  step, which takes a decided time off or swap ask off every list, stays in Crew and asks the service to put the
  stale notices away. The service gained `archiveRepeatedNotifications`, the general form of the Crew rule that a
  list never shows the same words twice.
- **Crew 0022.** It grants `crew_app` SELECT, INSERT and UPDATE on `core.notification_items`, with no DELETE,
  under the policy `crew_notifications` for `app = 'crew'` and the active organization. It adds a copy forward
  trigger on `crew.notifications` for what the earlier release still writes, and copies the existing rows once
  with their ids, with a notice of how many it found and copied. `crew.notifications` is not dropped. Core 0066
  runs before it.
- **Coordinator checks**, on the merge of the PR head with `feaeb914`: the Crew files were byte identical to
  `c378427`, the head the security review covered. All seven migration sets and the tenant guard scripts ended
  with exit 0 on a fresh database. `@kitstak/notifications` 18. The Crew notices, approvals, attendance and
  published DB tests with the `db.pinned.test.ts`, 75. `architecture.db.test.ts` 3.
- **Two counts.** `packages/platform/notifications/test/notifications.test.ts` holds 18 tests on `main`. The PR
  body says 14, from before the Pulse and Ledger moves added theirs. The PR's compliance row says one of six apps
  is on the service, written when it was the first move. #500 and #484 merged before it, so on `main` Crew is the
  third.
- **Difference kept.** The tidy step looks at a reader's newest 200 waiting asks and no longer at all of them.
- **What it does not prove.** The last item of the PR test plan is not ticked: the Crew Playwright suite. No
  workflow runs it: PR CI does not, and the nightly runs the Crew screens job only. `apps/crew/e2e/support/db.ts`
  now cleans up in the Core table, and the suite has not run with it. Projects, the CRM and the WMS still write
  their own tables, and each needs a decision before its move (`CAPABILITY_REGISTRY.md` 8.1). `crew.notifications`
  stays with its trigger, and a later release drops it. Rollback is a redeploy of the earlier release: a notice
  made by the new code in between is in the Core table only and does not show in the old bell. Which login Crew
  uses in production is the owner check of release step 8 in `OWNER_REVIEW.md`.
- **MAINT-10.** Status unchanged. The notification storage of Crew joins that of Pulse and Ledger in
  `packages/platform/notifications`.

## V-047 Browser API client

December 23, 2026. CORE-14, MAINT-03, MAINT-06 and MAINT-07, from task T-13. No row is verified complete on this
entry and no status word changes. The PR claims the four rows as partial. Every test named here runs in PR CI.

This entry and V-048 to V-052 cover the nine PRs merged after #533, from `feaeb914` (#534) to `5b3f68c5` (#536).
On each merged head every check run ended in success or was skipped, read through the GitHub API for this entry:
18 passed and 1 or 2 were skipped on the heads of #534 and #472, and 19 passed and 1 or 2 were skipped on the
seven later heads, which also run the new `workflow` job. On `main`, the runs on `feaeb914` (Actions run
51300795276), `f428f976` (51302929028), `7454fd64` (51307063771), `fdcad181` (51311679484) and `2701acaf`
(51315632549) finished green. The runs on `6ffa02f7` (51311854762) and `58bb934e` (51326285158) were cancelled by
the next push before any job started. Nothing failed in them, and the next run on `main` holds their commit. The
runs on `80be4899` (51323724973) and on the tip, `5b3f68c5` (51326414014), finished green.

The coordinator checked each PR before its merge on the merge of the PR head with `main` at the time. What ran for
each is in its entry. The nightly run started by hand on `5b3f68c5`, which holds all nine, finished green in all
16 jobs (Actions run 51326609063). The scheduled nightly before it, on `acfe457e`, was red and is classified in
[V-051](#v-051-nightly-comparison-fixes).

- **CORE-14, MAINT-03, MAINT-06 · one browser client.** #534 `feaeb914`, no migration.
  `src/lib/api-client.pinned.test.ts` in Pulse, Crew and Ledger, 11 tests each, and in Projects, 10 tests: "sends
  a same origin read that is never cached, and answers the data", "throws the error of the server, word for word",
  "throws on an error body even with a 200, and on a failed status even with data", "throws a network error with
  status 0 when the request never arrives" and "builds a path under /api/v1, skipping empty values". They were
  written against the four old copies in the first commit and pass unchanged after the move.
  `src/lib/api-client.ts` in the four apps is a binding over `@kitstak/contracts/api-client` that exports the same
  names, and those four files are its only importers on `main`. The Projects binding leaves out `apiGetPage`, as
  its copy did.
- **MAINT-07.** `packages/contracts/src/api-client.test.ts`, 3 tests: "says what kind of failure a status is and
  what to do next", "counts a request that never arrived as unavailable" and "adds nothing to what is copied or
  logged from the error". `ApiClientError` gains `kind` and `recovery`, read from the one error contract. They are
  getters on the prototype, so a spread or a log of the error holds what it held before.
- **Coordinator checks**, on `a6877571` with the PR head: the three old copies in Pulse, Crew and Ledger were
  identical, the Projects copy was the same without `apiGetPage`, and the four bindings match. Typecheck and lint
  of the four apps and `@kitstak/contracts`. The pinned tests, 11 each in Pulse, Crew and Ledger and 10 in
  Projects. `@kitstak/contracts` 21.
- **What it does not prove.** No caller branches on `kind` or `recovery`, so no screen behaves differently and
  MAINT-07 stays partial. The WMS, Portal and the CRM keep their own client helpers: they answer another success
  body and add a session expiry redirect, plan links or a retry. The CRM client and the MCP server do not use
  `readApiError`. No browser run covers the move. The PR records the full suites and the production builds of the
  four apps, and notes that `zod` now reaches these four client bundles through `api-error.ts`, as it already does
  in the WMS and Portal.
- **T-13 final report.** The stream ended with this PR, its fifteenth. What it claims and what it leaves are in
  [V-052](#v-052-final-reports-of-four-streams).

## V-046 Database guard and route answers

December 23, 2026. CORE-14, MAINT-03 and MAINT-06, from task T-13. No row is verified complete on this entry and no
status word changes. Both PRs claim the three rows as partial and claim no change for MAINT-07. The state of CI on
`main` and the coordinator checks are in [V-043](#v-043-panel-and-dialog-rows). Every test named here runs in PR CI.

- **CORE-14, MAINT-03 · the database guard.** #532 `a15667b5`. `packages/db/src/guarded-db.test.ts`: "refuses a
  schema or probe table name that is not a plain identifier", "refuses a role name that is not a plain identifier
  on each check, without a query" and "makes nothing and reads no setting until it is used".
  `src/server/db.pinned.test.ts` in Crew and Ledger, 17 tests each, were written against the old copies and pass
  unchanged after the move. They pin the probe statement by statement, the opening statement of a guarded query
  and transaction, how long a ready, failed or unsure answer is kept, the production refusal and every message.
  `src/server/db.ts` in Crew and Ledger is now a binding over `@kitstak/db/guarded-db`, and those two files are
  its only importers on `main`. The PR also ran the guard tests of both apps against a real Postgres 16, before
  and after, on a local database.
- **The Pulse guard stays.** `apps/pulse/src/server/db.ts` is still its own copy, and it differs in behavior, not
  only in names. It checks that row security is active on every workspace table, treats a failed ROLLBACK in the
  probe as inconclusive, checks a ready answer again after 30 seconds and refuses an inconclusive check in
  production. Crew and Ledger keep a ready answer until a statement is refused and go ahead guarded on an
  inconclusive check. Neither policy was changed. Which one all three share is OR-132.
- **CORE-14, MAINT-03, MAINT-06 · the CSV and paged answers.** #533 `a6877571`.
  `packages/auth/src/route-responses.test.ts`: "puts meta next to data, and only for a withMeta answer", "cannot
  be faked by data that only looks like a withMeta answer", "keeps only letters, digits, dot, dash and underscore"
  and "sends an attachment that is never cached or sniffed, with one byte order mark".
  `src/server/http/api.pinned.test.ts` in Pulse, 19 tests, and Ledger, 30 tests, pin the CSV answer and the
  `{ data, meta }` body against the old code and pass unchanged. `withMeta`, `successBody`, `safeFileName` and
  `csvResponse` live once in `@kitstak/auth/route-responses`, imported by the Pulse and Ledger `http/api.ts`
  only. The Ledger `fileResponse` stays in the app and uses the shared `safeFileName`.
- **What stays copied.** The Pulse `db.ts`, the access readers and the WMS and Portal wrappers. Crew `csvRoute`
  and `apiFileRoute` and Projects `apiFileRoute` clean file names by other rules and send other headers: Crew adds
  no byte order mark and sends a sandbox policy on files. Sharing them would change what those apps send, so they
  stay local. The browser API client move, `@kitstak/contracts/api-client` for MAINT-07, is #534 and is not
  merged.

## V-045 Notification moves

December 23, 2026. CORE-17 and MAINT-10, from task T-16. No row is verified complete on this entry and no status
word changes. CORE-17 stays PARTIALLY IMPLEMENTED: two of six apps are on the shared service. The state of CI on
`main` and the coordinator checks are in [V-043](#v-043-panel-and-dialog-rows). Every test named here runs in PR
CI.

- **CORE-17 · Pulse.** #500 `6612de9e`, with Pulse 0038. `apps/pulse/src/server/domain/notifications.db.test.ts`,
  9 tests: "tells the readers of an alert through the shared table, worded for the reader", "skips a reader who
  turned that kind off", "lets pulse_app reach only Pulse rows of the active workspace", "copies forward what an
  earlier release still writes to pulse.notifications", "copies the rows that existed once, keeps their ids, and
  is safe to run again" and "sweeps only what was read more than 90 days ago, and no other app". Pulse writes,
  lists, counts, marks read, puts away and sweeps through `@kitstak/notifications` with `app = 'pulse'`. The
  screens and the wording are the same. The service gained one function, `removeLinkedNotifications`, because the
  Core table has no foreign key to a Pulse alert or job: removing sample data and "Delete all Pulse data" now
  remove those notifications by name, and two tests cover it. The `pulse_app` test is skipped when the database
  guard is off. Pulse 0038 grants `pulse_app` its own rows of the active organization, adds a copy forward
  trigger for inserts and updates and a delete forward trigger on `pulse.notifications`, and copies the existing
  rows once with their ids.
- **CORE-17 · Ledger.** #484 `76803aa5`, with Ledger 0033.
  `apps/ledger/src/server/domain/notifications.db.test.ts`, 6 tests: "keeps a notification as a Ledger row, worded
  per reader, unread until the list is read", "lets ledger_app reach only Ledger rows of the active workspace",
  "copies forward what an earlier release still writes to ledger.notifications", "copies the rows that existed
  once, keeps their ids, and is safe to run again", "sweeps only what was read more than 90 days ago" and "removes
  the workspace's Ledger notifications with its books, and nobody else's". Seven write sites moved to one call,
  `notifyPeople`. Ledger 0033 grants `ledger_app` its own rows, adds the copy forward trigger and copies the
  existing rows once. It has no delete forward, so a row that the earlier release's sweep deletes from
  `ledger.notifications` keeps its Core copy until the new sweep removes it.
- **What the row still lacks.** Crew is open in #472 with Crew 0022. Projects, the CRM and the WMS still write
  their own tables. `pulse.notifications` and `ledger.notifications` stay in place with their triggers and are no
  longer read or written by the code. A later release drops them. Rollback is a redeploy of the earlier release,
  which reads its own table. A notification made by the new code in between is in the Core table only.
- **Differences kept.** Each sweep now runs once per workspace where the earlier one ran one statement over all
  of them. From the Claude review of #484, not a bug: the Ledger `purgeOldNotifications` stops the cleanup run if
  one workspace errors.
- **Logins.** The coordinator ran a probe on a local throwaway database after `runtime.sql`. The restricted
  logins `kitstak_ledger` and `kitstak_pulse` inherit `ledger_app` and `pulse_app`. So the Ledger cleanup delete
  on `core.notification_items` and the old Pulse sweep, a delete on `pulse.notifications` that fires the delete
  forward trigger, both ran with no permission error under a restricted login with a workspace set.
  `kitstak_auth`, `kitstak_scoped` and `kitstak_portal` hold no grant on `core.notification_items`. On
  production, a read only catalog query of 2026-12-23 shows every table in `core`, `pulse`, `crew` and `ledger`
  owned by `postgres`. The triggers run with the writer's rights, so on the earlier single login path they pass
  when the app login is the table owner. Which login each app uses in production cannot be read from the
  repository. It is an owner check before the release (`OWNER_REVIEW.md`, release step 8).
- **MAINT-10.** Status unchanged. The notification storage of Pulse and Ledger now lives in
  `packages/platform/notifications`.

## V-044 Shared documents service

December 23, 2026. CORE-16, ME-12 and MAINT-10, from the Core shared services stream (T-15 in the matrix). No row is verified complete on this entry. CORE-16
moves from MISSING to PARTIALLY IMPLEMENTED. ME-12 moves down from IMPLEMENTED to PARTIALLY IMPLEMENTED on the
word of the PR. The state of CI on `main` and the coordinator checks are in
[V-043](#v-043-panel-and-dialog-rows). The test named here runs in PR CI.

- **CORE-16.** #511 `acfe457e`, with Core 0067. `packages/platform/documents/test/documents.test.ts`, 15 tests,
  runs in its own `documents` CI job on the migrated database: "says what a file is from its bytes, whatever the
  sender calls it", "never reaches another organization or another app, by id or by record", "returns the bytes
  only for the record the caller checked", "refuses rows the service would never write, in the table itself",
  "notices stored bytes that no longer match their checksum" and "gives a role nothing until its app grants it,
  and then only its organization". `@kitstak/documents` and `core.document_files` exist. Row level security is
  on and nothing is granted. Each app grants its own role its own rows in the migration that moves it.
  `deploy/tenant-guards/runtime.sql` names the table and revokes it from `kitstak_auth`, `kitstak_scoped` and
  `kitstak_portal`. No app imports `@kitstak/documents` on `main`, so no file is stored or read through it and no
  screen changed. Bytes are kept in the row. `storage = 'object'` is in the table for the CRM and the WMS and is
  not read yet. The moves are in [`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) section 8.2.
- **Notes on the service, none of them a bug today.** From the Claude review: an organization setting that is not
  a uuid makes the policy cast fail, so the statement is refused, and `listDocuments` stops at 500 rows with no
  sign that more exist. From the T-26 stream: `sweepDocuments` needs a plan hold before an app runs it. Each is
  a check for the first app move.
- **ME-12.** The PR claims PARTIALLY IMPLEMENTED: `core.document_files` is where a documents read model can
  start, and it holds no rows until an app moves. The row was IMPLEMENTED on
  [V-018](#v-018-integrated-preview), for document codes in the Core catalog with an accepted limitation. The two
  disagree, and the more conservative word is kept. No evidence was withdrawn: V-018 stands for what it tested.
  Which reading of ME-12 holds is OR-134.
- **MAINT-10.** Status unchanged. The new shared code is under `packages/platform/`, and its table is in `core`
  under the `document_` prefix.

## V-043 Panel and dialog rows

December 23, 2026. UX-09, UX-01 and UX-02, from tasks T-25 and T-14. No row is verified complete on this entry and
no status word changes. Every test named here runs in PR CI.

This entry and V-044 to V-046 cover the seven PRs merged after #528, from `691a3587` (#492) to `a6877571` (#533).
Every one had all its CI checks green on its head before the merge: 17 or 18 passed on each head and 1 or 2 were
skipped. On `main`, the runs on `691a3587` (Actions run 51290151003), `c9d6796b` (51292214105), `6612de9e`
(51295206579) and `76803aa5` (51297747346) finished green. The runs on `acfe457e` (51294658473) and `a15667b5`
(51298458184) were cancelled in the queue by the next push before any job started. Nothing failed in them, and
the next run on `main` holds their commit. The run on the tip, `a6877571`, finished green (Actions run
51298486158).

The scheduled nightly run of December 23 started on `acfe457e` (Actions run 51294728897), the first since
`4d9fb3f7`. It holds #492, #513 and #511 and none of the four later merges. It ended red: 13 of 16 jobs passed
and three failed. All eight build and screens jobs passed, and so did the role HTTP jobs of the CRM, Ledger,
Portal, Pulse and the WMS. In `config-matrix`, the worker rehearsal, the service isolation step across the seven
logins and both configuration matrix steps passed, with legacy readers and with all Core readers. The step after
them, "Compare both reader modes for every app and plan", stopped on Projects: 14 surfaces in configuration C-00
against the 11 that `packages/config-matrix/src/reader-comparison.ts` lists. That matches the three fallback
surfaces of #460 and #473 (FB-01, FB-02 and FB-06) in the Projects `config-matrix.matrix.test.ts`, which that
list does not name. The step "T-06 request isolation on recycled connections" was skipped after it.
`role-http (crew)` failed on 11 of 177 pairs and `role-http (projects)` on 48 of 776, the same count in each plan
state. The failing pairs are in the report artifacts of the run and were not read for this entry. A nightly
failure becomes an F-n item, and none is assigned yet. FB-01, FB-02 and FB-06 keep their hold at IMPLEMENTED:
their matrix steps passed, and the job that runs them did not.

Coordinator checks before each merge, on the merge of the PR head with `main` at the time: the head unchanged,
every check green, no open review thread, the latest Claude review "No issues found", the diff read, and a local
combined run. That run was `@kitstak/config` 10 tests, permissions 127, config-matrix 252, the four `@kitstak/db`
scan tests 13 and `deploy/*.test.mjs` 136, with typecheck and lint of the touched packages and the Prettier check.
For #511, #500, #484, #532 and #533 the coordinator also ran all seven migration sets in the documented order on
a fresh Postgres 16, each ending with exit 0, and the tenant guard scripts `deploy/tenant-guards/*.sql`, exit 0.
Tests on the merged trees: `@kitstak/notifications` 17, `@kitstak/documents` 15, Ledger `notifications.db.test.ts`
6, Pulse `notifications.db.test.ts` with `reports.db.test.ts` 20, `packages/db/src/architecture.db.test.ts` 3, the
Crew guard and http tests 103, the Ledger guard and http tests 108, the Pulse http tests 72, `@kitstak/auth` 146
passed and 7 skipped, and `guarded-db.test.ts`. Security reviews: #492 on exactly its merged head. #511 on
`1c41c7d` and #484 on `4163dda`, with each PR's own files byte identical on the merged head. #500 on `516804e`,
with only merges of `main` since. #532 on `aa247c89a` and #533 on `5d2e8eca3`, their merged heads. One local
failure is known and is not a regression: Ledger `bills.db.test.ts`, 4 tests about WMS purchase order matches,
fails on `main` in a database without the WMS seed and is green in CI.

- **UX-09.** #492 `691a3587`. `apps/projects/src/server/integrations/entity-panel/customer.test.ts`: "a locked
  app adds nothing and is never read", "a view only app adds a read only section with no action", "a person
  without the role in an app does not get its section, and it is never read", "never accepts a CRM or warehouse
  role from the request context" and "counts orders only in the warehouses where the role is placed".
  `customer-panel.db.test.ts` beside it: "shows CRM rows by the CRM board visibility rule", "shows no private
  board to a person who is not an admin, whatever a custom role holds" and "bounds Core warehouse roles by the
  warehouse profile and client list". `GET /api/v1/customers/[id]/panel` in Projects returns the customer and the
  sections this person may see: Overview, Relationship, Warehouse and Projects. The Ledger and Pulse sections
  have no loader and do not show. The client card on the project Overview replaces the customer strip, and
  `apps/projects/src/features/integrations/client-card.tsx` is the one file on `main` that imports
  `@kitstak/ui/entity-panel`. One behavior changed: the Overview no longer shows warehouse numbers, contacts and
  other deals inline. They are in the panel and are checked per person, where the strip showed CRM and WMS data
  to anyone who could read the project. CRM rows follow the shared board rule of F-137.
- **UX-09 · limits.** The PR records a browser pass on a local production build with the plan gate on. Its last
  test plan item is not ticked: the same pass signed in on a Vercel preview, an owner step (OR-131). The row
  stays partial. One of six entity types has a host, in one app. The project panel (#499) and the product, vendor
  and facility panels in the WMS (#517) are green, reviewed and held for that same pass. The PR names two gaps it
  did not fix: the customer 360 route still has no per person CRM or WMS check, and `getCustomers` does not
  filter `deleted_at`.
- **UX-01, UX-02.** #513 `c9d6796b`. `packages/ui/src/dialog-primitives.test.tsx`: "gives focus back to the
  button that opened a dialog from state", the same for a drawer, "starts a side panel with a form in its first
  field" and "shows a field between a confirm question and its buttons". `packages/ui/src/return-focus.test.ts`
  replaces three app copies. `components/ui/dialog.tsx` in CRM, Projects, Pulse, Crew and Ledger and
  `components/ui/drawer.tsx` in Pulse, Crew and Ledger are re-exports of `packages/ui/src/primitives`. Behavior
  changed: in CRM and Projects a dialog opened from state gives focus back to the control that opened it, Pulse
  dialog footers wrap on narrow screens, and `ConfirmDialog` takes a field in four more apps. The PR records a
  browser pass on a local production build of the five apps. UX-01 held a baseline note until now, and this is
  its first test evidence.
- **UX-01, UX-02 · what stays per app.** The CRM and Projects side panels focus the panel itself on open, where
  the shared one starts in the first field. `apps/crm/e2e/item-panel.spec.ts` asserts the CRM behavior, so that
  move needs a browser run first. The WMS has its own component set. On `main` the Portal also keeps its own
  `components/ui/dialog.tsx`, which the PR does not name. The screen by screen sweep of wizards is not done. Ten
  primitive families are still copied: breadcrumbs, combobox, date picker, feedback, input, select, table, tabs,
  toast and page header. Feedback and tabs differ by app and wait for a choice (OR-128).
- **T-14 final report.** The stream ended with #513, its fourteenth merged PR. Its report claims the status the
  matrix already holds for DYN-13, DYN-14, DYN-16, DYN-19, UX-01 to UX-06 and UX-08, so no other row moves. What
  it left for a person is in [`OWNER_REVIEW.md`](OWNER_REVIEW.md).

## V-042 Interface and event rows

December 23, 2026. UX-02, UX-09, DYN-13 and EVT-06, from tasks T-14, T-25 and T-17. No row is verified complete on
this entry. DYN-13 moves from PARTIALLY IMPLEMENTED to IMPLEMENTED. The other three stay partial with a new note.
The state of CI on `main` is in [V-039](#v-039-authorization-rows). Every test named here runs in PR CI.

- **UX-02.** #501 `7b756673` and #510 `5c2f7618`. `packages/ui/src/menu-primitives.test.tsx` covers the dropdown
  menu, the context menu and the sideways scroll region, with "draws a menu row with its icon, description and
  shortcut, and hides the shortcut on touch". `packages/ui/src/form-primitives.test.tsx` covers avatar, checkbox,
  switch, empty state and user picker. The app files of CRM, Projects, Pulse, Crew and Ledger are re-exports. Both
  PRs record a browser pass on a local production build. Still copied per app: breadcrumbs, combobox, date picker,
  dialog, drawer, feedback, input, select, table, tabs, toast and page header. Feedback and tabs differ by app and
  wait for a choice (OR-128). The squash commit of #510 names UX-01. Its row is UX-02.
- **UX-09.** #449 `5bb7ca44`. `packages/ui/src/entity-panel/entity-panel.test.tsx`, with "shows one tab per section
  the server sent, in order, and the first section", "marks a view only section and offers no action, even if one
  was sent", "never shows a section the server did not send" and "says so when a section could not be read and
  keeps the others". The component matches the resolver of #446 by structure. No app imports
  `@kitstak/ui/entity-panel` on `main`, so no host and none of the six entity types shows it yet.
- **DYN-13.** #516 `6aeafd8c`, on top of #464 and #486. `apps/crew/src/features/command/palette-actions.test.ts`
  and `apps/pulse/src/features/command/palette-actions.test.ts`: "offers nobody an action their role does not
  include" and "follows grants, not the role name". The earlier evidence stands: Projects `create-menu.test.ts` and
  the Crew and Pulse `nav.test.ts`. Not verified: the tests are unit tests per menu, the claim that no other hand
  built menu exists rests on the audit of #486, and no browser run covers it. One behavior changed: the Crew "Do
  something" group now follows `crew:read` and the person's grants.
- **EVT-06.** #483 `031d4437`, with Crew 0021 and Pulse 0037. `apps/crew/src/server/domain/week-events.db.test.ts`
  runs under the `crew_app` login: "publishes the approved hours once, addressed to Pulse only", "publishes nothing
  on reopen and the next version on the second approval", "publishes nothing for a workspace without Pulse, and the
  approval still commits" and "refuses every other kind, source, consumer and workspace from the Crew login".
  `apps/pulse/src/server/domain/time-entry-events.db.test.ts`: "one Crew pull answers a burst, and a later run
  reads nothing for it" and "waits while Pulse is view only and runs once access is back (D5)".
  `packages/platform/events/test/workflows.test.ts` and `packages/contracts/src/events/workflow.test.ts` cover the
  route and the contract. Three of seven types are delivered: quote approval, `shipment.confirmed.v1` and
  `time_entry.approved.v1`. Work order released, inventory received, production completed and invoice paid are not
  built. Projects and Ledger store no effect for approved hours (OR-118). The open points are in
  [`INTEGRATION_MATRIX.md`](INTEGRATION_MATRIX.md) section 9.3.

## V-041 Shared server modules and services

December 23, 2026. CORE-14, CORE-17, MAINT-03, MAINT-06, MAINT-07 and MAINT-10, from tasks T-13 and T-16. No row is
verified complete on this entry. CORE-17 moves from MISSING to PARTIALLY IMPLEMENTED and MAINT-03 from INCONSISTENT
to PARTIALLY IMPLEMENTED. The state of CI on `main` is in [V-039](#v-039-authorization-rows). Every test named here
runs in PR CI.

- **CORE-14, MAINT-06, MAINT-07 · the WMS error shape.** #503 `f8d29418`.
  `apps/wms/tests/unit/foundation-f3/api-error-contract.test.ts`, "WMS answers API errors in the one contract",
  parses every failure body with the shared schema and checks that the older sibling keys stay.
  `apps/wms/tests/unit/foundation-f4a/api-client.test.ts` covers the WMS client reading through `readApiError`. All
  seven apps now answer in the one error object. The WMS body keeps `success`, `code`, `fieldErrors`, `requestId`
  and `planUrl` beside it. A reader outside the repository that took `error` as a string must change (OR-127). The
  print agent reader and the generic export provider envelope were not changed. On `main` only the WMS client and
  the Portal launcher call `readApiError`.
- **CORE-14, MAINT-03, MAINT-06, MAINT-07 · the action runner.** #527 `126dab40`.
  `packages/auth/src/action-runner.test.ts`, and `src/server/actions/_action.pinned.test.ts` in Crew, Ledger,
  Projects and Pulse. The pinned tests were written against the old copies and pass unchanged after the move. #530
  `cb606fd1` is a test only fix: #490 added `signedInAt` to the Projects context and the pinned test of #527 listed
  every field, so the Projects unit job failed on `main` until the test expected the new field.
- **CORE-14, MAINT-03, MAINT-07 · the environment loader.** #518 `b47894db`.
  `packages/auth/src/server-env.test.ts`, and `src/server/env.characterization.test.ts` beside `env.test.ts` in
  Crew, Ledger, Pulse, Projects, CRM and Portal. The PR found thirteen differences between the six copies. Twelve
  are kept as options or local fields, not unified, and one could never apply (OR-129). `siblingAppUrls` reads
  `NODE_ENV` when called, where the app copies had it fixed at build time.
- **CORE-14, MAINT-03, MAINT-06, MAINT-07 · the route runner.** #528 `98bc6a4c`.
  `packages/auth/src/route-runner.test.ts`, and `src/server/http/api.pinned.test.ts` in Crew, Ledger, Projects and
  Pulse. The order of the origin guard, session, plan gate, permission check and org scope is one module. Crew
  keeps its permission check before the org scope, Ledger and Pulse inside it. `guard` is optional in the runner's
  call type (`RouteCall` in `packages/auth/src/route-runner.ts`), so a binding that passes none runs with no origin
  or content type check and no test fails. Four differences between the Crew and Ledger routes are kept (OR-129).
- **What stays copied.** `db.ts`, the access readers, the response helpers (`withMeta`, `csvResponse` and the file
  responses) and the WMS and Portal wrappers. MAINT-03 moves to PARTIALLY IMPLEMENTED on the word of #527 and #528.
  #518, merged between them, still called the row INCONSISTENT. The copies named here are the part that remains
  under either word.
- **CORE-17, MAINT-10.** #452 `ef30eaee`, with Core 0066.
  `packages/platform/notifications/test/notifications.test.ts` runs in its own `notifications` CI job on the
  migrated database: "never crosses an organization, a reader or an app", "replaces the older notification about
  the same subject, for that reader only", "holds the same rules in the table as in code" and "gives a guarded app
  role nothing until its own runner grants it". The service and `core.notification_items` exist. No app imports
  `@kitstak/notifications` on `main`, and the six app tables are still the ones written. The moves, Crew first, are
  in [`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) section 8.1. MAINT-10 keeps its status.

## V-040 Lifecycle, retention and manual materials

December 23, 2026. LIFE-04, LIFE-05, LIFE-06 and FB-01, from tasks T-26 and T-18. No row is verified complete on
this entry. LIFE-05 moves from MISSING to IMPLEMENTED and FB-01 from PARTIALLY IMPLEMENTED to IMPLEMENTED. The
state of CI on `main` is in [V-039](#v-039-authorization-rows). The tests named here run in PR CI, except the
configuration matrix check under FB-01.

- **LIFE-04 · Projects export.** #494 `30234175`. `apps/projects/src/server/domain/export-everything.db.test.ts`:
  "holds every record of this organization and none of another", "refuses everyone who cannot see all of the
  organization", "answers the route with a ZIP for an owner, and 403 for a member" and "exports while the plan is
  view only, and stays locked when Projects is not in the plan". `apps/projects/src/lib/csv.test.ts` and
  `zip.test.ts` cover the formula guard and the archive. The PR records a browser pass on a local production build.
  The ZIP is built in memory and sent as one body, so a workspace above 4.5 MB fails on Vercel until F-138. Not
  run: an admin with money hidden on a program in the browser, attachments held in Blob storage, and the 60 second
  limit on a large organization.
- **LIFE-04 · the offer.** #507 `5ec686cc`. `apps/portal/src/features/billing/data-export.test.ts`: "has a path for
  every app, under the address of the app", "is shown for every app of a plan that is set to end, pausing, paused,
  unpaid or over" and "is shown for an app in its recovery period, also when the rest of the plan is fine".
  `packages/billing/src/emails/render.test.ts` covers the note in the cancel scheduled and plan ended emails. The
  browser pass checked the link addresses on a local build and followed none into another app. The CRM link opens
  the CRM page that holds the button, because the CRM export route needs a request header. A locked app gets no
  link. LIFE-04 stays partial on F-138: the CRM, Crew and Projects exports are buffered, and the streaming change
  is not on `main`.
- **LIFE-05, LIFE-06.** #451 `5b5ac491`, with Core 0065. `packages/entitlements/src/retention.test.ts` and
  `retention.db.test.ts`: "removing an app starts a 90 day recovery period and the app is view only", "a contract
  extends the period for that organization only", "a legal hold removes the end: never eligible, and listed last in
  the report", "restoration: adding the app again after the retention end gives full access with the same data",
  "expiry: from the retention end the app is eligible, still view only, and no row changed" and "the database
  refuses to turn purge on, and refuses a hold that is not named one".
  `packages/billing/src/retention-words.test.ts` covers the billing screen line. LIFE-05 is not verified: the owner
  has not approved the written policy or the terms text of [`SUBSCRIPTION_LIFECYCLE.md`](SUBSCRIPTION_LIFECYCLE.md)
  section 3.10 (OR-117), Core 0065 is applied nowhere, and the staff CLI was run by hand only. There is no purge
  job, by decision. LIFE-06 keeps its status and gains the two expiry tests.
- **FB-01.** #473 `46fc40fd`, with Projects 0019. `apps/projects/src/server/domain/materials.db.test.ts`, "keeps a
  manual material list per project, scoped to the org and to project access", runs in PR CI in an organization with
  no WMS entitlement. The `fallback:FB-01 manual materials` surface in
  `apps/projects/src/server/config-matrix.matrix.test.ts` adds, reads and removes a line in every configuration
  that has Projects. It is part of the nightly suite, and no nightly run has covered `main` since the merge. The
  screen had a browser pass on a local production build. The PR claimed VERIFIED COMPLETE. The row is held at
  IMPLEMENTED for the same reason as FB-02 and FB-06 in [V-036](#v-036-standalone-fallbacks): the check across
  configurations is nightly only. One test plan item of the PR is not ticked: the nightly tenant guard run that
  accepts the new table. The list is a plan and reserves no stock. Showing WMS availability beside a line stays
  with `projects.inventory.availability`.

## V-039 Authorization rows

December 23, 2026. AZ-03, AZ-22 and AZ-23, from task T-20 and fix F-137. No row is verified complete on this entry.
AZ-23 moves from NOT REVIEWED to IMPLEMENTED. AZ-03 and AZ-22 stay PARTIALLY IMPLEMENTED with a new note.

This entry and V-040 to V-042 cover the 18 PRs merged after #525, from `5bb7ca44` (#449) to `98bc6a4c` (#528).
Every one had all its CI checks green on its head before the merge. On `main`, the run on `e2955970` finished green
(Actions run 51266523322). `main` was red on one Projects unit test,
`apps/projects/src/server/actions/_action.pinned.test.ts`, from `126dab40` until `cb606fd1`: #490 and #527 were
each green alone and crossed, and #530 fixed the test. The run on `5ec686cc` was green in every job, the WMS job,
the DB tests and the production builds included (Actions run 51281176466), and so was the run on `5c2f7618`
(Actions run 51284642895). The run on `98bc6a4c` finished green (Actions run 51285440530). The nightly suites
last ran on `4d9fb3f7`, before any fan-out merge, until the run that
[V-043](#v-043-panel-and-dialog-rows) records.

- **AZ-03.** #522 `b76d47dc`, fix F-137. `apps/projects/src/server/integrations/crm-visibility.db.test.ts`: "shows
  a guest on one board only that board: no deal, value, contact, update or total from another", "shows a guest with
  no CRM board no CRM part at all", "does not let a person link a record on a board they cannot see", "goes by the
  organization membership, not the role the Projects context carries" and "gives a member with a custom role that
  holds read all no private board". `packages/db/src/crm-read-visibility.test.ts` covers the shared rule, and
  `apps/portal/src/server/search/sources/visibility.db.test.ts` still passes on it. The PR claims IMPLEMENTED with
  a live retest open. The row is held at PARTIALLY IMPLEMENTED because reads that the PR names still skip the rule
  on `main`: `apps/ledger/src/server/domain/crm-accounts.ts` and `apps/wms/src/server/crm/accounts.ts` read CRM
  accounts for the whole organization, `createProgram` links a CRM account id with no check, the deal won recipe
  reads won deals from every board as an automation, and `pm.integration_links` shows the saved name and stage of a
  linked record to every project reader. The owner decisions are OR-124 to OR-126. The V-018 evidence stands for
  what it tested.
- **AZ-22.** #490 `ee806ee6`. `packages/permissions/test/sensitive.test.ts` covers the rule.
  `packages/permissions/test/sensitive-paths.test.ts` reads every source file: "has the rule, a gateway to it, or a
  listed reason on every file that writes a grant" and "keeps no exception that is no longer needed".
  `src/server/domain/sensitive-rule.db.test.ts` in Pulse and Crew: "refuses a new default role that holds sensitive
  permissions, even from the owner". `apps/projects/src/server/domain/owner-grant.test.ts` and
  `owner-grant.db.test.ts`, and `packages/billing/src/server/role-lifecycle.test.ts` for the billing manager grant.
  The row stays partial: the editors of the earlier role model in Pulse, Crew, Ledger, the WMS, the CRM, Projects
  and billing do not ask for an organization owner or admin or a recent sign in, separation of duties is a warning
  only, and no test proves that every use of a sensitive permission is audited.
  [`PERMISSION_REGISTRY.md`](PERMISSION_REGISTRY.md) section 5.7 lists the 11 open items. The choices are OR-119 to
  OR-123.
- **AZ-23.** #470 `452fc41a`. `src/server/revocation.db.test.ts` in Pulse, Crew, Ledger, Projects and Portal: with
  one unchanged session, a lowered or removed role, a deactivated member and a deleted member row are each refused,
  or given an empty list, on the next call.
  `apps/crm/src/server/services/__tests__/revocation.integration.test.ts`: "R2: a ks_live token stops with 401 as
  soon as its owner has a sign in block" and "stays open for a member in good standing, and closes at the next
  heartbeat once they are deactivated". `apps/crm/src/server/realtime/sse.test.ts`: "closes when the check throws
  (fails closed)". `apps/wms/tests/unit/revocation/revocation.test.ts`: "a removed role assignment is refused with
  403 on the next call" and "R4: the cached dashboard drops the snapshot alert as soon as the permission is gone".
  `apps/crew/src/server/domain/clock.db.test.ts`: "AZ-23: an ended person is refused at the very next punch, inside
  the 2 minutes their person token lasts". The row is held at IMPLEMENTED, not verified: a revoked CRM stream
  subscriber can receive change hints, ids only, for up to 25 seconds, the heartbeat check has no timeout of its
  own and skips the next heartbeat while one check is still running, the restricted login branch of the CRM token
  block check has no test, the CRM IP allow list is cached for 15 seconds, and the MCP server reads through a
  shared role that is not tied to a member.

## V-038 Fan-out implementation evidence

December 23, 2026. Rows that the fan-out merges moved without reaching VERIFIED COMPLETE, and rows whose note
changed while the status word stayed. No row is verified complete on this entry. Each PR is named with its merge
commit on `main`.

Every PR here had all 15 CI checks green on its head before the merge: typecheck, lint, unit tests, DB tests and
the production build of the apps it touched, plus the format check and the Claude review. CI ran on each PR head,
not on the merged result. The browser screens, the role HTTP comparison and the configuration matrix are nightly
suites and did not run per PR. The last nightly run was on `4d9fb3f7`, before the first of these merges. The
`main` run on `e2955970` finished green (Actions run 51266523322). The later state of `main` is in
[V-039](#v-039-authorization-rows).

- **T-03 · MOD-06, DATA-01, DB-07.** #447 `188a011c`, with Core 0064. `packages/db/src/customer-delete-guard.db.test.ts`
  covers a referenced customer that cannot be deleted, kept links, archive and the organization cascade.
  `packages/db/src/master-writers.test.ts` pins one Core writer set per master table. WMS `core-sync.test.ts` has
  "a deleted client keeps its core customer, archived, and its code stays taken". MOD-06 is claimed for the client
  delete part only. Its subscription lifecycle part stays with T-26, so the row stays partial.
- **T-04 · EVT-04, DATA-07.** #515 `25612373`. `packages/db/src/delivery-operations.db.test.ts` and Portal
  `inbox-recovery.db.test.ts` cover Dismiss and Retry for the outbox and the Projects, Ledger and Pulse inboxes,
  with the audit row. `packages/platform/events/test/lost-worker.test.ts` ends a worker's database session while
  its handler runs. DATA-07 stays partial until the hosted lost worker check under D9 of
  [`INTEGRATION_MATRIX.md`](INTEGRATION_MATRIX.md) is run. Open for the owner under OR-31: a list inside each
  app and a 30 day limit on parked rows.
- **T-10 · ME-10, ME-11, ME-12.** #454 `9fc225a3`. Status unchanged. Two data fix files under
  `deploy/data-fixes/`, a read only audit and the service code bindings, rehearsed on a local database. Neither
  was run on Preview or production. The services, departments and documents with no code need a person's choice.
- **T-13 · CORE-14, MAINT-03, MAINT-06, MAINT-07.** #453 `80bbc29d`, #463 `6ae6bd9c`, #482 `aeb3bc4e`, #489
  `b3c1452b`, #495 `cd8127ab`, #509 `c440d839` and #514 `3b004dbe`. One API error schema with
  `packages/contracts/src/api-error.test.ts`, `api-error-contract.test.ts` in Crew, Ledger, Projects, Pulse and
  CRM, and Portal `api-error.test.ts`. One copy each of the database scope (`packages/db/src/db-scope.test.ts`),
  the auth wrapper of five apps (`packages/billing/src/app-auth.test.ts`), the plan gate and readers
  (`packages/entitlements/src/plan-gate.test.ts`), the origin rule (`packages/auth/src/request-guards.test.ts`)
  and the CSP builder (`packages/auth/src/content-security-policy.test.ts`). Each move has characterization tests
  in the apps that passed before and after it: `db/scope.test.ts`, `auth.test.ts`,
  `plan-gate.characterization.test.ts`, the CRM and WMS `origin-decision-table.test.ts` and `csp.pinned.test.ts`.
  The WMS still sends a plain string error, and only the Portal launcher reads refusals through `readApiError`.
  `db.ts`, the access readers and the WMS and Portal wrappers are still copied, so MAINT-03 stays INCONSISTENT.
  Every difference between copies was kept as an explicit option, not unified.
- **T-14 · DYN-13, DYN-14, DYN-16, DYN-19, UX-02 to UX-06, UX-08.** #448 `6eca05d1`, #455 `d11c5552`, #464
  `a7bc2ded`, #471 `8d7b957a`, #481 `6d4a5ac5`, #486 `bbe8ace4`, #496 `b28d462a`, #497 `d431ebfd` and #502
  `df67594b`. Tests named: `packages/ui/src/label-primitives.test.tsx`, Projects `page.test.ts` and
  `forbidden-page.test.tsx`, Projects `create-menu.test.ts`, `write-paths.test.ts` in five apps, WMS
  `dashboard-permissions.test.ts` and `dashboard-access.test.ts`, Crew and Pulse `nav.test.ts`, WMS
  `sentence-case.test.ts`, Pulse `rule-kinds.test.ts`, Projects `record-trigger-types.test.ts`, Ledger
  `agency-hours.test.ts` and the `mobile-nav` tests of Crew, Pulse, Ledger and the WMS. #525 `4abdd8ec` adds the place check to New task
  and New build (`create-menu.test.ts`, `programs.db.test.ts`), so DYN-16 is implemented. Only the WMS sends a real 403 status. Layout at phone widths and the view only guard in
  Crew, Ledger and Projects still need a browser pass. The open items of each row are in the matrix.
- **T-17 · EVT-06.** #469 `3943c5ab`, with Pulse 0036. `packages/platform/events/test/workflows.test.ts`, Pulse
  `shipment-events.db.test.ts` and WMS `shipment-confirmed.test.ts`. `shipment.confirmed.v1` runs from the WMS
  ship transaction to Pulse. Two of seven types are delivered. CRM and Ledger are not live destinations for it.
- **T-19 · CFG-10.** #508 `473f7cf1`. `packages/config-matrix/src/roles/contract.test.ts` and `runner.test.ts`,
  `role-contract.test.ts` in all seven apps and the `scoped-users` tests of WMS, Crew and Projects. Not covered:
  S-6 and several negative cases, as [`CONFIGURATION_MATRIX.md`](CONFIGURATION_MATRIX.md) section 4.4 lists. The
  four large WMS roles are sampled, with the total pinned.
- **T-20 · AZ-21.** #456 `462b98e8`. `registry.test.ts`, `wrappers.test.ts`, `golden.test.ts` and
  `inline-role-checks.test.ts` in `packages/permissions/test`. The 260 role name comparisons were frozen, not
  moved. The lists are now per app, in `packages/permissions/test/role-names/`. The scan test timed out on `main` under load and #523 `67eb58ab` (F-139) fixed it.
- **T-21 · DB-05, DB-08.** #457 `fcca7c3e`, #461 `a35e1080`, #465 `24d6ecbc`, #466 `791d4129`, #467 `d0ac1a2f`,
  #474 `a9ba9ff3` and the audit #476 `487d066a`. `packages/billing/src/server/atomic-writes.db.test.ts`, the
  "DB-05:" tests in Ledger `sync.db.test.ts` and `projects-tasks.db.test.ts`, Pulse and Projects
  `atomic-writes.db.test.ts`, WMS `return-label-atomic.test.ts` and CRM `item-concurrency.integration.test.ts`.
  Limits kept: a gateway or carrier call that succeeds before a failed transaction, same field edits in the CRM
  as last write wins, and the CRM import and column rewrite paths. [`READINESS.md`](READINESS.md) section 9 holds
  the audit and what it did not settle.
- **T-24 · DB-09.** #450 `af489e90`, with Ledger 0032. `invoice-bill-to.db.test.ts` "refuses any other rewrite of
  the header of an issued invoice, and a void keeps it", beside the six V-032 tests. Invoices issued before the
  copy existed cannot be recovered. Ledger estimates and statements, WMS bills and CRM quotes still read live
  data, and a Crew approval stamps no wage.
- **T-25 · UX-09.** #446 `0a0f5cf5`. `packages/platform/capabilities/test/entity-panel.test.ts`, 31 tests. The
  section contract and the server resolver only. No panel component and no host uses them yet.
- **T-26 · LIFE-01, LIFE-04, LIFE-06.** #462 `9ac85833`, #478 `e2955970`, #479 `000e9b8e`, #480 `cc277738`, #487
  `75170942`, #488 `8981a01f`, #493 `8abd6ed3` and #506 `4804ae4c`. CRM `admin.integration.test.ts` (the SL-5
  test) and `packages/db/src/org-delete-paths.test.ts`. CRM `export-everything.integration.test.ts`, Crew
  `export-everything.db.test.ts` and WMS `export-everything.test.ts`. Portal `setup-model.test.ts`, Crew
  `setup.db.test.ts`, Ledger `first-activation.db.test.ts` and CRM `default-workspace.integration.test.ts`. The
  three export PRs and the Crew, Ledger and CRM first activation PRs also record a browser pass on a local
  production build. The CRM and Crew
  exports send one buffered ZIP, which Vercel refuses above 4.5 MB (F-138). The Projects export is open (#494).
  LIFE-01 is claimed for the Portal guide, Crew, Ledger and CRM only. LIFE-06 needs
  `deploy/tenant-guards/runtime.sql` applied to production, an owner step.
- **Rows with no task · DYN-25, DYN-27, AZ-10, CAP-05, MAINT-10.** #458 `afe6dcf2`, #475 `e2682397`, #477
  `2f2915f1` and #505 `60851934`. CRM `export-rules.integration.test.ts` and Crew `approvals.db.test.ts`
  "DYN-27 a payroll file drops pay_type for a reader who may not see pay". WMS `scanner-gates.test.ts`.
  `packages/permissions/test/unenforced.test.ts` pins the 74 WMS keys with no check, so AZ-10 moves down to
  partial. `packages/platform/capabilities/test/lifecycle.test.ts` has the two "CAP-05" suites. DYN-27 stays
  partial on the WMS billing charges `rate` column and the WMS print and label routes.

AZ-03 returns from VERIFIED COMPLETE to PARTIALLY IMPLEMENTED. Its remaining part is F-137, CRM reads from
Projects following the CRM board rule, in #522, which is open. The V-018 evidence stands for what it tested.
#522 has since merged and [V-039](#v-039-authorization-rows) records what remains.

## V-037 Plan, role and state gates

December 23, 2026. DYN-12, DYN-18, DYN-21 and DYN-23. No task owns these rows.
This entry verifies DYN-12 only. DYN-18, DYN-21 and DYN-23 are held at IMPLEMENTED: each requirement covers
every app, and the new tests cover the WMS.
[PR 475](https://github.com/KitStak/kitstak-platform/pull/475) at `cff45673` merged as `e2682397`. Tests only,
against behavior already on `main`. All 15 CI checks passed on the head.

- DYN-12. `apps/portal/src/features/launcher/launcher-page.test.tsx`, "the plan note on a tile". A view only app
  keeps its tile and reads "View only". An app in full has no note. A view only app the person has no role in
  shows no tile.
- DYN-18. `apps/wms/tests/unit/orders-outbound/order-table-gates.test.ts`, "shows no rows without the view
  permission and only the assigned customer rows with it". Columns rest on the existing
  `foundation-f3/core-field-api.test.ts` and `define-route.test.ts`.
- DYN-21. `apps/wms/tests/unit/orders-outbound/workflow-gates.test.ts` over all 12 shipment order steps: "refuses
  each step to a person who holds every other step", "runs hold, release and cancel only from a state that allows
  them" and "refuses every step on a view only plan and opens again when the plan is paid".
- DYN-23. `apps/wms/tests/unit/reports-analytics/report-gates.test.ts` over all 18 report list routes: "refuses
  each report without its permission and serves it with that permission alone", "holds export and scheduled
  delivery to the report permission" and the view only and no WMS cases. A new report route must join the table.

Limits. The new tests cover the Portal launcher and the WMS. For the other apps the PR points at tests that were
already on `main`: Projects `scoped-project.db.test.ts`, Pulse `reports.db.test.ts`, Crew `approvals.db.test.ts`,
Ledger `close.db.test.ts`, WMS `work-orders-api.test.ts` and the nightly list reads. It names no file for the
Pulse, Ledger and Projects report tests. The new tests ran in CI on the PR. No browser run is part of this entry,
and the nightly suites have not run on `main` since the merge. AZ-10 was in the same PR and is not
verified. See V-038.

## V-036 Standalone fallbacks

December 23, 2026. FB-02 to FB-06, FB-08 and FB-09. FB-07 was verified in V-024. FB-01 is not covered and stays
partial.
This entry verifies FB-04, FB-05, FB-08 and FB-09. FB-02 and FB-06 are held at IMPLEMENTED until the nightly
matrix has run on `main`, and FB-03 until its browser step is run on a Vercel preview. The limits below say why.
[PR 460](https://github.com/KitStak/kitstak-platform/pull/460) at `2c9b61de` merged as `18101a0b`.
[PR 468](https://github.com/KitStak/kitstak-platform/pull/468) at `f43710ee` merged as `82332c32`.
All 15 CI checks passed on each head.

- FB-04, FB-05, FB-08. `apps/wms/tests/unit/fallbacks/standalone-fallbacks.test.ts` runs the WMS with every
  partner app locked, through the real route pipeline: "FB-04: exports the charges of a bill to a workbook and
  sends nothing to Ledger", "FB-05: the assignee picker is the WMS user list and Crew is never read" and "FB-08:
  an order is taken by hand with no CRM or Projects record".
- FB-02, FB-06. The configuration matrix surfaces `fallback:FB-02 manual hours` in Projects and
  `fallback:FB-06 own report` in Projects and Ledger, in `config-matrix.matrix.test.ts` of each app. Hours typed
  by hand are saved wherever Projects is in full, whatever Crew's state. Each report answers wherever its app is
  in the plan, whatever Pulse's state.
- FB-09. `packages/config/fallbacks.test.mjs`, "FB-09: no app defines the tables of another app engine", reads
  every app schema. `packages/platform/capabilities/test/fallbacks.test.ts` checks that every cross app
  capability names a documented fallback and that no fallback text sends the person to the missing app.
- FB-03. `packages/db/src/shared-directory.db.test.ts`, "adds a Core customer for an owner or admin and for
  nobody else". Portal, Settings, Organization, Shared directory has an "Add a customer" form that writes through
  the Core customer writer.

Limits. The FB-02 and FB-06 matrix checks are in the nightly suite. They passed on the PR author's local database
and did not run in PR CI, and no nightly run has covered `main` since the merge. The other tests ran in CI on the
PR. FB-02 is claimed for manual hours only. The Crew side, `projects.labor.track`, stays planned. FB-09 scans
table definitions. Pulse's own punches beside Crew are the owner's decision OR-92, named in the test. The PR
claimed FB-03 once its browser step was ticked. That step ran on a local production build with the plan gate on,
not on a Vercel preview. The form only creates. Editing and archiving stay with the apps and T-25, and a customer
made here has no WMS client row until the WMS gives it one.

## V-035 Structural architecture tests

December 23, 2026. CORE-01, DYN-07, MAINT-02, ME-01, DOM-01, DOM-06, EVT-07, DB-11 and UX-07. No task owns these
rows.
[PR 445](https://github.com/KitStak/kitstak-platform/pull/445) at `c4f00be3` merged as `56318d63`.
[PR 526](https://github.com/KitStak/kitstak-platform/pull/526) at `dea3031f` merged as `7be7e8cc`.
All 15 CI checks passed on each head. Test code only, plus one CI step.

- `packages/config/architecture.test.mjs` runs uncached in the `packages` job. Each rule also runs against a made
  up breach, so a scan that stops matching fails. Its tests: "MAINT-02: workspace dependencies have no cycle",
  "MAINT-02: every @kitstak import is a declared dependency, so the manifest graph is the real one", "CORE-01:
  every app uses the one shared sign-in and the one session cookie", "DYN-07: no app source branches on a named
  organization or customer", "DB-11: each app declares only its own schema and no app opens a second database",
  "DOM-01, DOM-06: WMS and Ledger records are defined once and written only by their owner", "EVT-07: bridges
  take the caller database handle and open no connection of their own" and "UX-07: every app uses the shared
  tokens, and the product apps the shared marks and switcher".
- `packages/db/src/architecture.db.test.ts` runs on the migrated database in its own uncached step: "DB-11: every
  domain is a schema of the one database", "ME-01: the organization and its membership exist once, in core" and
  "ME-01: every app table that names an organization points at core.organization".
- CORE-01. #489 moved five apps onto `createAppAuth` after the test was written, and the test failed on `main` at
  `25612373` (F-140). PR 526 teaches it the wrapper: one `createAuth` or `createAppAuth` per app, and the wrapper
  is one `createAuth` call. The evidence for CORE-01 is the test as PR 526 left it.

Limits. These are source scans and one database shape test. They exercise no screen. MAINT-02 does not check
import cycles between files inside one package. DYN-07 pins one exception, the WMS platform slug
`PLATFORM_ORG_SLUG`. ME-01 finds a foreign key to `core.organization` on 296 of 307 organization columns and pins
the other 11 by name. CRM still writes `core.organization` and `core.member` directly (AF-40), which is single
writer work and not this row. DOM-06 excepts the Ledger bridge's own event table. The PR also cites tests that
were already on `main`, such as WMS `shared-auth-invariants.test.ts` and Ledger `posting-writer.test.ts`.

## V-034 Production reconciliation and worker tests

December 21, 2026 UTC. This supersedes V-033's initial inventory. An external
rollout changed all seven CLI deployments and the database during monitoring.
[Main CI for #433](https://github.com/KitStak/kitstak-platform/actions/runs/50700759416)
and [main CI for #436](https://github.com/KitStak/kitstak-platform/actions/runs/50704832435)
both finished 29/29 after retries. All 191 platform journal entries matched #433
by hash and five warehouse journals matched 17 names each. Do not replay the
earlier 70 pending steps.

At 03:06 UTC all seven health checks returned 200 with status ok. The alias IDs
matched the 02:15 snapshot. No deployment SHA or exact build receipt was available.
The [read-only inventory](../../deploy/tenant-guards/release-preflight.sql) at
03:07 UTC showed seven restricted logins with the scoped grant, zero of seven
expected auth switches, zero of five guard grants and no warehouse queue table.
The consumer was legacy with no verified timestamp and zero deferred or
unacknowledged quarantine entries. No role, queue, consumer, mail or entitlement
change was made here. No current recovery point or authenticated Storage restore
has been verified here.

Local verification covered seven warehouse tests, including a completed job,
failure, cancellation, disappearance and the 120 second timeout. The route declares
300 seconds. Its hosted limit is unconfirmed. All 36 billing worker tests passed
with synthetic providers. One counted failure leaves a budget of 49. An exception
with unknown delivery stops further sends. A separate isolated SQL test deferred
a failing workspace, retried it and reached the second workspace on the next tick.
Billing and warehouse recovery fixtures passed on disposable PostgreSQL 17 Alpine
with the image and container user adapted locally. The CI fixture still pins its
original image. No live provider or application traffic was switched.

Reconcile the CLI receipts and current recovery evidence before activating roles.
Require guard and auth checks, operational warehouse intake, verified exclusive
billing dispatch and role-specific application tests. See [recovery](RECOVERY_GATE.md)
and [the worker procedure](../../packages/billing/WORKER.md).

## V-033 Production preflight and shared adapters

December 20, 2026 Central time. [#433](https://github.com/KitStak/kitstak-platform/pull/433)
merged as `d3cf3e644431e56cb57d23bd0679557d7b1d683e`. The merge and source
candidate `63dd298df` share tree `5fef237481f55de6cca2cecd2629a594c41dd53a`.
[Candidate CI](https://github.com/KitStak/kitstak-platform/actions/runs/50697242636)
passed all 29 jobs, including the isolated worker rehearsal. The automated Claude
check skipped. Independent production approvals remain outstanding.

Production checks ran read only on December 21 at 00:26–00:30 UTC.
All seven app aliases retained their deployment IDs. The production database has
none of the seven expected service logins, no scoped group and no billing dispatch
role or worker schema. Drizzle journals matched the applied migration files after
normalizing text encoding and line endings. Pending entries by journal were Core 27,
Crew 7, Ledger 11, Projects 5, Pulse 10, CRM 0 and WMS platform 0. Five WMS schema
journals each matched 15 of 17 expected names. This totals 70 pending steps.
Treat these as point-in-time counts and recheck before applying any migration.

No traffic moved. Require [recovery evidence](RECOVERY_GATE.md), independent
reviews, verified migrations and an exclusive worker handoff before promotion.
The Storage inventory alone does not establish authenticated recovery. Keep mail
paused and live charging separate. See [main CI](https://github.com/KitStak/kitstak-platform/actions/runs/50700759416)
for the independent post-merge run.

The T-03 WMS customer synchronization suite passed 21 local tests. T-17 contract
coverage is separate from application adoption. Six proposed routes still need
producer and consumer verification. The T-13 and T-14 follow-up shares Ledger and
Pulse query readers and six apps' spinner rendering. The app wrappers retain their
own validation errors and CSS class merging. Local package tests passed 77 in auth
and 157 in UI with seven auth database cases skipped. No hosted UI verification
or task closure is claimed.

## V-032 Delivery and invoice evidence

December 20, 2026. [CI run 50671882410](https://github.com/KitStak/kitstak-platform/actions/runs/50671882410) used the same source tree as c331dc309. The results below apply to the tested scenarios. No whole matrix requirement changes status.

| Task | Evidence                                                                                                                                                            | What the tests establish                                                                                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T-04 | [Projects](https://github.com/KitStak/kitstak-platform/actions/runs/50671882410/job/156357568508) · 14 integration tests                                            | Expired claims can be recovered. Late owners cannot acknowledge a successor’s work or extend a retry.                                                                            |
| T-04 | [Pulse](https://github.com/KitStak/kitstak-platform/actions/runs/50671882410/job/156357568539) · 34 Crew sync tests, eight Crew/WMS tests and 18 bridge-event tests | Job labor allocation is optional. Paid hours survive reconciliation. The bridge rejects stale leases.                                                                            |
| T-04 | [Portal](https://github.com/KitStak/kitstak-platform/actions/runs/50671882410/job/156357568559) · six recovery tests                                                | Projects, Ledger and Pulse can retry a specific parked generation once and record the operator. Stale forms cannot requeue a newer generation.                                   |
| T-24 | [Ledger](https://github.com/KitStak/kitstak-platform/actions/runs/50671882410/job/156357568324) · six invoice header tests                                          | Existing issued copies survive customer edits. A reissue can capture new details. Drafts still read current data. Imports and repeat backfills are covered.                      |
| T-17 | [Workflow tests](../../packages/platform/events/test/workflows.test.ts) · 14 tests                                                                                  | The contract tests check scope, fan-out and retry isolation. The [registry](../../packages/contracts/src/events/registry.ts) distinguishes proposed routes from active dispatch. |

The remaining six event types cover work order release, production completion, inventory receipt, shipment confirmation, time approval and invoice payment. No application call to the generic workflow publisher was present in this revision. Existing bridges may already deliver related effects. Test each route alongside its current bridge before enabling it.

## V-031 Organization audit history

December 18, 2026. T-12 covers CORE-12, DB-06 and DYN-28. Independent closure review by `closure12`.

- [PR 418](https://github.com/KitStak/kitstak-platform/pull/418) at `a7a4146d` merged as `1005f974`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50207345894).
- [PR 419](https://github.com/KitStak/kitstak-platform/pull/419) at `71bae040` merged as `68499dec`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50215090705).
- [PR 422](https://github.com/KitStak/kitstak-platform/pull/422) at `e9984d40` merged as `146b374a`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50219757352).
- [PR 423](https://github.com/KitStak/kitstak-platform/pull/423) at `698bf2ac` merged as `46e5f750`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50213748538).
- [PR 424](https://github.com/KitStak/kitstak-platform/pull/424) at `937e0a32` merged as `4c2fd9dc`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50232202868).

The seven protected Preview apps passed sign-in and page checks on `937e0a32`, identical to `4c2fd9dc`.
The earlier Portal Preview showed empty history to an owner and admin and hid it from a viewer.
[Preview migrations 0060 through 0062](https://github.com/KitStak/kitstak-platform/actions/runs/50238817230) awaited GitHub approval at 06:53 UTC.
Hosted event writer verification was still pending at that check. Production stays on hold.

Under DIRECTIVE §5.1, Chromium ran the merged application against an isolated PostgreSQL database with
all four migrations. The owner saw two real sign-ins and a viewer denial in the Portal timeline.
The refused update returned 403 and left the organization unchanged. The viewer saw a streamed missing-page
screen with HTTP 200 and no history. See `T-12/local-final`. ADR-029 records the accepted PR-8 limitation
under §6.6 and §6.7. Repeated refusals are sampled and unverified targets remain unattributed.
Portal restricts history by organization, role, scope, source plan and grants. Local restricted service tests exercised
all seven organization boundaries, rollback, tenant separation, redaction, unknown actors and immutable records.
See the private evidence archive under `T-12`, including the Portal role captures and token budget tests.

Core keeps new events from existing activity, security and billing streams alongside membership, access and token
events. Entries identify source, time, organization, known actor, operation, subject and available field names.
No historical backfill or request bodies. An unknown actor stays empty. Unverified workspaces receive no event.
Successful token authentication summaries are best effort, at most once per minute per token. Successful writes
keep transactional records. The database admits six permission refusals and six other failed outcomes per token
per rolling minute across services under the default read committed isolation. Successful dry runs have a separate
limit of 60 per token and 12 per app and action within that total per rolling minute. Repeated permission denials are
limited to six per verified actor, workspace and source per rolling minute. Concurrent attempts can be skipped
when another denial holds the same lock. Logging failures preserve the refusal. Apply migrations through 0062 and refresh
service grants before any future rollout. Production remains on hold.

## V-030 Subscription configurations

Matrix rows with their proof here: MOD-01, MOD-02, MOD-04, MAINT-05, MAINT-08, CFG-01, CFG-02, CFG-03, CFG-04, CFG-05, CFG-06, CFG-07, CFG-08, ACC-01. The note of each row holds the detail that this entry does not spell out.

December 18, 2026. T-07. [CI on `4c2fd9dc`](https://github.com/KitStak/kitstak-platform/actions/runs/50238751981). See the [evidence index](evidence/subscription-configurations/T-07.md).
[PR 410](https://github.com/KitStak/kitstak-platform/pull/410) at `f18c909c` merged as `0cbae451`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50200749507).
[PR 411](https://github.com/KitStak/kitstak-platform/pull/411) at `c9c8b381` merged as `b57f18d2`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50211448897).
[PR 412](https://github.com/KitStak/kitstak-platform/pull/412) at `a3943678` merged as `8db9fc2e`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50201687176).
[PR 413](https://github.com/KitStak/kitstak-platform/pull/413) at `732426d4` merged as `f579f9ed`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50204128096).
[PR 414](https://github.com/KitStak/kitstak-platform/pull/414) at `ccfb69a1` merged as `9626cd2d`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50203997114).
[PR 415](https://github.com/KitStak/kitstak-platform/pull/415) at `4592233b` merged as `0fb3eddc`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50204833957).
[PR 416](https://github.com/KitStak/kitstak-platform/pull/416) at `890ba7f1` merged as `7e8d954d`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50212833661).
[PR 417](https://github.com/KitStak/kitstak-platform/pull/417) at `f83c4d7e` merged as `2b801c57`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50206980012).
[PR 420](https://github.com/KitStak/kitstak-platform/pull/420) at `92693a63` merged as `ebd2c12f`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50210247961).
[PR 421](https://github.com/KitStak/kitstak-platform/pull/421) at `6fabec95` merged as `29e402a1`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50216831318).

- Both permission readers agreed across seven apps and 98 configurations. Each covers the 64 app sets,
  22 mixed plans, six view-only and six locked overlays. No mismatches or expected failures remained.
- Portal tests exercised 729 plan vectors. Real searches tested inclusion, scoped exclusions and hints.
  The browser suite verified 19 app sets for owners, viewers and custom roles. Its 560 screenshots
  include additional plan states, navigation and five paired workflows. These checks sample routes.
- Review found stale linked records and financial figures. Projects now checks CRM references in the write
  transaction and matches Pulse access and month before displaying a comparison. Follow-up checks covered
  denied reads, hidden money and cached selections. ADR-017 records the refusal rules.
- Protected Preview used synthetic accounts across seven apps before (`2b0c5606`) and after
  (`96135919`, same tree as `4c2fd9dc`). CI and isolated databases exercised plan changes.
  Independent review included `reviewc` on the browser evidence and `closure07` on closure.
  Production enforcement stays with T-27.

## V-029 Package boundaries

Matrix rows with their proof here: MAINT-05, with V-030.

December 18, 2026. T-22, MAINT-09. [PR 409](https://github.com/KitStak/kitstak-platform/pull/409) at `34a1d0af` merged as `c92994bf`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50200610524).
See the [boundary checks](evidence/platform-core/T-22.md). The uncached package lint job enforces the rules.
Thirteen before and after cases cover denied dependencies, valid imports, per-table limits and stale entries.
The scan covered 8,037 files. Review by `review22` caught an unchecked import from Core into a bridge.
The corrected check rejects that edge. The tool cannot resolve computed SQL or arbitrary runtime aliases.

## V-028 Sibling access

December 17, 2026. T-05 under DIRECTIVE §6.6.
[PR 403](https://github.com/KitStak/kitstak-platform/pull/403) at `4255f2e1` merged as `a3c65c58`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50169561297).
[PR 404](https://github.com/KitStak/kitstak-platform/pull/404) at `d205684c` merged as `df83e932`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50171189229).
[PR 405](https://github.com/KitStak/kitstak-platform/pull/405) at `65d8c7f6` merged as `61cf5b57`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50170173649).
[PR 406](https://github.com/KitStak/kitstak-platform/pull/406) at `1bd51b14` merged as `7b18c744`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50168607107).
[PR 407](https://github.com/KitStak/kitstak-platform/pull/407) at `d55bffe9` merged as `02fd1a67`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50170874400).

- MOD-03 and MOD-05. Full access permits operations within the person's permissions. View-only
  access retains displays but prevents writes. Locked and missing providers hide live integrations.
  Crew, Projects and Pulse check the provider's readiness before their own table requirements.
  Portal setup respects app switches. A warehouse slug alone cannot unlock steps.
- LIFE-03. Stored history survives removal. Program billing respects Pulse access when linking a job.
  Ledger checks the same workspace, program and live job immediately before drafting. This
  preflight does not lock both apps. The Ledger action now accepts valid billing periods. Pulse imports respect job source restrictions.
- EVT-05. OR-101 applies to writes to the destination. Under T-23 a WMS status change now publishes
  to Core. D5 holds view-only deliveries up to 30 days and skips locked recipients. Delivery requires full
  access. The Portal sweep marks up to 500 due receipts per workspace and consumer in each pass,
  including retries and requeued work. The 30 days start at the first hold. Parked work stays parked.
  An unsuccessful access lookup cannot authorize a write.
- AF-53. The standalone MCP tool checks the current plan, capability settings and warehouse registration.
  Its isolated tests include 291 comparisons with the Core rules. Existing operators must apply the
  [read-only role grant](../../tools/kitstak-mcp/sql/readonly-role.sql) before upgrading. No hosted grants changed.
- Protected Preview verified licensed paths before (`bac2ad91`, the `1b43ed43` tree), on affected app branches,
  and across all seven apps on `58f04c3a` with the six changes together. The Pulse fixtures now include
  the warehouse table required by the provider. The 19 focused checks passed after this correction. Local synthetic workspaces exercised restricted states.
  Independent reviews by `audit0001` and `auditent01` covered the rule, the destination checks and tenant binding.
  The all-configuration end-to-end gate stays with T-07. Production activation remains with T-27.

## V-027 Authorization

December 17, 2026. T-02. [PR 402](https://github.com/KitStak/kitstak-platform/pull/402) at `db2997e2` merged as `2c32c1bc`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50169512905).

- AZ-16. A WMS editor can assign only client access they hold. The original scoped editor could
  assign an unrelated client or all clients. The same requests now return 403 without changing the
  database. The local name-only edit returned 200. WMS and Core names agreed, and the existing
  client, warehouse and role links were unchanged. The edit cannot change sign-in details.
  Scope, permission delegation and separation-of-duties tests cover AF-07 and AF-26.
- AF-24. Synthetic CRM logo and photo reads returned 200 within the organization and 404 outside it.
  AF-27. Ledger collections verifies promise invoice IDs using a parameterized query. A local
  browser test rejected an excessive amount without an insert and saved one promise for both selected invoices.
- AF-25. Members can issue tokens within their own authority under the recorded owner decision.
  A second member could not see the first member's token. A multi-role administrator revoked it.
  Organization-wide token and sign-in auditing remains under T-12 (CORE-12).
- The 226 focused tests passed. The independent reviewers were `audit0001` and `auditent01`. The evidence ZIP includes filtered
  test output, local browser captures and protected Preview checks. Retain `KitStak-T02-T05-evidence.zip`
  for 12 months under ADR-023. Production remained on hold.

## V-026 Entitlement enforcement

December 17, 2026. T-01. [PR 398](https://github.com/KitStak/kitstak-platform/pull/398) at `4b65dc48` merged as `2332464e`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50122910131).
See the [activation plan](ENTITLEMENT_ACTIVATION.md). Enforcement in production remains off.

- CORE-06, DYN-01 and DYN-11. Only an explicit allow-all value bypasses billing. In a hosted
  environment an organization can still disable an app. A failed access check denies scheduled work.
  For AF-70 and AF-71, `write.db.test.ts` confirms that staff revocation survives gateway sync and
  `read.test.ts` confirms view-only access for past-due subscriptions without a period end.
- DYN-22, DYN-24 and EVT-05. CRM notification, past-due and webhook tests exercise held work.
  Pulse skips background imports below full access. WMS skips unregistered warehouses and limits job
  repairs to the authorized scope. A read-only callback cannot connect a store.
- LIFE-02. The synthetic CRM owner on a local production build could read in view-only mode. Writes
  returned 402. Locked access refused both reads and writes. Full access restored reads and request validation.
  For AF-62 through AF-65, the Projects sweep and notification mail, Crew tick, kiosk and agency access,
  and CRM webhook suites passed on the final revision. Shopify exchange tests used a mock.
- AZ-04. A signed-in owner opened Portal and six licensed products in protected Preview before, during
  and after branch-only enforcement. The branch overrides were removed. All other switch records matched
  the starting inventory. No subscription, production switch or billing provider changed.
- Independent review by `audit0001` and `auditent01` found two further WMS read paths. Both have
  regression coverage. The evidence bundle includes the initial failures, fixes and before and after screens.
- Scope under DIRECTIVE §6.6. The roadmap separates T-02 authorization and T-05 sibling behavior
  (EVT-05) from T-01. ADR-026 reserves production activation (AZ-04, AF-01) for owner approval under T-27.
  Both shared rows remain partial. This verification covers only the T-01 controls.

## V-025 Verification harness

Matrix rows with their proof here: ACC-03. The note of each row holds the detail that this entry does not spell out.

December 17, 2026. T-00. [PR 397](https://github.com/KitStak/kitstak-platform/pull/397) at `a53c49fe` merged as `beef9852`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50123250922).
[PR 399](https://github.com/KitStak/kitstak-platform/pull/399) at `6396cb95` merged as `e49c87d3`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50126055629). See the [evidence index](evidence/platform-core/T-00.md).

- PROC-02. The baseline CLI refused Crew and Ledger. Seventeen workspace manifests omitted one or
  more commands. A clean package run exposed a stale count of 40 capabilities after quote handoff became
  available to 16 app sets. Independent checks now expect 41 and rerun when the registry changes.
- ACC-02 through ACC-04. Disposable PostgreSQL fixtures were read back for all 98 named configurations and
  six lifecycle cases. Playwright captured owner, viewer and custom reader access in integrated mode plus
  standalone owner access for Portal, CRM, WMS, Projects, Pulse, Crew and Ledger. Portal also showed the role
  assignments. Stored custom grants matched the expected permission sets. Crew and Ledger each had two
  routes captured in light and dark mode on desktop and phone.
- ACC-07. CI built all seven applications and web. Scoped lint, type checks, tests and the workspace
  inventory passed. Shared TypeScript packages ship as source and compile in the consuming builds.
  The seven screen artifacts include 29 authenticated captures and their manifests.
  In PR 397 the first Projects comparison stopped during view-only testing. A retry on the same revision
  passed all 2,184 comparisons across full, view-only and locked access.
- [PR 401](https://github.com/KitStak/kitstak-platform/pull/401) at `655c2966` merged as `0cc34b7a` after
  [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50137730288). A test misread compressed
  PDF content when its last byte was a carriage return. The shared test reader now decodes page streams.
  The Ledger invoice flow passed in both themes on desktop and phone using local synthetic data.
  The A6 property tests keep all seeded cases with a 30-second suite allowance. An earlier Pulse
  comparison also stopped without a result. Interrupted requests now report a limited diagnostic.
  The original interruptions have no confirmed cause. The final Projects and Pulse comparisons passed.
- Independent reviews by `audit0001` and `auditent01` led to safer browser errors, final route checks,
  standalone Portal handling and custom grant verification. The CI runs linked above carry the job logs.
  Both task evidence sets are also delivered in `KitStak-T00-T01-evidence.zip` with the handoff.
  The owner will retain the workspace ZIP through December 17, 2027 under ADR-023. The hosted
  captures expire on March 17, 2027.

## V-024 Cross-application workflows

December 17, 2026. T-11 under DIRECTIVE §6.6. [PR 395](https://github.com/KitStak/kitstak-platform/pull/395) at `262de9cf` merged as `da77aa67`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50092725037).
[Preview provisioning](https://github.com/KitStak/kitstak-platform/actions/runs/50093963838) applied the reviewed revision through the workflow enabled by [PR 393](https://github.com/KitStak/kitstak-platform/pull/393).

The independent reviewers were `review1109` and `second1109`. The latter checked the final evidence.
Playwright used protected destinations on the same revision with separate sessions. Creation used the
Projects server action for the build and authenticated WMS endpoints for the orders. The screenshot
bundle includes the browser captures, filtered test results and CI receipts.

- DATA-05 and ACC-05. Playwright matched one customer across the approved 57250-cent CRM quote, QJ1,
  QA16-WO-1 and Pulse J-1006. The separate Kestrel fixture covered new records.
- DOM-02 and FB-07. The disabled shipment request returned 400. After opt-in, CRM approved and exported
  the 285000-cent quote. Projects created a private project and reopened it on replay. WMS rejected
  empty lines, created one order (201), rejected a duplicate (400) and returned the same order and price.
  A browser timeout during cleanup required a fresh Portal session to restore and verify both switches.
  Another run returned the existing records and verified both switches were off after reload.
- DOM-03. Projects requested a one-unit build using QA16-KIT. WMS rejected two units, accepted one,
  rejected the duplicate and returned the same work order to Projects on replay.
- DATA-06. For the four T-11 paths, quote conversion checks the source revision, WMS writes the audit
  and source link in the order transaction, and Crew retains the approval and reopening history.
  The [order request test](../../packages/db/src/order-requests.db.test.ts) covers rollback and concurrent retries.
- DB-10. The combined branch passed 52 Ledger tests in `posting.test.ts` and `bank.db.test.ts` against
  a local database, including balance and reversal checks. See V-020 for posting controls.
  Order lines and totals retain integer cents for deal orders. Independent review found
  a carrier rounding issue and cost aliases needing redaction. Migration and reversal were exercised locally.
  Native package records outside this path retain their existing storage.
- Reopening a synthetic Crew hour reduced Pulse labor from 4000 to 2000 cents. Reapproval restored
  4000 cents. Two more syncs preserved that amount. A fresh session verified automatic sync was off.
  The screenshots cover synthetic data. No payroll export, shipment dispatch or production release.

## V-023 Application capabilities

Matrix rows with their proof here: CAP-02, CAP-03. The note of each row holds the detail that this entry does not spell out.

December 17, 2026. T-09 under DIRECTIVE §6.6. [PR 394](https://github.com/KitStak/kitstak-platform/pull/394) at `2e1b502d` merged as `df3dadaf`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50093066372).

- Two independent review agents (`review1109` and `second1109`) checked access and configuration changes.
  See the [hosted reviews](https://github.com/KitStak/kitstak-platform/pull/394#issuecomment-7811647022).
- CORE-08, CORE-09, DYN-02 and CAP-01 through CAP-04. Core resolves all six access layers. Registry tests
  exercise 729 entitlement vectors. Hosted configuration tests and role checks cover the application gates.
  Lint checks local bypasses. The [rollout instructions](T09_ROLLOUT.md) describe organization overrides.
- Review exposed invalid organization time zones that could prevent Ledger setup. Tests cover the fallback,
  existing books, configured currency and thresholds. Portal tests disable and restore token management.
- MAINT-04. The 1099-NEC threshold remains provisional pending accountant review under ADR-021.
  DIRECTIVE §6.6 explicitly accepts that limitation for T-09. The verified requirement covers configurability.
- Protected Preview screenshots cover owner access across seven apps, the Portal launcher and the Ledger
  report. The guest saw the access request screen instead of the report. One Crew request returned 500 when
  Preview reached its database connection limit. [Crew logs](https://vercel.com/kitstakllc/crew/7TtNThm2g7raz2JZT81zFcMtxPqk/logs)
  for request `tw2vv-1797522812648-9b3b24989026` at 15:53:33 UTC reported reserved connection slots.
  A separate run returned 200. This verifies access in isolation. Concurrent capacity remains unverified.

## V-022 Tenant isolation

December 17, 2026. T-06 under DIRECTIVE §6.6. [PR 388](https://github.com/KitStak/kitstak-platform/pull/388)
at `78a71de6` merged as `bb54d4df`. [CI](https://github.com/KitStak/kitstak-platform/actions/runs/50066571810) and the
[protected Preview guard run](https://github.com/KitStak/kitstak-platform/actions/runs/50066649548) cover the [cutover procedure](../../deploy/tenant-guards/cutover.md).

- CORE-05, CFG-09. Portal, CRM, Projects, Pulse, Crew, Ledger and WMS use separate restricted service
  logins in Preview. [Run 49978822319](https://github.com/KitStak/kitstak-platform/actions/runs/49978822319)
  retained Portal and verified both connection modes for the other six. The runtime checks reject owner logins.
- AZ-18, DB-01. Row-level policies cover organization tables and WMS selects a tenant schema through a verified
  warehouse mapping. Four historical Preview relations remain inaccessible. Unknown tables stop provisioning.
- AZ-19, ACC-06. CI exercises reads, writes and reassignment under restricted logins and checks connection
  reuse. Independent review found missing actor context during workspace selection and invitation management.
  On Preview `c7aae358` a valid Portal switch returned 403 and cleared the session workspace. With the fix
  each synthetic owner could list and select their own workspace. Both directions of the foreign read and
  switch were denied across all seven Previews. Invitation delivery tests use local fixtures without sending mail.
- At `78a71de6`, all 14 synthetic sessions retained the original workspace after denial. All 28 foreign
  read and switch attempts returned 403. Three applications were retried after the shared sign-in rate limit.
  The approved guard run applied all eight scripts and preserved the existing seven service logins.
- Local PostgreSQL reproduced two cleanup failures before the final patch. Blocking sign-in now revokes
  tokens for the blocked account only. Removing a CRM billing manager invalidates the organization's
  billing cache. All ten service tests passed after the fix. The combined local run passed 18 database,
  seven authentication and two billing tests plus 12 delivery and connection tests and 27 event tests.
- Private evidence includes `T-06/restricted.txt`, `T-06/switch-before.png`, `T-06/switch.txt`,
  `T-06/organization.png` and `T-06/checks-78a71de6.txt`. Production remains on hold under §6.10.

## V-021 Event contracts

December 17, 2026. T-23 verified for EVT-01 through EVT-03 under DIRECTIVE §6.6.
[PR 387](https://github.com/KitStak/kitstak-platform/pull/387) at `a7c1f90d` merged as `cf68199e`.
[CI](https://github.com/KitStak/kitstak-platform/actions/runs/49946334238) passed the application, contracts,
events, database, configuration and role tests. The [flow inventory](INTEGRATION_MATRIX.md#8-t-23-implementation-supplement)
maps versioned signals and source-change receipts to their consumers. A synchronous request retains its own
authorization and response. The receipt records a change and never repeats the command.

- EVT-01. The registry and feed tests check source registration, routing and versioned payloads.
- EVT-02. The database tests cover rollback, including a bill change visible inside its transaction and absent after rollback.
- EVT-03. Replay covers registered destinations, deduplication, leases, delayed retries and parked work.
  Local Chromium verified a parked delivery after five failures, one operator retry, one actor audit and zero remaining attempts on the reset counter.
- Independent review found gaps in worker discovery, acknowledgment and bill assertions. The fixes include
  checking the pending export payload, source and bill ID. All 16 affected WMS fixture tests passed.
  The integrated local run at `591bea55` passed 12 database and 27 event tests and seven bidirectional isolation checks.
- Protected Preview at `5e2187e9` verified sign-in, authenticated access and sign-out for seven applications.
  Portal rendered App deliveries. Only four WMS test files changed afterward. WMS passed the same smoke check
  at `a7c1f90d`. Persistence and recovery evidence comes from disposable PostgreSQL and CI.
  The private evidence bundle includes `T-23/preview.png`, `T-23/recovery-before.png`, `T-23/recovery-after.png`,
  `T-23/checks-a7c1f90d.txt` and `verification.txt`.
- Keep legacy drains for existing rows and the Pulse internal program note. Deployment, migration of hosted
  databases and production activation are separate. EVT-04 and EVT-05 retain their own task assignments.

## V-018 Integrated Preview

December 16, 2026. Protected Preview of main `76860b38`. The daily run used ten synthetic identities across Portal,
CRM, Projects, Pulse, Crew, Ledger and WMS. All 70 sessions verified identity, active organization and sign-out.
These checks distinguish successful sign-in from permission to read a resource. They sample application behavior.
Production deployment and reader activation remain on hold.
See [T-10](#v-019-canonical-entities) and [T-08](#v-020-central-authorization) for task decisions.
The private evidence bundle uses paths relative to its root. It contains synthetic account screens and redacted test results.

| Change                                                                             | Reviewed head | Hosted checks                                                              |
| ---------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------- |
| [378](https://github.com/KitStak/kitstak-platform/pull/378) · Entity ownership     | `b1093c0f`    | [CI](https://github.com/KitStak/kitstak-platform/actions/runs/49806892486) |
| [379](https://github.com/KitStak/kitstak-platform/pull/379) · Core permissions     | `371e22d0`    | [CI](https://github.com/KitStak/kitstak-platform/actions/runs/49882746310) |
| [380](https://github.com/KitStak/kitstak-platform/pull/380) · CRM read adapter     | `6167c084`    | [CI](https://github.com/KitStak/kitstak-platform/actions/runs/49884272007) |
| [381](https://github.com/KitStak/kitstak-platform/pull/381) · Customer scope       | `5114de56`    | [CI](https://github.com/KitStak/kitstak-platform/actions/runs/49887286419) |
| [382](https://github.com/KitStak/kitstak-platform/pull/382) · Search and approvals | `5a399810`    | [CI](https://github.com/KitStak/kitstak-platform/actions/runs/49888179440) |

The first two post-merge CI attempts on `76860b38` failed to start the database containers.
[PR 383](https://github.com/KitStak/kitstak-platform/pull/383) uses the PostgreSQL 16 Docker Official Image
on ECR Public. All 20 services initialized in the [replacement run](https://github.com/KitStak/kitstak-platform/actions/runs/49900093125).
The workflow change leaves the application source, database settings and tests unchanged.

## V-019 Canonical entities

Matrix rows with their proof here: DATA-02, DATA-03, DATA-04, DATA-08, CORE-11, CORE-13, MAINT-01, ME-02, ME-03, ME-04, ME-05, ME-06, ME-07, ME-08, ME-09, DOM-04, DOM-05, DOM-07, DOM-08, DB-02, DB-03, DB-04. The note of each row holds the detail that this entry does not spell out.

December 16, 2026. T-10. [Integrated run and PRs](#v-018-integrated-preview).
The [task evidence](evidence/cross-application/T-10.md) covers registry writers, link integrity and recovery.
Independent reviewers checked the adapter boundary and the signed-in Pulse screens. Crew owns worked hours
while active. Pulse keeps reporting and costing and disables timekeeping kiosk, manual punches and punch imports.
The Portal deployment declared the cleanup job every ten minutes. Local tests verified orphan selection,
rollback and committed counts. The Preview check inspected the schedule without invoking it.

WMS Preview restored a synthetic customer under its original code and ID. Renaming a supplier retained its Core
identity and local alias and advanced the revision once. The two fixtures remain in Preview. The accepted ME-10
to ME-12 exceptions cover 22 services, three Crew people and five documents. No links were guessed.
Projects and Pulse use scoped CRM projections. Some consumers still interpret projected JSON. The T-10 decision
on planning and execution leaves work order creation with T-11.

Evidence files include `ci-http/entity-restore.png`, `ci-http/devices.png`, `ci-http/labor.png`
and `ci-http/crm-reader-proof.png`. The first and last capture technical results.

## V-020 Central authorization

Matrix rows with their proof here: CORE-02, CORE-03, CORE-04, CORE-07, CORE-10, CORE-18, DYN-03, DYN-04, DYN-05, DYN-06, DYN-15, DYN-17, DYN-20, DYN-26, AZ-01, AZ-02, AZ-05, AZ-06, AZ-07, AZ-08, AZ-09, AZ-11, AZ-12, AZ-13, AZ-14, AZ-15, AZ-17, AZ-20. The note of each row holds the detail that this entry does not spell out.

December 16, 2026. T-08. [Integrated run and PRs](#v-018-integrated-preview).
At `371e22d0`, both assignment readers agreed across 98 configurations, with 5,111 passing and 1,651 inapplicable
checks each. The 10,507 HTTP pairs matched the approved results. Four allowed status changes cover Pulse directory
and WMS customer access, and two cases filter Pulse import summaries. The manifest exercises 478 methods.
The static inventory classifies 1,290. Projects used scoped records without an HTTP exception.

Protected Preview at `5114de56` showed 31 inventory rows across two customers, one row belonging to the assigned
customer and 31 rows after restoration. The same account's customer picker returned 200, 403 and 200.
The Pulse supervisor received four history summaries and three new import choices with Crew active. There were
no past batches. Both temporary roles and their scopes were restored. Projects showed four owner automations and
none for the guest. Database fixtures separately checked individual relationships.

Reviewers identified missing customer filters on inventory and totals, a warehouse history regression and shared
lookup handling. The fixes and regression tests include unassigned supply, mixed sales and purchase orders,
kit demand, deleted history, VAS catalogs and Portal lookup predicates. Both readers reject unrelated and
unassigned customers. Ledger approval tests verify one posting, refusal on replay and denial for a submitter.

The ten field groups in the permission registry have populated search and applicable response and export tests.
Search omits denied fields. Some exports reject the request. Ledger balances use a bridge with no standalone
export. A balance denial hid totals and left invoices and CSV readable until money access was denied.
Local domain fixtures and controlled route tests supplement the signed-in checks. Database policies, wider
capability adoption and facility conversion remain under T-06, T-09 and T-15 respectively.

The bundle contains `ci-http/main/live-main.png`, `ci-http/main/live-restrictions.png`
and signed-in screens under `ci-http/integrated/`, including `operator.png`, `warehouse.png`
and `pulse-supervisor.png`. See `ci-http/workfields.md` and `ci-http/moneyfields.md` for field checks.

## V-017 Restricted lists and workflow delivery

December 14, 2026. [PR 375](https://github.com/KitStak/kitstak-platform/pull/375)
and [CI on e62eb511](https://github.com/KitStak/kitstak-platform/actions/runs/49416080524).
Preview only. The independent V-016 recovery checks remain complete.

### T-06 and T-09

Two branch-only sensitive settings connected GET /api/v1/crm/boards and GET
/api/v1/projects to separate login roles. CRM can select boards, items, columns,
board_members, workspaces and workspace_members. Projects can select projects,
tasks, statuses, project_members and favorites. Neither has DML in crm or pm.
The list queries require session and effective user equality, active RLS, read
grants, no table writes, a transaction-local UUID scope and a read-only transaction.
The temporary login passwords expire December 16 at 00:00 UTC. This branch
requires fresh credentials after that. Production has no activation.

The initial protected build 854374f6 returned 500 on allowed lists. The client
could not verify the pool certificate. Added the public Supabase root with full
certificate and hostname checks. On e62eb511 Playwright tested the Projects
and CRM routes on projects-nrk8wooe7 and crm-jwdcuv4kl (kitstakllc.vercel.app).
Owner, Viewer and Isolation received 200 on both lists. Projects returned 2, 2
and 0 respectively. CRM Viewer saw the admin denial at 1280 and 390 pixels.
Separately the reader roles passed 44 database comparisons across 11 tables
and two QA organizations plus missing and unknown scopes. Sixteen cases had
rows. Test role memberships for the operator rolled back.

This covers two authenticated list routes only. Other reads, writes, authentication,
background jobs and service grants still require migration. No claim of full
field-level permission coverage.

### T-10 and T-11

The Projects kit save now checks the kit flag, unique customer mapping, matching
warehouse product, organization and current variant revision. Cache labels come
from Core. The initial CI seed passed only a WMS ID. The fixture now resolves
a unique matched Core kit and customer first. The QJ1 kit endpoint returned
200 and not_linked to Owner and Viewer, and 404 to Isolation. The CRM won deal
returned canOrder true for Owner and false for Viewer. Order replay returned
200 for Owner and 403 for Viewer. Isolation read returned 404. Database readback
found one completed deal request after the replay.

The initial picker attempt timed out before saving. Retried after the page loaded
on the same build. Playwright opened QJ1 as Owner and saw exactly QA16-KIT.
QA16-UNIT, a loose part belonging to the same customer, was absent. Linking
returned 200 and the independent variants API reported the expected SKU.
After reload, unlinking returned 200. The API and database confirmed both kit
IDs were null again and zero uses_kit edges remained. The synthetic variant
advanced from version 1 to 3. The two audit actions are intentional.

### T-23

All seven workflow schemas now have shared publication and transactional delivery
functions separate from billing. [Event tests](https://github.com/KitStak/kitstak-platform/actions/runs/49416080524/job/152104037123)
passed 17/17, including 14 workflow cases. Each family tested a duplicate,
conflicting replay, missing permission, foreign workspace, handler rollback,
retry and independent delivery to each destination. An isolated Preview SQL
rehearsal ran the generated inserts twice and executed the lease and completion
SQL for 19 destinations. Seven events, 19 completed deliveries, zero events left
after rollback. No native downstream business handler ran in that SQL rehearsal.
Source app integration, per-destination business effects and sustained scheduling
remain open.

Core 0039 adds the destination to the audit trail. Applied in Preview only.
The Portal action rechecks the active organization, owner or admin membership and
failure generation. It accepts only registered kind, source and consumer combinations.
The generated update SQL was rehearsed in a rollback transaction for a synthetic
deal.won event. A request for Ledger and two for Projects reset only Projects.
One audit record kept five attempts. WMS and the deliberately invalid Ledger
destination stayed parked. This rehearsal used a synthetic organization owner
for the audit column and tested the update independently of the Portal form.

On b1a741cd the protected Portal at portal-m3nlqsovq-kitstakllc.vercel.app
displayed two parked destinations to the Isolation owner at both 1280 and 390
pixels. The other organization's Owner saw neither record. Viewer saw no
delivery heading or control. After retrying Projects and reloading, only WMS
remained parked. Database readback confirmed zero attempts for Projects, five
for WMS and one Projects audit. Removed the synthetic event and confirmed
zero event or delivery rows left for that ID. Retained the audit. Neither
business handler ran.

The original 854374f6 browser run sampled 70 sessions across seven applications.
All retained identity. Sixteen directory calls failed certificate validation as
described above. A separate readback matched two distinct Crew job references
(December 1 and 8) to Pulse job statistics of 2.00 hours and 4,000 cents labor
and total cost. No new time, payroll or financial action.

Review follow-up. Changing the Core kit alone now clears the old warehouse
product ID and its uses_kit edge in the same transaction. A replacement supplied
explicitly must still match. See kit-picker.db.test.ts for the paired-link case.
The earlier browser check exercised an initially unlinked variant.

### T-13 and T-14

Crew, Ledger, Projects and Pulse share JSON body validation and toast positioning.
Three also share the boolean query parser. All four type checks and 12 shared
request guard tests passed locally. The Projects variants page fit 1280 and 390
pixels. View-only coverage in the other modules and remaining adapters are open.

## V-016 Recovery and tenant drills

December 14, 2026. [Recovery evidence](RECOVERY_GATE.md#december-14-2026-completed-drills)
records the owner's completed database, offline Storage and scoped isolation drills,
independent of PR 374. All 905 tables and 57 files matched. The owner reported 94
deployment and environment tests passing. Production unchanged.

Separately on Preview, 14 rollback-only write checks passed against CRM workspaces
and Projects projects using synthetic rows under staged roles. Missing and foreign
scope inserts failed, local inserts passed, each update and delete affected only the
local row, and reassignment failed. Owner readback confirmed the other row unchanged.
The first Projects fixture exceeded the key length limit and was rolled back before
the corrected run. No persistent runtime grants.

Core 0038 now installs the bridge shape on fresh databases. Replayed it twice inside
a Preview rollback transaction. Both foreign keys remained validated. The CI matrix
also rehearses migration from the earlier bridge layout in a rollback transaction.
Local PGlite checks covered standalone Core with inserts blocked, later CRM installation,
repeat application, valid backfill, missing parents and a rejected cross-org update.

The initial WMS view-only test reached input validation with the normal billing override.
Retested on protected Preview `bb2739be` with the override disabled on this branch only.
Changed only the Isolation QA manual WMS entitlement from active to past due with no end
date. Purchase order GET returned 200 and an empty POST returned 402 PLAN_READ_ONLY.
The direct creation page showed the view-only screen at 390 pixels. The active Owner
control returned 200 and 400 VALIDATION respectively. No purchase order was created.
Restored active status and verified removal of the branch-specific override. This tests
one module, not natural trial expiry or the other applications.

## V-015 Preview isolation and order permissions

December 14, 2026. [PR 374](https://github.com/KitStak/kitstak-platform/pull/374).
WMS `9d58f0b9` and CRM `3a9ae674`. The latter changed only the CRM service and test.
Protected hosts redirected unauthenticated probes with 302. The two runtime pools
check the Preview project and transaction port. Each login used a secure cookie scoped
to its deployment. Production deployment, production data changes and recovery remain on hold.

### Database

- T-06. Preview migration `preview_scope_crm_item_links` applied the item link script
  followed by staging. Zero bridge rows before migration. Both composite keys validated.
  All 30 CRM and 52 Projects tables now have org keys and both workspace policies.
  With temporary SELECT grants under the staged roles, compare visible counts to owner
  counts for each Driftwood org and empty scope. Require zero foreign rows independently.
  All 246 comparisons passed, 46 with nonempty results. The remaining cases include empty
  tables. A separate check saw 948 scoped CRM items and 13 projects with zero unscoped reads.
  All test grants rolled back. This exercises SET LOCAL ROLE, not separate app logins.
- T-10. Provisions had one shared contact with an owner and current history version and
  one address with exactly one owner column and current history version. Isolation had
  neither. Neither org had customer links missing a same-org customer or board item.
  No historical merges or department assignments.
- T-23. Ran the three retention statements from `packages/db/src/delivery-operations.ts`
  in a repeatable-read rollback transaction on empty Isolation queues. For both quote
  approval and bill sent, 91-day completions expired. The exact 90-day boundary, parked,
  pending and incomplete second-consumer cases survived. Recovery history at 366 days
  expired, 365 survived. Post-rollback queues were empty. A separate rolled-back SQL
  replay of the quote requeue operation twice reset five attempts to zero and left
  one pending delivery and one audit record with the original count and matching actor.
  This tests SQL only. No scheduler activation, worker execution or financial document.

### Protected browser and API checks

- WMS. Playwright with Edge on `wms-oe24jmsbv-kitstakllc.vercel.app`. Owner, Admin,
  Warehouse, Manager and Isolation reached Dashboard, Inventory and Purchase orders.
  Viewer reached the locked screen on all three. No sampled foreign org markers.
  Four simultaneous reads each of users grid preferences, dashboard layout preferences,
  notifications and me per login yielded 80 HTTP 200 and 16 Viewer 403. No background
  401 during navigation. All six sign-outs returned 200 then me returned 401.
  Earlier `e1960348` passed the same checks without Manager. The original transient
  cause remains unconfirmed. A fresh database confirmation covers empty session reads
  without replaying a route or accepting stale credentials.
- T-09, T-10 and T-11. On `crm-1wxowy6ob-kitstakllc.vercel.app`, a synthetic won deal
  returned 200 to Viewer with canOrder false and POST returned 403. Isolation read
  returned 404. Owner saw canOrder true and POST returned the existing order. Database
  readback showed one request, one target and one matching edge. No new order or shipment.
  The first CRM build failed type checking. The fix keeps the matched customer ID internal.
- T-13 and T-14. CRM and WMS share the error field projection and forbidden screen.
  CRM Viewer admin denial was visible without horizontal overflow at 1280 and 390 pixels.
  Six WMS and two CRM screenshots retained locally outside Git. Active plans only.
  Local focused suites passed 36 WMS, 33 CRM, 21 UI and five error tests.
  See [PR checks](https://github.com/KitStak/kitstak-platform/pull/374/checks) for CI on the combined revision.

Release gates remain open for restricted runtime pools, full role and field coverage,
native entity adoption, opt-in workflow and money checks, remaining event routes,
sustained scheduling and live view-only plans. No production readiness claim.

## V-014 Protected Preview and navigation

December 14, 2026 · [#371](https://github.com/KitStak/kitstak-platform/pull/371) at `615f4139`
and [#372](https://github.com/KitStak/kitstak-platform/pull/372) at `0db290b4`.
Separate protected Preview builds. Recheck their combined main revision before any release.
Production and backup recovery are on hold.

### What changed

- T-06. The role inventory reports parent memberships, replication and column-only grants.
  A temporary UPDATE grant on org_id was visible even when table-level writes were zero.
  PostgreSQL passed all 20 matrix checks. Preview reported 248 scoped tables across five
  schemas, zero missing policies, zero column-only writes and zero parent memberships.
  CRM still has one unscoped table. The staged CRM and Projects roles have no table grants.
- T-09 and T-13. Each module API returned 200 for both QA orgs. Disabling six switches
  only for Driftwood Isolation QA returned 402 there and 200 in Driftwood Provisions.
  Removing the six inserted settings restored all twelve reads to 200 without another login.
  Four apps share an error body and five share the safe-method predicate. Signed-in users
  without eligible roles now receive 403 from the affected wrappers. Anonymous callers
  still receive 401. Review remaining endpoints separately.
- T-10 and T-11. Multiple, empty and malformed CRM account references no longer pick a first
  customer. The existing synthetic won deal returned 404 for the other org, allowed viewer
  read but refused viewer submission with 403, and returned the existing order URL for the owner.
  One matching order edge remained. No automatic historical assignment. Two Crew people still
  lack department codes in the three-person QA catalog.
- T-23. A regression test first observed a different quote being marked delivered under an
  existing receipt. After the fix the same quote replay succeeds, a conflicting one retries,
  and the accepted estimate has one receipt and no invoice. This is local PostgreSQL evidence.
  The dedicated Preview timer at `294104bd` returned 401 without authorization and 200 with
  authorization at 20:45 and 20:55 UTC. Both passes processed four orgs, failed zero and expired
  zero. All four success timestamps advanced. The test timer stopped after those passes.
- T-14. Crew and Ledger mount the shared view-only guard. Both owner and viewer saw the same
  12 Projects destinations in the desktop sidebar and mobile drawer. G H opened Home, Goals
  was searchable, and choosing Projects closed the drawer. Only the owner saw project creation
  in the sidebar and empty-query palette. These tests used active plans.

### Authentication and isolation

The first candidate at `c6917967` failed three session rechecks. WMS background
requests could erase the browser session on an unsuccessful internal session read.
WMS now denies that request without propagating the deletion. Explicit sign-out
returned 200, cleared the cookie and left the user signed out. A subsequent background
request returned 401. Four QA profiles completed 24 WMS transitions across Dashboard,
Receiving and Users, including expected forbidden screens. Three background reads
(Admin user grid, Owner dashboard layout and Warehouse notifications) still returned
401 without deleting sessions. Eight repeats per endpoint all returned 200. The
intermittent failures remain open.

On the final #371 revision, ten QA accounts across seven apps passed 70 sign-ins
and session rechecks after retries. Four Warehouse sign-ins hit rate limits, five
Admin sessions needed readback and WMS Owner needed a navigation retry. All 230
page responses returned 200, including access screens. A separate 220 API probes
returned 128 success, 64 forbidden and 28 not found. The first candidate had 22
unauthorized responses in that set. No sampled response contained the checked
foreign organization markers. These checks do not cover every permission or field.
Final Preview counts were zero Driftwood overrides, zero outstanding deliveries
and one matching order link.

### Still open

- T-06 and T-09. Scope the remaining CRM table and verify restricted runtime connections
  for CRM and Projects. Complete capability and field-level checks beyond module switches.
- T-10 and T-11. Complete native use of shared records and review unresolved mappings.
  Verify the remaining opt-in workflows and money conversions. Leave ambiguous records
  untouched and hold accountant-dependent policy decisions.
- T-23. Wire remaining contract-only events to producers and consumers. Verify retries,
  retention on eligible fixtures and sustained scheduling before activation.
- T-13 and T-14. Finish the remaining server adapters, shared forbidden screen and
  component migration. Check view-only plans separately.

## V-013 Source revisions and access review

December 14, 2026. [#368](https://github.com/KitStak/kitstak-platform/pull/368)
377075a8 used protected CRM and WMS Preview deployments. An owner requested a WMS
shipment order from a synthetic won deal. After an edit to that deal, WMS rejected
the old request with 400. A database read confirmed the request still had no target.
The isolation user got CRM 404. The owner obtained a new request. WMS rejected the
viewer with 403, accepted the owner with 201, and rejected replay with 400.
The completed request had one matching record link. QA22-REVISION remained open
with one unit ordered at zero price, none allocated and none shipped. No payment,
carrier call or production deployment. This exercises explicit handoff only.

On the same Preview revision, the Crew viewer saw the access request screen.
A Driftwood manager approved and locked a synthetic hour for December 1 on the
Nov 29 week. The source was a seeded day and segment, not a time clock test.
Pulse did not backfill that job line when automatic Crew hours were enabled later.
The owner reopened the test week. With automatic hours on, the manager approved it
again. After two syncs, exactly one live December 1 line showed 1.00 hour and
2000 cents. The existing December 8 hour remained separate. J-1006 showed USD 40.
The owner restored automatic hours to off. No payroll export or payment.

The read-only [preflight](../../deploy/tenant-guards/preflight.sql) now counts
tables outside UUID scope and checks applicable all-command policies. The staged
roles also require a restrictive policy. Preview reported 29 CRM and 52 Projects
scoped tables, all with both policies. Neither role had selectable or writable
tables. One CRM table still lacks the UUID scope after the rolled-back rehearsal.
All 53 Crew, 47 Pulse and 67 Ledger scoped tables had policies. Here writable means
schema usage and at least one table-level insert, update or delete privilege. This
inventory cannot establish row visibility or effective access through functions.

All 20 local configuration matrix package checks passed, including the 16 isolation
cases. An additional permissive policy in a rollback transaction did not widen
either staged role. The audit detected a deliberately removed restrictive policy and
reported zero missing again after savepoint rollback. The 24 CRM notification and Ledger bridge checks passed,
including view-only holds, delivery access failures and the past-due scan.
The 18 Projects drain, lease, notification and sweep checks passed. No live mail
was sent. Keep the production and accountant gates open.

## V-012 Protected workflow verification

December 14, 2026. Production deployment held. No financial transaction, customer
communication or inferred assignment. The production and Preview dashboards showed
healthy databases. A backup timestamp does not verify restoration.

- T-06 and T-10. [#364](https://github.com/KitStak/kitstak-platform/pull/364)
  3d38e513 passed 16 local isolation cases. A Preview transaction with zero existing
  CRM item links installed two foreign keys and two role policies and rolled back.
  See [tenant isolation](TENANT_ISOLATION.md) before enabling any grants.
- T-09 and T-11. [#365](https://github.com/KitStak/kitstak-platform/pull/365)
  106ad701 passed eight WMS authorization checks for CRM and Projects. Protected WMS
  Preview returned 400 for duplicate orderRequest and previous shipment request
  submissions by the owner and isolation account. Viewer received 403 twice.
  The owner list returned 200 and showed QA19-SHIP. QA22-REFUSE was absent.
  No new order was submitted successfully in this check.
- T-10. [#366](https://github.com/KitStak/kitstak-platform/pull/366)
  6ab787ff. Driftwood owner and admin saw one Pulse service, three Crew people and
  one Projects attachment. Two people lacked department codes. Isolation saw
  zero services, one person and zero attachments in its separate organization.
  The viewer saw the Portal 404 screen on both catalog and delivery pages
  (HTTP 200 with streamed error UI). No codes were assigned.
- T-23. #365 removed the unaudited recovery export. #366 separated pending and
  scheduled Ledger work from parked failures. Owner, admin and the separate
  organization's operator could open the queue. Three local event tests and three
  database tests passed across recovery, native codes and order requests.
- T-23 and T-11. Ten workflow contract tests cover six additional brief event
  types and deal.won.v1. [Contract definitions](../../packages/contracts/src/events/registry.ts)
  are deliberately separate from active bill routing. No new event consumer was enabled.
  A Crew aggregate uses site plus week as its identity and hundredths of hours.
  Monetary values use decimal strings for integer cents. Production completion
  currently lists only Ledger and Pulse pending confirmation of the WMS receipt use case.

Open work includes CRM and Projects runtime scope and grants, capability review,
unconfirmed historical assignments, opt-in deal automation, supervision and money
checks, wiring and replaying the new families, and activation under the recovery gate.
Keep accountant-dependent rules unchanged. T-13 and T-14 remain sequenced after verification.

## V-011 Scheduler and rollout checks

December 14, 2026. Owner approval recorded in ADR-028. All production SQL was read only.
No ambiguous historical records were combined. No payment, posting, email or shipment.

### T-06 and T-09

[Role inventory](../../deploy/tenant-guards/preflight.sql) counted 47 Pulse, 53 Crew and
67 Ledger UUID organization tables in both environments. Each had row security and a
policy applicable to the restricted role. This is a catalog check. Runtime scope still
requires separate behavioral tests. Preview CRM and Projects had 29 and 52 such tables
with staged policies and no role SELECT grants. Production lacked both roles and the
corresponding policies. Do not activate until [recovery](RECOVERY_GATE.md), service grants
and connection scope have been verified.

Read-only production transactions tested one table per role. With no organization set,
each returned zero. Scoped Ledger accounts and Pulse settings returned only the selected
organization's rows from baselines of two and three organizations. Crew people had only
one organization, so that read verifies empty and positive scope but cannot prove foreign
exclusion. No production application login or write was exercised.

The registry suite passed 11 tests. All 40 active multi-app entries had named runtime
references, including the WMS handoff mapping. A reference does not prove denial at
every entry point. Remaining capability review and annual tax confirmation stay open.

### T-10 and T-23

[Portal candidate](https://github.com/KitStak/kitstak-platform/pull/361) 0fd4e90a.
A dedicated Preview branch used a separate sensitive cron secret. Authentication was
checked behind Vercel protection. Missing authorization returned 401. An authorized GET
processed four organizations with no failures. One synthetic bill and one synthetic
quote completed 91 days earlier and one synthetic 366-day recovery audit were removed.
Seven recent deliveries remained. The next call removed zero. On 294104bd the retest
also processed four and expired zero. Seven local route tests and four database tests
passed. The retention switches apply to this Preview branch only.

An external timer repeated the authorized Preview request at 17:11:54 and 17:21:56 UTC.
Both processed four organizations without failure or additional cleanup. All four success
timestamps advanced. Preview uses an external test timer, separate from native Vercel Cron.

Two read-only checks of production identity run timestamps recorded nine successful
organizations in each interval. All attempts advanced from 17:10 UTC to 17:20 UTC.
No production endpoint was invoked manually. This verifies the existing schedule,
without certifying the candidate release or production retention.

Production read-only audit covered 28 Crew people, 1 Crew site, 3 Pulse sites, 208 WMS
products, 26 active WMS vendors and 7 active warehouses. Each of 273 source records
resolved to a same-organization master without soft deletion. Separately, 28 people
lacked department codes and 13 Projects attachments lacked document codes. Preview had
3 unassigned people, 5 attachments and 22 services. Do not infer a code from a name.

### T-11

[CRM candidate](https://github.com/KitStak/kitstak-platform/pull/362) 3eac6086.
24 warehouse activity tests passed, including half-cent ties, credits, missing rates,
overflow and mixed currencies. In protected Preview the owner saw QA19-SHIP in deal
history. Owner and viewer both received 200 for the warehouse read. The cost keys
were absent for the viewer. The isolation account received 404. No carrier purchase.
Exact-rate values were exercised locally. No paid label was created in Preview.

Ten local Projects trigger and integration tests passed, including concurrent won-deal
notifications creating one program and a retry skipping it. This covers the existing
Projects recipe. ADR-020 still requires the versioned event path.

An organization-scoped read linked the same CRM account and customer to QJ1 and the
Pulse client of J-1006. One active Crew production entry fed job statistics showing
1.00 hour and 2000 cents in labor and total cost. This verifies continuity, excluding
automatic deal routing and supervisor approval. Complete those paths and review the
remaining money boundaries before closure.

## V-010 Pulse-first enrollment and Preview retest

Matrix rows with their proof here: ME-07. The note of each row holds the detail that this entry does not spell out.

December 14, 2026. Protected Driftwood Preview only. [Core 0035 checks](https://github.com/KitStak/kitstak-platform/pull/357/checks)
and [quote receiver checks](https://github.com/KitStak/kitstak-platform/pull/356/checks).

- T-10. Reconciliation stopped with a conflicting canonical ID when QAW16 linked to
  the already enrolled Pulse main site. The failed transaction rolled back. On 022b8ded,
  Core 0035 preserves the existing active Pulse facility via the explicit site reference.
  Five local identity and extension tests passed after applying the SQL directly. The
  existing local database journal was behind its schema at the event sequence migration.
  Preview applied 0035 with a 0034 hash guard. Both the dry run and the committed run
  added four identities. QA-16, QAW16, QA16-UNIT and QA16-KIT each resolved. Repeating
  the database functions returned zero new identities and zero extensions. This does
  not exercise Portal scheduling.
- T-06 and T-09. On 460eed62 and Pulse 2814e371 all ten QA profiles authenticated in
  each of seven apps. Rate-limited attempts were retried more slowly. All 210 route
  visits returned 200, including rendered access restrictions. This measures signed-in
  navigation only. The Ledger role read 46 Driftwood accounts and zero foreign accounts
  with row security active. The test transaction rolled back. Keep runtime cutover and
  capability review open.
- T-11 and T-23. On b3edcae3 the QA17-EST timeline retained its single entry. On a
  second synthetic accepted estimate QA18-EST, CRM approved USD 572.50. Before collection,
  the event was pending with no activity. The viewer saw a restriction and the other
  organization received 404. After the owner recorded the approval, Ledger reported one
  activity, zero failures and no invoice. A reload showed one entry and no action.
  CRM and Projects also resolved the existing protected WMS order links. No production
  flags changed. See V-008 for order creation, labor and bill test boundaries.

The owner report includes 15 screenshots, a route CSV and aggregate results. Remaining
gates include ADR-020 automation, money coverage, native adoption, scheduled operation,
retention and remaining event consumers.

## V-009 Priced quote delivery

December 14, 2026. [PR #356 checks](https://github.com/KitStak/kitstak-platform/pull/356/checks)
and [activation procedure](QUOTE_DELIVERY.md). Ledger 0023 applied to Preview only.
On protected build 460eed62, the Driftwood owner approved a synthetic CRM deal against
accepted estimate QA17-EST. A pending quote.approved.v1 had zero attempts and no timeline
entry. The viewer saw an access restriction, the other organization got 404. The owner
chose Record CRM approval. A reload still showed a single entry. The database had one
processed receipt, zero failed attempts, one activity row and no new invoice.
The workspace wrapper and shared query adapter follow that build. Local tests cover the
role boundary, transactional rollback, concurrent delivery, five failures and retention.
Recheck the final merged revision before enabling production.

PR #353 merged at 3fa7777b and #355 at 63ffc135. On 2814e371 Pulse showed that J-1006
had work logged while still planned. Cost remained USD 20.00 after turning off automatic
Crew imports. Status changes remain a supervisor decision.

## V-008 Workflow and tenant checks

December 14, 2026. [Workflow checks](https://github.com/KitStak/kitstak-platform/pull/353/checks).
Protected Vercel Preview in KitStak LLC. Only synthetic Driftwood accounts were used. Core
0034 and CRM 0011 matched the repository SHA-256 values in the Preview journals. The screenshot
report is delivered separately to the owner. No production tenant was selected.

### T-11 and T-09

- On 722be765, the owner approved the CRM quote for QA Juniper Unit 1214 for USD 572.50.
  WMS accepted QA16-SHIP once (201). A replay with a different order number returned 400.
  A viewer received 403 on both CRM actions and the WMS order. The isolation owner received
  404 on the CRM actions. The standalone receipt was still available on aa80873e.
- The initial Projects handoff attempted to use a public hostname. The browser blocked it.
  On aa80873e, QJ1-1 opened the protected WMS branch with QAJUN14 preselected.
  The owner saved QA16-WO-1 for one QA16-KIT. The two completed requests each joined to
  one related edge in core.record_links. The isolation owner could not open the builds list.
- A disposable PostgreSQL test covers rollback, simultaneous redemption, expiration, wrong
  actor, wrong organization, wrong customer, wrong container and stale quantity. The estimate
  bridge accepts the matching authorized estimate only. Its database test rejects a one-cent
  difference, currency and customer mismatch, a stranger, a submitter, expiration and sent status.
- The 40 live multi-application registry entries include the four new paths. Native WMS
  create rights and both application switches still apply. Keep the surface audit and tax
  confirmation open. The tested handoffs require a person to review and submit. Automated
  deal-won routing needs separate evidence.
- On aa80873e, the owner approved QA Juniper Estimate 16 against QA16-EST. CRM showed
  “Approved with Ledger estimate” and offered export. The accepted Ledger document and
  the matching deal were synthetic database fixtures. No invoice or email was issued.
- In Driftwood the owner enabled automatic Crew job lines in Pulse. The source fixture was
  a synthetic approved Crew week, including one hour on J-1006 on December 8. Two live
  syncs left one punch and one job line. With no wage record the UI flagged missing cost.
  Assigning a synthetic QAW16 rate and syncing again retired the unpriced line. The only
  live line showed one hour at USD 20.00. The owner setting was restored to off. The test covers ingestion after approval, excluding
  the supervisor approval screen.

### T-06

All 15 local isolation cases passed with the deployment SQL run twice. Preview has both
policies on 52 Projects and 29 CRM tables. A temporary test transaction scoped each role to
Driftwood, then rolled back its grants. pm_app saw four projects, crm_app one workspace,
pulse_app and crew_app one settings row each. None saw a foreign row. ledger_app saw zero
close templates, an inconclusive positive read. The protected Ledger draft returned 200 to
the owner and 404 across organizations. CRM and Projects runtime login cutover remains open.

### T-10 and T-23

- The original customer ID was preserved in both requests. No new customer was needed.
  See V-007 for the catalog checks. The authenticated scheduled HTTP tick is still unverified.
- On 722be765 the WMS owner changed synthetic bill QA1214BILL to QA1214BILL-16, then
  restored the original number. The first warehouse_bill.renumbered.v1 receipt was pending
  before Ledger opened. Both were processed afterward with zero failures. The owner saw an
  unsent draft worth 123400 cents. On aa80873e the isolation owner received 404. Publication
  and consumption were scoped to the Preview branch for this test. Production switches,
  scheduled cleanup and migration of remaining event consumers are separate rollout steps.

## V-007 Native codes and ordered bill changes

December 14, 2026. Protected Preview, synthetic Driftwood records.
[Delivery checks](https://github.com/KitStak/kitstak-platform/pull/351/checks) and
[native adoption checks](https://github.com/KitStak/kitstak-platform/pull/352/checks).

### T-10

- Core 0033, Crew 0014 and Pulse 0025 were applied to Preview. Pulse services accept an explicit
  shared service code. Crew managers with person edit access can assign a department. Projects
  uses the file removal permission for document linking. Content, payroll and prices stay local.
- Historical review before new writes covered 22 active or inactive nondeleted Pulse services,
  three nondeleted Crew people, five Projects attachments and two one-time charges. No exact
  service codes or names matched the catalog. No files or charges lacked a project. Crew, CRM
  and Ledger had zero live files in the reviewed tables. No inferred assignments were made.
- On 4e65c7037b, the owner saved service QAPACK15, assigned a synthetic Crew person and
  uploaded a synthetic text file in QE1. All three distinct kinds referenced QA1214. A joined
  read confirmed one native record per kind. Follow-up tests cover invalid codes and rollback,
  updates that omit the department, and refusal of a guest document change.
- An external timer invoked the database steps for four Preview organizations twice. Scheduled
  at 12:53:48 and 13:03:48 UTC, the first statements started at 12:53:59 and 13:05:14.
  All eight transactions completed with zero new identities, extensions or program links.
  These runs did not write Portal heartbeat rows. The Vercel HTTP cron remains unverified.

### T-23

- Preview Core 0032 and Ledger 0022. On 17c7fdf35c, a synthetic approval notification for
  QA1214BILL began parked with five attempts. Neither a viewer nor the isolation owner
  saw the event. The owner used Portal recovery once. Two Ledger opens left one recovery
  audit record, one processed receipt and one unsent draft worth 123400 cents. The invoice
  list check did not locate the amount. The scoped invoice query verified the stored value.
- In a rolled-back Preview transaction the retention queries expired an old completed envelope
  and old recovery record, keeping recent, parked and pending fixtures. Scheduled deletion
  remains disabled. See [bill operations](BILL_EVENTS.md) for switches and retention windows.
- All seven bill change types were exercised locally with retries, per-bill ordering and a
  restricted reader. The hosted exercise used a seeded approval receipt. It did not enable the
  WMS change publisher globally. Other domain event families in EVT-06 remain separate.

### Combined verification on 672a22823b

All 136 targeted tests passed locally. A separate local authenticated route check
used a disposable PostgreSQL organization, advanced the heartbeat twice and confirmed
no additions on the second pass. In Preview, Crew and Pulse showed the stored codes.
Projects refused an unknown code with a validation message. Clearing and restoring
the test link produced exactly two activity records. Ledger detail showed the $1,234
draft to the owner (200) and returned 404 to the unrelated organization.

## V-006 Ownership and delivery

December 14, 2026. Protected Preview, Driftwood Provisions Co. Synthetic records only.
These are separate deployments, each with its own session. CRM supplied the paths and query
parameters. Each path was opened on the protected build for its app. Vercel branch routing
was not exercised as a continuous sign-in flow. No email, posting or payment was requested.

### F-29 CRM Won

| Deal         | WMS and Core code | Program | Pulse job | Published unit rate | Saved plan |
| ------------ | ----------------- | ------- | --------- | ------------------: | ---------: |
| Cypress      | QACYP14           | QC1     | J-1003    |             $123.40 |  $1,234.00 |
| Juniper      | QAJUN14           | QJ1     | J-1004    |             $123.40 |  $1,234.00 |
| Juniper Rate | QAJUN14           | QJ12    | J-1005    |             $123.40 |  $1,234.00 |

- CRM 40ebdfc7b3 and WMS a3285f921c. Two account handoffs returned 201 for creation and 200
  for linking. A repeated code was refused in the wizard. The third deal offered the existing
  client and no creation URL. Each code counted once in WMS, Core and Pulse.
- Cypress reproduced a missing customer ID when the program form opened before WMS linked the
  customer. [#345](https://github.com/KitStak/kitstak-platform/pull/345) rechecks ownership on
  save. With Projects 382680b92e, Juniper followed the same order and saved with the correct ID.
  The Cypress repair used the scoped statement in [#348](https://github.com/KitStak/kitstak-platform/pull/348).
  One candidate before and zero after. The first two deals had totals only, so the tester supplied
  their per-kit rates. Juniper Rate had an explicit CRM unit price. Projects f8a103bfbf prefilled
  123.4 without price entry and persisted the published charge. No schedules were started.
- Pulse 3224a6fbbd saved Cypress. Pulse d7c0ecf1df refused a repeat and saved the two distinct
  Juniper jobs. All three CRM plan origins had 10 units and 123400 cents. Reads after saving
  confirmed that the linked program and Pulse client share the WMS customer ID for each deal.
  Local database tests also rejected a repeated program key and simultaneous same-name jobs.
- This closes the original CRM Won handoff. Forms still require confirmation. A real Shopify
  OAuth installation was outside this test. No claim of unattended deal conversion is made.

### T-10 ownership

[Core 0031 and Portal](https://github.com/KitStak/kitstak-platform/pull/347) at d1ec6527c2.
The Preview journal matched the migration hash. In Portal the owner created, archived and
restored a service, department and document reference. Each reached version 3 and all three
survived reload. The viewer saw no editor. The isolation owner saw no Driftwood records.
Five local database tests passed for catalog and directory. The Preview customer audit found
zero code collisions, duplicate account links, broken customer or account pointers, incorrect
boards or invalid item owners across 16 customers and 102 items.

Reconciliation uses verified links only. A local database run covered tenant mismatch,
ambiguity, archived records, existing ownership and repeat execution. Three Portal route
tests passed. The scheduled invocation itself was not observed. Native prices, site areas,
labor classes, file contents and permissions remain in the source apps. The catalog does
not convert historical records into shared entities by matching their labels.

### T-23 bill delivery

[First draft tests](https://github.com/KitStak/kitstak-platform/pull/344) and
[contract validation](https://github.com/KitStak/kitstak-platform/pull/346).
Only qa/bill-preview had the switch enabled, first on Ledger 0eeb082070 and then on WMS
97f1073b12. A synthetic November bill and line were seeded in Draft status, then approved
through the protected WMS API. The existing change notification was present before send.
The first send added one outbox event with zero processed deliveries. Opening Ledger invoices
processed it. The second send produced a second event. After two more drains, both receipts
were processed, zero were parked and exactly one live invoice draft remained for 123400 cents.
WMS read back the draft and amount. The owner opened its Ledger detail page (200). The isolation
account received 404 on both the WMS bill endpoint and Ledger draft. The draft remains unsent.

Locally the first draft test starts with only the outbox event. Five Ledger database tests,
seven WMS bridge tests and the event transaction, retry and concurrency suite passed.
Remaining scope includes other event types, operator recovery UI and retention. No production
activation was performed. Synthetic Preview records were retained for inspection.

## V-005 Preview and data checks

December 13, 2026. Each entry links to its tested revision and CI run. PR checks establish the merge result separately.
Local database tests used disposable PostgreSQL fixtures. Protected Preview used Driftwood with six modules and a separate isolation organization.
CRM (#339), Projects (#334), Pulse (#333), WMS (#336), Portal and Crew (6f7c89505c, #340) and Ledger (ff5f85507c, #338) each passed ten authenticated sessions
(Owner, Admin, Manager, Employee, Warehouse, Accountant, Billing, Guest, Viewer and Isolation).
Across seven apps, the [role matrix](evidence/cross-application/preview-matrix.md) shows 210 page responses returned 200. The 220 API checks matched the expected statuses (128 OK, 22 unauthorized, 42 forbidden and 28 missing). No foreign test markers appeared. Rate-limited logins were retried before scoring.
The role matrix combines separate protected revisions. Extra Owner and Isolation checks passed on WMS at ff5f85507c, Pulse and WMS at 4e95a1f2f4, Ledger at d8a3e3bd4e and CRM at 681c5eb61b.
The last changes to #338 and #340 adjusted tests only.
These checks cover selected routes and session persistence. They do not verify every business workflow.
The Preview migrations below were checked against their journals. Production checks were read only.

- [T-06 Tenant isolation](evidence/platform-core/T-06.md). All 15 database matrix tests passed, including SQLSTATE 42501 in CRM, Projects, Pulse, Crew and Ledger. Projects Preview passed the access matrix. Keep CRM and Projects role enforcement staged. These tests exercise restricted roles and do not attest to the live production runtime role.

- [T-09 Capability enforcement](evidence/platform-core/T-09.md). Projects tests passed including denied materialization. The Ledger change passed 40 configuration tests, 11 registry tests and 99 Ledger matrix tests. Audit remaining field, dashboard and onboarding decisions against the registry. Confirm annual tax rules before relying on provisional estimates.

- [T-10 Job links and units](evidence/cross-application/T-10.md). Pulse 0024 in Preview matched all 8 source links including tenant and endpoints, with zero orphans. Both databases had zero generic job execution edges before migration. Local link suites passed 18 Pulse and 12 Core tests. Unit and adapter suites passed 34 tests. Production migration, historical reconciliation, service, department and document ownership remain open.

- [F-28 Connected records](evidence/crm/F-28.md). Three local tests passed. The Preview owner saw one contact and one deal for four reciprocal links. Removed all three fixture records. A production read found zero targeted stale Industry options or assignments and the expected HQ on the intended account. Closed in the fix list. No corrective production write was needed.

- [F-29 Client handoff](evidence/cross-application/F-29.md). 52 Pulse tests passed. Preview owner import and undo returned 200, with one correct association and zero active clients after undo. Archived the temporary Core customer. WMS returned no connected stores. A simulated response in the live browser produced one prompt with the expected destination and none for an unknown ID. Partial. Verify actual Shopify authorization, downstream saves, repeated submission and pricing after save.

- [T-22 Package boundaries](evidence/platform-core/T-22.md). Boundary lint scanned 7,673 files and passed against the recorded inventory. It checks static imports, reexports and literal dynamic imports. Move 225 preexisting SQL references behind packages. Computed SQL needs separate review.

- [T-23 Warehouse bill delivery](evidence/cross-application/T-23.md). Local bridge, rollback, concurrent claim and restricted role tests passed. Preview Core 0030 and Ledger 0021 matched journal hashes. In a rolled back probe ledger_app locked and updated its own delivery only and could neither see nor update the other tenant. Off by default. Verify deployed WMS insert privileges, enable Ledger before WMS, then prove a real Preview delivery and replay. Other event families, retention and recovery UI remain open.

## V-004 T-10 reconciliation and directory

Matrix rows with their proof here: ME-04, ME-05, ME-06, ME-07, ME-08, DOM-08. The note of each row holds the detail that this entry does not spell out.

December 13, 2026 (Chicago). This entry supersedes the open snapshot counts in V-003.

- **#327, `5ce1f41f`.** Eighteen supplier records in seven repeated-name groups belonged to distinct
  customers within each group. Preserve their UUIDs and disambiguate their Core labels with a WMS suffix.
  All 26 production and 24 Preview vendor records mapped. Two previously unlinked Preview Pulse clients
  and four products retained their source IDs. All 18 Preview products mapped. Repeat runs added nothing.
  Production has 273 source mappings and Preview has 140. These counts measure aliases, not distinct companies.
- **#328, `6edc00c3`.** Sibling runtime queries use the CRM read contract. Projections constrain each
  joined relation by organization. Permissions and visibility remain at the caller. Database tests cover
  real customer links, foreign organizations and the compiled tenant parameters.
- **#329, `19e8e097`.** Enrollment, native edits and replay passed on disposable PostgreSQL, including
  a linked Pulse facility after Crew archive and a bad time zone rolling back one tenant. Portal tests
  cover missing configuration, authorization failure and a disconnected tenant followed by success.
- **#330, `f5ce0825`.** On protected Portal Preview, the synthetic owner created a contact and shipping
  address, an admin changed the contact, a guest could not see the directory and another organization
  could see neither fixture. The owner archived both. Five history records remained and zero active
  fixtures remained. Tests also cover stale revisions, exact retries, invalid owners and revoked access.
- **#331, `cd96e758`.** Fourteen older Pulse aliases needed the local pointer filled. Executing the two
  functions for four Preview organizations completed 14 links, then zero on replay. The test database
  rejects a second warehouse schema for one organization and rolls back a malformed vendor ID. All five
  production and three Preview warehouse schemas had zero malformed vendor IDs.
- **Boundary.** The Portal job processes at most 100 organizations per invocation. A malformed identity
  prevents that organization's batch from committing. A separate route test covers this failure, including
  rollback and no success timestamp. See [operational checks](T10_ROLLOUT.md#recurring-reconciliation).
  These database checks are distinct from observing a scheduled delivery.

## V-003 T-10 identity checks

December 13, 2026 (Chicago). Revisions #320 `cd164196`, #321 `d168fd39`, #322 `60a32748`,
#323 `f993711c`, #324 `6908aeef`, #325 `4196bfa7`.

- **Before migration.** The production audit covered 170 customers. No normalized code collision,
  conflicting CRM link or archived customer required repair. Shared email addresses did not authorize a merge.
- **Combined local run.** Disposable PostgreSQL passed nine Core tests across customer codes, item
  ownership and canonical sources. All eight configuration matrix tasks ran uncached and passed (712 tests).
- **Protected WMS Preview.** On #321, the owner found and restored a synthetic archived client under its
  original ID. A different organization received 404 and a repeated restore returned 404. Restoration needs
  a matching deletion record and saved plan. It cannot recover deleted addresses, assignments or integrations.
  On #324, deleting and recreating the test SKU produced distinct WMS rows. The Core item kept its ID,
  advanced from version 1 to 3 and was active after recreation.
- **Preview reconciliation.** With Core 0024 to 0026 applied, three new tables had RLS enabled, zero direct
  grants to public client roles and five validated source foreign keys. The [backfill](T10_ROLLOUT.md)
  recorded 118 mappings. Crew people 3/3, Crew sites 2/2, Pulse sites 5/5, Pulse items 14/18,
  WMS products 84/84, WMS warehouses 4/4 and WMS vendors 6/24. Four items need confirmed customer links.
  Eighteen suppliers remain unresolved. Local and Preview repeat runs added zero mappings.
- **Scope.** These targeted Preview cases do not repeat the entire V-002 role matrix. The backfill covers
  existing records only. No production browser test or ongoing synchronization is claimed.

## V-002 December 13 follow-up

- **Revisions.** T-06 #310 `020b1d93`, T-07 #311 `7b5ed85f`, T-09 #312 `8a317e19` and #316 `a8379f35`,
  F-25 #313 `8c770fca`, F-33 #314 `0ae09a04`, Projects #317 `16d940ef`, T-10 #315 `1563a29e` and #319 `b8d1a15d`.
- **Server.** The local combined matrix at the time of the [execution log](EXECUTION_LOG.md#current-state)
  ran on disposable PostgreSQL. All 98 configurations in every app ran, including the 64 subscription sets.
  The CI configuration matrix also passed on each PR.
- **Protected Preview.** At `ff3b3817` (#316), all ten synthetic roles across seven apps signed in and retained
  identity after reload. The 210 page responses and destinations matched the prior Preview. All 220 API
  responses matched expected status codes. The tested responses contained no identified markers of the other
  test organization. Rate-limited sessions were retried with additional time between logins. This is one
  build and one role matrix. It does not cover every subscription configuration over HTTP.
- **WMS.** See [the fix list](../MASTER_FIX_LIST.md) for the separate receipt and cancellation Preview builds.
  Four local simulations on `64239740` covered successful and mixed outcomes with a resolved or rejected
  refresh callback. A rejection after a mixed result showed both warnings and submitted once. These were
  handler simulations. They did not simulate an actual network outage.
- **Limitations.** No production browser test or production rollout of CRM or Projects policies. Remaining
  capability consumers, archive handling and duplicate reconciliation require independent evidence.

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

### Supplemental T-11 source revision check, December 14

Core 0037 adds a nullable revision digest to order requests. Applied to Preview only
through Supabase. The Core migration is repeatable when the column exists. Twelve
local tests passed across CRM deal facts and order requests, including an edit
to a won deal, changed quantity, changed customer version, concurrent submissions,
failed creation and replacement links. No order was shipped.

Rollout after recovery verification requires migration first, then WMS before the
two issuers. Pause handoffs during cutover. Old unfulfilled requests without a digest
must be opened again at the source. Completed requests retain their links. Keep
handoffs paused if reverting the application versions. Leave the nullable column
in place. No production deployment or migration in this check.
