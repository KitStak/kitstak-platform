# Paired HTTP checks for T-08

Run two isolated local servers against separate disposable copies of the same synthetic fixtures. Enable plan enforcement, apply the correct migrations to each and verify the intended assignments and reader flags before running. Use distinct loopback ports above 1023. Each server must accept its own signed-in fixture cookie at `/api/auth/get-session`.

Save a manifest outside the repository. Replace the example revisions and ports with your actual pair.

```json
{
  "baseline": { "revision": "123abcd", "origins": { "crew": "http://127.0.0.1:3101" } },
  "candidate": { "revision": "456abcd", "origins": { "crew": "http://127.0.0.1:3102" } },
  "cases": [
    {
      "id": "crew.owner.me",
      "route": "crew.me",
      "plan": "C-63",
      "role": "owner",
      "expected": 200,
      "expectedCrewRole": "owner"
    }
  ]
}
```

Inject credentials through the process environment only. For this example supply `T08_BASELINE_CREW_C_63_OWNER_COOKIE` and `T08_CANDIDATE_CREW_C_63_OWNER_COOKIE` as complete Cookie header values, plus `T08_CREW_C_63_OWNER_EMAIL` and `T08_CREW_C_63_OWNER_ORG_ID`. Use the reserved `example.test` or `*.example` domain. If organization IDs differ, use the corresponding side-specific `_ORG_ID` variables. Keys are uppercase with dots and hyphens replaced by underscores. For a route containing `:id`, set `T08_<CASE_ID>_FIXTURE` to the shared synthetic record ID.

From `packages/config-matrix` run

```sh
node_modules/.bin/tsx scripts/paired-http.ts --manifest /tmp/pair.json --output /tmp/report.json
node_modules/.bin/vitest run --maxWorkers=1 src/paired-http.test.ts src/preview-safety.test.ts
```

The report path must be new. Exit 0 means every supplied pair passed, 1 means a mismatch and 2 means no complete report. The runner compares raw statuses and error codes with no redirects or accepted differences. Cases may set `expectedCode` for denials and `expectedCrewRole` for successful Crew identity requests.

Only the reviewed reads in `scripts/paired.ts` run, including a fixed read-only Portal search POST. The script verifies session email and active organization. Revisions, plan IDs and role labels are fixture declarations. It cannot attest to server source, plan configuration, database isolation or grants beyond the explicit Crew role assertion. It does not establish coverage of routes omitted from the manifest, mutating operations, revocation or field-level redaction. Protocol tests use local HTTP fixtures. Keep their results separate from real app comparisons.

## Hosted regression checks

The role-http CI matrix runs each application in a separate job. Each job checks out the pinned T-10 source and the candidate beside each other and verifies both commit IDs. It seeds one disposable PostgreSQL database using the candidate schema and copies it twice. The baseline uses the old role readers. Only the candidate copy gets Core role assignments and cutover markers. Both applications serve real requests on loopback. CI uses Next.js development servers with plan enforcement enabled.

The 10,531 paired CI cases start with 3,521 synthetic comparisons on the full C-63 plan. For each metered app, the job repeats its cases after switching that app to view-only and then locked. This adds 3,505 comparisons in each phase. The other five products stay active. Portal runs once because it uses Core. New server processes discard plan caches between phases. The runner waits for the previous sign-in window to expire without disabling rate limits.

The fixture step checks both copies and passes record IDs to the runner in private, temporary files. The runner requires matching IDs. It checks Crew supervisor site scope, a WMS viewer's linked and unlinked warehouses, CRM and Projects guest visibility, Pulse job and Ledger invoice reads, and Portal search. A separate check covers a missing warehouse profile. Pulse checks the directory for five assigned roles and one user without a Pulse role.

The owner approved four restrictions in [the permission registry](../../../docs/architecture/PERMISSION_REGISTRY.md#49-access-differences-the-migration-would-cause). The CI comparison pins T08-01 through T08-03 to the original T-10 revision, fixture identities, routes and full and view-only plans. Directory requests without Pulse access and WMS picker requests without Customers View must change from 200 to 403. A supervisor's Pulse import response must change from 17 summaries to the four permitted types while both responses remain 200. The report records the decision and expected baseline status. Locked plans retain the normal checks.

The pinned T-10 revision predates the production dashboard in #385. For this one new route, the baseline must return the Next.js HTML 404. The candidate must return the seeded DUDE program’s seven days of output and 14 schedule days for the owner, admin, four members and viewer. The guest must receive a JSON 404 with `NOT_FOUND`. The locked plan must return 402 with `NOT_ENTITLED` for all eight accounts. Reports mark this route with `baselineRouteAbsent`.

The same rule covers every route added after the pinned revision. The CRM answers an unknown API path in JSON (`NOT_FOUND`, "No such API endpoint"), so its baseline must return exactly that in place of the HTML 404. Each one is listed in `absentAtBaseline` in `approved-http.ts` with the pull request that added it. The Crew archive `GET /api/v1/export/everything.zip` from #480 is listed: the baseline must return the HTML 404, and the candidate must return the ZIP for the owner and the admin, 403 with `FORBIDDEN` for supervisor and payroll, a JSON 404 with `NOT_FOUND` for everyone else and 402 with `NOT_ENTITLED` on the locked plan. Six Projects routes are listed too: the work order list and one work order from #440, production lines and the day plan from #441, the workspace archive from #494 and the customer panel from #492. Their candidate answers are the ZIP for the owner and the admin and 403 with `FORBIDDEN` for the other six accounts on the archive, and a JSON 404 with `NOT_FOUND` for the confirmed absent record on the other five.

Adding a read for a route that the pinned revision does not have takes two steps: add the read to the app's read table as usual, and add one entry to `absentAtBaseline` with the same app, route name, path and permission and the pull request that added the route. `src/baseline-routes.test.ts` checks this on every pull request that touches the package. It reads `src/baseline-routes.txt`, the list of route handlers at the pinned revision, and fails when a compared route is in neither that file nor the list, or when a listed route does exist at the baseline. Without the entry the nightly comparison would fail, because the two revisions disagree.

T08-04 does not relax HTTP comparisons. The Projects database suites `automation-visibility.db.test.ts` and `workspace-visibility.db.test.ts` check record scope for runs, rules, goals and spaces. A matching HTTP status alone cannot prove scope.

| Application | Sessions | Cases per plan | Coverage                                                                             |
| ----------- | -------: | -------------: | ------------------------------------------------------------------------------------ |
| Crew        |       11 |            166 | Time cards, site restrictions, schedule, notifications, seven CSV exports            |
| CRM         |        8 |            593 | Board visibility, board contents, favorites, audit, membership, teams and workspaces |
| Ledger      |        8 |            128 | Invoices, expenses, customer codes, session rights and trial balances                |
| Portal      |        8 |             16 | Search and recent results on the full plan                                           |
| Projects    |        8 |            728 | Workspace lists, session, search, project access and program production              |
| Pulse       |        6 |            684 | Jobs, clients, sites, labor rates, settings, people, roles and job types             |
| WMS         |        6 |           1206 | Warehouse visibility, setup, inventory, clients, orders and shipments                |

Ledger adds an explicit admin to an unassigned demo member on each disposable copy alongside its five stock roles. Crew adds a synthetic admin on both copies and retains all ten previous sessions. Its eleventh sign-in waits for the next rate-limit window. Session identity is checked once per distinct cookie, origin, email and organization per plan. Every request still authenticates through its own route.

Every direct Crew, Projects and Ledger GET in the reviewed permission inventory has a case for every comparison account. The test checks permission labels and matches route patterns. Some downloads use confirmed absent IDs to compare 403 and 404 responses. Those checks do not assert positive file access. The Ledger archive runs only in the disposable CI job. It checks the ZIP content type and local file signature, then cancels the stream. Export handlers may record activity in the synthetic databases. No exported files are saved in the report.

The CI runner also exercises record routes in CRM, Projects, Pulse and WMS. The fixture checks that the missing UUID is absent on both copies. These cases exercise the distinction between denied access and missing records. Only checks that use existing fixtures can establish access to an existing record. The two servers can respond concurrently to the same case. Cases within a server run sequentially.

The CRM profile must match the expected signed-in email and workspace role. Projects checks both workspace and project-specific reads, including a board of tasks in a project visible to the organization. Record links use the project key in the UI. The comparison also confirms that a UUID in that segment returns 404. WMS includes inventory and fulfillment lists. Pulse returns an empty notification list for a member without Pulse access. A successful list response alone does not establish that two users can see the same records.

For routes with two dynamic segments, the runner repeats the same confirmed missing UUID. These probes cannot establish how two existing records relate. Projects reads that schedule program updates run after ordinary reads for all eight accounts in each phase. On a view-only plan the pinned revision refuses the program report download with 402. Since F-156 (#576) a download is a read, so the candidate must answer as it does on the full plan. `planReadsSinceBaseline` in `approved-http.ts` lists this one read, and the report marks it with `baselinePlanRefused`. CRM trash and setup-guide reads remain outside these comparisons because they can change state.

Pulse includes 19 report types. Month-to-date data can be empty at a month boundary. Unit tests with populated rows and charts check the financial masking rules, including the secondary axis. A successful empty response cannot establish that populated reports hide every field.

Only the CI runner submits the fixed CRM guest team creation request. Both servers must refuse it for the team:write permission on the full plan. The view-only and locked plans must return their respective 402 codes. The shell checks both databases before and after each phase to ensure no team was created. A custom manifest cannot request the mutation. A successful comparison must pass the expected status and response checks on each side. CI reports omit login details, session data, record IDs and response bodies. An incomplete run or missing report fails the job.

The role-regression artifact also contains routes-<app>.json. These are source inventories of explicit route handlers, including handlers outside app/api. Compare changes to the reviewed signatures in packages/permissions/test/route-methods.json and the individually classified exceptions in route-exceptions.json. A static entry does not mean the endpoint was exercised over HTTP. These CI checks do not establish parity for every role, route, plan, field or mutation.

For a local rehearsal, use fresh sibling checkouts named baseline and candidate with their dependencies installed. Use an isolated PostgreSQL service and the fixed kitstak_http_seed database on 127.0.0.1. Follow the seed order and test-only environment in the role-http job of .github/workflows/ci.yml. Set CI=true, T08_BASE_REVISION and T08_NEXT_REVISION to the checkout commits, and T08_REPORT_PATH to a new file outside the repository. Run bash deploy/ci/role-http.sh with one application name from the candidate checkout. Use a new disposable service for each run. The script refuses existing comparison database names. Dispose of the entire test service afterward.

The Northwind comparison uses all eight demo accounts in Projects, CRM and Portal. The fixture checks the original memberships in both clones and the activated role templates on the candidate. Four distinct member sessions exercise different personal records. Their report labels are member1 through member4. In each phase Projects covers 24 workspace reads for each account plus the project detail and twelve reads scoped to that project. CRM checks all eight accounts on a main board in an open workspace, including details, groups, columns and items in addition to lists and the refused team write. The assertions compare response status and shape. Identical statuses can still contain different records when scope rules apply.

## Server configuration checks

In a separate CI job, the same revision runs twice against disposable organizations. The first process uses the legacy readers. The second enables all seven Core readers and assigns the organization owner the six owner templates and WMS admin. The runner writes the enabled readers into each report. CI saves the two sets as `config-matrix-results` and `config-matrix-core`.

The job compares each application across the 64 app combinations, 22 pairwise configurations, six view-only plans and six locked plans. The reviewed list in `src/reader-comparison.ts` prevents either run from silently dropping a check. Add a new surface there when adding a matrix probe. The database policy rehearsal runs before the applications because its DDL can conflict with fixture teardown.

These server checks use an owner fixture and controlled session inputs. They check launcher behavior, entitlement decisions, selected permissions and integrations. WMS checks the warehouse permission separately from the plan gate. Portal search checks which applications are eligible to supply results. The signed-in HTTP comparisons above cover other roles and actual responses separately.
