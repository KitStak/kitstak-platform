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

The fixed cases in ci-paired.ts use two synthetic users per app on the full C-63 plan. Crew additionally checks the people export. A missing warehouse profile is a prerequisite denial. It does not test a restricted user with a warehouse profile. The Pulse job exercises jobs, not the separate directory policy. A successful case must pass the paired runner's status and response checks on each side. CI reports omit login details, session data, record IDs and response bodies. The job fails on an incomplete run or a missing report.

The role-regression artifact also contains routes-<app>.json. These are source inventories of explicit route handlers, including handlers outside app/api. Compare changes to the reviewed signatures in packages/permissions/test/route-methods.json and the individually classified exceptions in route-exceptions.json. A static entry does not mean the endpoint was exercised over HTTP. The two-persona CI checks do not establish parity for every role, route, plan, field or mutation.

For a local rehearsal, use fresh sibling checkouts named baseline and candidate with their dependencies installed. Use an isolated PostgreSQL service and the fixed kitstak_http_seed database on 127.0.0.1. Follow the seed order and test-only environment in the role-http job of .github/workflows/ci.yml. Set CI=true, T08_BASE_REVISION and T08_NEXT_REVISION to the checkout commits, and T08_REPORT_PATH to a new file outside the repository. Run bash deploy/ci/role-http.sh with one application name from the candidate checkout. Use a new disposable service for each run. The script refuses existing comparison database names. Dispose of the entire test service afterward.
