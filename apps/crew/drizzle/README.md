# KitStak Crew migrations (`crew` schema)

Hand written SQL with `--> statement-breakpoint` lines, applied in journal order by
`scripts/db-migrate.ts` (`pnpm --filter kitstak-crew db:migrate`) under advisory lock `7_202_611_506`,
recorded in `drizzle.__kitstak_crew_migrations`. Never `drizzle-kit push`. Applied files are
immutable: the runner refuses a changed hash, so add a new file instead.

On a fresh database, follow the [first deployment order](../../../docs/DEPLOYMENT.md#database-schema-first-deploy).
Crew runs after Pulse and before Ledger.

Every new table needs, in the same migration: `UNIQUE (org_id, id)`, composite FKs to crew parents,
RLS on with the `crew_org_isolation` policy, and nothing else (crew_app gets its grants through the
default privileges of 0000). `src/server/domain/rls.db.test.ts` fails otherwise.

## Log

- **0000_crew_init** (Phase 0). SPEC 5.1 (settings, member_roles, sites, site_rules, break_rules,
  areas, labor_classes), 5.2 (people, person_private, person_pay, person_wages, agency_links,
  agency_submissions) and 5.8 (attachments, activity, notifications, outbox_email, import_batches,
  import_rows, import_presets, user_prefs, sync_state, sync_runs, dismissals). Triggers: activity
  append only (`KC002`), vendor same org on people and agency_links (core.vendors has no
  `(org_id, id)` key). RLS on all 24 tables. The plain role `crew_app` with grants on crew and
  read policies on core.organization, core.member, core."user", plus read and write on
  core.vendors (policy `crew_app_own_org`). Does not touch the `core.entitlements` module CHECK.
  `sites.default_template_id` has no FK until 0001 makes `crew.shift_templates`.
- **0001_crew_user_delete** (Phase 1). `crew.activity_immutable` (KC002) now lets through the one
  UPDATE that ON DELETE SET NULL makes: `actor_id` going from a person to null with every other
  column unchanged (the Ledger 0002 fix). Before it, deleting any person who ever did something in
  Crew failed in every app. Any other change, or blanking plus another change, is still refused.
  Phase 1 itself needed no new table: 0000 already holds 5.1, 5.2 and 5.8. Because this file took
  the number 0001, the schedule migration of Phase 2 is `0002_crew_schedule` and each later phase
  moves up one (clock 0003, approvals 0004, attendance 0005, skills 0006, plan 0007). Append only
  tables of later phases (punches, punch edits) need the same person column rule in their trigger.
- **0002_crew_schedule** (Phase 2). SPEC 5.3: shift_templates, schedule_weeks, shifts, shift_assignments,
  shift_requests, each with composite FKs, RLS and crew_app grants. No append only trigger, so user
  columns (ON DELETE SET NULL) may go to null. Beyond 5.3: `is_sample` on the five tables, sites and
  areas; `shifts.week_start` with a FK to the week row; `schedule_weeks.published_snapshot`;
  `shift_requests.decision_note`; the FK of `sites.default_template_id`. Safe to run again. Delete
  order for tests and seeds: requests, assignments, shifts, then people.
- **0003_crew_published**. The copy of a published week (`published_shifts`, `published_assignments`, filled for weeks
  already published), `shift_requests.peer_answer` with the rule that an approved swap has one, and
  `schedule_weeks.published_snapshot` dropped. The copy cascades from shifts, weeks and people. The
  clock migration of Phase 3 was first 0004; the launch migration from main took 0004, so the clock is 0005 and each
  later phase moves up one more.
- **0004_crew_launch** (launch, 2026-12-02, from main). `crew` becomes a licensable module; re-adds the full
  `core.entitlements` module CHECK list. Already applied in production.
- **0005_crew_clock** (Phase 3). SPEC 5.4 without approvals and exports: `kiosk_devices` (with `public_key`,
  `private_key_enc` and `version` beyond 5.4), `punches` (with `is_sample`), `punch_edits`, `time_segments`, `time_days`
  (CHECK regular + ot + dt = worked). Append only triggers: `punches_guard` (KC003) lets through only superseded and photo set
  once and a person column going to null; `punch_edits_guard` (KC004) refuses every change but the 0001 rule. Both let a delete
  through under `SET LOCAL crew.allow_purge = 'on'` and in the org cascade. Composite FKs: punches and edits keep people, sites
  and areas (no action); the rebuilt tables cascade. `client_ref` is unique per device (kiosk) and per person (phone). Delete
  order for tests and seeds: under `allow_purge`, clear `superseded_by_edit_id`, then punch edits, punches, kiosk devices, then
  people. The approvals migration of Phase 4 is 0005.
- **0006_crew_approvals** (Phase 4). SPEC 5.4 approvals and exports: `week_approvals` (one row per site and week, unique; status
  `approved` or `reopened`, `accepted` warnings, `hours_hash`, `approve_count`, plus `approved_minutes`, `people`, `version`) and
  `payroll_exports` (the log, with `weeks jsonb` holding each site week and its hash at export, `total_minutes`, `total_hours100`,
  `file_name`; the file is a `crew.attachments` row). The week lock: `crew.week_lock_guard()` (KC005) on INSERT, UPDATE and DELETE
  of `punches` and `punch_edits`, checking OLD and NEW `(site_id, week_start)` through `crew.week_is_approved`; it lets through the
  purge (`crew.allow_purge`), the org cascade and a person column going to null (the 0001 rule). `crew.rules_lock_guard()` (KC005) on
  `site_rules` and `break_rules` refuses a rule change that applies to an approved week (from the rule's date up to the next rule);
  an INSERT that will conflict with an existing row is left to ON CONFLICT (DO NOTHING changes nothing, DO UPDATE fires the UPDATE
  check), so seeds that re-insert their rule rows keep working. RLS and crew_app grants on both tables. Nothing new to delete for
  tests: both tables cascade from the org. The attendance migration of Phase 5 is 0006.
- **0007_crew_attendance** (Phase 5). SPEC 5.5: `attendance_events` (kind late, early_out, no_call_no_show, called_out; source auto or
  manual, called out always manual; excuse needs a reason; void keeps the row with a reason; `deleted_at` for automatic events that stop
  being true; unique live `(org_id, person_id, shift_id, kind)`), `time_off_types` (code `^[A-Z][A-Z0-9_]{0,11}$`, unique live per org),
  `time_off_requests` (span at most 92 days, `days jsonb`, `total_minutes`, `cleared_shifts`, a decline needs a reason),
  `time_off_ledger` (minutes plus or minus; a `used` row needs its request). Composite FKs to people, sites and types; everything here
  cascades from the person, so purging a person takes their rows. No new site column: the rollover mark is `sites.last_rollover_date`
  from 0000. RLS and crew_app grants on all four. Safe to run again. The skills migration of Phase 6 is 0007.
- **0008_crew_skills** (Phase 6). SPEC 5.6: `certification_types` (code `^[A-Z][A-Z0-9_]{0,15}$`, unique live per org,
  `valid_months`, `warn_days` default 30, `card_required`, `position`), `person_certifications` (SRC columns, `earned_on`,
  `expires_on` = the last valid day or null for never, a card never ends before it was earned, `card_attachment_id` into
  `crew.attachments` with owner type `certification`, `warned_soon_at` and `warned_expired_at` so the cron tells each card once;
  unique live `(org, person, type, earned_on)` with a blank earned date counted as one value), `skills` (kind kit, line, program,
  other; unique live `(org, kind, lower(name))`; `area_id` composite FK that goes to null when the area is purged; `core_item_id`
  and `pm_program_id` have no FK), `person_skills` (one row per person and skill, level 0 to 3, changed in place), and
  `requirements` (on an area, a shift template or a shift; exactly one of a certification type or a skill, a skill needs
  `min_level`; unique `(org, target_type, target_id, type or skill)`; `target_id` has no FK, reads join the live target).
  Certifications and skills cascade from the person; requirements and person skills cascade from their type or skill. RLS and
  crew_app grants on all five. Safe to run again. The labor plan migration of Phase 7 is 0008.
- **0009_crew_plan** (Phase 7). SPEC 5.7: `plan_paces` (site or all sites with a null site, activity kit_build,
  receiving, pick_pack or other, `unit_label`, `units_per_labor_hour > 0`, `effective_from`; one live pace per site,
  activity and date), `plan_inputs` (SRC columns, `unit_label`, `units >= 0`, a null pace means look it up,
  `setup_hours`, `pulse_job_id`, `pm_build_id` and `wms_ref` with no FK, `locked_fields`, unique source ref),
  `plan_days` (PK org, site, date; typed `indirect_hours`, null means use `settings.indirect_bp`), `plan_snapshots`
  (one per site and day, taken by the day rollover; `actual_worked_hours` filled when the rollover works that day),
  `plan_signals` (new work coming, typed or from a won CRM deal, unique live per deal). Two columns on 0000 tables:
  `labor_classes.wage_cents` (typed hourly wage for the temp cost when Pulse is absent, pay rights only) and
  `settings.plan_temp_class_id` (composite FK, goes to null). Every plan table cascades from the org and its site.
  RLS and crew_app grants on all five. Safe to run again. The plan migration is 0009.
- **0010_crew_payroll_codes** (polish round 2). `settings.payroll_codes jsonb` (an object, default `{}`): the earning code
  of each hours bucket (regular, overtime, double time, each paid time off type code) and the provider ids (ADP company
  code and batch id, Paychex client id) for the payroll provider files; an empty object means the defaults in
  `src/lib/time/provider-files.ts`. The `payroll_exports.format` check now allows `adp_wfn`, `paychex_flex`, `gusto` and
  `qbo_payroll` next to the two generic layouts. No new table, so no new RLS or grants. Safe to run again.
- **0011_crew_availability** (polish round 3). `person_availability`: one row per person and weekday (0 = Sunday),
  `available` (false = cannot work that day), optional `from_minute` and `to_minute` in the site's zone (both or neither,
  to after from), `until_date` (the last day the pattern holds, null for no end). Unique `(org, person, weekday)`;
  composite FK to the person, cascades. A person with no rows is free. The schedule warns and asks for a reason when
  someone is put on a shift outside these hours, and the one click fill skips them. RLS and crew_app grants. Safe to run
  again.
- **0012_crew_salary**. `person_wages.annual_salary_cents` (int, null, 0 to 1,000,000,000): the yearly amount when a
  salaried person's wage was typed per year. `wage_cents` still holds the hourly equivalent (salary over 2080 hours,
  rounded half away from zero, `salaryToHourlyCents` in `src/lib/money.ts`), so readers of `wage_cents` are unchanged.
  No new table, so no new RLS or grants. Safe to run again.
- **0013_crew_module_check_owner** (AF-14, T-07). Drops the old `core.entitlements_module_check` that
  0004 and the other launch migrations add back on a fresh database. The list of licensable apps now has one owner,
  `entitlements_module_known` in `@kitstak/db` 0021; never add a module check here again. Ledger 0019 does the same,
  whichever of the two runs last. Safe to run again. The next Crew migration is **0014**.
- **0021_time_entry_events** (EVT-06). Lets `crew_app` publish `time_entry.approved.v1` for the workspace of
  `crew.org_id`: column grants to insert into `core.event_outbox` and `core.event_deliveries` and to read
  `org_id, module, revoked_at` of `core.entitlements`, with policies `crew_workflow_add` and `crew_workflow_read` (that
  kind from Crew only), `crew_workflow_delivery` (a delivery of its own event to Pulse only) and
  `crew_workflow_subscription` (whether its workspace has Pulse). The `crew_receipts` policy of 0019 covered every
  command, so it is replaced by `crew_receipts_read` and `crew_receipts_update`: the new insert grant cannot add a
  delivery addressed to Crew. Skipped when the role is missing. Safe to run again.
- **0022_core_notifications** (CORE-17). Crew notices move to the shared notification service,
  `core.notification_items` (core 0066, `@kitstak/notifications`). Grants crew_app SELECT, INSERT and UPDATE there
  with the policy `crew_notifications` (Crew rows of the active organization only). Copies every row of
  `crew.notifications` across once, keeping ids, `params->>'subject'` becoming `subject`; safe to run again. A trigger
  on `crew.notifications` copies forward what the earlier release still writes until the new code is live. The old
  table is no longer read or written by the code and is dropped in a later release. Run the core runner first.
- **0023_work_order_events** (EVT-06). Lets `crew_app` read `work_order.released.v1` events from the warehouse in the
  workspace of `crew.org_id` (policy `crew_workflow_inbox` on `core.event_outbox`). Read only; its receipts stay under
  `crew_receipts_read` and `crew_receipts_update` of 0021. Skipped when the role is missing. Safe to run again.
- **0024_core_documents** (CORE-16). Crew files (card copies, punch photos, payroll files) move to the shared
  documents service, `core.document_files` (core 0067, `@kitstak/documents`). Grants crew_app SELECT, INSERT, UPDATE
  and DELETE there with the policy `crew_documents` (Crew files of the active organization only). Drops the two
  foreign keys into `crew.attachments` (`punches_photo_id_fkey`, `payroll_exports_file_attachment_id_fkey`); Crew
  keeps both links in code. Copies every file across once, keeping ids, with the checksum taken from the bytes; safe
  to run again. A trigger on `crew.attachments` copies forward what the earlier release still writes and deletes what
  it deletes, until the new code is live. The old table is no longer read or written by the code and is dropped in a
  later release: drop the table, never empty it row by row, because the trigger deletes the Core copy of a deleted
  row. Run the core runner first.
- **0025_wage_week_lock** (DB-09). `crew.wage_lock_guard()` refuses (KC006) adding, changing or removing a wage in
  `crew.person_wages` that applies to a day the person has on an approved week. A later start date, or reopening the
  week, stays open. The note and the "sent to Pulse" stamp still change; the purge and deleting a person or an
  organization pass. A wage save and an approval take the organization's wage lock (`crew.week_approval_wage_lock()`),
  so the second one waits for the first. No rows and no tables change. Safe to run again.
- **0026_approval_race** (F-183). A labor rule or a punch, and the approval of its week, wait for each other. The guards of
  0006 take a lock shared and an approval takes it alone, always in this order: rules (one per organization), hours (one
  per organization and week, `crew.week_hours_key()`), wages (0025). `lockApproval` and `lockWeekHours` in
  `week-hours.ts` take the same locks before the hours are read. Clearing sample data takes the rules lock first (`lockAllApprovals`). No rows and no tables change. Safe to run again.
