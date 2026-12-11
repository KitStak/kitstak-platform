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
