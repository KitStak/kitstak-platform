# KitStak Projects migrations (`pm` schema)

Hand-written SQL, applied by `pnpm --filter kitstak-projects db:migrate` (`scripts/db-migrate.ts`).

- Only files listed in `meta/_journal.json` are applied, strictly in `idx` order.
- Applied tags are recorded with a content hash in `drizzle.__kitstak_projects_migrations`;
  editing an applied file aborts the run. Add a new migration instead.
- Each migration runs in its own transaction under a `pg_advisory_lock` (skipped with a warning on
  a transaction-mode pooler URL, port 6543 / `pgbouncer=true`; use the direct URL, `DIRECT_URL`).
- Statements are separated by `--> statement-breakpoint` lines.
- Every `pm` table has RLS enabled (no policies; the server role owns the tables).
- **Never run `drizzle-kit push`.** The Drizzle schema in `src/server/db/schema/` mirrors these files
  for typed queries only.
- Requires the shared platform tables first (`core.organization`, `core."user"`, `core.customers`):
  run `pnpm --filter @kitstak/db db:migrate` (and the CRM migrations) before this.

| File | Contents |
| --- | --- |
| `0000_pm_init.sql` | `pm` schema: spaces, projects, members, statuses, sections, milestones, labels, custom fields, tasks (+ full-text `search`), task labels, dependencies, watchers, comments, attachments, append-only activity log, time entries, notifications, goals + key results, saved views, dashboards, automations + runs, templates, forms + submissions, integration links, user prefs, favorites, recents. Widens the entitlement module CHECK to include `projects`. |
| `0001_integration_events.sql` | `pm.integration_events`: cross-app event inbox written by CRM/WMS through `@kitstak/pm-bridge` (deal stage changes, orders shipped, tasks created from a sibling app) and drained by Projects into automation events. |
| `0002_cycles_triage.sql` | `pm.cycles` (time-boxed cycles per project, numbered, auto rollover), `pm.cycle_tasks` (task membership history for burndown and scope change), `pm.triage_items` (intake queue: accept, decline, snooze, merge as duplicate). |
| `0003_record_triggers.sql` | `pm.record_triggers` (cross-app recipes: CRM deal won creates a project from a template, WMS receipt discrepancies and cycle count variance create tasks) and `pm.record_trigger_runs` (one run per trigger and record, with what was created). |
| `0004_undash_copy.sql` | `pm.undash(text)` and a one-time clean-up of en/em dashes in task titles and descriptions, time entry notes, cached CRM/WMS record titles and notifications (ranges read "to", other dashes a middle dot). |
| `0005_link_paths.sql` | Integration links store a path in `cached_url` (no host). Strips the origin from existing rows; the app adds the current CRM/WMS origin when it renders a link. |
| `0006_programs.sql` | 0006 programs: kind on projects, tasks and templates; saved view surface; workspace calendar; program settings, attributes, variants, price card versions, rules and lines, one time charges, builds, build output, ledger, month closes, build schedules, wizard drafts; notification kind program; time entries project index. Guard triggers `KP101` to `KP105` (a build is never a subtask, kinds never change, builds move only through the domain, `pm.builds` matches its task at commit) and the finish trigger that keeps `pm.builds.finished_on` in step with the status. |
| `0007_notification_emails.sql` | Notification emails: `email_handled_at` (the scheduler is done with the row) and `emailed_at` (the email went out) on `pm.notifications`, with a pending index and a sent index. Existing rows are marked handled so the first run sends nothing old. |
| `0008_ledger_links.sql` | KitStak Ledger links: `ledger_invoice` and `ledger_close_task` added to the target type CHECKs of `pm.integration_links` and `pm.integration_events`, and `ledger` to the event source CHECK, so Ledger collections follow ups and close tasks become Projects tasks with a chip back to the invoice or the close (never an amount). |
| `0009_repair_task_positions.sql` | Rewrites every task `position` that is not a valid fractional-indexing key but has a letter head (such as DUDE's `z00022` and `z00023`) into a valid key with the same sort order: a short integer part is padded with `0`, trailing zeros of the fraction are dropped, and a key is only rewritten when no other task of the project holds the new key. Other shapes are left alone and counted. Safe to run again (fix list F-71). |
| `0010_finish_on_program_clock.sql` | The build finish triggers (0006) take "today" from the transaction setting `pm.now` when the app sets it, else from `now()`. The app sets `pm.now` only while the program clock is overridden (tests, the seed), so finish days agree with the program clock there. No change in production (fix list F-32). |
| `0011_integration_event_leases.sql` | `claimed_until` on `pm.integration_events`: a drain's claim is a five minute lease and `processed_at` is set only once the event was handled, so an event whose handler failed or whose process died is tried again (up to five tries), the way Pulse and Ledger read their bridge inboxes. Safe to run again (architecture finding AF-04). |
