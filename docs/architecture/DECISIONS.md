# Architecture decisions

**Status: Live.** One record per decision. Never edit a decided record's outcome; add a new record that replaces it and
mark the old one replaced.

Format: id, date, status (proposed, decided, replaced by ADR-n), context, decision, consequences.

---

## ADR-001: Where the directive and architecture docs live

- **Date:** 2026-12-10 · **Status:** decided
- **Context:** The directive asks for the master directive in a root `AGENTS.md` and the tracking docs in
  `docs/architecture/`. This repo already uses the root `CLAUDE.md` for platform rules, and `apps/<app>/AGENTS.md` for
  each app's rules (loaded through that app's `CLAUDE.md`). A root `AGENTS.md` holding a 900 line directive would be a
  third rules file with a different meaning from the app `AGENTS.md` files.
- **Decision:** The directive is kept verbatim in `docs/architecture/DIRECTIVE.md`. Every tracking doc the directive
  lists lives in `docs/architecture/`, with [`README.md`](README.md) as the entry point. No root `AGENTS.md`.
- **Consequences:** Agents start from `docs/architecture/README.md`. The directive's file list (section 1.5) is met
  with this one path change.

## ADR-002: Evidence storage

- **Date:** 2026-12-10 · **Status:** decided
- **Context:** The directive asks for screenshots and evidence under `docs/architecture/evidence/`. The root
  `CLAUDE.md` says not to commit screenshots or QA output under `docs/`, and to attach them to the PR. The directive
  (section 5.5) allows large artifacts in CI or other persistent storage when the tracker links to them.
- **Decision:** Binary evidence (screenshots, traces, videos, raw logs) is attached to the PR or kept as a CI artifact,
  never committed. `docs/architecture/evidence/` holds only small text indexes: one markdown file per task with the
  fields the directive requires (section 5.5) and links to the PR attachments or CI artifacts. Short command output
  that proves a claim may be pasted inline in [`VERIFICATION.md`](VERIFICATION.md).
- **Consequences:** The repo stays small and the `CLAUDE.md` rule holds. Evidence lives as long as the PR or the CI
  artifact retention, so retention must be long enough for the final report (open question, see `BLOCKERS.md` B-03).

## ADR-003: Interim target while the architecture brief is missing

- **Date:** 2026-12-10 · **Status:** replaced by ADR-006
- **Context:** The directive governs against the "KitStak Enterprise Architecture Brief, sections 1 to 18", which is
  not in the repo, on the working machine or in the connected Drive.
- **Decision:** Until the brief is added, [`TARGET.md`](TARGET.md) restates the directive's own requirements (section
  1.3 and section 3) with stable ids, and the audit and matrix are built against those. Work that depends on detail
  only the brief would give (for example exact role templates or the canonical entity list) is not started.
- **Consequences:** The current-state audit, baseline and foundational fixes can go ahead. Reconciling the brief may
  add or change requirements; each change is a new record here.

## ADR-004: Status words

- **Date:** 2026-12-10 · **Status:** decided
- **Decision:** The compliance matrix uses exactly the directive's statuses: NOT REVIEWED, IMPLEMENTED, PARTIALLY
  IMPLEMENTED, MISSING, INCONSISTENT, ARCHITECTURALLY INCOMPATIBLE, BLOCKED, VERIFIED COMPLETE. IMPLEMENTED means the
  code appears to meet the requirement from reading it; only VERIFIED COMPLETE means it passed the completion gate with
  evidence and independent review.

## ADR-005: Architecture findings and the fix list

- **Date:** 2026-12-10 · **Status:** decided
- **Context:** `CLAUDE.md` tracks bugs as `F-<n>` in `docs/MASTER_FIX_LIST.md` and wants the id in each PR title. The
  audit produces findings that are a mix of bugs and architecture gaps.
- **Decision:** Audit findings get `AF-<n>` ids in [`CURRENT_STATE.md`](CURRENT_STATE.md). When a fix PR opens for one,
  it gets the next `F-<n>` in `docs/MASTER_FIX_LIST.md` (naming its AF id), the PR title carries the F id, and the AF
  row links to it.
- **Consequences:** The fix list stays the one place for bugs; architecture gaps that are not bugs stay as roadmap
  tasks.

## ADR-006: The brief is the governing specification

- **Date:** 2026-12-10 · **Status:** decided · **Replaces:** ADR-003
- **Context:** The owner supplied the KitStak Enterprise Architecture Brief (sections 1 to 18) as a Word file. Its own
  scope notes say its schema names, ownership split, repository layout, role templates and permission names are
  recommendations that must be reconciled against the existing code before migrations or major refactoring.
- **Decision:** The brief is kept as text in [`BRIEF.md`](BRIEF.md), with each figure transcribed (the Word file and
  its images are not committed, per ADR-002). [`TARGET.md`](TARGET.md) cites it and adds ids for what the directive's
  restatement did not cover (CORE-15 to CORE-18, ME, DOM, CAP, EVT, DB, FB, LIFE, UX-08 and UX-09, MAINT-09 and
  MAINT-10, AZ-21 to AZ-23, CFG, PROC). Where the brief's ownership differs from what is built, the conflict is listed
  as an RC row in `TARGET.md` and waits for an owner decision (B-07); the brief's intent is the target, its literal
  names are not.
- **Consequences:** B-01 is resolved. T-08 and T-09 can be designed. The six RC rows block the design of the tasks they
  touch, not the audit.

## ADR-007: Approval gate before code, schema or migration changes

- **Date:** 2026-12-10 · **Status:** decided
- **Context:** The directive asks for continuous execution once the baseline exists. Brief section 16 restricts that:
  no change to production code, database schemas or migrations until the initial audit and the modernization plan
  have been reviewed and approved (PROC-01). The brief is the governing spec, and the restriction is the more cautious
  of the two.
- **Decision:** Brief section 16 wins. Until the owner approves [`ROADMAP.md`](ROADMAP.md) (B-08), work is limited to
  read-only audit, the section 16 deliverables as documents, and test-only additions that characterize current
  behavior without changing it (PROC-02). Phase 1 fixes, including the data-loss finding AF-02, wait for approval.
- **Consequences:** No production code or migration lands from this program before sign-off. A finding that is an
  active production risk is raised with the owner directly instead of waiting in the plan.

## ADR-008: Owner approval to execute

- **Date:** 2026-12-10 · **Status:** decided
- **Context:** ADR-007 held all code, schema and migration work until the owner approved the audit and roadmap (B-08).
  Asked whether to open a PR for that review, the owner replied: "No, execute the directive".
- **Decision:** B-08 is resolved: the audit and roadmap are approved and execution starts, in roadmap order, under the
  directive's loop. The directive's escalation rules still hold: destructive operations, production environments,
  irreversible migrations, material security tradeoffs and significant deviations from the brief go to the owner.
  The RC rows (B-07) are such deviations and stay open; tasks that need them wait.
- **Consequences:** Work lands in the working tree, kept apart by task so each becomes its own PR. Nothing is committed
  or pushed until the owner asks, per the root `CLAUDE.md`.

## ADR-009: A deleted customer's code stays reserved

- **Date:** 2026-12-10 · **Status:** decided
- **Context:** T-03 stops WMS from erasing shared customers: deleting a client now archives its `core.customers` row,
  so invoices, CRM links and project pointers keep a real customer. The archived row keeps its code, and codes are
  unique per org, so a new WMS client or Ledger customer cannot reuse it. There is no restore. The independent review
  raised this as a product decision. Options: keep the code reserved, add a restore action now, or free the code by
  renaming the archived row.
- **Decision:** The owner chose to keep the code reserved ("Keep code"). WMS and Ledger refuse the code, whatever its
  case, with a message that names the deleted customer and asks for another code.
- **Consequences:** A client deleted by mistake comes back under a new code until a restore exists. Restoring an
  archived customer under its own code is part of T-10 (explicit linking and one owner per customer). Renaming
  archived rows to free codes is ruled out: other apps' history points at them.

## ADR-010: Crew job hours can reach Pulse jobs through a workspace setting

- **Date:** 2026-12-10 · **Status:** decided
- **Context:** AF-05 found Crew hours reach Pulse with no job, so job labor cost looks too low until a supervisor
  accepts the suggested hours with "Use these hours". That is by design: the Crew spec (decision 0.2 item 3, section
  8.2) says Crew only suggests job hours. Options: keep the design, keep it and warn about hours nobody accepted, split
  approved hours by job always, or add a workspace setting that does it.
- **Decision:** The owner chose a workspace setting in Pulse, off by default, that writes approved Crew job hours into
  the Log work lines automatically. A day's regular, overtime and double time hours are split across its jobs in
  proportion to each job's share of the clocked minutes; hours on no job stay "not on a job". Only jobs of the same
  org count. Lines a supervisor saved by hand are never overwritten or added to.
- **Consequences:** The Crew spec records the setting as an owner-approved exception. Hours synced before the setting
  is turned on are not backfilled, and closed months stay as they are. The overtime split is a default the owner can
  change.

## ADR-011: Data ownership: incremental move to Core master data

- **Date:** 2026-12-10 · **Status:** replaced by ADR-025 (owner decision of 2026-12-11). ADR-025 confirms RC-01 and
  RC-03 to RC-06 as written here, and RC-02 with the readings OR-90 and OR-92 approved the same day. Chosen under autonomous
  execution; RC-01 and RC-02 deviated from the brief (DOM-03, DOM-04, DOM-05)
- **Context:** T-15 mapped every shared entity to its owner today and its target owner
  ([`ENTITY_REGISTRY.md`](ENTITY_REGISTRY.md)). The brief puts master data in Core with one id and app extensions (ME,
  DOM-08) and gives each domain one writer (DOM-01 to DOM-08). The code differs in six places, the brief's
  reconciliation rows RC-01 to RC-06: WMS owns work orders, Pulse owns jobs and punches, `core.customers` has two
  writers and other masters live in apps, platform tables share `core`, the package layout differs, and CRM has no
  quote. The brief says its ownership split is a recommendation to reconcile with the code.
- **Decision:** Six choices, each detailed with its options in `ENTITY_REGISTRY.md` section 4:
  - RC-01 (OR-08): WMS owns kitting work orders and kit recipes; Projects plans and asks WMS for a work order through a
    WMS bridge command, linked by the existing `created_from` edge.
  - RC-02 (OR-09): Pulse keeps jobs and job costing; Crew is the single writer of worked time when Crew is on; manual
    and file punches stay the fallback without Crew.
  - RC-03 (OR-10): master data moves to Core one entity at a time, each behind one Core write service, ids kept:
    customers, vendors, products, facilities, people, then contacts, addresses, units, services, departments and
    documents. WMS keeps reading `wms.clients` and gets an extension row for every core customer.
  - RC-04 (OR-11): no `platform` schema; `core` holds platform services and master data, documented apart.
  - RC-05 (OR-12): the repository grows toward the brief's layout; new shared code uses its names; T-22 enforces the
    dependency direction.
  - RC-06 (OR-13): CRM gets a thin quote record; the Ledger estimate is its priced extension when Ledger is on.
- **Consequences:** No data moves in one step and every app keeps its standalone behavior. T-10 builds the Core write
  services in the RC-03 order and addresses AF-36, AF-37, AF-39 and AF-41 to AF-45 with them; AF-38 needs the WMS bridge, and AF-40 belongs to the auth work. T-16 manifests list owned, extended and read entities
  from the matrix. T-17 catalogues `quote.approved.v1` (CRM), `work_order.released.v1`, `production.completed.v1` and
  `time_entry.approved.v1` (Crew). T-21 plans one migration and reconciliation per RC-03 step. Until the owner
  confirms OR-08 and OR-09, DOM-03, DOM-04 and DOM-05 stand as the brief writes them and RC-01 and RC-02 stay
  recorded deviations; `TARGET.md` is amended only after that confirmation. Each choice can be changed on its own through its OR entry.

## ADR-012: Capability registry and app manifests

- **Date:** 2026-12-10 · **Status:** proposed, pending owner review (OR-14, OR-16, OR-17)
- **Context:** T-16 ([`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md)) found that each app decides on its own which
  sibling features to show, from module flags, table probes and hand-written app combinations, and that a view only
  sibling hides integrations (AF-18). CAP-01 to CAP-05 ask for one registry, one manifest per app and one check.
- **Decision:** The registry and the app manifests live in a new package `@kitstak/capabilities` at
  `packages/platform/capabilities`, as typed data (CR-1). Capability ids are host app first and never equal a
  permission id; one check, `can(ctx, { capability, permission })`, takes either or both (CR-3). A cross-app capability
  resolves by mode: `read` is on, read only, when every required app is at least view only; `write` also needs full
  access to the app it writes; a capability that closes a fallback needs full access on every provider (CR-4).
- **Consequences:** One new workspace glob and CI matrix entry for `packages/platform/*`. T-05 implements CR-4 as the
  registry's first consumer; T-09 builds the package and adds layers 2 to 6 behind the same check; T-19 and T-07 use the
  registry as the oracle for the 64 configurations. Each choice can be changed on its own through its OR entry.

## ADR-013: One Core event outbox

- **Date:** 2026-12-10 · **Status:** proposed, pending owner review (OR-23, OR-25, OR-28)
- **Context:** T-17 ([`INTEGRATION_MATRIX.md`](INTEGRATION_MATRIX.md)) found three consumer inboxes with different
  delivery rules, emitters that swallow errors, and no failed-event recovery (AF-04, AF-57 to AF-60). EVT-01 to EVT-05
  ask for versioned contracts, a transactional outbox, idempotent consumers and recovery.
- **Decision:** One outbox in Core: the publisher writes `core.event_outbox` in its own transaction, with one
  `core.event_deliveries` row per consumer app (D1). Delivery is at least once; consumers dedupe by event id and write
  by natural key (D3). Publishing fails only on the outbox insert, which rolls the business change back; contracts are
  checked in tests and at consume, never at publish (D6).
- **Consequences:** A new core migration and an insert grant and row policy per app role (T-23). Today's inboxes stay
  until each kind moves, one at a time (D8, OR-30). A missing grant fails the user's write until fixed, so per-role
  tests come before each kind moves.

## ADR-014: Central permissions

- **Date:** 2026-12-10 · **Status:** proposed, pending owner review (OR-61, OR-62, OR-64)
- **Context:** T-20 ([`PERMISSION_REGISTRY.md`](PERMISSION_REGISTRY.md)) mapped seven permission models with different
  vocabularies, multi-role rules (AF-11) and one app's role raising another's (AF-51). AZ-08, AZ-09 and AZ-21 ask for one
  registry and per-app roles.
- **Decision:** A new package `@kitstak/permissions` holds the registry, role templates and the pure resolver; role
  assignments and custom roles are rows in `core` (PR-2). Several roles combine as a union (PR-3). Another app's role
  never raises access at run time; at most it suggests a role (PR-5).
- **Consequences:** F-121 lands first. T-08 builds the package and moves one app per PR (OR-71). Only Portal changes
  under the union rule. The WMS-derived Pulse roles above the org role mapping are listed for the owner to confirm,
  not written as rows.

## ADR-015: Subscription lifecycle: view only, then archive, never automatic deletion

- **Date:** 2026-12-10 · **Status:** proposed, pending owner review (OR-44, OR-47, OR-48)
- **Context:** T-18 ([`SUBSCRIPTION_LIFECYCLE.md`](SUBSCRIPTION_LIFECYCLE.md)) found no retention clock or removal
  export (AF-68) and that an owner can hard-delete an org with no live subscription (AF-67). LIFE-02 to LIFE-06 ask that
  removal stop new work, keep history, offer an export, follow a retention policy and never delete data because a
  subscription ended.
- **Decision:** A removed app is view only, never locked by a lifecycle step (LC-8). After the retention period it is
  archived: read only to staff, restorable, exported on request, deleted only on a written request run by staff
  (LC-5). Nothing is deleted automatically. Customers cannot hard-delete an org: F-120 refuses it now; the target
  self-service close is a soft delete with a 30 day restore window before a staff purge (LC-9).
- **Consequences:** Until the owner sets the retention period (OA-09), view only with no end stays. T-26 builds the
  export, the archived state and the soft close on top of F-120.

## ADR-016: Cross-app event contracts and delivery gating

- **Date:** 2026-12-11 · **Status:** proposed, pending owner review (OR-24, OR-27)
- **Context:** T-17 ([`INTEGRATION_MATRIX.md`](INTEGRATION_MATRIX.md) section 5.3) found twelve event kinds with no
  version or common naming, declared separately in each consumer, and publishers deciding alone whether a consumer gets
  an event (G-4, G-8). EVT-01 asks for versioned contracts, EVT-05 for consumers that act only when entitled,
  configured and authorized. ADR-013 covers the outbox, not these contracts.
- **Decision:** Event types are named `<entity>.<event>.v<major>`; a breaking payload change is a new major version
  published next to the old one. Every event uses one envelope (type, event id, tenant, entity, source, actor, time,
  payload). Contracts live in `@kitstak/contracts`, one zod schema per type and version, with a registry naming each
  type's single publisher and its consumers. The publisher writes deliveries only for entitled consumer apps; the
  consumer decides at delivery: locked skips, view only holds up to 30 days, full processes.
- **Consequences:** A payload change is a reviewed change both sides compile against. Publishers stop reading consumers'
  schemas. The 30 day hold follows LC-1 (T-18). F-119 holding bill notes for any Ledger state is settled at T-23.

## ADR-017: Refusal status codes across apps

- **Date:** 2026-12-11 · **Status:** decided December 18, 2026 under DIRECTIVE §6.7 (OR-51)
- **Context:** T-19 ([`CONFIGURATION_MATRIX.md`](CONFIGURATION_MATRIX.md) section 6.1) found plan refusals answer 402
  in most places but 403 in three (CRM and Projects public forms below full, CRM seat limit), and no single answer for
  a bridge read whose provider app is off. CFG-02, CFG-03 and AZ-20 need one expected code per cause that leaks
  nothing.
- **Decision:** 402 for every plan refusal (app locked or absent, view only write, a plan quantity used up, a bridge
  read or cross-app write whose provider is off), with a plan code naming the cause. 403 for a permission refusal. 404
  for a record outside the user's org or scope and for a page of a capability that is off. Checks run in T-20's order
  ([`PERMISSION_REGISTRY.md`](PERMISSION_REGISTRY.md) section 5.1).
- **Consequences:** CRM public form submit, Projects public form answer and the CRM seat limit move from 403 to 402,
  with regression coverage for CM-3 and X-1 to X-3. Projects uses a server action that carries `NOT_ENTITLED`.
  The domain error and HTTP serializer carry 402. The action transport itself has no 402 guarantee.
  Full and view-only public submissions remain available under LC-7. CRM suppresses trapped submissions
  without saving them. Explicit provider requests use 402 when the plan blocks access. Optional integrations
  can remain unavailable while the app continues operating. See [V-030](VERIFICATION.md#v-030-subscription-configurations).

## ADR-018: Scopes and sensitive permissions

- **Date:** 2026-12-11 · **Status:** proposed, pending owner review (OR-65, OR-67)
- **Context:** T-20 ([`PERMISSION_REGISTRY.md`](PERMISSION_REGISTRY.md) section 7.1) found scopes meaning opposite
  things (an empty Crew site list means all, an empty WMS warehouse list means none after F-114), facility scope in two
  id spaces, customer scope in WMS only (AZ-13, AZ-14), and agent actions that tokens use today reaching high-risk
  permissions (AZ-22). ADR-014 records PR-2, PR-3 and PR-5, not PR-6 or PR-8.
- **Decision:** A scope sits on the role assignment; `all` is explicit and an empty list means none. Facility scope
  holds `core.facilities` ids and customer scope `core.customers` ids. The database enforces org isolation and, once
  an app moves, facility and customer scope as row policies; permissions stay in `authorize()`. Granting a high-risk
  permission needs an owner or admin with a fresh session and is audited. No token grants, manages roles or changes a
  scope; a token uses a high-risk permission only through a named agent action on today's list.
- **Consequences:** The migration writes `all` where empty means all today and rewrites warehouse and site ids to
  facility ids one to one. Token lists stay as they are (D13). T-06 builds the org policies, T-08 the scope policies,
  T-15 the facility master.

## ADR-019: Independent review and human approval

- **Date:** 2026-12-11 · **Status:** accepted (owner, resolves B-04)
- **Context:** The directive forbids an implementer approving its own work (STEP 6, ACC-08). Until now the Claude PR
  review covered code, and nobody was named to review evidence.
- **Decision:** Every task that is to reach VERIFIED COMPLETE gets an independent reviewing agent, started fresh, that
  did not implement it and reads the code and evidence, not the implementer's summary. The implementing agent never
  approves its own work. Changes to security (auth, sessions, tokens, permissions, tenancy, secrets) and to money
  (billing, entitlements, invoices, payments, tax) also need a person's approval before they merge or deploy.
- **Consequences:** `VERIFICATION.md` records the reviewer and the human approver per task. Until the amendment below,
  a security or financial PR was not merged on an agent's review alone.
- **Amended 2026-12-12 (owner):** a person's approval is no longer needed to merge a pull request, security and money
  changes included. A PR merges when CI is green, every Claude and Codex finding is answered or fixed, and an
  independent reviewing agent (started fresh, not the implementer) has reviewed the code and evidence and found
  nothing open; a change to auth, sessions, tokens, permissions, tenancy or secrets also gets `/security-review`. The
  owner reviews merged work afterwards, in batches. A person's approval is still needed for every production action:
  production migrations and data fixes, production environment changes, entitlement activation (OA-21), live billing
  and real financial transactions. `VERIFICATION.md` records the reviewing agent per task; the human approver column
  applies to those production actions. The `main` ruleset, a repository setting only the owner changes, still asks a
  person to approve AI-attributed pull requests; a session merges a PR that meets this rule with the administrator
  bypass (see Merging below).
- **Merging, 2026-12-12 (owner):** the owner authorized sessions to merge with the administrator bypass, so work
  keeps moving. Only a PR that meets the rule above is merged that way: CI green, every Claude and Codex finding
  answered or fixed, and an independent reviewing agent with no open finding. A PR stacked on an unmerged branch, a
  draft, or one with a failing check is never merged with the bypass.

## ADR-020: A won deal does not create a WMS order by default

- **Date:** 2026-12-11 · **Status:** accepted (owner, resolves the last part of B-05)
- **Context:** B-05 asked whether a won CRM deal creates a WMS order (T-11, ACC-05).
- **Decision:** No order is created by default. Creating downstream records (a WMS order, a project, an invoice) from
  a won deal is an opt-in workflow the org configures, and it runs only when the target app is entitled, the acting
  user holds the target app's create permission, and the deal's data passes the target's validation (customer linked,
  items known, ship-to set). A failure leaves the deal won and reports what is missing; it never creates a partial
  record.
- **Consequences:** T-11 builds a configurable "on deal won" workflow on the T-23 event layer
  (`deal.won.v1`), checked by `canAccess` (T-09) and `authorize()` (T-08). The standalone CRM is unchanged.

## ADR-021: Tax reporting thresholds are configuration

- **Date:** 2026-12-11 · **Status:** accepted (owner, resolves B-06 as a design rule)
- **Context:** Ledger fixes the 1099 threshold at $600 with no tax year (AF-31, MAINT-04).
- **Decision:** Reporting thresholds are data keyed by tax year, jurisdiction and form type (for example 2026, US
  federal, 1099-NEC), each row citing its source. A report uses the row for the payment's tax year. No threshold is
  hardcoded.
- **Consequences:** Before the values are entered, the applicable requirements for each year and form are confirmed
  against the regulator's published guidance and by the owner's accountant; until then the current value stays and is
  labeled unconfirmed. Built under T-09 (organization configuration).

## ADR-022: Data retention: configurable, with a 90 day recovery period

- **Date:** 2026-12-11 · **Status:** accepted (owner, answers OA-09 to OA-14)
- **Context:** LIFE-05 found no retention policy; T-18 proposed 12 months of view only (OA-09 to OA-14).
- **Decision:** Retention is a configurable policy, not a constant. The default recovery period after an app is
  removed, a plan ends or a record is archived is 90 days, extended where a contract, regulation or legal hold needs
  longer. No job deletes production customer data automatically until a written policy is approved by the owner;
  until then expiry only marks data as eligible and reports it.
- **Consequences:** T-26 builds the policy table, the eligibility report and export; purge stays off. OA-10 to OA-13
  (price of view only, grace, deletion on request, re-add price) are covered only as far as this decision goes, and the
  terms of service text (OA-14) waits for the approved policy. Supersedes the 12 month recommendation in T-18 for the
  default only.

## ADR-023: Evidence retention

- **Date:** 2026-12-11 · **Status:** accepted (owner, resolves B-03 and OA-16)
- **Context:** Evidence must outlive default GitHub artifact retention (90 days or less) to reach the final report.
- **Decision:** Routine verification evidence (screenshots, test output, review records) is kept 12 months. Acceptance
  reports for a major release are kept for the supported lifetime of that release.
- **Consequences:** Evidence is stored where it lasts that long (repository paths under the evidence index or a
  storage location with that retention), not only as CI artifacts; `VERIFICATION.md` links each item.

## ADR-024: Centralized structured logging

- **Date:** 2026-12-11 · **Status:** accepted (owner, 2026-12-12) in the form below: the repository part now, on
  existing infrastructure; every paid logging service deferred
- **Context:** No app reports errors centrally (TD-39, GL-6, RD-8). The platform runs on Vercel and Supabase; WMS has
  a logger (`apps/wms/src/server/log.ts`) and the other apps log to the console. The proposal of 2026-12-11 added
  Vercel and Supabase log drains into a paid log service (Axiom recommended).
- **Decision:** Build for scale now, pay for scale when revenue justifies it.
  - Repository work, approved: one shared logger package built from the WMS logger, writing JSON lines with app, org,
    request id, user id, route and level, sensitive keys redacted, with a `reportError` hook that a log service or
    error tracker can be attached to later without touching the apps; health routes in all seven apps.
  - Interim, at no added cost: the logs go to standard output and error, where Vercel runtime logs (dashboard, CLI and
    API) keep them, and the database, auth and API logs stay in the Supabase dashboard. No log drain on either
    platform.
  - Deferred until after the first paying customer: Axiom or any other log service, Vercel log drains, the Supabase
    log drain add-on and a hosted error tracker. Each needs the owner's explicit approval, as does any other
    recurring expense.
  - Paid centralized logging blocks neither entitlement activation (OA-21) nor the first commercial launch.
- **Consequences:** Searching logs and alerting stay limited to what Vercel and Supabase show on the current plans
  (how long Vercel keeps runtime logs on the current plan is unverified). Alerts on 5xx rates and failed crons wait
  for the log service. Because every app writes one JSON format through one hook, attaching a drain or tracker later
  is configuration plus one adapter.

## ADR-025: Domain and entity ownership (owner, B-07)

- **Date:** 2026-12-11 · **Status:** accepted (owner), in full since the owner approved OR-90 to OR-95 the same day.
  Replaces ADR-011
- **Context:** ADR-011 proposed one owner per entity for the six places where the brief and the code differ (RC-01 to
  RC-06, OR-08 to OR-13). The owner decided the ownership on 2026-12-11 ([`OWNER_REVIEW.md`](OWNER_REVIEW.md), Owner
  answers, B-07).
- **Decision:**
  - Core owns organizations, customers, vendors, products, facilities, user identities and shared employee identities.
  - CRM owns leads, opportunities, commercial quotes and sales activity.
  - Projects owns projects, programs, planning and operational requirements.
  - WMS owns executable operational work orders, production execution jobs, inventory, receiving, fulfillment and
    shipping.
  - Crew owns workforce scheduling, attendance and timekeeping.
  - Pulse owns performance analytics, operational reporting and derived analytical metrics, and job performance and
    costing records (OR-90).
  - Ledger owns financial estimates, accounting transactions, invoices, payments and financial records.
  - Every entity has one authoritative owner. Other apps reference canonical ids and never keep their own
    authoritative copy. App-specific extensions of an entity stay in that app's domain.
  - Core is available in all 64 configurations, Portal only included. Each of the six apps works on its own and
    integrates progressively as others are turned on.
  - A won CRM deal creates no executable WMS order unless an authorized, configured workflow requires it and every
    operational prerequisite is met (ADR-020).
  - Database: the shared PostgreSQL database stays, with isolated production and preview environments, a schema per
    domain, canonical ids and enforced tenant isolation. Existing WMS tenant schemas are not restructured without a
    separate migration proposal, impact assessment and owner approval.
- **Reconciliation with ADR-011:**
  - RC-01 (OR-08) confirmed: WMS owns work orders and executes; Projects plans and asks WMS through a bridge. Kit
    recipes stay with WMS as the executable bill of materials (OR-91).
  - RC-02 (OR-09) confirmed: Crew is the authoritative writer of worked time when Crew is on; Pulse keeps its own
    timekeeping as the standalone fallback while Crew is off (OR-92). Pulse jobs (OR-90): Pulse owns job performance
    and costing records and WMS owns production execution jobs; with both apps on, a Pulse job links to the WMS
    execution records, keeping every id, historical link and Pulse's standalone use.
  - RC-03 (OR-10) confirmed for the entities the owner named, in the ADR-011 order: customers, vendors, products,
    facilities, people (shared employee identity in Core, Crew's workforce records and extensions, OR-93). Every other
    master entity keeps its current owner until its own migration proposal is approved (OR-94).
  - RC-04 (OR-11) confirmed: no `platform` schema; domain schemas in one database.
  - RC-05 (OR-12) consistent: package boundaries are a priority (T-22); no other repository restructuring.
  - RC-06 (OR-13) confirmed with the owner's split: CRM owns commercial quotes and Ledger owns financial estimates,
    with a governed relationship when both apps are on and each standalone otherwise (OR-95). Pulse quote scenarios
    are models, not quotes.
  - Kit recipes and executable bills of materials stay with WMS; Projects owns material planning requirements (OR-91).
- **Consequences:** `TARGET.md` DOM-01 to DOM-06 are reworded to the owner's wording; RC-01 and RC-03 to RC-06 are
  marked decided. RC-02 is decided too, so B-07 is closed. T-10 starts with customers. Any T-10 step that would change
  a WMS tenant schema goes to the owner as its own proposal first. The Pulse job to WMS execution link and the quote to
  estimate relationship are built in T-10 and T-11 with the existing ids. One reading under these decisions is recorded
  for review: Pulse's job costing is management costing, and posted accounting stays in Ledger (OR-96). These are
  decisions, not implementation: no compliance status changes until the work is verified.

## ADR-026: Entitlement enforcement separate from billing go-live (owner, B-02)

- **Date:** 2026-12-11 · **Status:** accepted (owner)
- **Context:** Production runs with every app open (`ENTITLEMENTS_DEV_ALLOW_ALL=1`) until billing go-live, where
  `docs/billing/GO-LIVE.md` step 11 turns enforcement on. The entitlement gate could not be proven in production (B-02).
- **Decision:** Technical entitlement enforcement is prepared, verified and activated apart from commercial billing.
  Enforcement is verified in preview first; existing organizations get their access as manual entitlements before
  billing launches; the activation procedure, access validation, dependencies, risks and rollback are written down.
  Production enforcement and live billing are not turned on without the owner's explicit approval.
- **Consequences:** [`ENTITLEMENT_ACTIVATION.md`](ENTITLEMENT_ACTIVATION.md) is the plan (task T-27). It needs a
  preview-only switch in `deploy/push-env.mjs`, T-07's harness run in preview with enforcement on, one manual grant on
  production (OA-19) and a choice for each trial (OA-20). B-02 stays open until the owner approves activation.
- **Owner answer, 2026-12-12:** the activation and rollback plan (`ENTITLEMENT_ACTIVATION.md` sections 6 and 8) is
  approved on two conditions: a successful rollback rehearsal in preview, and targeted environment changes, so
  activation and rollback change the entitlement flag and nothing else. Every prerequisite is completed first, and
  production activation still needs the owner's final approval once every go criterion passes. Both test trials
  expire naturally (OA-20); the expiry, view only, data retention and restoration are verified. Live billing stays
  deferred until the owner authorizes the commercial launch.

## ADR-027: Explicit business contacts and reusable addresses

- **Date:** 2026-12-13. Owner requested implementation of ME-04 and ME-08 under ADR-025 after the
  two proposals. OR-94 remains in effect for other entities.
- **ME-04.** Core owns explicitly shared business contact identities, business channels and typed customer
  or vendor relationships. Portal organization owners and admins manage them. Email equality is not identity.
  CRM owns private board fields and interactions. Workforce, login and recipient records stay local.
- **ME-08.** Core owns reusable, versioned defaults by owner and purpose. Billing belongs to a customer,
  remittance to a vendor, site to a facility, and shipping to any of those owners. Issued documents and
  shipment snapshots remain unchanged. No existing private data is automatically published.
- **Recovery.** Preserve history and source keys. Disable the directory entry point before investigating
  a failed rollout. Do not copy historical contact or address snapshots back over live app data.

## ADR-028: Owner approval for shared records, workflow defaults and event retention

December 14, 2026. Accepted by the owner. This records policy. Implementation and deployment evidence remain separate.

- Core owns customers, products, vendors, shared contacts and addresses, employee identity,
  facilities, departments, service definitions and document references. Keep private context,
  payroll, pricing, document content and permissions in the source application. Preserve issued
  transaction snapshots. ADR-027 still applies. Never combine ambiguous records automatically.
- Organizations opt into downstream creation. Recheck tenant, entitlement, permissions,
  source version and required business fields before writing. A won deal may request a WMS order
  or Projects project. Quote approval may record the approval in Ledger. A Projects build may
  request WMS work. Approved Crew time may feed Pulse. Approved WMS billing may create a draft
  invoice. Deduplicate retries. No automatic sending, shipping, payment or posting.
- Retain completed event envelopes for 90 days after all consumers complete. Hold unfinished
  and parked deliveries until resolved. Keep recovery history 365 days. These windows do not
  authorize deleting source documents, financial records or business history.
- Production rollout requires verified backups, rollback procedures and successful Preview tests.
  No live financial transactions during verification.

---

## ADR-029 Bounded audit records for repeated attempts

**Status** Decided December 18, 2026 under DIRECTIVE §6.7. T-12, PR-8.

**Context** An authenticated client can repeat a refusal without changing any business data. One durable
row per refusal in each stream would permit unbounded growth. Waiting on the same denial lock can also
exhaust a service connection pool. Unverified organization hints cannot establish membership.

**Decision** Keep grants and committed writes transactional. Attempt to record each organization permission
refusal after checking identity and membership. Skip repeat denials under contention or above six events per
actor, organization and source per rolling minute. Token writes use a single outcome path with separate
budgets for refusals and dry runs. See [V-031](VERIFICATION.md#v-031-organization-audit-history) for limits.

**Consequences** History identifies affected actors and workspaces but cannot give exact request counts.
Do not infer an absence of attempts from gaps. Pre-authentication and unverified targets remain unattributed.
An unavailable audit service must preserve the original refusal. Process-local limits alone would reset on
restart and vary across replicas, so PostgreSQL coordinates the budgets across services.

## ADR-030: The build order of the program is accepted as it was

**Status** Decided December 24, 2026 by the owner (OR-146). PROC-04.

**Context** The brief asks for the shared foundation before the individual apps, in the order of its figure 9. An
independent reviewer compared that order with the merge dates. The audit, the design documents and most of the shared
foundation came first, but not step by step: capabilities merged before the entity code, events and the configuration
checks before the shared services were done, and some Projects features in between
([V-053](VERIFICATION.md#v-053-round-two-rows-proven-in-pull-request-ci)).

**Decision** The order in which the work was done is accepted. Nothing is rebuilt to follow the figure.

**Consequences** PROC-04 is complete with this accepted difference. The shared services that are still partial stay
open under their own rows (CORE-14 to CORE-17).

## ADR-031: Rule engines and domain code stay in the apps

**Status** Decided December 30, 2026 by the owner (OR-140, MAINT-10).

**Context** `TARGET.md` names one shared workflow engine and shared packages for domain, integration and master data code.
The shared engine exists and the WMS reads its rule conditions through it, but the CRM, the WMS and Projects run their
own rules on their own tables. Moving one rule table changes the guard runner, the work queue and a bridge in one release
(`CAPABILITY_REGISTRY.md` 8.3). Domain logic lives in the app that owns it.

**Decision** The rule engines of the CRM, the WMS and Projects stay where they are, and `@kitstak/workflow` stays for the
rule conditions of the WMS and for new rules that need more than one app. Domain code stays in its app. No packages are made for
the domain, integration and master data groups.

**Consequences** CORE-15 and MAINT-10 close as accepted limitations once an independent reviewer has read them against this
decision. A rule that has to be shared later is moved on its own, with its own proposal.
