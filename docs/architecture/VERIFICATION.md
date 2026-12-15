# Verification

**Status: Live.** Verification results and acceptance evidence, newest first. Each entry names the revision it applies
to; evidence for an older revision does not approve a changed implementation. Binary evidence lives on the PR or as a
CI artifact (ADR-002); the per-task index is in [`evidence/`](evidence/).

## V-021 CRM won transition

December 14, 2026. A new integration test first saw no outbox event in the
CRM edit transaction. With KITSTAK_DEAL_WON_PREVIEW_ORG set to one test
organization, two concurrent saves now produce one deal.won.v1 envelope
and two destinations. Rolling back the edit also removes the envelope.
Losing and winning again produces a second event. The publisher only
accepts stages that CRM and the shared deal classifier both treat as won.
The common value writer rereads under lock to preserve newer edits during
bulk updates and imports. A stale snapshot test preserves the won stage.

Seven focused tests and 53 tests in the broader run passed locally on
disposable PostgreSQL. The larger count includes the seven. Typecheck,
lint and independent review passed after the stage and concurrency fixes.
This covers publication only. No new Projects or WMS consumer was enabled.
See the local PR 376 Native evidence folder for the tests and roadmap report.

## V-020 Attachment reads and delivery retries

December 14, 2026. The protected Preview matrix on f98ce0c6 passed 70 signed-in
sessions covering ten QA profiles across seven apps. Six login rate limits
recovered. All 80 role checks, 30 CRM assertions, six validation responses,
72 responsive layouts and five command palette focus checks passed. The 150
resource probes returned 107 successes, 33 forbidden and ten missing responses.
These observations do not prove field-level permissions. See full6-results.txt
in the V-019 evidence folder.

CI 49461443250 failed in the WMS customer-link fixture. Reproduced the
missing workspace_id locally. The fixture now models CRM board and workspace
membership and verifies that warehouse access alone cannot replace a link.
All 18 tests across core sync and sibling access passed. See wms-core-all.txt.

The route inventory on that revision counted 1,282 methods. Sixty data paths
need manual classification, including webhooks and scheduled tasks. Inspection
found that Projects attachment GET checked project membership but skipped the
plan. Local tests initially failed four of five cases. All five now pass,
including the locked workspace and private cache directives on redirects.
The six Preview files used database storage. Previously shared public blob
URLs cannot be revoked by this route change.

Projects selected a scheduler actor by matching an owner substring. That
accepted a deactivated owner and unrelated names. Eight synthetic Preview
role strings produced five incorrect selections before the change and zero
with the active owner token check. Organizations without an eligible owner
skip the sweep. All six Projects route tests passed. See scheduler-owner.json
and projects-final.txt. No live jobs or email deliveries were triggered.

For each of seven contracts, a duplicate publication used to succeed after
one destination disappeared. The publisher now checks the exact delivery set
and rejects inconsistent retries without restoring potentially processed rows.
All 38 event tests passed on disposable PostgreSQL including missing, extra
and substituted destinations. A rolled-back Preview SQL check saw 19 original
destinations, 12 after seven removals, and 26 in a separate extra-row run.
Foreign visibility and final counts of roles, events and deliveries were zero.
See receipt-rehearsal.json, receipt-extra.json and receipt-cleanup.json.

Publisher roles need SELECT on org_id, event_id and consumer for every delivery
of their own scoped outbox events. Enforce the destination list on INSERT.
A SELECT policy filtering out unexpected destination names can mask corruption.
These temporary policies are rehearsal evidence only. Native consumers and a
durable schedule remain open. Production and backup recovery stay on hold.

## V-019 CRM visibility and command palette focus

The shared product sign-in loader and plan gate passed 56 focused tests
across Auth, Projects, Pulse, Ledger and Crew. The app adapters retain their
local entitlement providers, error constructors, database and billing options.

The recovery suite drove all seven workflow contracts through five failed
writes, parking, one authorized requeue and two ordered versions. A second
consumer committed independently. Each failed write rolled back. The event and
operation suites passed 38 and three tests respectively on disposable PostgreSQL.
In Preview a separate rollback-only SQL rehearsal simulated parking on all 19
destinations. Each held the second version, recorded one recovery and rejected a
second requeue. All 38 delivery rows completed in sequence. Zero matching events
and deliveries remained. See ordered-replay.json and ordered-cleanup.json.
This tested queue state transitions, not native handlers or scheduled delivery.

On 60ddce55 the private account picker passed again for Owner, Viewer and
Isolation. The Pulse deal picker returned nine records. In CRM the activity
drawer captured focus, Escape closed it and focus returned to the board menu.
The first browser harness blocked the recent visit. Allowing the request
exposed a database permission error. An isolated role rehearsal reproduced
42501 and verified the timestamp grant. After the Preview migration
preview_crm_personal_update_timestamps both visit requests returned 200,
with one row and two visits. Deleting the disposable view returned 200,
Undo returned 201 and one replacement persisted after reload. Six cleanup
counts were zero. No temporary role membership remained. See verified-results.txt,
verified-counts.json and verified-cleanup.json in the follow-up folder.
A second run added a temporary board and item to favorites. PATCH returned 200. A fresh GET verified the new position and order. Both DELETEs returned 200. The saved list exactly matched its baseline and the five fixture counts
were zero. See favorite-results.txt and favorite-cleanup.json.

December 14, 2026. PR 376 remains Preview only. The local folder
`KitStak Preview Evidence 2026-12-14 PR 376 Followup` contains the gallery, logs,
test scripts and aggregate SQL results.

- On fe8ddf58 the active actor saw one personal star and zero belonging to
  another actor. The unbound reader saw zero. On a4dd2897 eleven signed-in
  sessions and 72 layout checks passed. Escape returned focus to the opener
  in Projects, Crew, Ledger, Pulse and Portal. See scoped-after-results.txt.
- Independent review flagged same-organization private board access on a4dd2897
  and Pulse direct lookups of non-account rows. The viewer's Projects picker
  returned a temporary private account on a4dd2897. On 4ca388cc the same query
  returned an empty list. The owner saw the record on both builds and the
  other organization saw neither. All six responses were 200. The fixture was
  removed and all four counts were zero. See picker-results.txt and picker-cleanup.json.
- A separate nine-actor transaction on Preview returned the record only for
  the owner, administrator and explicitly invited guest. The reviewer cleared
  both scoped findings on 4ca388cc. This does not certify all sibling reads.
- The first CI run with scoped reads exposed fixtures that assumed membership
  or a cached title. The revised local seeded tests passed four Pulse, seven
  Projects bridge, fourteen shared database and two recipe cases. Five WMS
  tests passed after the mock checked the actor and workspace projections.

## V-018 Personal records, plan enforcement and validation

December 14, 2026. [PR 376](https://github.com/KitStak/kitstak-platform/pull/376).
The local evidence folder is `KitStak Preview Evidence 2026-12-14 PR 376` beside the repository.
Open index.html for screenshots. Raw summaries are in batch-results.txt, plan-results.txt
and validation-results.txt. Screenshots and QA credentials are excluded from Git.

### Review and retest

The independent review agent requested changes on 5672a7c3. React Flight refused
the null-prototype field dictionary returned by invalid server actions. The HTTP
checks missed the issue. The parser still accumulates keys without inheritance
and returns a plain copy. With installed production React serializers, the same
invalid name failed in Crew, Ledger, Projects and Pulse before the change and
returned the required field message in all four afterwards. See flight.cjs,
flight-before.txt and flight-after.txt in the local evidence folder.

T-13 also shares the typed operation factory across those four apps. Crew,
Ledger and Pulse share the API client and CSV header mapper. Six TypeScript
checks passed, as did 13 contract tests, eight error tests and 163 CSV tests.

On 5672a7c3 the six-product browser run completed 59 sessions before a WMS
Manager navigation reported ERR_NETWORK_CHANGED. A separate Manager session
loaded and reloaded the same dashboard successfully. The first run recorded
140 resource probes, 80 role assertions, six validation checks and 72 layout
checks. See final-results.txt and retry-results.txt. Portal was tested separately
on an earlier build. Independent sign-off remains open.

### T-06 and T-09

On 1a1d1af0 Playwright signed into seven protected deployments as Owner, Admin, Manager,
Employee, Warehouse, Accountant, Billing, Guest, Viewer and Isolation. All 70 sessions
retained their own identity. Six rate limits recovered on retry. Of 120 resource requests,
84 returned 200, 30 returned 403 and six returned 404. CRM hid its three sampled routes
from Warehouse and Billing. No sampled page or response showed the other QA org marker.
These are samples. They do not prove field access on every route.

Four temporary login roles serve CRM and Projects directory reads and personal data on
`preview/guarded-workflows`. Expiry is December 16 at 00:00 UTC. In each app, rollback
SQL added one favorite, removed zero as another actor and zero in the other organization,
returned zero with missing scope and removed one as the original actor. The wrong actor
and org inserts failed. The four role preflights passed. CRM Owner added and removed a
favorite, and Isolation received 404 for the same board. Projects Owner starred QJ1 and
restored it. Both states persisted after reload. On 51e24a83 the revised pool preflight
checked lookup policies and blocked nested scope changes. Seven reader unit tests passed.

### T-10 and T-11

Crew migration 0015 grants only scoped department code and archive metadata. Checked the
journal hash in Preview. As crew_app, no catalog names, writes or foreign rows were
available. On 51e24a83 the manager review listed two unassigned people in Provisions and
one in Isolation. Viewer saw no review. The owner chose to track all three as unassigned.
No name-based assignment or history merge was made.

Projects checks both work-order switches and an active warehouse, then requires a Core
customer and unfinished work for the menu. Ten focused Projects tests passed. This
does not establish that a work order was fulfilled in WMS.

On de5a7800 the Ledger QuickBooks mapper and Projects carrier costs use scaled integers.
Before the change 1.005 became 100 cents and two such labels totaled 2.00. The corrected
tests expect 101 cents and 2.02 respectively. All 29 Ledger and eight Projects cases
passed locally. There was no live accounting action.

### T-13 and T-14

Moved 24 matching UI modules to the shared package. Preserved app imports and added
Tailwind source scanning. Crew, Ledger, Projects and Pulse share field-error projection.
Ledger and Pulse share eight query readers with calendar validation. The existing
153 UI tests and two new primitive tests passed locally, as did two query tests.

The six 51e24a83 product deployments used temporary branch-only enforcement settings.
For the Isolation manual QA grants only, past_due produced 402 on all six writes.
GETs still succeeded. The direct screens at 390 and 1280 pixels contained view-only
guidance without document overflow. Projects onboarding obscured it on first visit.
All six grants were restored to active and the six
temporary overrides removed. The Projects layout assertion originally selected hidden
text. It passed at both widths after targeting the visible Juniper Kit row.

Active controls returned validation errors except POST /api/v1/tasks, which returned
500 INTERNAL for an empty object. A failing route test reproduced this. Input parsing
now returns the shared validation envelope. Playwright repeated the same empty POST on
projects-fxtkifmpi and projects-fssfvhhbe under kitstakllc.vercel.app. The first
returned 500, the second 422 VALIDATION with project and title fields. A blank title
also returned 422, then GET /api/v1/projects returned 200. Four route tests passed.
No task was created. This exercise does not simulate natural trial expiry.

### T-23

Ledger 0024 removes three kinds with no publisher. Preview had zero affected rows.
The journal hash and the two allowed bill kinds were verified after migration. Ledger
reads Crew hours live, so the Connected Apps screen no longer reports a fictitious
last approval. The bridge and permission suites passed 37 tests.

On a16fc93b the workflow gate takes a permission decision under the delivery lease.
Fourteen local tests passed. Ten database tests were skipped locally. A separate
Preview rollback rehearsal used generated SQL for seven events and 19 destinations.
Seven locked destinations closed, five aged out at 30 days and seven resumed.
An independent 90-day retention drill removed only the fully completed event.
Missing, pending, parked, recent, extra and substituted destinations survived.
The original outbox count of seven was unchanged. Business handlers were not run
by this rehearsal. Workflow retention remains opt-in.

### Follow-up verification on December 14

On Projects 511ea8d7 the welcome dialog no longer covers the view-only notice.
The earlier screenshot on 51e24a83 showed a sample-project button over the denial.
Playwright now checks for visible dialogs and welcome text at 390 and 1280 pixels.
Both checks passed with zero dialogs, no overflow, GET 200 and POST 402. Owner
received 422 on the empty task. The branch override was removed and all six QA
grants read back active. Owner, Isolation and Viewer listed 2, 0 and 2 projects.
On CRM a91afc76 the three roles could list their boards, workspaces, favorites
and recents. Owner restored the CRM favorite and Projects star. Ledger a16fc93b
showed the live Crew hours explanation. See follow-results.txt.

A temporary external timer called the protected Portal 1a1d1af0 identity endpoint.
An unauthorized request returned 401. At 00:55:22, 01:05:24, 01:15:26 and
01:25:28 UTC on December 15 each request returned 200 and processed four orgs
with zero failures, additions or links. All four final success timestamps
matched or followed the corresponding attempt. The timer ended. No permanent
schedule was enabled. This tested reconciliation, not workflow delivery.

A WMS validation test failed with a TypeError on an inherited property name.
The shared parser now keeps ordered CRM issues, all WMS messages and the first
message per field in the four other apps. Seven WMS, 17 CRM and six auth tests
passed locally. The fields screenshots show local Vitest output.

### Additional Preview checks on December 14

[CI for 2c68de8a](https://github.com/KitStak/kitstak-platform/actions/runs/49440119562).
The run may be superseded by the subsequent publisher fix.

The owner requested that three Crew exceptions stay unassigned. Track Provisions
T-1002 and QA-16 and Isolation T-1001 in department review. No department was created.

The five-schema matrix compared 249 tables under missing, unknown and two synthetic
organization scopes. All 996 matched. Only 125 cases had data. No foreign rows appeared
or changed in 996 update and 996 delete probes. The first attempt stopped on a missing
role membership. The second used temporary membership and grants for crm_app and
pm_app in the rolled-back transactions. Both had zero readable tables afterward.
These checks cover the policies. The service rollout is still partial.

On 9c18846b all six live validation responses matched their adapters. The first WMS
laptop screenshot showed clipped controls. On d4c5a993 loaded actions obscured the
phone heading and navigation still exceeded 1280. On 2c68de8a the Owner work order
page fit 11 widths from 360 to 1920. Drawer checks at 390 and 1280 passed. QA16-WO-1
had one matching Core edge and one unit requested, zero processed. Owner received
200, Isolation 404 and Viewer 403 after a login timeout and successful retry.

The workflow test with temporary publisher and consumer roles hit a policy failure
on the delivery insert. A sibling CTE could not see the event written in the same
statement. Two statements under a savepoint preserve atomicity and make the parent
visible to the delivery policy. Rehearsing that SQL in a rollback transaction passed
all 19 destinations across seven contracts. This does not install permanent grants
or invoke native handlers. See delivery-roles.sql and publisher-after.sql in the
local evidence folder.

### Guarded workflow and access results

[All 14 CI jobs](https://github.com/KitStak/kitstak-platform/actions/runs/49442108315)
passed for 19bfd40e. This supersedes the canceled run on 2c68de8a. The PostgreSQL
events suite ran 31 tests, including interruption, rollback and duplicate checks.
The seven app configuration reports contained 5,013 applicable passes and 1,651
inapplicable results. The CI merge revision df3fc0f4 included 19bfd40e.

In Preview, temporary source and recipient policies allowed 19 delivery claims.
The publisher policy checks rejected 28 invalid writes across seven event types.
After rollback no temporary roles or fixture events remained. The policies are
not active outside the exercise. No downstream business handler ran.

On Crew 9c18846b the filtered CSV excluded all four pay columns for Manager.
Owner, Admin and Isolation saw four pay and two emergency columns. Six profiles
received 403. No employees matched the filter. Ledger 19bfd40e invoice and
expense decisions matched the rights reported to ten accounts. WMS 19bfd40e
returned 403 on the work order for Accountant, Billing, Guest and Viewer and
404 for Isolation. All 80 assertions passed in rights-results.txt. The local
resolver matrix passed 544 single-grant controls and 4,662 denial checks.

All 72 layout checks passed at 360, 390, 768, 1024, 1280 and 1440 pixels across
six home pages and six secondary pages. CRM, WMS and Ledger ran 19bfd40e.
Projects, Crew and Pulse ran 9c18846b. See sweep-results.txt.

The next change consolidates badges, label colors and the color picker in five
apps and the user picker in three. Projects retains its local avatar behavior.
Four apps create their own domain error class using one shared factory. The
157 UI tests and seven domain-error tests passed locally. The earlier browser
results apply only to their named revisions.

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

### December 15, 2026 · PR 376 · CRM wins and Projects delivery

The native Projects inbox is gated by the same exact Preview organization as the CRM
publisher (`KITSTAK_DEAL_WON_PREVIEW_ORG`). Leave it unset elsewhere. No migration.
The durable handoff acknowledges only the Projects receipt. The existing recipe
claim owns project creation. A pending warehouse receipt has no effect here.
Clearing the setting stops native handoffs. Already queued wakes and normal recipe
sweeps continue to use current creator and target checks.

On disposable local Postgres, the regression initially accepted a Closed lost label
with isDone true and created an unwanted second project. The shared classifier now
requires CRM and A12 agreement. Run Projects' deal-inbox.db and recipe-actor suites
to verify denial on production, wrong org, missing recipe, viewer, disabled feature,
past due plan, archive, loss and invalid owner, then concurrent workers and replay.
Results were 13 Projects tests, 37 CRM tests, 9 engine tests and 38 event tests
passing. Both apps and the events package passed type checking. An independent
reviewer reproduced the issue from the failure log and reviewed the revision.

The local server matrix covered 98 configurations per app across seven apps.
5,013 applicable reads passed and 1,651 were inapplicable. The tagged baseline
had 1,611 passing checks in 229 files. Of 122 open fix IDs, 86 had named checks,
11 appeared in linked files and 25 needed supplemental evidence. F-102 reached
binary resolution and F-105 setup ordering only. The separate reviews overlap
these results. Hosted role, scheduler, and original live reproductions remain
open. These counts do not establish complete route enforcement or live closure.
No production deployment or recovery operation.

### December 15, 2026 · Crew week publication and permission checks

At 50c56ca6 all seven hosted Preview login forms rendered without a session and
13 signed-out API reads returned 401. The package boundary job caught direct
Core queries in the Projects inbox. The correction uses the shared membership
lock and disabled-feature reader. Windows paths are normalized in the checker.
The corrected adapter passed 13 local Projects checks. F-102 also passed a
fresh Windows embedded database start, repeated start and stop in a temporary
directory. The Crew and Ledger seed commands succeeded against the local
disposable database. This does not certify the entire F-105 shell script.

Crew 0016 was rehearsed with rollback and applied only on Preview. The scoped
crew_app role could publish one synthetic approved week with three receipts.
Another organization saw none. A fourth destination was refused. After
rollback no events remained. Final catalog checks confirmed four policies,
no read of delivery reasons and no update to acknowledgements.

The publisher requires an exact KITSTAK_TIME_PREVIEW_ORG and a Preview user
approval. Keep the variable unset by default. The approval transaction owns
publication. Hours are integer hundredths per day and bucket, including the
unassigned remainder. A correction with no worked shifts publishes an empty
replacement. Twelve Crew checks and seven Pulse allocation checks passed
locally. The empty correction test uses a mock. No consumer should act on a
receipt without checking the current approval version and its own permissions.
No payroll, billing, or downstream processing was enabled. To pause publication
clear the opt-in and retain existing receipts and approval history.

### December 15, 2026 · Additional Preview producers

At b8f52ca3 all 14 CI jobs passed. The independent review passed for that
scope. The separate automated Claude review action failed. Seven fresh
signed-out login screenshots, seven empty sessions and 13 HTTP 401 results
are recorded in the local PR 376 Native evidence folder.

The additional publishers below require a user action and exact opt-in org
in Preview or an isolated test. Leave the settings unset by default. Clearing
the setting stops new publications without deleting receipts.

| Setting                        | Trigger                                                               | Local evidence and limits                                                                                                                                                                                                          |
| ------------------------------ | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KITSTAK_WMS_EVENTS_PREVIEW_ORG | Work order enters In Process, PO stock receipt, final shipment        | 80 regression checks and one transactional fixture. The fixture uses a mocked tenant resolver. A case of 12 now publishes 12 units. A warehouse-paid label uses the carrier rate and recipient-paid labels have no warehouse cost. |
| KITSTAK_BUILD_PREVIEW_ORG      | Program build enters Done through the task domain                     | 17 build and money checks. Output on November 20 retains that date when re-finished on November 25. Only one work date and variant with positive whole units fit v1. WMS-linked builds are excluded.                               |
| KITSTAK_INVOICE_PREVIEW_ORG    | Received payment or application of a prior payment settles an invoice | Two focused local tests, eight outside the filter. Voiding does not repeat the paid event. Historical receipts must be checked against current status and version before use.                                                      |

Ledger 0025 was rehearsed under ledger_app with rollback, then installed on
KitStak Platform Preview. Three intended destinations passed. Self delivery,
a fourth app, another tenant and sibling acknowledgement were blocked. The
committed configuration has five policies and no residual test invoice events.
No hosted payment or stock transaction occurred.

These are producer checks. Only the Projects deal inbox has a native application
consumer in this series. Receipts for other routes are pending integration,
including permission, version and duplicate checks in each recipient. No
signed-in hosted workflow or complete fix-list sign-off follows from these runs.

### Mixed membership roles and recipient guards (December 15)

Local regressions reproduced an active role surviving a disabled marker in a
comma list. Checks in all seven apps, four bridges and shared assignments now
reject those combinations. Migration 0040 makes reactivation leave the prior API
token revoked and the billing-manager grant removed. Preview inspection before
and after found zero disabled memberships, affected managers or affected tokens.
Both new trigger definitions were read back on Preview. No production migration.

The focused rerun passed 48 database, 11 Portal, 14 Pulse and 64 billing tests.
One billing fallback was skipped. Pulse cron refuses an absent or disabled owner.
Ledger's paid-invoice publisher now uses the workspace guard. Both the guard and
round-two payment suites passed (18 tests). Independent review covered the
updated guard, role and lifecycle changes. These are scoped checks only.

### Pulse sync notifications and review follow-up (December 15)

Six events now invalidate Pulse sync freshness for the source in the same
transaction as the receipt. This is a request to refresh current data. It
does not certify that a specific job, shift, invoice or shipment was imported.
The Preview cron gate requires `KITSTAK_PULSE_EVENTS_PREVIEW_ORG`. Local tests
used two organizations, the Pulse database role, real plan and capability
reads, an active lease and concurrent drains. All 24 inbox and guard tests
passed, including a separate inbox rerun with a one-connection pool. Preview
0026 readback confirmed three policies, no receipts, no consumer redirection
or envelope modification and the expected Pulse and Core migration hashes.

Projects scheduler and actor checks passed (4). Crew distinguishes unavailable
department review from a denied query (1). Ledger 0023b precedes the immutable
0024 check. A local rollback rehearsal preserved three retired notes in a
restricted archive and two live notes in the inbox. The empty rehearsal
refused a retired kind before 0024. No hosted notes were moved.
Independent review cleared these changes. Hosted signed-in testing remains open.
