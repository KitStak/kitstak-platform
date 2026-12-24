# Roadmap

## December 24 checkpoint

Round two is merged. The December 23 list below is kept as it was written, and parts of it are done since: payment
events to Pulse, the export streams, shared files in four apps, shared notifications in five and the record page
tests. What remains per row is in [V-054](VERIFICATION.md#v-054-round-two-rows-that-stay-open) and in section 22 of
[`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md).

## December 23 implementation checkpoint

The fan-out merges of December 22 to 23 landed slices of the tasks below. No task closes on them. Each still owns
a row short of IMPLEMENTED, or its PRs name a part that remains. The PR list is in
[`EXECUTION_LOG.md`](EXECUTION_LOG.md).

- [ ] T-03. Core 0064 refuses deleting a customer that is still in use, and the master writers are pinned
      (#447). DATA-01 and DB-07 are implemented. Remaining: the subscription lifecycle part of MOD-06, which T-26
      carries.
- [ ] T-04. Retry and Dismiss with an audit row work in every inbox, and a lost worker test runs in CI (#515).
      EVT-04 is implemented. The stream's final report leaves the same two items open. Remaining: the hosted lost
      worker check for DATA-07 and the owner's OR-31 choices.
- [ ] T-10 owner steps. The catalog coverage audit and the service code bindings exist as data fix files (#454).
      Remaining: run the audit on production and choose codes for the services, people and documents that have none.
      T-10 stays verified complete with these as its accepted limitation.
- [ ] T-13. One API error contract in all seven apps, and one copy each of the database scope, auth wrapper, plan
      gate, origin rule, CSP builder, server action runner, API route runner and environment loader (#453, #463,
      #482, #489, #495, #503, #509, #514, #518, #527, #528). The Crew and Ledger database guard is one module, and
      so are the CSV and paged answers of Pulse and Ledger (#532, #533) and the browser API client of Pulse, Crew,
      Ledger and Projects (#534). CORE-14, MAINT-03, MAINT-06 and MAINT-07 are partial. The stream ended with 15
      PRs merged. Remaining: screens that act on the kind and recovery of an error, the CRM client and the MCP
      server, which do not read the contract, the Pulse `db.ts`, which waits for the guard policy choice OR-132,
      the access readers, the Crew and Projects file answers (OR-135), the WMS and Portal wrappers, and the
      `guard` that the route runner leaves optional.
- [ ] T-14. Shared label primitives, one 403 screen, the Projects create menu as data, the view only lists, WMS
      dashboard permissions, palette and phone menu filtering, WMS sentence case and fewer offers of missing apps
      (#448, #455, #464, #471, #481, #486, #496, #497, #502). Menus, ScrollX, avatar, checkbox, switch, empty state
      and user picker moved into `@kitstak/ui`, and the Crew and Pulse palette actions are data (#501, #510, #516).
      The dialog of five apps and the side panel of three come from one source (#513). DYN-13, DYN-16 (with
      #525), DYN-19 and UX-03 are implemented. The stream ended with 14 PRs merged. Remaining: the open items of
      DYN-14, UX-01, UX-04 to UX-06 and UX-08, the ten primitive families of UX-02 that are still copied, and the
      CRM and Projects side panels.
- [ ] T-16. Every application manifest carries typed lifecycle rules with tests (#505). CAP-05 is implemented. The
      shared notification service exists in Core with Core 0066 (#452), and Crew, Pulse and Ledger write and read
      through it (#472, #500, #484, Crew 0022, Pulse 0038, Ledger 0033). CORE-17 is partial. The shared documents
      service exists in Core with Core 0067, and no app is on it yet (#511). CORE-16 is partial. The shared
      workflow engine exists in Core with Core 0069 (#519), and the WMS reads its rule conditions through it
      (#520). CORE-15 is partial. The Core shared services stream ended with eight PRs merged. Remaining: the
      Projects, CRM and WMS moves of CORE-17, the app moves of CORE-16, and the rule tables and runners of
      CORE-15, which need guard runner work first (OR-140).
- [ ] T-17. Five event types run on the Core outbox: `shipment.confirmed.v1` from the WMS to Pulse (#469),
      `time_entry.approved.v1` from a Crew approval to Pulse (#483), `work_order.released.v1` from the WMS to Crew
      and Pulse (#498), `inventory.received.v1` from the WMS to Projects (#504) and `production.completed.v1` from
      Projects to Pulse (#512). EVT-06 counts six of seven types with quote approval. The stream ended with six
      PRs merged, #515 for T-04 among them. Remaining: `invoice.paid.v1`, which waits for the owner's choice of
      the app that stores payment state (OR-142), a contract for `work_order.completed.v1`, and the owner's choice
      of effects in the other apps for a shipment and for approved hours.
- [ ] T-18. FB-04, FB-05, FB-08 and FB-09 are verified complete; FB-02, FB-03 and FB-06 are implemented and wait for a nightly matrix run and a preview pass (#460, #468). FB-01 is implemented with a manual material list
      in Projects and waits for the same nightly run (#473, Projects 0019). The scheduled nightly of December 23
      failed in the reader comparison after the matrix step, and #535 fixed the comparison (F-141). The nightly
      run by hand on `5b3f68c5` passed the matrix steps and the comparison, so the four rows wait only for the
      owner's choice in OR-116 and, for FB-03, the preview pass. Remaining:
      LIFE-01 for the WMS, Projects and Pulse. The Portal, Crew, Ledger and CRM parts of LIFE-01 landed under
      T-26.
- [ ] T-19. A role contract runs through every app's central check, with scoped user tests (#508). Remaining:
      the cases that `CONFIGURATION_MATRIX.md` section 4.4 lists as not covered.
- [ ] T-20. Checks resolve through the permission registry (#456), one rule covers sensitive permissions (#490)
      and revocation takes effect on the next request in every app (#470). AZ-21 and AZ-23 are implemented and
      AZ-22 is partial. Remaining: the 260 frozen role name comparisons, the earlier role model editors and the
      other open items of AZ-22, and the limits of AZ-23 that V-039 names.
- [ ] T-21. The write integrity audit is `READINESS.md` section 9, and its gaps in billing, Ledger, Pulse,
      Projects, the WMS and CRM item writes are fixed (#457, #461, #465, #466, #467, #474, #476). Remaining: the
      limits and unsettled paths of DB-05, and the import and column rewrite paths of DB-08.
- [ ] T-24. The database locks the header of an issued Ledger invoice (#450). Remaining for DB-09: the documents
      that still read live data, listed for the owner in `READINESS.md` 9.3.
- [ ] T-25. The entity panel section contract, server resolver and panel component exist (#446, #449), and
      Projects hosts the customer panel (#492). The stream ended with three PRs merged and two held. Remaining:
      the project panel (#499) and the product, vendor and facility panels in the WMS (#517), both held for the
      owner's pass on a Vercel preview, the employee panel, the other host apps, the sibling sections that have no
      bridge read, and the owner's choices OR-136 and OR-137.
- [ ] T-26. Export everything is on `main` for all six apps, Portal offers it before removal and in the recovery
      period, the retention policy is built with Core 0065, a lapsed plan destroys no data, and first activation
      makes the defaults in Crew, Ledger and CRM (#451, #462, #478, #479, #480, #487, #488, #493, #494, #506, #507).
      LIFE-05 and LIFE-06 are implemented. The stream ended with ten PRs merged and one open. Remaining: F-138
      in #531, which streams the CRM, Crew, Projects and Ledger exports and is held for one export above 4.5 MB
      per app on the Vercel preview, the owner's approval of the retention policy and terms text, and Core 0065
      on production.

Rows with no task also moved. The nine structural rows and DYN-12 are verified complete, and DYN-18, DYN-21 and
DYN-23 are implemented (#445, #475). DYN-25, DYN-27 and AZ-10 were partial then, with the owner decisions named
in the matrix (#458, #475, #477). The matrix has their status today. AZ-03 stays partial after F-137 (#522): Ledger and the WMS still read CRM accounts
without the board rule.

See [V-035](VERIFICATION.md#v-035-structural-architecture-tests),
[V-036](VERIFICATION.md#v-036-standalone-fallbacks), [V-037](VERIFICATION.md#v-037-plan-role-and-state-gates),
[V-038](VERIFICATION.md#v-038-fan-out-implementation-evidence), [V-039](VERIFICATION.md#v-039-authorization-rows),
[V-040](VERIFICATION.md#v-040-lifecycle-retention-and-manual-materials),
[V-041](VERIFICATION.md#v-041-shared-server-modules-and-services),
[V-042](VERIFICATION.md#v-042-interface-and-event-rows), [V-043](VERIFICATION.md#v-043-panel-and-dialog-rows),
[V-044](VERIFICATION.md#v-044-shared-documents-service), [V-045](VERIFICATION.md#v-045-notification-moves),
[V-046](VERIFICATION.md#v-046-database-guard-and-route-answers),
[V-047](VERIFICATION.md#v-047-browser-api-client), [V-048](VERIFICATION.md#v-048-crew-notifications),
[V-049](VERIFICATION.md#v-049-workflow-engine-and-wms-conditions),
[V-050](VERIFICATION.md#v-050-work-order-receiving-and-production-events),
[V-051](VERIFICATION.md#v-051-nightly-comparison-fixes) and
[V-052](VERIFICATION.md#v-052-final-reports-of-four-streams) for the evidence and its limits.

## December 20 implementation checkpoint

- [x] T-24. Verify invoice header snapshots on issue, reissue and import. Historical backfills can only use details still available.
- [x] T-04. Verify Projects lease ownership and Crew job attribution with the optional setting enabled.
- [ ] T-04. Confirm recovery after worker loss on hosted connections before closing DATA-07 and EVT-04.
- [ ] T-17. Connect the six proposed event types to their authorized source transactions and consumers. Preserve existing pull and manual paths. Reconcile duplicate effects before activation.

See [V-032](VERIFICATION.md#v-032-delivery-and-invoice-evidence) for the evidence and its limits. Independent technical reviews remain follow-ups.

## Earlier checkpoints

- [x] T-12. Verify Core audit events and organization history. See [V-031](VERIFICATION.md#v-031-organization-audit-history).

- [x] T-07. Verify subscription configurations in CI. See [V-030](VERIFICATION.md#v-030-subscription-configurations).

- [x] T-22. Enforce package boundaries in CI. See [V-029](VERIFICATION.md#v-029-package-boundaries).

- [x] T-02. Verify authorization and scoped grants. See [V-027](VERIFICATION.md#v-027-authorization).
- [x] T-05. Verify read-only, locked and full access to related apps. See [V-028](VERIFICATION.md#v-028-sibling-access).

- [x] T-00. Build and verify signed-in roles and plans in CI. See [V-025](VERIFICATION.md#v-025-verification-harness).
- [x] T-01. Enforce plan access and scheduled work in Preview. See [V-026](VERIFICATION.md#v-026-entitlement-enforcement). Production remains on hold.

- [x] T-11. Verify all four workflows in protected Preview. See [V-024](VERIFICATION.md#v-024-cross-application-workflows).
- [x] T-09. Verify shared access decisions, navigation and configuration. See [V-023](VERIFICATION.md#v-023-application-capabilities).

- [x] T-06. Verify seven restricted service logins and tenant isolation in protected Preview. See [V-022](VERIFICATION.md#v-022-tenant-isolation).
- [x] T-23. Verify transactional delivery and recovery. See [V-021](VERIFICATION.md#v-021-event-contracts).

T-10 and T-08 are verified complete within the [December 16 scope](VERIFICATION.md#v-018-integrated-preview).

See [V-017](VERIFICATION.md#v-017-restricted-lists-and-workflow-delivery) for the Preview checklist.

- [x] T-06 / T-09. Exercise separate read-only service logins on the CRM and Projects list endpoints.
- [x] T-10 / T-11. Enforce matched kits on variant saves and retest CRM order eligibility.
- [x] T-23. Test transaction delivery and replay for seven contracts and 19 destinations.
- [x] T-23. Scope operator requeue and audit to a single registered destination.
- [x] T-13 / T-14. Consolidate JSON parsing and toast positioning in four apps.
- [ ] Finish the remaining scoped paths, native workflows, permissions, recovery controls and shared UI coverage.

See [V-016](VERIFICATION.md#v-016-recovery-and-tenant-drills) for completed database, offline Storage and scoped isolation drills. Production deployment remains on hold.

See [V-015](VERIFICATION.md#v-015-preview-isolation-and-order-permissions) for Preview tenant reads, WMS sessions, CRM order permissions, retention and shared access screens.

See [V-014](VERIFICATION.md#v-014-protected-preview-and-navigation) for the seven-app Preview retest, Projects navigation and remaining rollout work.

See [V-013](VERIFICATION.md#v-013-source-revisions-and-access-review) for the live handoff replay and updated role inventory.

See [V-012](VERIFICATION.md#v-012-protected-workflow-verification) for CRM link isolation, order handoffs, catalog exceptions and delivery coverage.

See [V-011](VERIFICATION.md#v-011-scheduler-and-rollout-checks) for scheduler, tenant and cross-app evidence. [ADR-028](DECISIONS.md#adr-028-owner-approval-for-shared-records-workflow-defaults-and-event-retention) records owner approval.

See [V-010](VERIFICATION.md#v-010-pulse-first-enrollment-and-preview-retest) for the Preview retest and open rollout work.

See [V-009](VERIFICATION.md#v-009-priced-quote-delivery) for the CRM approval and Ledger timeline receipt.

See [V-008](VERIFICATION.md#v-008-workflow-and-tenant-checks) for the December 14 protected Preview evidence and remaining T-06, T-09, T-10, T-11 and T-23 work.

See [V-007](VERIFICATION.md#v-007-native-codes-and-ordered-bill-changes) for the native code links, scheduled database checks and recovery test.

See [V-006](VERIFICATION.md#v-006-ownership-and-delivery) for T-10 ownership, the F-29 closure and the T-23 bill pilot.

See [V-005](VERIFICATION.md#v-005-preview-and-data-checks) for the December 13 scope and remaining work on T-06, T-09, T-10, T-22, T-23, F-28 and F-29.

**Status: Approved by the owner on 2026-12-10 (ADR-008, B-08 closed).** Prioritized tasks, ordered by dependency under the directive's
rules (section 4) and the brief's modernization order ([`BRIEF.md`](BRIEF.md) section 15): verification before
completion, security and data integrity before convenience, shared foundation before individual apps, canonical
ownership before more integration. Each code task follows the directive's loop (analyze, plan, implement, verify,
evidence, review, fix) and lands as PRs of one fix or feature each, per `CLAUDE.md`.

Task status: open, in progress, blocked, done (VERIFIED COMPLETE). Current state lives in
[`EXECUTION_LOG.md`](EXECUTION_LOG.md).

## The approval gate

Brief section 16 (PROC-01, ADR-007): no production code, database schema or migration changes until the audit
([`CURRENT_STATE.md`](CURRENT_STATE.md)) and this plan are reviewed and approved. The owner approved both on 2026-12-10
(ADR-008), so the gate is lifted and code tasks run. Before that, only Phase A ran: documents, and characterization tests
where a document needed proof of current behavior (PROC-02).

## Phase A: architecture deliverables (brief section 16, documents only)

The sixteen deliverables (PROC-06). Three exist: the current-state map is [`CURRENT_STATE.md`](CURRENT_STATE.md), the
target map is [`TARGET.md`](TARGET.md), and this file is the ordered backlog. Each task below adds a file under
`docs/architecture/`.

| Task | Deliverable                                                                                                                                                                          | Requirements                   | Depends on |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ | ---------- |
| T-15 | Canonical entity registry and data ownership matrix: per entity its owner, permitted writers, consumers, validation, lifecycle and history rules; options for each RC row            | ME, DOM, DB-02, RC-01 to RC-06 |            |
| T-16 | Application dependency graph, application manifest registry and capability registry (proposed names and the apps each requires)                                                      | CAP-01, CAP-05, MOD            | T-15       |
| T-17 | Cross-application integration matrix and event catalogue: each flow's publisher, consumers, contract and current mechanism                                                           | EVT-01, EVT-06, CORE-13        | T-15       |
| T-18 | Subscription lifecycle specification and standalone workflow matrix                                                                                                                  | LIFE, FB                       | T-16       |
| T-19 | Configuration test matrix: what each of the 64 configurations checks, and the role, scope and negative cases                                                                         | CFG, AZ-20                     | T-16       |
| T-20 | Permission registry (`app.resource.action`), role templates, authorization policy matrix and the role regression test plan, mapped from the seven permission models that exist today | AZ, AZ-21 to AZ-23, CORE-10    | T-16       |
| T-21 | Technical debt register, data migration and reconciliation strategy, production-readiness assessment                                                                                 | MAINT, DATA, ACC               | T-15       |

## Phase 0: make verification possible (after approval)

Nothing user-facing can be marked complete without real screenshots and automated checks.

| Task | What                                                                                                                                                                                                                                                                                                                             | Findings                   | Unblocks                                        |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ----------------------------------------------- |
| T-00 | Verification harness: dev DB setup for all seven apps; one command to put an org on any plan state and app set; a per-app seeded role table; `shot.mjs` for Crew and Ledger with route manifests; CI runs builds, then Playwright with screenshot artifacts; missing typecheck and lint scripts; fix the flaky WMS ordering test | AF-21, AF-28, AF-29, AF-30 | Every task's evidence; ACC-02 to ACC-04, ACC-07 |
| T-22 | Package boundary rules enforced in lint: apps never import each other, domains reach shared data only through packages                                                                                                                                                                                                           |                            | MAINT-09                                        |

## Phase 1: security and data-integrity fixes (no new architecture)

Fix confirmed defects in place. Each is small, isolated and reversible. Each auth change gets `/security-review`.

| Task | What                                                                                                                                                                                              | Findings                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| T-01 | Entitlement enforcement correctness: one allow-all rule (explicit flag only) in every app; CRM crons check CRM access. Production go-live of the gate stays an owner decision                     | AF-06, AF-23 (AF-01 via B-02)     |
| T-02 | Authorization fixes: WMS role editor can grant only what they hold; WMS scope fallback denies; CRM assets scoped to org; API token creation limited and audited; Ledger `sql.raw` uses parameters | AF-07, AF-24, AF-25, AF-26, AF-27 |
| T-03 | Customer integrity, stage 1: WMS client delete soft-deletes in core instead of cascading; stop the same-code delete in `syncClientToCore`. Stage 2 (one owner) is in T-10                         | AF-02, AF-03                      |
| T-04 | Cross-app event reliability: Projects inbox uses leases like Pulse and Ledger; Crew to Pulse sync carries the job                                                                                 | AF-04, AF-05                      |
| T-24 | Issued invoices keep the customer name and billing address they were issued with                                                                                                                  | AF-32 (DB-09)                     |

## Phase 2: shared contracts (design first, coordinated)

These change contracts many apps share. Each starts from its Phase A deliverable and a decision record in
[`DECISIONS.md`](DECISIONS.md).

| Task | What                                                                                                                                                                                                                                                                                                                           | Findings                          | Depends on                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- | ------------------------- |
| T-05 | One sibling-access rule in `@kitstak/entitlements`: integrations show read only when a sibling is view only, hide only when locked; bridges and apps use it                                                                                                                                                                    | AF-18                             | T-01                      |
| T-06 | [Verified in Preview](VERIFICATION.md#v-022-tenant-isolation). Seven restricted service logins, tenant enforcement and cross-app isolation tests. Production cutover remains separate.                                                                                                                                         | AF-08                             | T-00                      |
| T-07 | 64-configuration harness, a permanent CI gate: for every app set, each app's gate, nav, direct URLs, APIs, bridges, search and launcher behave; one owner for the module list CHECK                                                                                                                                            | AF-01, AF-14                      | T-00, T-05, T-19          |
| T-08 | **Verified complete** · Central authorization in Core: one permission and role model (templates, custom, multi-role, app roles, scopes, field rules), Portal search calling it                                                                                                                                                 | AF-10, AF-11                      | T-20                      |
| T-09 | Capability registry and `canAccess` in Core (CAP-01 to CAP-04): one server check resolving all six layers; org configuration beyond module on or off; move hardcoded rules (1099 threshold, time zone, currency) into configuration                                                                                            | AF-31                             | T-08, T-16                |
| T-10 | **Verified complete** · Canonical entities: one owner per master entity (customers, products, vendors, contacts, employees, facilities, addresses); one link mechanism with integrity; uuid ids across apps; bridges instead of reading CRM internals; restore an archived customer under its own code (ADR-009)               | AF-02, AF-12, AF-13, AF-15, AF-17 | T-03, T-15, B-07 (closed) |
| T-23 | **[Verified complete](VERIFICATION.md#v-021-event-contracts)** · Versioned event contracts and a transactional outbox with idempotent, retried consumers and failed-event recovery (EVT-01 to EVT-03)                                                                                                                          | AF-04, AF-05                      | T-04, T-17                |
| T-27 | Entitlement enforcement apart from billing (ADR-026, [`ENTITLEMENT_ACTIVATION.md`](ENTITLEMENT_ACTIVATION.md)): a preview-only enforcement switch, T-07's harness in preview with enforcement on, manual entitlements for existing organizations, the activation runbook; production activation only with the owner's approval | AF-01 (B-02)                      | T-07, T-05                |

## Phase 3: platform consolidation

| Task | What                                                                                                                                            | Findings     | Depends on                      |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------------------- |
| T-11 | End-to-end flow: close the four gaps (quote, deal to order, project to work order, labor to job); integer money across apps; correct the README | AF-16, AF-22 | T-10, T-23, B-05, B-07 (closed) |
| T-12 | Central audit service in Core; sign-in and token events audited per org                                                                         | AF-09, AF-25 | T-08                            |
| T-13 | Move the copied server modules into packages; one API error contract                                                                            | AF-19        | T-08                            |
| T-14 | UI consolidation: primitives into `@kitstak/ui`, shared 403 and view-only states, declarative Projects nav                                      | AF-20        | T-13                            |
| T-25 | Universal entity panel for customers, products, employees, facilities, vendors and projects, sections resolved by entitlement and permission    |              | T-08, T-10, T-14                |
| T-26 | Subscription removal: data export and the contractual retention policy                                                                          |              | T-18, owner policy              |

## Next

Monitor the identity job and the Pulse job to WMS work order link.
The production hold ended on December 21, 2026 ([`DIRECTIVE.md`](DIRECTIVE.md) section 7). Every fan-out merge
skipped the deploy, so production is behind `main` until the owner runs a release: a Supabase backup, the pending
migrations, then the deploy ([`docs/DEPLOYMENT.md`](../DEPLOYMENT.md), "Releasing to production").

## Prior plan and owner decisions

T-00, T-01, T-02, T-04 and T-24 are in review (PRs #208 to #213 and #215 to #225). T-15, the canonical entity
registry and data ownership matrix, is done and in review ([`ENTITY_REGISTRY.md`](ENTITY_REGISTRY.md)); its RC
decisions are OR-08 to OR-13, decided by the owner on 2026-12-11 (ADR-025, replacing ADR-011) with the readings
OR-90 to OR-95; B-07 is closed.

The rest of Phase A is written, fact-checked and in review: T-16 ([#228](https://github.com/KitStak/kitstak-platform/pull/228),
[`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md), OR-14 to OR-22), T-17
([#229](https://github.com/KitStak/kitstak-platform/pull/229), [`INTEGRATION_MATRIX.md`](INTEGRATION_MATRIX.md), OR-23
to OR-31), T-18 ([#231](https://github.com/KitStak/kitstak-platform/pull/231),
[`SUBSCRIPTION_LIFECYCLE.md`](SUBSCRIPTION_LIFECYCLE.md), OR-40 to OR-48, OA-09 to OA-14), T-19
([#232](https://github.com/KitStak/kitstak-platform/pull/232), [`CONFIGURATION_MATRIX.md`](CONFIGURATION_MATRIX.md),
OR-49 to OR-59), T-20 ([#233](https://github.com/KitStak/kitstak-platform/pull/233),
[`PERMISSION_REGISTRY.md`](PERMISSION_REGISTRY.md), OR-60 to OR-71) and T-21
([#227](https://github.com/KitStak/kitstak-platform/pull/227), [`READINESS.md`](READINESS.md), OR-32 to OR-39, OA-15 to
OA-18). Their gaps are AF-46 to AF-90. That completes the sixteen deliverables (PROC-06) once they merge.

Next: the owner reviews OR-08 to OR-87 (OR-08 to OR-13 decide B-07) and answers OA-06 to OA-18; the four fixes the
documents raised first land first: F-118 (preview secrets, AF-78, [#230](https://github.com/KitStak/kitstak-platform/pull/230)),
F-119 (WMS bill changes reach Ledger, AF-54, [#236](https://github.com/KitStak/kitstak-platform/pull/236)), F-120
(customers cannot delete an org, AF-67, [#234](https://github.com/KitStak/kitstak-platform/pull/234)) and F-121 (WMS
Owner user type and Pulse role, AF-51, [#237](https://github.com/KitStak/kitstak-platform/pull/237)), all in review.
The merge order for the architecture documents is in [`EXECUTION_LOG.md`](EXECUTION_LOG.md), Current state. Then Phase 2 starts from the designs: T-05 (CR-4 and LC-2), T-07 with T-19's matrix, T-08 from
T-20, T-09 from T-16 and T-23 from T-17.

**2026-12-11, owner decisions.** The owner answered B-03 to B-06 and OA-02 to OA-18 (ADR-019 to ADR-024,
[`OWNER_REVIEW.md`](OWNER_REVIEW.md), Owner answers). What it unblocks:

- T-11's deal to order gap is decided (ADR-020): a configurable "on deal won" workflow, off by default. T-11 still
  waits on T-10, T-23 and the B-07 rows.
- T-09 takes the tax threshold table (ADR-021) and T-26 the retention policy table with purge off (ADR-022).
- Every task reaching VERIFIED COMPLETE gets an independent reviewing agent (ADR-019). As amended on 2026-12-12, that
  review, green CI and answered review findings are enough to merge any PR; a person approves production actions only.
- New repository work from ADR-024: a shared structured logger and health routes in all seven apps (GL-6, TD-39).
  The owner approved it on 2026-12-12 on existing infrastructure; alerting waits for a paid log service, deferred
  until after the first paying customer.

Unblocked now and next: the retests (OA-18) on the preview database, T-05, and T-07 with T-19's matrix. B-07 is closed (see below), so T-10
starts with customers and T-11 follows T-10.

**2026-12-11, owner decisions on B-07 and B-02.** The owner decided domain and entity ownership (ADR-025, replacing
ADR-011) and separated entitlement enforcement from billing (ADR-026). What it changes:

- B-07 is narrowed to one question, Pulse jobs (OR-90). T-10 starts with customers, the first entity in the ADR-025
  order; its jobs part and T-11 wait. A T-10 step that would change a WMS tenant schema goes to the owner as its own
  proposal first.
- T-27 is new: enforcement verified in preview and turned on apart from billing, with the owner's approval.
- Order of work, from the owner's priorities: verification infrastructure first (T-00's remaining slices, T-07), then
  tenant isolation (T-06), shared permissions (T-08), capabilities (T-09), canonical entity ownership (T-10) and
  package boundaries (T-22), before broad consolidation (T-13, T-14, T-25). T-05 runs now next to T-07, because the
  harness checks the sibling rule it builds. The retests (OA-18) continue on the preview database.
- Unchanged: one fix or feature per PR, verification with screenshot evidence, an independent review per task, and a
  person's approval for security and financial changes (ADR-019; amended 2026-12-12: an independent reviewing agent
  is enough to merge, and a person approves production actions).

**2026-12-11, owner decisions on OR-90 to OR-95.** The owner approved the recommended readings: Pulse owns job
performance and costing records and WMS owns production execution jobs, linked when both are on (OR-90); WMS owns
executable BOMs and kit recipes, Projects material planning (OR-91); Crew is the authoritative writer of worked time
when on, Pulse's timekeeping the standalone fallback (OR-92); Core owns the shared employee identity, Crew the workforce
records (OR-93); other master entities stay put until each move is approved (OR-94); CRM owns quotes and Ledger
estimates, with a governed relationship when both are on (OR-95). What it changes:

- B-07 is closed. ADR-025 is accepted in full. One reading is recorded for review: Pulse's job costing is management
  costing, posted accounting stays in Ledger (OR-96).
- T-10's jobs part is unblocked: the Pulse job to WMS work order link, with existing ids and history kept. T-11 builds
  the quote to estimate relationship after T-10's customers step.
- B-02 continues: enforcement is prepared and verified in preview (T-27, T-07), the production check is a dated
  read-only file (`deploy/data-fixes/2026-12-11-b02-entitlement-usage-check.sql`), and the activation and rollback
  plan waits for the owner's approval ([`ENTITLEMENT_ACTIVATION.md`](ENTITLEMENT_ACTIVATION.md) section 9).
- Priorities are unchanged: T-05's remaining apps and T-07 first, then T-06, T-08, T-09, T-10 and T-22.
- [T-06 implementation and rollout](TENANT_ISOLATION.md) covers Pulse enforcement, the cross-app CI suite and the CRM and Projects migration plan.
