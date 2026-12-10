# KitStak Crew: contracts

What exists, who owns it and what each phase added, so nobody builds a thing twice. Read [`SPEC.md`](SPEC.md) for what to build and
`apps/crew/AGENTS.md` for the house rules. When you need something outside your folders, add it in a backwards compatible way and say so.

## 1. Folder ownership

| Folder                                                                                                      | Owner                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/crew/**`                                                                                              | Crew                                                                                                                                                                                                                                                                                                                                                                                                 |
| `packages/crew-bridge/**`                                                                                   | Crew (read by Pulse, Ledger, WMS, Projects, Portal)                                                                                                                                                                                                                                                                                                                                                  |
| `core.vendors` (`packages/db/drizzle/0012_core_vendors.sql`, `src/schema/core/vendors.ts`)                  | `@kitstak/db`. Crew writes only through `upsertVendorKind` in `apps/crew/src/server/domain/vendors.ts`, adds the `temp_agency` kind, and never archives a vendor that has any other kind. Ledger writes the same table.                                                                                                                                                                              |
| Plan gate (`getModuleAccess(db, orgId, 'crew')` in `@kitstak/entitlements`, since the launch on 2026-12-02) | `@kitstak/entitlements`. Crew reads it only in `apps/crew/src/server/entitlements.ts` (`orgCrewAccess`); the layout, `pageFor`, API routes, actions, the agent endpoint and agency links all go through that file or `src/server/plan-gate.ts` (a test enforces it). The people limit is `assertPeopleAvailable` in `src/server/plan.ts` over `checkPeopleAvailable` from `@kitstak/billing/server`. |
| App switcher row (`@kitstak/ui/app-switcher`)                                                               | `@kitstak/ui`. Crew is a billed app: every sibling passes `urls.crew` (`NEXT_PUBLIC_CREW_URL`), its entitlement flag and the plan badge; a row that is not in the plan opens the plan picker.                                                                                                                                                                                                        |
| Agent endpoint (`src/server/agent`, `src/server/operations`, `/api/v1/agent`)                               | Crew; the endpoint itself is `@kitstak/db/agent-endpoint`. What a platform API token may read and change: `docs/integration/AGENT_WRITE_API.md` section 12. A server action and the endpoint run the same operation, so a change there is a change to both. A token reads people only through the field lists in `src/server/agent/people.ts`.                                                       |

## 2. Database

- Schema `crew`, migrations in `apps/crew/drizzle`, runner `scripts/db-migrate.ts`, table `drizzle.__kitstak_crew_migrations`,
  advisory lock key `7_202_611_506`. A fresh database migrates `@kitstak/db`, CRM, WMS, Projects, Pulse, then Crew.
- Every table has `org_id`, `UNIQUE (org_id, id)`, RLS policy `crew_org_isolation`, and composite foreign keys between Crew tables.
  The app role is `crew_app`; it reads its own org's rows of `core.organization`, `core.member` and `core."user"`, and reads and writes
  its own org's `core.vendors`.
- `crew` is not in the `core.entitlements.module` CHECK until launch.

| Migration                | Phase  | Contents                                                                                                                                                                                                                                                                                                     |
| ------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0000_crew_init`         | 0      | 24 tables of spec 5.1, 5.2 and 5.8; append only `activity` (KC002); agency org guard trigger; `crew_app` role and grants                                                                                                                                                                                     |
| `0001_crew_user_delete`  | 1      | `crew.activity_immutable` lets `actor_id` go to null (ON DELETE SET NULL of a deleted person), nothing else                                                                                                                                                                                                  |
| `0002_crew_schedule`     | 2      | `shift_templates`, `schedule_weeks`, `shifts`, `shift_assignments`, `shift_requests` (spec 5.3) with RLS; `is_sample` on them and on `sites` and `areas`; `shifts.week_start` (FK to the week row), `schedule_weeks.published_snapshot`, `shift_requests.decision_note`; FK from `sites.default_template_id` |
| `0003_crew_published`    | 2      | `published_shifts`, `published_assignments` with RLS; `shift_requests.peer_answer` and its CHECK; drops `schedule_weeks.published_snapshot`                                                                                                                                                                  |
| `0005_crew_clock` onward | 3 to 7 | as spec section 12, three numbers higher than first planned (0004 is `0004_crew_launch` from main)                                                                                                                                                                                                           |

## 3. `@kitstak/crew-bridge`

Raw SQL over the host's Drizzle executor. Reads never throw; with no `crew` schema they answer empty, null or role `none`.

| Export                                                                                                                                   | Since | Use                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------------------------------- |
| `crewAvailability`, `resetAvailabilityCache`                                                                                             | 0     | Is the `crew` schema there                                                  |
| `resolveCrewAccess`, `resolveRole`, `crewRoleFromOrgRole`, `crewRoleAtLeast`, `canSeePay`, `canSeePrivate`, `isCrewRole`, `parseOrgRole` | 0     | A person's Crew role and sight                                              |
| `getSetupSignals`                                                                                                                        | 0     | Onboarding step signals (spec 9); null when Crew is absent                  |
| `crewUrls`                                                                                                                               | 0     | Deep links into Crew                                                        |
| `countBillablePeople`                                                                                                                    | 1     | Active people that count toward the per person price                        |
| `getPeopleForWmsUsers`                                                                                                                   | 1     | Names, numbers and site only (`CrewPersonRef`), never pay or private fields |

## 4. Phase log

**Phase 0: scaffold.** Shell from Pulse, preview gate and locked screen (pages render nothing when locked, not only the layout),
every spec 6.1 route with its empty state, welcome claim step, search and palette, kiosk and agency links answering "not active",
`/api/health`, `/api/v1/me`. Seed: sites MLT1 and KS2 with areas for `kitstak`.

**Phase 1: people and import.** Settings (general, sites and areas, labor classes, people and roles with site scope), people list,
form and detail (Overview, Pay, Activity) with pay and private fields removed on the server by role, agencies and agency links with
public submissions (`/join/a/[token]`), the People import (check, errors per row, skip bad rows, commit, 7 day undo, PIN slips) and
export, PIN and badge reset. Seed: 48 people (30 employees, 14 temps from "Brightway Staffing", 4 seasonal), 3 leads, roles.
Differences from the spec, chosen while building: People pages need `crew:read` (leads and viewers can open them, without pay
or private fields); email, phone and notes count as private; a look-alike import row is skipped; labor classes have no Pulse mirror
until Phase 8; sample data came with Phase 2.

**Phase 2: schedule.** Pure rules in `src/lib/schedule.ts`, `src/lib/time/zone.ts` and `src/lib/notices.ts`. Domain: `templates`, `schedule` (read,
templates to shifts, edits with `version`, one person or a crew for the week, copy last week, clear the draft), `schedule-core` (the one place
an assignment is written; locks the week, then the shift), `schedule-dto` (the only place the sight rules of 3.2 are applied), `publish`,
`shift-requests`, `my-work`, `notices`, `sample-data`. Screens: `/schedule`, `/schedule/templates`, `/schedule/requests`, `/me`, the notices
bell, Schedule notices and Sample data in Settings. API: `GET /api/v1/schedule`, `PUT /api/v1/schedule/shifts`, `GET /api/v1/notifications`.
Bridge: `crew_schedule` ignores sample weeks. Seed: templates, last and this week published, next week a draft with 4 open slots at MLT1.
Hooks for later phases: `clearanceWarnings` (Phase 6) and `timeOffWarnings` (Phase 5) in `schedule-core.ts` answer nothing today; a
`not_cleared` or `time_off` warning already asks for a typed reason.
Rules to keep: every change to a week calls `markChanged`; a publish compares per person hashes of the working week and of what was sent (`published.ts`), so it tells only the
people whose shifts changed and a repeat tells nobody; email rows carry the key `schedule:<week>:<publish>:<person>` and go out after the
answer (`deliverScheduleEmail`; with no mail key they stay in `crew.outbox_email` as `skipped`). The cron tick that retries email comes later.
Owner decisions of 2026-12-01: leads, viewers and `/me` read the copy that was last sent, so an edit waits for Send changes; a swap needs the
coworker's yes, then the supervisor; a pickup is for the person's home site only. Never read `shifts` or `shift_assignments` for a person who
does not build the schedule: use `published.ts`. Choices made here: an approved request updates the copy at once; nobody decides a request they are part of; a supervisor with sites assigns only the people
of those sites; a person on the schedule cannot be removed (end them instead).

**Review fixes after Phase 2** (no new migration; the pending request index is already in 0002). A supervisor with sites works with
their own imports only. Undo is all or nothing (`checkUndo`): it is refused outside the reader's sites, without the right for pay or
private details the file changed, when a person, their private details or their pay changed since, and when a made person is on the
schedule or leads someone who stays. Check messages and the lead picker name nobody outside the reader's sites. Agency links and
submissions follow site scope, and only a role with every site edits or archives the vendor row. PIN hashing is async and outside the
transaction (`hashPin` and `verifyPin` return promises). Public requests get their sender from `src/server/http/sender.ts`.
Lock order for every schedule writer: weeks, then shifts (`lockShifts`), then the request, then people. Ended and removed people get no
email, and seeded people have `@crew-seed.example` addresses.

**Agent endpoint** (2026-12-01). Platform API tokens with `crew:read` or `crew:write`. `db` joins a unit of work (`src/server/db/unit-of-work.ts`),
so a token write is one transaction and a dry run is rolled back. Activity of a person, a shift, a template and an area keeps more fields than before. `discardImport`
takes a file that was never brought in off the import page. New phases add their actions on purpose: `src/server/agent/actions.test.ts` freezes the list.

**Phase 3: kiosk and clock** (2026-12-01, migration `0005_crew_clock`). Pure engine in `src/lib/time/`: `presets.ts` (Federal, California,
rule sets as data), `round.ts` (wall clock rounding, `divRoundInt`, `hoursText`), `segments.ts` (the allowed sequence, double taps, the 120
minute shift match for the work date, `buildSegments`, `currentRun`), `breaks.ts` (meal missed and short), `overtime.ts` (`splitWeek`),
`card.ts` (`buildWeekCard` and the exception lists). Every worked example of 4.3 to 4.5 is a unit test with the spec numbers.
Domain: `punches.ts` (`recordPunch` is the one place a punch is written: advisory lock per person, `client_ref` first, sequence, double tap,
work date, site week, then `rebuildTimeCards` in the same transaction), `time-cards.ts` (rules in force on the week's first day at the home
site, the rebuild of `time_segments` and `time_days`, `rebuildSiteFrom` after a rule change), `kiosk-keys.ts`, `kiosk-devices.ts`,
`kiosk-public.ts`, `phone-clock.ts`, `labor-rules.ts`, `time-card-view.ts`, `today-board.ts`, `home.ts`. Screens: `/`, `/today`, `/clock`,
`/kiosk/t/[token]`, `/time/[personId]` (read only), the Time tab of a person, "My time card" on `/me`, `/settings/kiosks` (with the phone
clock and fence), `/settings/rules`. API: `POST /api/v1/kiosk/state|identify|punch|photo` (header `Authorization: Kiosk <token>`, same
origin, JSON, rate limited per device, no pay or private field). Static: `/kiosk/sw.js` (scope `/kiosk/`, keeps the page and its files),
`GET /kiosk/manifest.webmanifest?t=` (home screen app). Seed: one "Front door" clock per site with a link derived from the org id (printed,
local dev only), the MLT1 fence, and punches for every published shift from the start of last week to now through `recordPunch`.
Choices made here (owner can change): each tablet has its own RSA OAEP key pair; the private key is sealed with AES-256-GCM under a key
derived from `CREW_KIOSK_PRIVATE_KEY`, else `BETTER_AUTH_SECRET`, and "New link" makes a new pair (`key_version` + 1). A number always
needs the PIN, even on a badge clock (a forgotten badge is no reason to skip it). A clock in more than 16 hours old with no clock out is a
forgotten clock out (`currentRun`): that day keeps "No clock out" and the person can clock in the next day. A shift still going is never
shown as "No clock out" on Home or a time card. Paid breaks count as worked minutes; rule changes apply to whole weeks (the effective date
snaps to the site week start). Time cards count from rounded clock in and out only; the real time is always kept and shown beside it.
Rules to keep: never write `crew.punches` outside `recordPunch` and `editPunch` (`punch-edits.ts`, which supersedes through `punch_edits`); inside a transaction run
statements one after another (one connection); a purge or test cleanup sets `crew.allow_purge` locally (the 0004 triggers let it through).
Phase 4 adds `week_approvals`, the lock trigger on `(site_id, week_start)`, Fix on the time card and the payroll exports.

**Phase 4: approve hours and export** (2026-12-01, migration `0006_crew_approvals`). Pure: `src/lib/time/hours.ts` (hundredths of an hour
converted once per person, day and bucket, then added, so the timesheet, the time card and the file show the same totals to the cent;
`hoursHashInput`; the by week and by day layouts of 7.1 with `buildHoursFile`; `isoLocal`), `src/lib/time/edits.ts` (reason codes and
labels, suggested punch and reason per exception). Domain: `week-hours.ts` (site week days, the sha256 hours hash, approval row,
login names), `approvals.ts` (`readTimesheet`, `approveWeek`, `reopenWeek`, `readWeeksToApprove`), `punch-edits.ts` (`editPunch`
add, change or void with a reason, `editHistory`), `time-fixes.ts` (`readFixes`), `payroll-export.ts` (`previewPayrollExport`,
`createPayrollExport`, `downloadPayrollExport`, `readExportCenter`, `exportHoursCsv`, `exportPunchesCsv`). `recordPunch` refuses a tap
into an approved week with reason `week_locked` (kiosk and phone say so in English and Spanish) and logs `punch.refused_week_locked`;
`rebuildTimeCards` keeps the days of an approved site week frozen; `saveLaborRules` refuses a rule date inside an approved week; KC005
maps to a plain CONFLICT. Screens: `/time` (timesheet with Approve week, Reopen, filters, phone cards), `/time/[personId]` (Fix: add,
change, remove with a reason, the original struck through with who and why, fixes on this day, the lock banner), `/time/fixes`,
`/time/export` (pick approved weeks, layout, preview, download, past exports with "changed after export"), `/export` (hours.csv and
punches.csv), Home "Weeks to approve", palette actions. API: `GET /api/v1/time/week`, `GET /api/v1/time/person`,
`GET /api/v1/payroll/<id>.csv`, `GET /api/v1/export/hours.csv|punches.csv`. Notices: `week_approved` (to payroll), `week_reopened`
(to the approver). Choices made here (owner can change): a week can be approved only after it ends in site time (so nobody is locked
out of the clock mid week); every warning must be ticked "OK as is" (Tick all is one click); the approver must look at hours that have
not changed since the page opened (`hoursHash`); a supervisor cannot fix their own time card; a punch that arrived out of order (flag
`sequence`) stops blocking once any fix is made on that day (the day is then judged by its punches alone); the by week row uses the
person's labor class; no time off columns until Phase 5 adds paid types; QuickBooks Payroll layout not built (its format is not yet
confirmed against QuickBooks docs, 7.1).
**Phase 4 seed and browser checks** (2026-12-02, verifier fixes). Seed (`kitstak`, SPEC 10): four punch edits with reasons on last week,
each through `editPunch` (first whatever Phase 3's meal break that never ended left blocking in last week, which depends on the weekday of
the run, then KS2 Tuesday "Wrong time" from a slow tablet, MLT1 Monday "Wrong job or area" to Receiving, KS2 Thursday the same, MLT1
Thursday a slow tablet, until there are four). KS2 last week is approved and exported (generic by week). **Choice (owner can change):
MLT1 last week is kept waiting on purpose** instead of approved and exported as SPEC 10 says for the whole org: Phase 3 leaves one
forgotten clock out on last Wednesday at MLT1 (the seventh person by number), so Time, Home "Weeks to approve" and Playwright flow 7
always have a real fix to make on a fresh seed. `db:seed --reset-clock` takes away the org's punches, fixes, time cards, approvals and
payroll files (under `crew.allow_purge`) before Phases 3 and 4 make them again with today's dates. Playwright: `e2e/approve-week.spec.ts`
(flow 7: fix the missing clock out on `/time/<personId>`, correct it so the first fix shows struck through with who, when and why,
approve on `/time`, a fix from a page opened before the approval is refused with the lock message, payroll exports then reopens with a
reason and sees "This week was sent to payroll on ... You will need a new export.") and `e2e/payroll-export.spec.ts` (flow 8: on
`/time/export` the KS2 week by week and by day, preview and download, both CSV files' `total_hours` add up to the timesheet total), each
at 1440 and 390, light and dark. Flow 7 re-runs the seed with `--reset-clock` when the waiting week was already used.
**Phase 5: attendance and time off** (2026-12-02). Migration `0007_crew_attendance.sql` (5.5): `attendance_events` (auto or manual,
excuse with reason, void with reason that stays on record, `shift_start`/`shift_end` snapshot, unique live per person, shift and kind),
`time_off_types` (code, name, paid, uses a balance, color; Paid time off, Sick and Unpaid made on first use), `time_off_requests` (`days`
jsonb with each work day and its minutes, `total_minutes`, `cleared_shifts`), `time_off_ledger` (set, adjust, used, import; `import_ref`
for undo). No new site column: `sites.last_rollover_date` (0000) is the rollover mark. Pure modules: `src/lib/time/attendance.ts`
(`detectAttendance`, late and early out in whole minutes cut down and counted only past the grace, so 5:59 late is on time with a
5 minute grace; a clock in or out counts for a shift within 240 minutes of it; a missing clock out is never an early out) and
`src/lib/time-off.ts` (`planTimeOffDays`, balances, set deltas). Domain: `attendance-engine.ts` (`recomputeAttendanceDay`,
`rolloverSite`, `rolloverDue`, `recomputePersonDays`), `attendance.ts` (reads, excuse, void, `markCalledOut`, `reportMissedShift`,
CSV), `time-off.ts` (preview, ask, decide, cancel), `time-off-balances.ts` (set, adjust, import check and commit, undo, types),
`time-off-reads.ts` (the page, a person, my time off, the waiting count), `time-off-core.ts`/`time-off-days.ts` (types, day planning,
approved weeks, rebuilds), `cron.ts` (`runTick`), `deciders.ts` (who hears about an ask). Routes: `/attendance`, `/time-off` (Waiting,
Who is out, Balances, Decided), person tabs Attendance and Time off, `/me` My time off and "I will miss it", Today "Out today" and
"Called out", Home "Time off waiting" and "Attendance, last 14 days", Settings "Time off types", nav badges (Time: needs a fix, Time
off: waiting), the schedule grid marks approved time off ("Out" for leads and viewers). API: `GET /api/v1/export/attendance.csv`,
`GET /api/v1/cron/tick` (Vercel Cron every 15 minutes, `CRON_SECRET` bearer). Notices: `time_off_asked` (to the deciders),
`time_off_approved`, `time_off_declined`, `time_off_cancelled` (to the person), `called_out` (to the deciders).
How it fits the earlier phases: approved time off is written into `time_days.time_off_minutes` by `rebuildTimeCards` (a day of its own,
worked 0, when nobody punched), so the hours hash, the timesheet ("Off" hours inside the total) and the payroll file (`<code>_hours` per
paid type, inside `total_hours`) agree to the cent of an hour; Unpaid is shown but never paid. A punch, a fix or a time off change on a
day the rollover already worked recomputes that day at once (`recomputePersonDays` in `recordPunch`, `editPunch` and time off writes);
later days wait for the rollover. `timeOffWarnings` (schedule) now warns on approved time off and asks for a typed reason.
Choices made here (owner can change): **which days a request uses**: a day with a scheduled shift (draft or published) uses the shift's
paid minutes; a day with no shift in a week that has shifts for the person is a day off; in a week not scheduled yet Monday to Friday are
8 hour days. The days are worked out again at approval. **Balances may go below zero** (the approver sees it in amber and decides).
**Approving can take the person off the shifts it covers from today on** (default on for full days, off for part of a day; the slots stay
open and a published week shows "Changed since publish"). **Time off in a week approved for payroll is refused** (approve or cancel)
until payroll reopens it. A person may ask up to 14 days back, a supervisor up to 60. A supervisor's own time off is decided by
someone else. Who hears about an ask: the site's supervisors, else payroll, admins and owners with a Crew role, else workspace owners and
admins. The first rollover of a site reaches back 7 days. A voided event is kept and never made again; an automatic event that stops
being true (a fix, approved time off) is soft deleted unless voided. Called out stops a no call no show only (a late still counts if they
come in late after calling). Leads and viewers never read attendance or time off details: the today board and the schedule say "Out".
Seed (`kitstak`): balances for employees (Paid time off 16 to 48 hours, Sick 24), 3 approved time off (the story day at MLT1 that
covers a shift, two days next week at MLT1 over a draft shift, three days at KS2 in two weeks) and 2 waiting (Jonah Okafor asking for
himself, a part day Sick entered for an employee). Phase 3 now makes the attendance story at MLT1 (`seed/attendance-story.ts`): on the
latest past days with shifts, three lates (17, 12, 9 minutes), one early out (45), one no call no show, one day home on time off; nobody
else is late past the grace. Phase 5 approves the time off, then runs the rollover; the seed never writes an event, and its checks fail
the run if the engine does not find exactly the story. `--reset-clock` also clears attendance events and the rollover mark.
Not built in Phase 5: an attendance points policy (later, 0.2 item 4); accrual (none in the first release); Projects workload time off
and other cross app reads (Phase 8).

### Phase 6: skills (2026-12-02)

Migration `0008_crew_skills.sql` (next is **0009**, the labor plan). Pure: `src/lib/certs.ts` (`certStatus` Good, Ending soon, Expired in
site time; `expiresFrom` the last valid day; `clearanceCheck` the "not cleared" warnings, with the spec sentence "Forklift card ends Dec
10, before this shift on Dec 12."; `mergeNeeds`; `certNoticeDue`), `src/lib/csv/skill-files.ts` (Certifications and Skills streams:
columns, aliases, readers, level words). Domain: `skills.ts` (writes: certification types `certtype:manage`; skills list, person cards,
card copies, skill levels, requirements, snooze `skills:manage`; `readCard` for the file route), `skills-core.ts` (`clearanceFor`
batched, `needsOf`, `holdingsOf`, `requirementRows`), `skills-reads.ts` (`readSkillsPage`, `readPersonSkills`, `readMyCerts`,
`countCertsEnding`, `readTargetNeeds`, `exportCertificationsCsv`, `exportSkillsCsv`), `skill-imports.ts` (plan, commit and undo of the two
streams; the import center in `imports.ts` dispatches on `batch.stream`), `cert-notices.ts` (`sendCertNotices`, run by `runTick` per
workspace). `schedule-core.ts` `clearanceWarnings` is now real and `warningsForWeek` checks a whole week in one `clearanceFor` call.
Routes: `/skills` (tabs Who can do what, Ending soon, Certification types, Skills list, What jobs need), the person Skills tab, `/me` "My
cards and skills", Home "Cards ending in 30 days", template rows and schedule shift cards show and edit what they need, `/import`
Certifications and Skills panels, `/export` certifications.csv and skills.csv. API: `POST /api/v1/skills/cards` (multipart, a photo or
PDF up to 5 MB, the bytes sniffed), `GET /api/v1/files/[id]` (access checked on every read), `GET /api/v1/export/certifications.csv`,
`GET /api/v1/export/skills.csv`. New route helpers `apiUploadRoute` and `apiFileRoute` in `server/http/api.ts` (same session and gate).
Notices: `cert_ending`, `cert_expired` (to the deciders of the person's home site, `decidersFor`).
Choices made here (owner can change): **the card that lasts longest counts** (a renewal is a new card; the old one stays on record and is
never told about again). **A card first seen already expired gets only the expired notice.** **Changing a card's end date clears its told
marks.** **Card copies open for the people who manage skills at the person's site and for the person, not leads or viewers** (a card can
show a birth date or address); everyone with Crew sees the status. **Requirements merge**: area, template and shift needs add up, a card
once, a skill at the highest level asked. **A blank `expires_on` in a file or the form is worked out from the type's months.** **The skills
import adds unknown skill names** (option "Add new skills", on by default) and never takes a skill off a person. Undo of either stream is
refused as a whole when a card or level was changed by hand since. Archiving a certification type or a skill removes its requirements;
people's cards and levels stay in their activity. Snooze ("Tell me again in a week") is per reader (`crew.dismissals` kind `cert_ending`).
Seed (`kitstak`, `seed/phase6.ts`): Forklift (36 months, copy needed), Reach truck (36), Hazmat (24); 32 cards, of which 2 end within 30
days (Forklift in 9 days, Reach truck in 21) and 1 Forklift card ended 12 days ago (S-3001, seasonal at MLT1); 3 kits and 2 lines with
levels; Receiving at both sites needs Forklift, Kitting line 2 needs its skill at Can do it, MLT1 Shipping needs Hazmat; next week at MLT1 a
Receiving shift (Tuesday) with S-3002 (cleared) and S-3001 (put on with a typed reason, so the grid shows the warning). Checks fail the run
unless exactly 2 cards are ending, 1 expired, every one was told, and the clearance check warns S-3001 only.
Not built in Phase 6: `getClearances` in `@kitstak/crew-bridge` (Phase 8 bridge reads); the Load sample data set has no cards yet;
the `northwind-robotics` and `crew-only` skills stories wait for those orgs' seeds.

### Phase 7: labor plan (2026-12-02)

Migration `0009_crew_plan.sql` (next is **0010**). Pure: `src/lib/plan.ts` (`calcPlanDay`, the 4.9 formula on exact `bigint`
fractions with one rounding at hours needed, `ceilDiv`, `shiftHours100`, `pickPace` (row, then Pulse, then the site pace in
force on the day, then the all sites pace), `gapWords`, `explainDay`, `readDecimal`, `signalsByMonth`), `src/lib/csv/plan-inputs.ts`
(the Plan inputs stream of SPEC 7). Domain: `plan-core.ts` (`planDays` is the one place a day is worked: inputs, paces, plan
days, the default shift, people scheduled, the temp rate; `scheduledByDate`, `defaultShift`, `tempRate`, `takePlanSnapshot`,
`fillPlanActuals`; schema imports only, so the rollover uses it), `plan.ts` (reads `readPlanPage`, `readPlanGaps`,
`readHomePlan`, `readPacesPage`, `readTempRate`; writes `savePlanInput`, `removePlanInput`, `savePlanDay`, `savePace`,
`removePace`, `setIndirectPercent` (settings:manage), `setTempRate` (pay:manage), `saveSignal`, `removeSignal`, `fillGap`
(schedule:draft); `exportPlanInputsCsv`), `plan-imports.ts` (plan, commit and undo of the Plan inputs stream; the import
center dispatches on `batch.stream`). `rolloverSite` now takes today's plan snapshot and fills the worked hours of the days it
rolled (`planAtDayStart`). Routes: `/plan` (14 day cards with the gap in words, the day's work with pace and where it came
from, How we got this, time not on a job per day, Fill the gap, plan against actual for 7 days, new work coming, how the
plan counts), `/plan/paces`, the Labor plan row under the schedule grid (people needed, short or extra, Fill the gap) and on
the phone day list, `?fill=<date>&slots=<n>` on `/schedule` opens the Fill the gap dialog, Home "Labor plan, next 3 days",
`/import` Plan inputs panel, `/export` plan_inputs.csv, palette "Who is short this week". API: `GET /api/v1/export/plan_inputs.csv`.
Choices made here (owner can change): **a week that was never published plans against its draft** (the day says "in the draft");
once published, the count is the copy that was sent and unsent changes show as "plus N in the draft". **Approved time off
counts as full day when it has no minutes per day** (a part day keeps the person). **Setup hours of a row with no pace still
count** (the setup is real work whatever the pace); only the direct hours are left out. **A day with no work and no typed
hours says "No work planned"** instead of people extra. **Fill the gap adds open slots to the day's shift of the default
template** (else makes that shift), so the grid shows "8 of 11, 3 open"; the gap closes only when people go on. **The temp
rate is the typed wage of one labor class** (`settings.plan_temp_class_id`, default the first temp agency class with a wage),
labeled "wage only, not the real cost" until Pulse rates arrive. **A pace for all sites needs a role with every site.**
**Time not on a job percent is an admin setting**; a supervisor types hours per day instead. Snapshots are taken only for days
with work.
Seed (`kitstak`, `seed/phase7.ts`): paces (kits 16 at KS2 and 18 at MLT1, receiving 60 and pick and pack 45 at all sites, no pace
for other work), Temp packer at $19.50, work on weekdays of the next 14 days at both sites and the last 7 at MLT1 with morning
snapshots and worked hours, two pieces of new work coming (one with people per day, one not), and the story day: **Tuesday next
week at KS2** (MLT1 has about 32 people a day, so the 8 person story lives at KS2): 1,200 kits of Kit A100 at the site pace of
16, 4 setup, 6 hours not on a job typed, an inventory count with no pace (listed, left out), and the KS2 draft reshaped to 8
people on First (the Second shift that day is removed) while next week is the draft the seed made. Checks fail the run unless
the day reads 85.00 hours, 11 needed, 8 scheduled, 3 short, 46800 cents, 1 row without a pace.
Not built in Phase 7: Pulse target paces, Pulse rates for the temp cost and "Use my last 90 days" (Phase 8 bridge reads);
plan inputs from Projects builds and WMS work orders, CRM won deals as signals (Phase 8 syncs; `source_ref`, `locked_fields`
and `crm_deal_item_id` are ready for them).
Playwright `e2e/plan.spec.ts` (flow 11, desk and phone, light and dark): as payroll the KS2 story Tuesday reads 3 people short
with $468.00 of temps, Fill the gap opens the schedule with the dialog set to 3 open slots on First (closed without saving);
as the MLT1 supervisor the page has no temp cost and no dollar amount.

### Phase 8: integrations (2026-12-02)

No new Crew migration (next is still **0010**); Pulse added `0017_crew_hours.sql`. Bridge reads (SPEC 8.1) in
`@kitstak/crew-bridge` (`hours.ts`: `listApprovedHours`, `getSuggestedJobHours`, `getAgencyHours`; `floor.ts`: `getWhoIsOnSite`,
`getClearances`, `getTimeOff`; `wages.ts`: `getClassWages`, `markWagesSent`), `@kitstak/pulse-bridge` `crew.ts` (`listLaborClasses`,
`getLoadedRate`, `getTargetPace`, `listFloorJobs`, `getIndirectShare`) and `@kitstak/pm-bridge` `builds.ts` (`listPlannedBuilds`).
Crew side: `src/server/integrations/sibling.ts` (detection: on the plan and `to_regclass`, WMS through the org's own tenant
schema; everything fails soft), `readers.ts` (every reader answers `available: false` when not connected or on any error),
`sync.ts` (`runAppSync` with a 5 minute lease on `crew.sync_state` and a `crew.sync_runs` row; `syncNow` needs settings:manage;
`syncIfStale` runs every connected app older than 10 minutes from a page load or the cron tick). Pulse links sites by WMS
warehouse then code and mirrors labor classes (`source = 'pulse'`, archived when Pulse archives them); Projects builds and WMS
work become plan inputs (`pm_build:<task>`, `wms_*` refs, `locked_fields` label, units and work date); won CRM deals become
plan signals (`crm_deal:<id>`). `planDays` uses the Pulse target pace (row, then Pulse, then site) and the Pulse loaded rate of
the temp class's mirrored class (no longer "wage only"). The kiosk lists the Pulse jobs of the site's linked Pulse site.
Route `/settings/apps` (state per app, last sync, Sync now, Sync all now, site links to Pulse site and WMS warehouse, the by
hand person to WMS user link); `BUILT_PHASE = 8`. `GET /api/v1/me` reports real integration availability.
Pulse side: source `crew` on `time_punches` (approved weeks in, a reopened week out, a closed month skipped, idempotent;
Crew hours cannot be edited in Pulse), the Log grid chip "Crew: N labor hours" with Use these hours (writes nothing until
Save), "Bring labor classes and wages from Crew" on Connected apps with a preview, and the Crew row in the app switcher for
orgs the preview gate lets in. Seed `seed/phase8.ts` runs Sync now for every app (idempotent).
Phase 8, second pass (the rest of SPEC 8.4 to 8.7). `@kitstak/crew-bridge` adds `portal.ts` (`getPortalSummary`: on site now
and site weeks waiting for approval, 8 weeks back). WMS: `src/server/crew/crew-people.ts` (`crewNamesForWmsUsers`,
`withCrewNames`, `crewOnSite`, through the platform handle, behind the preview gate, fail soft); Labor Analytics names
associates the way Crew does and keeps the WMS user name otherwise (Receiving Performance still names by receipt user).
Projects: `src/server/integrations/crew-time-off.ts`, `GET /api/v1/time-off` and the workload "Out" marks ("Out Mon, Tue",
"Out all week", tooltip "From KitStak Crew"); no marks without Crew. Ledger: `src/server/domain/crew-hours.ts`
(`crewAvailability`, `readAgencyHours`, asSystem) and `agencyRowFor` in `bill-reads.ts`; a temp agency bill shows "Agency
billed 412 hours. Crew recorded 396." with the gap words from `agencyCheckWords`; without Crew there is no comparison, only the
Connect Crew note. The Crew row in the Projects, CRM, WMS and Portal switchers and the Portal palette (`NEXT_PUBLIC_CREW_URL`,
default `http://localhost:3800`) behind `previewAccess('crew')`; the Portal Crew tile (on site now, weeks to approve) and the
Crew setup steps in the Portal guide (people, schedule, kiosk, approve, and connect when Pulse is on the plan). `/plan`:
"Use my last 90 days" on the indirect dialog (`readIndirectFromPulse`, settings:manage, hidden when Pulse is not connected;
fills the percent, nothing saves until Save). Not built: a WMS screen that shows who is on site (the read and its fixture
exist), Ledger storing the agency result in `checks.agency` (the page reads it live).
