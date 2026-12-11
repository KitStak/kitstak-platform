# Technical debt, data migration and production readiness

**Status: Live.** Roadmap task T-21 ([`ROADMAP.md`](ROADMAP.md)). Three of the brief's sixteen deliverables in one file:
the technical debt register, the data migration and reconciliation strategy, and the production-readiness assessment
([`BRIEF.md`](BRIEF.md) section 16, "Required deliverables"). Requirements covered (ids in [`TARGET.md`](TARGET.md)):
MAINT-01 to MAINT-10, DATA-01 to DATA-08 and ACC-01 to ACC-09, with DB-02 to DB-07 where a migration step touches
them. Update a row when a task changes what it describes.

## 1. How to read it

- **Code read at** branch `mike/t21-debt-and-readiness`, commit `5a883686`. Fixes in review are not in this tree
  (F-103 to F-117, PRs #209 to #225). A row says where one of them changes what is written here.
- **Lint was run** in the main checkout (commit `7974c50b`, with uncommitted changes in 14
  files of CRM, Ledger, Portal, Projects and WMS), because the worktree has no `node_modules`. The counts match the
  baseline in [`VERIFICATION.md`](VERIFICATION.md) V-000 exactly.
- **Citations** are `path:line` from the repository root, or a command id `C-n` from section 7. A claim marked
  **(unverified)** was not confirmed in the code or a command.
- **Ids:** TD-n is a debt item (section 2). GL-n is a go-live blocker and PA-n a proposed owner action (section 4).
  RD-n is a decision made here (section 5). NG-n is a gap found here with no AF id yet (section 6). AF-n findings are in
  [`CURRENT_STATE.md`](CURRENT_STATE.md), F-n in `docs/MASTER_FIX_LIST.md`, OR-n and OA-n in
  [`OWNER_REVIEW.md`](OWNER_REVIEW.md), RC-n and P-n in [`ENTITY_REGISTRY.md`](ENTITY_REGISTRY.md).
- **Binding inputs:** T-15's decisions (ADR-011, OR-08 to OR-13) are taken as given. In particular RC-03 (OR-10):
  master data moves to Core one entity at a time, each behind one Core write service, ids kept, in the order customers,
  vendors, products, facilities, people, then the rest.
- **Effort:** S is one small PR; M is a few PRs in about a week; L is several weeks or a design task first.

## 2. Technical debt register

Six categories. Debt already fixed in an open PR is listed with "fix in review" so it is not scheduled twice.

| Category           | Items | Ids            |
| ------------------ | ----: | -------------- |
| Duplication        |    10 | TD-01 to TD-10 |
| Tests              |     9 | TD-11 to TD-19 |
| Schema and data    |    17 | TD-20 to TD-36 |
| Operations         |    10 | TD-37 to TD-46 |
| Security hardening |     8 | TD-47 to TD-54 |
| UI                 |     5 | TD-55 to TD-59 |
| **Total**          |    59 |                |

### 2.1 Duplication

| Id    | Area                          | Debt                                                                                                                                                                                                       | Evidence                                                                                                                                              | Impact                                                                         | Effort | Risk if left                                                                                  | Links               | Task       |
| ----- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------ | --------------------------------------------------------------------------------------------- | ------------------- | ---------- |
| TD-01 | Crew, Ledger, Pulse           | `server/db.ts` copied three times (455, 455 and 446 lines). Crew and Ledger differ in 144 diff lines, Crew and Pulse in 178. This file holds the database guard role and the scoped transaction            | `apps/crew/src/server/db.ts`, `apps/ledger/src/server/db.ts`, `apps/pulse/src/server/db.ts`; C-1, C-2                                                 | A guard fix must be made three times and checked three ways                    | M      | Isolation drift: one copy fails open while the others fail closed (AF-08 is already one case) | AF-19, AF-08        | T-13       |
| TD-02 | All apps                      | `server/auth.ts` in seven apps: 66 to 68 lines in Crew, Ledger, Projects, Pulse, CRM (Crew and Ledger differ in 12 diff lines), 309 in WMS, 549 in Portal                                                  | `apps/*/src/server/auth.ts`, `apps/crm/src/server/auth/auth.ts`, `apps/wms/src/server/auth/auth.ts`; C-1, C-2                                         | `CLAUDE.md:41` requires every security fix in every copy in the same PR        | M      | A missed copy keeps a closed hole open in one app                                             | AF-19               | T-13       |
| TD-03 | All apps                      | `session.ts` in seven apps: 46 to 85 lines, CRM 196. Pulse, Crew, Ledger and Projects use `@kitstak/auth/request-context`; CRM, WMS and Portal do not                                                      | `apps/*/src/server/session.ts`, `apps/crm/src/server/auth/session.ts:1`, `apps/wms/src/server/auth/session.ts:1`; C-1; `CURRENT_STATE.md:46-49`       | Session rules differ by app                                                    | M      | Session or org resolution bug fixed in one family only                                        | AF-19               | T-13       |
| TD-04 | All apps                      | Request guards and API envelopes: `http/api.ts` in Crew (208 lines), Ledger (303), Projects (122), Pulse (168); CRM `server/api.ts` (475); WMS `api/envelope.ts`. Crew and Ledger differ in 343 diff lines | `apps/crew/src/server/http/api.ts`, `apps/ledger/src/server/http/api.ts`, `apps/crm/src/server/api.ts`; C-1, C-2; `CURRENT_STATE.md:99-100`           | Three API error formats; CSRF and CORS rules held in several places            | L      | Clients and the MCP server must handle three formats; a CSRF fix can miss a copy              | AF-19               | T-13       |
| TD-05 | All apps                      | Entitlement gates: `entitlements.ts` in seven apps and `plan-gate.ts` in five, with different failure behavior (Crew and Ledger fail to locked, Projects and Pulse throw, CRM fails per module)            | `apps/*/src/server/plan-gate.ts`, `apps/*/src/server/entitlements.ts`, `apps/wms/src/server/auth/entitlements.ts`; C-1; `CURRENT_STATE.md:33-34`      | One plan rule, seven readings                                                  | M      | A plan change opens or locks apps inconsistently once the gate is on (AF-01)                  | AF-06, AF-18, F-108 | T-05, T-09 |
| TD-06 | Crew, Ledger, Projects, Pulse | `errors.ts` copied: Ledger and Pulse byte for byte (same md5 `04c7a784`), Crew and Projects drifted; CRM and WMS have their own (184 and 162 lines)                                                        | `apps/ledger/src/server/errors.ts`, `apps/pulse/src/server/errors.ts`, `apps/crm/src/server/http/errors.ts`, `apps/wms/src/server/api/errors.ts`; C-1 | Error codes and messages differ for the same failure                           | S      | Low on its own; part of TD-04                                                                 | AF-19               | T-13       |
| TD-07 | Six apps, WMS                 | `server/env.ts` copied in six apps (157 to 187 lines; Crew and Ledger differ in 112 diff lines). WMS has none and 18 server files read `process.env` directly                                              | `apps/*/src/server/env.ts`; C-1, C-2, C-13                                                                                                            | A new shared variable is added six times; WMS fails late on a missing variable | M      | A missing variable in one project is found in production, not at start                        |                     | T-13       |
| TD-08 | All apps                      | Seven permission models: `lib/permissions.ts` in Crew (136 lines), Ledger (66), Projects (204), Pulse (155); CRM `server/rbac` (162); WMS catalog (168); Portal                                            | `apps/*/src/lib/permissions.ts`, `apps/crm/src/server/rbac/permissions.ts`, `apps/wms/src/server/auth/permissions.ts`; C-1; `CURRENT_STATE.md:50-56`  | Multi-role read four ways; no central check                                    | L      | Inconsistent authorization across apps (AZ)                                                   | AF-10, AF-11        | T-08, T-20 |
| TD-09 | All apps                      | Activity and audit: `activity.ts` in five apps, eight audit sinks, no shared audit service                                                                                                                 | `apps/*/src/server/domain/activity.ts`, `apps/crm/src/server/services/activity.ts`; C-1; `CURRENT_STATE.md:64-66`                                     | No platform audit trail of who did what across apps                            | L      | Enterprise audit requests answered by hand from eight tables                                  | AF-09, AF-25        | T-12       |
| TD-10 | All apps                      | Two structured loggers (CRM `server/logger.ts`, WMS `server/log.ts`, both JSON with redaction); the other five apps use `console`                                                                          | `apps/crm/src/server/logger.ts:1-4`, `apps/wms/src/server/log.ts:1-13`; C-6b                                                                          | Logs from five apps have no level, event name or redaction                     | S      | Secrets or personal data in logs; no common field to search on                                | NG-3                | T-13       |

### 2.2 Tests

Test inventory at `5a883686` (C-4). "DB" counts files named `*.db.test.ts`; CRM, WMS, Portal and `packages/billing`
guard database tests inside ordinary test files instead (V-000 shows 8 CRM and 19 billing files skipped without a
database).

| App or package      | Unit test files | DB test files | Playwright specs | Source files |
| ------------------- | --------------: | ------------: | ---------------: | -----------: |
| `apps/wms`          |             406 |             1 |               19 |        2,139 |
| `apps/crm`          |             104 |             0 |               16 |          950 |
| `apps/projects`     |             103 |            16 |                3 |          762 |
| `apps/pulse`        |             128 |            47 |               10 |          688 |
| `apps/crew`         |              70 |            20 |               11 |          434 |
| `apps/ledger`       |              62 |            25 |               12 |          512 |
| `apps/portal`       |              54 |             0 |               36 |          270 |
| `apps/web`          |              17 |             0 |                0 |          154 |
| 12 packages         |             115 |            11 |                0 |          233 |
| `tools/kitstak-mcp` |               6 |             0 |                0 |           33 |

Lint at the time of writing (C-5): 0 errors everywhere. Warnings: WMS 240 (`react-hooks/set-state-in-effect` 98,
`react-hooks/refs` 45, `@typescript-eslint/no-unused-vars` 44), CRM 3, Projects 2, Portal 1, Pulse, Crew and Ledger 0.
Inline suppressions (C-6): `eslint-disable` WMS 84, Projects 26, CRM 22, Pulse 11, Portal 10, Ledger 6, Crew 5; no
`@ts-ignore` or `@ts-expect-error` outside tests.

| Id    | Area             | Debt                                                                                                                                                                       | Evidence                                                                                                                            | Impact                                                                               | Effort | Risk if left                                                                                      | Links         | Task       |
| ----- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------ | ------------------------------------------------------------------------------------------------- | ------------- | ---------- |
| TD-11 | Platform         | CI runs typecheck, lint and unit tests only. No `next build`, no Playwright: the 107 specs above never run in CI                                                           | `.github/workflows/ci.yml:95-105`; C-4                                                                                              | A build break or a broken screen reaches the preview or production                   | M      | Regressions in flows that only e2e covers (sign in across apps, billing)                          | AF-21, ACC-07 | T-00       |
| TD-12 | Platform         | No 64-configuration harness                                                                                                                                                | `COMPLIANCE_MATRIX.md:286`                                                                                                          | No proof that any app combination works                                              | L      | A combination sold after the gate goes on is broken                                               | ACC-01, AF-01 | T-07, T-19 |
| TD-13 | Platform         | No cross-app tenant isolation suite; RLS tests exist only in Pulse, Crew and Ledger, tenant tests in WMS                                                                   | `COMPLIANCE_MATRIX.md:291`                                                                                                          | Isolation in CRM, Projects and Portal rests on code review                           | M      | A missing `org_id` filter leaks another org's data                                                | ACC-06, AF-08 | T-06       |
| TD-14 | Packages, web    | `@kitstak/ui` has no typecheck, `apps/web` no lint, and only `programs-engine` lints among packages; turbo skips them silently                                             | `packages/ui/package.json:29-31`, `apps/web/package.json:13-16`, `packages/programs-engine/package.json:29`                         | Type and lint errors in shared UI ship                                               | S      | Every app inherits a UI type error                                                                | AF-29         | T-00       |
| TD-15 | MCP server       | `tools/kitstak-mcp` sits outside the pnpm workspace with its own `package-lock.json`: its 6 test files and typecheck never run in CI, and Dependabot watches only the root | `pnpm-workspace.yaml:1-3`; `tools/kitstak-mcp/README.md:9-10`; `tools/kitstak-mcp/package.json:13-19`; `.github/dependabot.yml:5-6` | A server that can write CRM, Projects, Pulse, Crew and Ledger data is untested in CI | S      | A broken or vulnerable MCP release; its pinned `zod` 4.1.1 already lags the apps' `^4.6.7` (C-11) | NG-8          | T-00       |
| TD-16 | WMS, CRM, others | Coverage thresholds only in CRM (lines 80, branches 75) and `programs-engine`. WMS collects coverage with no threshold; the other apps collect none                        | `apps/crm/vitest.config.mts:66`; `packages/programs-engine/vitest.config.mts:13`; `apps/wms/vitest.config.ts:36-42`                 | Coverage can fall without notice                                                     | S      | Untested server logic grows in the apps with the most money logic                                 | NG-11         | T-00       |
| TD-17 | WMS              | 240 lint warnings and 84 suppressions, with no warning budget in any lint script                                                                                           | C-5, C-6; `apps/wms/package.json:10`                                                                                                | Real warnings hide in the noise                                                      | M      | A new hooks bug passes review because warnings are normal                                         |               | T-00       |
| TD-18 | CI database      | The CI database seeds CRM, WMS, Projects and Pulse only, so Ledger's `wms-bills.db.test.ts` skips in CI by design                                                          | `deploy/ci/db-setup.sh:24-28`; `VERIFICATION.md` V-001 "Ledger skips"                                                               | The Ledger to WMS bill path has no CI test                                           | S      | The WMS bill to Ledger draft breaks unseen                                                        | AF-16         | T-00       |
| TD-19 | WMS              | Flaky fee ordering test (ties on `createdAt`, random uuid decides) · fix in review: F-103, #209                                                                            | `apps/wms/src/server/repositories/billing-audit.ts:269`                                                                             | Red CI on Windows                                                                    | S      | Developers learn to rerun failures                                                                | AF-30, F-103  | T-00       |

### 2.3 Schema and data

The master data items (TD-26 to TD-36) are the T-15 gaps P-1 to P-11; section 3 is their migration plan.

| Id    | Area                 | Debt                                                                                                                                                                                                                    | Evidence                                                                                                                                          | Impact                                                                   | Effort | Risk if left                                                          | Links                        | Task       |
| ----- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------ | --------------------------------------------------------------------- | ---------------------------- | ---------- |
| TD-20 | WMS                  | Dates stored as text: 133 text columns named `*_at`, `*_date`, `*_start` or `*_end`, and no `timestamp` column in the WMS schema                                                                                        | `apps/wms/src/server/db/schema/billing.ts:106-108`; C-10                                                                                          | Date math and time zones handled in code; no range indexes on real dates | L      | Billing period and cutoff bugs; slow date range queries as data grows | NG-10                        | T-10       |
| TD-21 | WMS                  | 78 `doublePrecision` columns, money among them (rate card prices, bill totals); money crosses to Ledger as float                                                                                                        | `apps/wms/src/server/db/schema/billing.ts:56-61`, `:110`; C-10                                                                                    | Rounding drift between WMS bills and Ledger invoices                     | M      | A cent off on invoices; reconciliation fails on money                 | AF-16, DATA-06               | T-11       |
| TD-22 | WMS, core            | WMS ids are text, core ids uuid; joins cast with `::text`                                                                                                                                                               | `CURRENT_STATE.md:82`; `apps/wms/src/server/repositories/core-sync.ts:15-17`                                                                      | No FK or index use across the cast                                       | L      | Slow joins; a malformed id is accepted                                | AF-13, DATA-04               | T-10       |
| TD-23 | Migrations           | Core tables are created by three migration streams (CRM `0003_core_auth` to `0005_core_entitlements`, WMS `0007_core_auth` to `0013_core_sign_in_blocks`, `packages/db`); the module CHECK is redefined by five runners | `apps/crm/drizzle/0003_core_auth.sql`; `apps/wms/drizzle/0007_core_auth.sql:1-9`; `apps/projects/drizzle/0000_pm_init.sql:10-11`; C-14            | The final shape of a core table depends on run order                     | M      | A new app or module needs edits in five runners again                 | AF-14, MAINT-05, MAINT-08    | T-07       |
| TD-24 | Migrations           | Two runner kinds: CRM and WMS use drizzle's migrator with no content hash (`migrationsFolder: 'drizzle'`), WMS tenant migrations are tracked by name; core, Projects, Pulse, Crew and Ledger hash-check                 | `apps/crm/scripts/db-migrate.ts:18`; `apps/wms/src/server/tenancy/migrations.ts:1-20`; `apps/pulse/drizzle/README.md:6-7`                         | An edited, shipped CRM or WMS migration is not detected                  | S      | Schema drift between environments                                     | `CURRENT_STATE.md:87-88`     | T-07       |
| TD-25 | Core                 | Core FK migrations record as applied when they skip their FKs; two pairs of core migrations share a number (`0007`, `0012`)                                                                                             | `packages/db/drizzle/0001_core_fks.sql:10-13`; `docs/DEPLOYMENT.md:180-182`; C-14                                                                 | FKs missing on databases built in another order                          | S      | Orphans in `core` that DB-03 forbids                                  | AF-15                        | T-10       |
| TD-26 | Customers            | Two writers for `core.customers`; WMS save deletes a same-code row · fix in review: F-106, #212                                                                                                                         | `apps/wms/src/server/repositories/core-sync.ts:49-53`; `apps/ledger/src/server/domain/customers.ts:245`, `:292`                                   | Lost customers and raw FK errors                                         | M      | Data loss in production                                               | AF-02, AF-03, P-9, F-106     | T-03, T-10 |
| TD-27 | Customers            | Customers shared one way: a customer made in Ledger, by QuickBooks sync or from CRM never appears in WMS                                                                                                                | `apps/wms/src/server/repositories/core-sync.ts:6-13`; `apps/ledger/src/server/domain/crm-accounts.ts:216-235`                                     | Double entry; a retyped code fails                                       | M      | Users keep two customer lists                                         | AF-36, P-1                   | T-10       |
| TD-28 | Products             | `core.items` needs a WMS client: `customer_id` required, cascades, in the unique key                                                                                                                                    | `packages/db/src/schema/core/items.ts:16-18`, `:37`                                                                                               | No product master without WMS; Pulse and Ledger keep their own catalogs  | M      | Product data entered three times                                      | AF-37, P-2                   | T-10       |
| TD-29 | WMS reads            | Six apps and the MCP server read WMS tenant tables directly; no WMS read contract                                                                                                                                       | `apps/pulse/src/server/integrations/wms.ts`; `apps/ledger/src/server/domain/wms-bills.ts`; `tools/kitstak-mcp/src/tools-wms.ts`                   | Any WMS column change can break five apps                                | L      | WMS schema frozen in practice                                         | AF-38, AF-17, P-3            | T-10       |
| TD-30 | Vendors              | Two vendor write paths with different archive rules; WMS vendors unlinked                                                                                                                                               | `apps/crew/src/server/domain/agencies.ts:429-432`; `apps/ledger/src/server/domain/vendors.ts:345`; `apps/wms/src/server/db/schema/org.ts:116-130` | A Crew archive hides a vendor Ledger still pays                          | M      | Inconsistent vendor state                                             | AF-39, P-4                   | T-10       |
| TD-31 | Orgs and users       | Orgs and users written outside Better Auth (CRM sign-up, WMS credentials)                                                                                                                                               | `apps/crm/src/server/services/onboarding.ts:178-212`; `apps/wms/src/server/auth/credentials.ts:276-366`                                           | The org metadata guard and auth hooks are skipped                        | M      | A future metadata key is writable through the CRM path                | AF-40, P-5                   | T-08       |
| TD-32 | Ledger               | Ledger cannot archive a customer                                                                                                                                                                                        | `apps/ledger/src/server/domain/customers.ts:124-336`                                                                                              | Retired customers stay in every picker                                   | S      | Users invent workarounds (renaming)                                   | AF-41, P-6                   | T-10       |
| TD-33 | Reference lists      | Labor classes in Crew and Pulse; units free text in different case (`Each`, `each`)                                                                                                                                     | `apps/crew/src/server/db/schema/setup.ts:110-121`; `apps/pulse/src/server/db/schema/setup.ts:162`; `packages/db/src/schema/core/items.ts:22`      | Joins by code and case                                                   | S      | Labor cost on the wrong class                                         | AF-42, P-7                   | T-10       |
| TD-34 | Facilities           | No facility master; sites point at warehouses by text id, Pulse falls back to code                                                                                                                                      | `apps/crew/src/server/db/schema/setup.ts:60-61`; `apps/pulse/src/server/db/schema/setup.ts:88`                                                    | A renamed code breaks the Crew to Pulse site map                         | M      | Hours land on the wrong site                                          | AF-43, P-8                   | T-10       |
| TD-35 | Projects, CRM, terms | Two project records with no link; payment terms in three shapes                                                                                                                                                         | `apps/crm/src/server/db/schema/_shared.ts:67`; `apps/ledger/src/server/db/schema/setup.ts:122`; `apps/pulse/src/server/db/schema/setup.ts:103`    | Duplicate entry                                                          | S      | Terms differ between Pulse forecasts and Ledger invoices              | AF-44, AF-45, P-10, P-11     | T-10       |
| TD-36 | Naming               | `wms.customers` are a client's end consumers, not ME-02 customers; WMS `jobs` are warehouse labor jobs, not Pulse jobs                                                                                                  | `apps/wms/src/server/db/schema/org.ts:99-100`; `apps/wms/src/server/db/schema/work.ts:59-60`                                                      | Wrong joins and wrong mental models in cross-app work                    | S      | A migration or bridge reads the wrong table                           | `ENTITY_REGISTRY.md:651-652` | T-10       |

### 2.4 Operations

| Id    | Area             | Debt                                                                                                                                                                                                                                           | Evidence                                                                                                                                                    | Impact                                                                               | Effort | Risk if left                                                                          | Links        | Task      |
| ----- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------ | ------------------------------------------------------------------------------------- | ------------ | --------- |
| TD-37 | Platform         | No backup, restore or disaster recovery procedure in the repository, and no record of a restore drill. Whether Supabase backups or point-in-time recovery are on is not visible from the code **(unverified)**                                 | C-9 (no match outside unrelated "restore" actions); `docs/DEPLOYMENT.md:35-38` names the one Supabase project                                               | Nobody knows the recovery point or how long a restore takes                          | S      | A bad migration or data fix loses data with no tested way back                        | NG-2         | New: T-27 |
| TD-38 | Platform         | Preview deployments use the production database and the production auth secret. `push-env.mjs` sends `DATABASE_URL` and `BETTER_AUTH_SECRET` to every target, preview included; migrations skip previews because they share production         | `deploy/push-env.mjs:57`, `:200-203`, `:228-229`, `:247-249`, `:268-270`, `:390-406`; `docs/DEPLOYMENT.md:184-185`; `apps/crm/scripts/db-migrate.ts:8-14`   | Unmerged code from any branch reads and writes production data and can mint sessions | M      | A bug in an unreviewed branch damages production data; branch code can read every org | NG-1         | New: T-27 |
| TD-39 | Platform         | No error reporting or tracing: no error tracker or OpenTelemetry package in any `package.json`; errors go to `console` or the two loggers                                                                                                      | C-7; `apps/wms/src/instrumentation.ts:1-27`; `apps/crm/src/instrumentation.ts:1-10`                                                                         | Failures are found by users, then by searching Vercel logs                           | M      | Silent failures in crons (billing tick, inbox drains) go unnoticed                    | NG-3, TD-10  | New: T-27 |
| TD-40 | Projects, Portal | No health route in Projects or Portal; CRM, WMS, Pulse, Crew and Ledger have one (WMS also reports migration count)                                                                                                                            | C-8; `apps/wms/src/app/api/health/route.ts:26-39`; `docs/DEPLOYMENT.md:323-324`                                                                             | No uptime probe for the sign-in app and for Projects                                 | S      | A Portal outage blocks sign-in to every app and nobody is paged                       | NG-4         | New: T-27 |
| TD-41 | Migrations       | Migrations are applied two ways: CRM and WMS migrate during their production build; core, Projects, Pulse, Crew and Ledger are run by a person. Nothing checks that an app's schema is at head before its code goes live (only WMS reports it) | `apps/crm/scripts/vercel-build.sh:6-7`; `apps/wms/scripts/vercel-build.sh:9-10`; `docs/DEPLOYMENT.md:329-330`; `apps/wms/src/app/api/health/route.ts:26-39` | A forgotten hand migration breaks the app that needs it                              | M      | Production errors right after a deploy                                                | OA-03        | T-00      |
| TD-42 | Docs             | `DEPLOYMENT.md` says the CRM production deploy applies `@kitstak/db`; the CRM migrator only runs `apps/crm/drizzle`                                                                                                                            | `docs/DEPLOYMENT.md:329`; `apps/crm/scripts/db-migrate.ts:18`; `apps/crm/scripts/vercel-build.sh:7`                                                         | A person may skip the core migration, trusting the doc                               | S      | Core migration missing in production                                                  | NG-5         | T-00      |
| TD-43 | Docs             | The Pulse migration README gives a fresh database order of core first, which contradicts `CLAUDE.md` and `DEPLOYMENT.md` (CRM, WMS, core)                                                                                                      | `apps/pulse/drizzle/README.md:20`; `CLAUDE.md:34-35`; `docs/DEPLOYMENT.md:137-152`; `deploy/ci/db-setup.sh:16-22`                                           | Conflicting instructions for the same task                                           | S      | A fresh environment built in the wrong order                                          | NG-6         | T-00      |
| TD-44 | CRM              | `ALLOW_DEMO_SEED=1` reseeds the Northwind demo org during a production build; the CRM seed recreates that org and removes its Projects and Pulse rows                                                                                          | `apps/crm/scripts/vercel-build.sh:8-11`; `docs/DEPLOYMENT.md:211-212`                                                                                       | One stray variable deletes and rebuilds an org in production                         | S      | Low today (demo org only), but a seed in a production build breaks the data-fix rule  | NG-9         | T-00      |
| TD-45 | Repo             | No `.gitattributes`; Windows clones check out CRLF and Prettier flags every file                                                                                                                                                               | `VERIFICATION.md` V-000 "Line endings"; `ls -a` at the root                                                                                                 | Lost time for every Windows contributor                                              | S      | Whole-file diffs mixed into fixes                                                     | NG-13        | T-00      |
| TD-46 | Evidence         | CI artifacts and PR attachments may expire before the final report                                                                                                                                                                             | `BLOCKERS.md` B-03                                                                                                                                          | Acceptance evidence lost                                                             | S      | ACC-02 to ACC-04 cannot be shown at the end                                           | B-03, ACC-09 | T-00      |

### 2.5 Security hardening

| Id    | Area             | Debt                                                                                                                                    | Evidence                                                                                   | Impact                                                 | Effort | Risk if left                                             | Links              | Task       |
| ----- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------ | ------ | -------------------------------------------------------- | ------------------ | ---------- |
| TD-47 | Platform         | Production runs with every app open (`ENTITLEMENTS_DEV_ALLOW_ALL=1`) until billing go-live                                              | `deploy/push-env.mjs:140`; `docs/DEPLOYMENT.md:55`                                         | No MOD requirement can be verified in production       | S      | By design until the owner turns the gate on              | AF-01, B-02, OA-05 | T-01, T-07 |
| TD-48 | Pulse            | Pulse RLS is opt-in (`PULSE_DB_GUARD=1`) and falls back to the owner role                                                               | `apps/pulse/src/server/db/scope.ts:36-40`; `apps/pulse/drizzle/README.md:10-14`            | A missed `org_id` filter is not caught by the database | M      | Cross-org leak in Pulse                                  | AF-08              | T-06       |
| TD-49 | CRM, Projects    | Tenant isolation by `org_id` filters in code only, no RLS                                                                               | `CURRENT_STATE.md:58-60`                                                                   | Same as TD-48                                          | L      | Cross-org leak                                           | DB-01, AZ-18       | T-06       |
| TD-50 | Projects, Portal | No Content Security Policy on pages; Portal's own comment says it uses CRM's header set "minus its per-request CSP". Other apps set one | `apps/portal/next.config.ts:5`, `:59-62`; `apps/projects/next.config.ts:5`, `:70-78`; C-12 | No second line of defense against injected script      | M      | An XSS in Portal (sign-in, billing) is not contained     | NG-7               | New: T-27  |
| TD-51 | WMS              | Product detail puts the session's warehouse ids into `sql.raw`                                                                          | `apps/wms/src/server/repositories/products-detail.ts:226`                                  | Breaks the raw SQL rule (`CLAUDE.md:37`)               | S      | Low (ids from the session), but a pattern others copy    | AF-35              | T-02       |
| TD-52 | CRM, WMS         | CRM and WMS keep their own origin and CORS checks instead of `@kitstak/auth/request-guards`                                             | `CLAUDE.md:41-47`                                                                          | Two more copies of the origin rule                     | M      | An origin fix lands in the package but not in CRM or WMS | AF-19              | T-13       |
| TD-53 | Audit            | Sign-in audited only through WMS into the platform org; API token creation has no audit row                                             | `apps/wms/src/server/auth/auth.ts:263`; `CURRENT_STATE.md:145`                             | Customers cannot see who signed in to their org        | M      | Security reviews by enterprise buyers fail               | AF-09, AF-25       | T-12       |
| TD-54 | Entitlements     | Allow-all fallback differs between apps and the package · fix in review: F-108, #216                                                    | `packages/entitlements/src/dev.ts:20`; `apps/crm/src/server/entitlements.ts:30-34`         | A non-production `NODE_ENV` opens everything           | S      | Gate opens on a misconfigured deploy                     | AF-06, F-108       | T-01       |

### 2.6 UI

| Id    | Area                  | Debt                                                                                                                                                                                                  | Evidence                                                               | Impact                                            | Effort | Risk if left                                                 | Links           | Task |
| ----- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------- | ------ | ------------------------------------------------------------ | --------------- | ---- |
| TD-55 | All apps              | Copied UI primitives: `components/ui` holds 34 files in CRM, 52 WMS, 34 Projects, 37 Pulse, 37 Crew, 37 Ledger, 20 Portal. `dialog.tsx` exists in 6 versions across 7 apps, `toast.tsx` in 5 across 6 | `apps/*/src/components/ui/`; C-3                                       | The same control behaves differently between apps | L      | Accessibility and focus fixes made once, missing elsewhere   | AF-20, UX-02    | T-14 |
| TD-56 | Crew, Ledger          | `ViewOnlyGuard` not mounted                                                                                                                                                                           | `apps/crew/src/features/shell/app-shell.tsx`; `CURRENT_STATE.md:97-98` | View-only plans show edit controls                | S      | Users hit server refusals instead of a clear view-only state | AF-20, UX-05    | T-14 |
| TD-57 | Projects              | Forbidden pages show 404; sidebar and create menu built by hand                                                                                                                                       | `CURRENT_STATE.md:95-98`                                               | Permission and plan changes need hand edits       | M      | Nav shows actions the user cannot take                       | AF-20           | T-14 |
| TD-58 | CRM, Projects, Portal | No `global-error.tsx`, so an error in the root layout shows the framework's default page; WMS, Pulse, Crew and Ledger have one                                                                        | C-8b                                                                   | Unbranded crash page with no way back             | S      | Poor recovery from layout errors                             | NG-12, MAINT-07 | T-14 |
| TD-59 | Projects, Pulse       | A view-only sibling hides its integrations instead of showing them read only                                                                                                                          | `apps/projects/src/server/entitlements.ts:53-58`                       | Data looks lost after a downgrade                 | S      | Support calls after plan changes                             | AF-18, MOD-05   | T-05 |

### 2.7 Dependencies

Versions are aligned (C-11): `next` 16.4.5, `react` 19.3.0, `drizzle-orm` ^0.45.4, `better-auth` ^1.7.18, `vitest`
^5.1.0, `@playwright/test` ^1.65.0, `zod` ^4.6.7 in every app that declares them; Node 22 (`.nvmrc` 22.12.0,
`package.json:7-9`), pnpm 10.18.1. Dependabot opens grouped weekly minor and patch PRs and skips majors
(`.github/dependabot.yml:1-18`). The only outlier is the MCP server (TD-15). No debt item beyond that.

## 3. Data migration and reconciliation strategy

For the Core master data move decided in T-15 (RC-03, OR-10, ADR-011). It plans each step; T-10 builds them. Nothing
here has run.

### 3.1 Rules every step follows

| Rule (source)                                                                                                                                                                                                               | How the steps meet it                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New migrations only; never edit a shipped one (`CLAUDE.md:34`)                                                                                                                                                              | Every schema change is a new file in its runner: core in `packages/db/drizzle`, app columns in the app's `drizzle/`, WMS table changes as a new `TENANT_MIGRATIONS` entry (`apps/wms/src/server/tenancy/migrations.ts:165`)                                                                                |
| Deploy order CRM, WMS, core, Projects, Pulse, then Crew and Ledger (`CLAUDE.md:34-35`, `docs/DEPLOYMENT.md:137-152`)                                                                                                        | A step never needs a core table inside a CRM or WMS migration of the same release. CRM and WMS columns that point at core are plain nullable ids with no FK, which also keeps the "no FK between app schemas" rule. Projects, Pulse, Crew and Ledger may add an FK to `core` because they migrate after it |
| CRM and WMS migrate in their production build (`apps/crm/scripts/vercel-build.sh:6-7`, `apps/wms/scripts/vercel-build.sh:9-10`)                                                                                             | Their part of a step ships one release before the core part needs it, or is additive and harmless if core is not there yet                                                                                                                                                                                 |
| Data changes in production are dated SQL files in `deploy/data-fixes/`, idempotent, in a transaction, with notices and the run command in the header; a person runs them with `deploy/with-prod-db.mjs` (`CLAUDE.md:48-50`) | Every report, backfill and repair below is such a file. Reports open `begin read only` and roll back, like `2026-12-10-f106-customer-code-conflicts.sql` (PR #212). Writes end at the COMMIT prompt, like `deploy/data-fixes/2026-12-08-glow-storage-on-bill-day.sql:42-48`                                |
| Values through `sql` parameters; `sql.raw` only for fixed identifiers (`CLAUDE.md:37`)                                                                                                                                      | Data fixes loop over `core.wms_tenants` and build schema names with `format('%I')`, as the existing fixes do; no request value reaches a query                                                                                                                                                             |
| WMS org data through the tenant handle (`CLAUDE.md:39-40`)                                                                                                                                                                  | App code that writes the WMS extension row uses the tenant handle; only data fixes loop over schemas                                                                                                                                                                                                       |
| Ids kept (RC-03, `BRIEF.md:113`)                                                                                                                                                                                            | No step creates a new id for a record that already has one that is unique across the apps (RD-3)                                                                                                                                                                                                           |

### 3.2 The release pattern

Each entity moves in six stages. A stage starts only when the one before passed its check.

1. **Report.** A read-only data fix lists conflicts: duplicates, rows with no match, rows that match more than one
   target, pointers to missing rows. A person resolves each one (link, rename, archive) through the apps or a reviewed
   repair data fix. The gate is a report with zero rows (RD-2).
2. **Expand.** New tables and nullable columns, no behavior change. Old code keeps working against the new schema.
3. **Backfill.** A data fix fills the new rows and pointers. Every row it writes carries a marker (`created_by` or
   `source` set to the fix's name), so it can be undone. Deterministic backfills that need no judgment may sit in the
   migration itself, as Pulse `0016_program_tracker` and the T-24 invoice snapshot do (RD-4).
4. **Verify.** The reconciliation queries of the entity (section 3.4) run read only and must show no loss and no drift.
5. **Cut over.** The Core write service goes live and each old writer is switched to it, one app per PR. Constraints
   that the clean data now allows (unique, not null, FK) are added in a new migration.
6. **Retire.** After a soak of one full billing month with daily verification (RD-5), the old write paths are deleted.
   Old columns stop being read; a later migration may drop them.

**Rollback per stage.** Report: nothing to undo. Expand: additive, left in place. Backfill: a reverse data fix deletes
or clears only rows carrying the marker that no app has used since (no child rows, no later edit). Verify: nothing.
Cut over: redeploy the previous app version; the old writer still works because old columns are kept until Retire.
Retire: not reversible in code, which is why it waits for the soak.

### 3.3 Standard reconciliation checks

Described here, written per entity as read-only data fixes, run by a person before cut over, after cut over, and daily
during the soak. Each prints one notice per problem row and a total per org.

| Check | What it proves                                                                                                                                                                           |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R-1   | **Counts.** Per org, live rows in each source equal the rows they map to in Core (no loss)                                                                                               |
| R-2   | **Orphans both ways.** Source rows with no Core id, Core rows with no expected extension, pointers to a Core id that does not exist (no loss, DATA-08)                                   |
| R-3   | **Field drift.** Shared fields (code, name, status, contact) that differ between a copy and the Core row (no drift)                                                                      |
| R-4   | **Duplicates.** Two live Core rows of one org with the same code or name compared in lower case (DB-04)                                                                                  |
| R-5   | **Cross-org links.** A pointer whose target belongs to another org (AF-33 is this kind; DB-01)                                                                                           |
| R-6   | **History unchanged.** For each referencing table (invoices, bills, jobs, punches), the count and the sum per customer, vendor, item or site are the same before and after (Principle 7) |
| R-7   | **Id shape.** Every text id that becomes a uuid parses as one (WMS ids are text, TD-22)                                                                                                  |

### 3.4 Per entity, in the T-15 order

#### Step 1: Customers (ME-02)

- **Today:** `core.customers` with two writers, WMS write-through and Ledger direct
  (`apps/wms/src/server/repositories/core-sync.ts:45-76`; `apps/ledger/src/server/domain/customers.ts:245`, `:292`).
  Extension already in place: `ledger.customer_profiles`, keyed by org and core id
  (`apps/ledger/src/server/db/schema/setup.ts:148-170`). WMS-only fields `billing_plan` and `settings` sit on the master
  row (`packages/db/src/schema/core/customers.ts:23-30`). Copies: `pulse.clients` with pointer `core_customer_id`
  (`apps/pulse/src/server/db/schema/setup.ts:94-110`); CRM accounts through `crm.customer_links`.
- **Before it starts:** F-106 merged and deployed (OA-01), with its read-only conflict check run on production first
  (PA-5).
- **Report:** core rows of one org whose codes match in lower case (R-4; the unique key is case sensitive today,
  `customers.ts:38`); `wms.clients` rows with no core row (R-2); core customers with no `wms.clients` row in orgs that
  have a WMS tenant (these are AF-36's missing customers, expected, listed for the backfill); `pulse.clients` with no
  `core_customer_id`, split into exact code matches and the rest; CRM account items linked to more than one customer
  (AF-12).
- **Expand:** core migration with a `source` marker column if `created_by` cannot carry it **(unverified which)**; no
  WMS change (the extension table `wms.clients` exists).
- **Backfill:** for each core customer missing from its org's `wms.clients`, insert the extension row with the same id
  (the WMS id equals the core id, `core-sync.ts:15-17`) and WMS defaults for the required contact fields
  (`apps/wms/src/server/db/schema/org.ts:57-59`). Set `pulse.clients.core_customer_id` only on an exact code match in
  the same org; report the rest for a person. No name matching.
- **Verify:** R-1 per org (core customers equal WMS clients in WMS orgs), R-2, R-3 on code, name and status between
  `wms.clients` and core, R-5 on `pulse.clients` and `crm.customer_links`, R-6 on Ledger invoices per customer.
- **Cut over:** the Core customer service (in `packages/master-data`, RC-05) holds one rule set: code and name
  required, code unique in any case, code never changes. WMS, Ledger, CRM and Portal call it; WMS writes only its
  extension columns. New core migration: unique index on `(org_id, lower(code))`, added only after R-4 is empty.
  Ledger gains archive (AF-41); restore of an archived customer under its own code (ADR-009).
- **Retire:** delete `syncClientToCore` and Ledger's direct insert and update; stop reading `billing_plan` and
  `settings` from core.
- **Id mapping:** none needed. Core id equals WMS client id, Ledger profile key, `pulse.clients.core_customer_id` and
  `crm.customer_links.core_customer_id`.
- **Rollback:** delete extension rows with the backfill marker that have no WMS orders, products or contracts; clear
  `pulse.clients.core_customer_id` set by the backfill; redeploy the old writers. The case-insensitive index can stay:
  it only refuses what the old writers already refuse.

#### Step 2: Vendors (ME-03)

- **Today:** `core.vendors` written by Crew and Ledger with different archive rules
  (`apps/crew/src/server/domain/agencies.ts:429-432`; `apps/ledger/src/server/domain/vendors.ts:345`). WMS keeps
  per-tenant vendors with no link (`apps/wms/src/server/db/schema/org.ts:116-130`).
- **Report:** WMS vendors per tenant with zero, one or several live core vendors of the same lower-case name in the
  org; core vendors archived while a WMS vendor of that name is active; Crew agency links to archived vendors.
- **Expand:** a `TENANT_MIGRATIONS` entry adds a nullable `core_vendor_id` text column to WMS vendors (WMS migrates
  before core, so no FK, which the schema rule forbids anyway).
- **Backfill:** set `core_vendor_id` where exactly one core vendor matches; for a WMS vendor with no match, create a
  core vendor of kind `supplier` **(unverified that this kind exists in `vendors.ts:11-19`)** with the marker and point
  at it. Several matches stay for a person.
- **Verify:** R-1 (every WMS vendor has a core id), R-2, R-3 on name and archived state, R-6 on Ledger bills and WMS
  purchase orders per vendor (`apps/wms/src/server/db/schema/inbound.ts:21`, `:30`).
- **Cut over:** one Core vendor service for Crew, Ledger and WMS with Ledger's rules (confirm before archiving a vendor
  another app uses; bump the version). Crew's agency archive calls it (AF-39).
- **Id mapping:** core vendor id kept; WMS vendors keep their own id and gain the pointer.
- **Rollback:** clear `core_vendor_id`; delete marker vendors with no Crew, Ledger or WMS reference.

#### Step 3: Products (ME-06)

- **Today:** WMS `products` per tenant mirrored to `core.items`, which needs a customer, cascades from it and has it in
  the unique key (`packages/db/src/schema/core/items.ts:16-18`, `:37`). `pulse.items` has `core_item_id` and
  `wms_product_id` pointers (`apps/pulse/src/server/db/schema/setup.ts:158-170`); `ledger.items` has none
  (`apps/ledger/src/server/db/schema/setup.ts:98-111`).
- **Report:** WMS products with no `core_item_id` or with a core row of another org (R-2, R-5); `pulse.items` with no
  `core_item_id`, split into one exact SKU match in the org, several, or none; units that differ only by case (AF-42).
  Ledger items are sales items; only those that sell a physical product are in scope here, services wait for step 6.
- **Expand:** core migration makes `core.items.customer_id` nullable and replaces the cascade with `ON DELETE
RESTRICT` (a new migration that drops and re-adds the FK). Uniqueness for org-level items with no customer needs a
  second unique index on `(org_id, sku)` where `customer_id` is null **(unverified: the production Postgres version
  decides whether `NULLS NOT DISTINCT` is available; CI uses 16, `.github/workflows/ci.yml:50`)**. Ledger migration
  (runs last) adds a nullable `core_item_id` with an FK to `core.items`.
- **Backfill:** `pulse.items.core_item_id` on one exact SKU match; for a Pulse item with no match, an org-level core
  item (no customer) with the marker. Ledger product items mapped by a person from the report, applied by a repair
  data fix.
- **Verify:** R-1 per org and customer, R-2, R-3 on SKU, name and unit (lower case), R-6 on WMS inventory and Pulse
  job lines per item.
- **Cut over:** the Core product service creates and renames products; WMS writes its operational extension
  (`apps/wms/src/server/db/schema/catalog.ts:42`); deleting a customer no longer deletes products.
- **Id mapping:** core item id kept; `wms.products.core_item_id` (`catalog.ts:51`) unchanged.
- **Rollback:** clear backfilled pointers, delete marker items with no references. The cascade is not restored: the
  restrict only refuses a delete that would destroy history.

#### Step 4: Facilities (ME-07)

- **Today:** no shared table. WMS `warehouses` per tenant with text ids (`apps/wms/src/server/db/schema/org.ts:15-49`);
  `crew.sites` with `pulse_site_id` and `wms_warehouse_id` pointers (`apps/crew/src/server/db/schema/setup.ts:60-61`);
  `pulse.sites` with `wms_warehouse_id` (`apps/pulse/src/server/db/schema/setup.ts:88`); Pulse falls back to matching
  by code (`apps/pulse/src/server/domain/sync-crew.ts:16-17`).
- **Report:** Crew and Pulse sites whose pointers disagree (a Crew site says warehouse A, its Pulse site says B);
  pairs matched only by code; warehouse ids that are not valid uuids (R-7); duplicate codes per org in lower case.
- **Expand:** core migration adds `core.facilities` (id, org, code, name, address, status, audit stamps; unique
  `(org_id, lower(code))`). A `TENANT_MIGRATIONS` entry adds nullable `core_facility_id` text to warehouses; Pulse and
  Crew migrations add nullable `core_facility_id` with an FK to `core.facilities`.
- **Backfill:** one facility per physical place, with the id chosen by RD-3: the WMS warehouse id when the place is a
  warehouse, else the Crew site id, else the Pulse site id. Pointers set from the agreed links only; code-only matches
  wait for a person.
- **Verify:** R-1 (every warehouse, Crew site and Pulse site has a facility), R-2, R-3 on code and name, R-6 on Crew
  punches and Pulse hours per site.
- **Cut over:** the Core facility service owns code, name and address; apps write their own settings. Pulse stops the
  code fallback.
- **Rollback:** clear the pointers; delete marker facilities (the FK restricts deleting one that is still used).

#### Step 5: People (ME-05)

- **Today:** `crew.people` is the workforce record with a pointer to `core.user` and a text WMS user id
  (`apps/crew/src/server/db/schema/people.ts:22-23`); `wms.users` per tenant; Pulse punches copy a code and name
  (`apps/pulse/src/server/db/schema/streams.ts:80-81`) matched by Crew number (`sync-crew.ts:7`).
- **Report:** Crew people sharing one core user; WMS users linked to no Crew person; duplicate emails per org; Pulse
  employee codes that match no Crew number. Personal data: the report prints ids and counts, not names or emails.
- **Expand:** core migration adds a core person table holding identity only (name, email, number, status, optional
  `user_id`); no pay, wage or attendance field, which stays in Crew (DOM-05). Crew migration later adds the FK from
  `crew.people.id` to it. A `TENANT_MIGRATIONS` entry adds nullable `core_person_id` to WMS users.
- **Backfill:** one core person per Crew person with the same id. WMS users and future Pulse punches get the pointer
  on an exact match (core user, then Crew number); historical Pulse punches keep their copied code and name, because
  punches are history.
- **Verify:** R-1 (core people equal Crew people), R-2, R-3 on name and status, R-6 on Crew punches and Pulse hours per
  person.
- **Cut over:** the Core person service; Crew writes its extension. Orgs without Crew create a core person only when
  an app needs one (WMS directory, Pulse manual punches), which keeps the standalone fallback (FB).
- **Rollback:** drop the Crew FK in a new migration, clear the WMS pointer, delete marker people with no use.

#### Step 6: Contacts, addresses, units, services, departments, documents

Built when the universal entity panel (T-25) needs them, one at a time, with the same six stages. Known inputs:
contacts copied on four tables (`ENTITY_REGISTRY.md` "Contacts"); addresses in WMS rows and jsonb columns, with
issued documents keeping their own snapshot (DB-09, T-24); units free text in two cases (AF-42); services in three
lists joined by `ledger.source_mappings` (`apps/ledger/src/server/db/schema/setup.ts:113-120`); labor classes in Crew
and Pulse; documents per app. Payment terms move to one Ledger list that CRM and Pulse read (AF-45).

### 3.5 What a person runs per step

For step n (n = 1 to 5), in order, each a reviewed PR before it runs:

| Order | File or action                                            | Kind                      | Runs                                                |
| ----: | --------------------------------------------------------- | ------------------------- | --------------------------------------------------- |
|     1 | `deploy/data-fixes/<date>-t10-<entity>-report.sql`        | Read only                 | Production, by a person                             |
|     2 | Repairs for each reported row                             | App screens or a data fix | A person                                            |
|     3 | Expand migrations                                         | Migration                 | With the deploy, in the CLAUDE.md order             |
|     4 | `deploy/data-fixes/<date>-t10-<entity>-backfill.sql`      | Write, COMMIT prompt      | A person                                            |
|     5 | `deploy/data-fixes/<date>-t10-<entity>-reconcile.sql`     | Read only                 | A person; before cut over, after, daily in the soak |
|     6 | Cut over PRs, one app each, then the constraint migration | Code and migration        | With the deploy                                     |
|     7 | Retire PR after the soak                                  | Code                      | With the deploy                                     |

## 4. Production-readiness assessment

### 4.1 What go-live means here

All seven product apps already serve production (Crew and Ledger since 2026-12-02, `docs/DEPLOYMENT.md:274-277`),
with every app open to every org (AF-01). **Go-live** in this file means commercial readiness, the brief's step 08
(`BRIEF.md:542`): billing enforced, app combinations sold on their own, and enterprise customers onboarded.

**Statuses:** **ready**, the control exists in code and no open finding in that area (this is not VERIFIED COMPLETE,
ADR-004); **partial**, the control exists with open findings or gaps; **missing**, no control found. Score: ready 2,
partial 1, missing 0, so 20 is the maximum per column.

### 4.2 Scorecard

| Category        | Portal  | WMS     | CRM     | Projects | Pulse   | Crew    | Ledger  | Platform |
| --------------- | ------- | ------- | ------- | -------- | ------- | ------- | ------- | -------- |
| Security        | partial | partial | partial | partial  | ready   | ready   | partial | partial  |
| Tenancy         | partial | ready   | partial | partial  | partial | ready   | ready   | partial  |
| Data integrity  | ready   | partial | partial | partial  | partial | partial | partial | missing  |
| Reliability     | partial | ready   | partial | partial  | ready   | ready   | ready   | partial  |
| Observability   | missing | partial | partial | missing  | partial | partial | partial | missing  |
| Backups and DR  | missing | missing | missing | missing  | missing | missing | missing | missing  |
| Performance     | partial | ready   | partial | partial  | partial | partial | partial | partial  |
| CI and release  | partial | partial | partial | partial  | partial | partial | partial | partial  |
| Docs            | ready   | ready   | ready   | ready    | ready   | ready   | ready   | partial  |
| Support         | partial | partial | partial | partial  | partial | partial | partial | partial  |
| **Score of 20** | **10**  | **13**  | **10**  | **9**    | **12**  | **13**  | **12**  | **7**    |

### 4.3 Evidence per category

| Category       | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Security       | Shared Better Auth through `createAuth` with password policy, lockout and rate limits in every app (`CURRENT_STATE.md:46-49`). Route wrappers cover CRM 174 of 178 route files, WMS 533 of 568, Projects 91 of 97, Pulse 111 of 130, sampled gaps guarded (`CURRENT_STATE.md:61-63`). Open: Portal no CSP (TD-50), search re-implements authorization (AF-10); WMS AF-07 and AF-26 (F-110, F-114 in review), AF-35 open; CRM AF-23, AF-24 in review, AF-40; Projects no CSP, AF-33 in review; Ledger AF-27 in review. Platform: production ungated (AF-01), previews hold the production database and auth secret (TD-38) |
| Tenancy        | WMS per-org schemas with `TENANT_MIGRATIONS`; Crew and Ledger RLS forced with `crew_app` and `ledger_app` roles in production (`docs/DEPLOYMENT.md:331`). Pulse RLS opt-in (AF-08). CRM and Projects filter `org_id` in code (`CURRENT_STATE.md:58-60`). Portal reads every app's data for search (AF-10). No cross-app isolation suite (TD-13)                                                                                                                                                                                                                                                                           |
| Data integrity | Portal billing records webhook events with a failed status and has daily checks in its runbook (`docs/billing/GO-LIVE.md:492-500`) **(code depth unverified)**. WMS: AF-02, AF-03, AF-36, AF-37 (F-106 in review), float money (TD-21). CRM: AF-12. Projects: AF-04 (F-115 in review), AF-33. Pulse: AF-05 (F-116 in review), copies of clients and items. Crew: AF-39. Ledger: AF-32 (F-117 in review), AF-41, second customer writer. Platform: DATA-08 MISSING (`COMPLIANCE_MATRIX.md:33`)                                                                                                                             |
| Reliability    | Every app except the website runs its background work as Vercel crons (`apps/*/vercel.json`); Portal, Projects and Pulse answer 503 or 401 without `CRON_SECRET` (`docs/DEPLOYMENT.md:65`, `:101`, `:111`). Pulse and Ledger inboxes are leased and idempotent; Projects can lose an event (AF-04). WMS guards stdio against broken pipes (`apps/wms/src/instrumentation.ts:21`); CRM runs an event-loop watchdog (`apps/crm/src/instrumentation.ts:6-8`). No `global-error.tsx` in CRM, Projects, Portal (TD-58). Platform: no outbox or failed-event recovery (EVT, T-23)                                               |
| Observability  | Structured JSON logs only in CRM and WMS (TD-10). Health routes in CRM, WMS, Pulse, Crew, Ledger; none in Projects or Portal (TD-40). No error tracker, tracing or alerting anywhere (TD-39). Billing has a manual daily watch list (`docs/billing/GO-LIVE.md:492`)                                                                                                                                                                                                                                                                                                                                                       |
| Backups and DR | Nothing in the repository (TD-37). Recovery point, restore time and the last restore test are unknown                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Performance    | Every app pins `sfo1` next to the database (`docs/DEPLOYMENT.md:19-21`); server-side statement timeouts in every database client (`packages/db/src/client-pg.ts:61`, `apps/crm/src/server/db/index.ts:35`, `apps/wms/src/server/db/index.ts:123`). WMS perf budgets run in CI (`.github/workflows/ci.yml:25-28`, `apps/wms/tests/unit/perf-budget.ts`). Ledger's perf test needs `LEDGER_PERF` and skips in CI (V-001). No perf test in Pulse, Crew or Portal; no load test anywhere                                                                                                                                      |
| CI and release | Typecheck, lint, unit and DB tests per app on Postgres 16 (`.github/workflows/ci.yml:35-105`); Claude review on every PR. No build or e2e (TD-11); migrations half automatic (TD-41); previews on the production database (TD-38); ignored builds by changed package (`deploy/vercel-ignore.sh:1-20`)                                                                                                                                                                                                                                                                                                                     |
| Docs           | Every app has `AGENTS.md`; `docs/DEPLOYMENT.md` covers each project, its variables and migration order; billing has a runbook with roll back (`docs/billing/GO-LIVE.md:536`). Platform gaps: no incident or recovery runbook, `DEPLOYMENT.md:329` is wrong (TD-42), README claims a deal to order flow that does not exist (AF-22)                                                                                                                                                                                                                                                                                        |
| Support        | Fixes are tracked in `docs/MASTER_FIX_LIST.md`: 101 items on main, "6 items are still open ... and 91 are fixed but need a retest", 11 P0 fixes awaiting a live retest (`docs/MASTER_FIX_LIST.md:11`). Data repairs go through `deploy/data-fixes/` run by a person. No support console or audited support access was found (C-15); the F-106 message tells users to "Ask KitStak support to link the two" with no tool behind it; no restore of an archived customer (ADR-009)                                                                                                                                           |

### 4.4 Verdict per app

None is ready for commercial go-live: backups and recovery are missing for all of them, and the platform scores 7 of 20.

| App      | Score | Verdict                                                                                                                        |
| -------- | ----: | ------------------------------------------------------------------------------------------------------------------------------ |
| Portal   |    10 | Not ready. It is the sign-in door for every app yet has no health route, no error reporting and no CSP                         |
| WMS      |    13 | Closest with Crew. Blocked by shared customer integrity (F-106 in review, AF-36, AF-37) and the platform gaps                  |
| CRM      |    10 | Not ready. Isolation by code only, AF-12, sign-up outside Better Auth (AF-40)                                                  |
| Projects |     9 | Lowest. No health route, no CSP, no `global-error.tsx`; event loss (AF-04) and cross-org link (AF-33) are in review            |
| Pulse    |    12 | Not ready. RLS opt-in (AF-08) and Crew hours without job (F-116 in review)                                                     |
| Crew     |    13 | Closest with WMS. Forced RLS and leased sync; open: vendor archive rule (AF-39), `ViewOnlyGuard` (TD-56)                       |
| Ledger   |    12 | Not ready. Forced RLS; open: invoice snapshot (F-117 in review), no customer archive (AF-41), second customer writer (AF-02)   |
| Platform |     7 | Not ready. No backups or DR plan, no error reporting, previews on the production database, gate off, no 64-configuration proof |

### 4.5 Go-live blockers

The first five are the top five, in order.

| Id   | Blocker                                                                                          | Linked                                        | Clears when                                                                                                                                            | Owner action     |
| ---- | ------------------------------------------------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| GL-1 | No tested backup and restore; recovery point and time unknown                                    | TD-37, NG-2                                   | Backups and point-in-time recovery confirmed on, a restore drill done into a scratch project with timings recorded, a recovery runbook in `docs/`      | PA-1             |
| GL-2 | Preview deployments run unmerged code on the production database with the production auth secret | TD-38, NG-1                                   | Previews point at a separate seeded database with their own auth secret, or preview builds are off for database apps (RD-7); `/security-review` passes | PA-2             |
| GL-3 | Shared customers can be lost or diverge between WMS and Ledger                                   | AF-02, AF-03, AF-36, AF-37, F-106, T-03, T-10 | F-106 merged and deployed after its production check; RC-03 step 1 (section 3.4) through cut over                                                      | OA-01, PA-5      |
| GL-4 | Entitlement gate off in production and no proof that each of the 64 combinations works           | AF-01, AF-06, F-108, ACC-01, T-01, T-07, T-19 | F-108 merged, the 64-configuration harness green in CI, then the gate turned on with the billing runbook                                               | OA-01, OA-05     |
| GL-5 | Tenant isolation rests on code filters in CRM, Projects and Pulse                                | AF-08, TD-48, TD-49, ACC-06, T-06             | Pulse guard on and fail closed in production; RLS plan for CRM and Projects; a cross-app isolation suite in CI                                         | None (code task) |
| GL-6 | No error reporting or alerting; no health route in Projects or Portal                            | TD-39, TD-40, NG-3, NG-4                      | Shared logger and error hook in every app, health routes in all seven, alerts on failed crons and 5xx rates (RD-8)                                     | PA-3             |
| GL-7 | CI never builds the apps or runs the 107 Playwright specs                                        | AF-21, TD-11, T-00                            | CI builds every app and runs the e2e suites with artifacts kept long enough (B-03)                                                                     | PA-4             |
| GL-8 | Fixes awaiting live retest: 91 items, 11 of them P0                                              | `docs/MASTER_FIX_LIST.md:11`                  | Each retested live and closed, or reopened                                                                                                             | PA-6             |
| GL-9 | Hand-run migrations with no schema-at-head check, and a wrong line in `DEPLOYMENT.md`            | TD-41, TD-42, OA-03                           | Each app's health reports its migration head and a deploy checklist confirms it; `DEPLOYMENT.md:329` corrected                                         | OA-03            |

### 4.6 Proposed owner actions

Only a person can do these (production, provider settings, spending). They become OA ids in
[`OWNER_REVIEW.md`](OWNER_REVIEW.md).

| Id   | What                                                                                                                                                                                                               | Why                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| PA-1 | In the Supabase dashboard, confirm the backup schedule and whether point-in-time recovery is on; turn it on if not; restore once into a scratch project and record how long it took                                | GL-1; nothing in the repo shows any of it        |
| PA-2 | Approve a separate preview database (or turning previews off for the seven database apps) and new preview-only secrets; then remove the production `DATABASE_URL` and `BETTER_AUTH_SECRET` from the preview target | GL-2; changes Vercel and Supabase settings       |
| PA-3 | Choose whether to pay for a hosted error tracker, or accept Vercel log drains with alerts first (RD-8)                                                                                                             | GL-6; a new vendor and cost                      |
| PA-4 | Decide evidence retention for CI artifacts (B-03)                                                                                                                                                                  | GL-7; ACC evidence must outlive the program      |
| PA-5 | Before deploying F-106 (#212), run its read-only check `deploy/data-fixes/2026-12-10-f106-customer-code-conflicts.sql` on production and link each client it lists                                                 | GL-3; mirrors OA-02 for F-114                    |
| PA-6 | Retest the fixes marked "needs retest" live, starting with the 11 P0 items                                                                                                                                         | GL-8; only a person can check production screens |

## 5. Decisions

| Id   | Question                                                 | Options                                                                                                                                                                                                            | Recommended                                                                                                                                                                                    | Why                                                                                                                                                             | Status                                                                     |
| ---- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| RD-1 | How does a write reach Core and the app during the move? | (a) Dual write: each app writes its table and Core; (b) triggers copy between tables; (c) the Core service writes the Core row and the app extension in one transaction                                            | **(c)**. One database, so one transaction keeps both in step with one writer; dual write is exactly today's two-writer problem (AF-02); triggers hide logic outside the domain service         | DOM-07, DB-05; the RC-03 single writer rule                                                                                                                     | Decided 2026-12-10 under autonomous execution, pending owner review (OR-?) |
| RD-2 | What happens to conflicts the report finds?              | (a) Auto-merge by code or name; (b) report, then a person links, renames or archives each one; (c) skip conflicted rows and move the rest                                                                          | **(b)**, with a zero-row report as the gate to backfill                                                                                                                                        | A wrong merge joins two real customers' history and cannot be undone (ADR-009 reasoning); (c) leaves the entity half moved                                      | Decided 2026-12-10 under autonomous execution, pending owner review (OR-?) |
| RD-3 | Which id survives when one record has several today?     | (a) Always mint a new Core id; (b) keep the id of the record that already acts as master; (c) keep the oldest id                                                                                                   | **(b)**: customers keep the core id; vendors the core id; products the core item id; facilities the WMS warehouse id, else the Crew site id, else the Pulse site id; people the Crew person id | "No new customer IDs" (`BRIEF.md:113`); WMS ids already equal core ids (`core-sync.ts:15-17`); fewer pointers change                                            | Decided 2026-12-10 under autonomous execution, pending owner review (OR-?) |
| RD-4 | Where does a backfill live?                              | (a) Always in the migration; (b) always in `deploy/data-fixes/`; (c) deterministic fills in the migration, anything needing judgment or a report in a data fix                                                     | **(c)**                                                                                                                                                                                        | Precedents: Pulse `0016_program_tracker` and the T-24 snapshot fill in migrations; `CLAUDE.md:48-50` puts production data repairs in reviewed data fixes        | Decided 2026-12-10 under autonomous execution, pending owner review (OR-?) |
| RD-5 | How long before the old write path is deleted?           | (a) Next release; (b) one full billing month with daily reconciliation at zero; (c) a quarter                                                                                                                      | **(b)**                                                                                                                                                                                        | A month covers one invoice and storage cycle, where drift would show; a quarter keeps two writers alive too long                                                | Decided 2026-12-10 under autonomous execution, pending owner review (OR-?) |
| RD-6 | How is lint debt (TD-17) handled?                        | (a) Fix all 240 WMS warnings now; (b) a ratchet: each app's lint fails above its current warning count, lowered as warnings are fixed; (c) leave it                                                                | **(b)**, set in T-00                                                                                                                                                                           | Stops growth at once without a large mixed PR; `CLAUDE.md` asks for one fix per PR                                                                              | Decided 2026-12-10 under autonomous execution, pending owner review (OR-?) |
| RD-7 | What do preview deployments use (TD-38)?                 | (a) Keep the production database; (b) a separate preview database seeded with the demo data and its own secrets; (c) no previews for the database apps                                                             | **(b)**                                                                                                                                                                                        | Previews stay useful for review and screenshots (ACC-02) without exposing production data to unmerged code; (c) loses the preview evidence the PR rules require | Decided 2026-12-10 under autonomous execution, pending owner review (OR-?) |
| RD-8 | How does the platform report errors (TD-39)?             | (a) Vercel logs only; (b) a shared logger package built from WMS `server/log.ts` with a `reportError` hook, health routes in every app, Vercel log drain alerts first; (c) a hosted error tracker in every app now | **(b)**, with (c) as a later owner choice (PA-3)                                                                                                                                               | Fixes the five apps without structured logs (TD-10) and adds alerting with no new vendor; the hook makes a tracker a one-place change later                     | Decided 2026-12-10 under autonomous execution, pending owner review (OR-?) |

Each row is decided under autonomous execution and waits for owner review; the OR id is assigned when the row is added to [`OWNER_REVIEW.md`](OWNER_REVIEW.md).

## 6. Gaps not yet recorded as findings

| Id    | Sev    | Gap                                                                                                                      | Where                                                                                       | Req          |
| ----- | ------ | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ------------ |
| NG-1  | high   | Preview deployments get the production `DATABASE_URL` and `BETTER_AUTH_SECRET`, so unmerged code runs on production data | `deploy/push-env.mjs:57`, `:200-203`, `:390-406`; `docs/DEPLOYMENT.md:184-185`              | AZ-18, DB-01 |
| NG-2  | high   | No backup, restore or disaster recovery procedure or drill in the repository                                             | C-9                                                                                         | DATA-06, ACC |
| NG-3  | medium | No error reporting, tracing or alerting in any app                                                                       | C-7; `apps/crm/src/instrumentation.ts:1-10`                                                 | MAINT-07     |
| NG-4  | medium | No health route in Projects or Portal                                                                                    | C-8                                                                                         | MAINT-07     |
| NG-5  | medium | `DEPLOYMENT.md` says the CRM deploy applies `@kitstak/db`; the CRM migrator runs only its own folder                     | `docs/DEPLOYMENT.md:329`; `apps/crm/scripts/db-migrate.ts:18`                               | MAINT-05     |
| NG-6  | low    | Pulse migration README gives a different fresh database order from `CLAUDE.md`                                           | `apps/pulse/drizzle/README.md:20`; `CLAUDE.md:34-35`                                        | MAINT-05     |
| NG-7  | low    | No page CSP in Projects and Portal                                                                                       | `apps/portal/next.config.ts:5`; `apps/projects/next.config.ts:5`; C-12                      | AZ           |
| NG-8  | low    | MCP server outside the workspace: no CI, no Dependabot, older pinned `zod`                                               | `pnpm-workspace.yaml:1-3`; `tools/kitstak-mcp/README.md:9-10`; `.github/dependabot.yml:5-6` | ACC-07       |
| NG-9  | low    | `ALLOW_DEMO_SEED` can reseed an org inside a production build                                                            | `apps/crm/scripts/vercel-build.sh:8-11`                                                     | DATA-08      |
| NG-10 | medium | WMS stores every date as text (133 columns, no timestamp column)                                                         | C-10; `apps/wms/src/server/db/schema/billing.ts:106-108`                                    | DATA-06      |
| NG-11 | low    | Coverage thresholds only in CRM and `programs-engine`                                                                    | `apps/crm/vitest.config.mts:66`; `apps/wms/vitest.config.ts:36-42`                          | ACC-07       |
| NG-12 | low    | No `global-error.tsx` in CRM, Projects and Portal                                                                        | C-8b                                                                                        | MAINT-07, UX |
| NG-13 | low    | No `.gitattributes` (known since V-000, not an AF)                                                                       | `VERIFICATION.md` V-000                                                                     | ACC-07       |

## 7. Commands run

All read only, from the worktree root unless noted.

| Id   | Command                                                                                                                                                                                                                                | Result used                                                                              |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| C-1  | `find apps packages -name <file> -path '*src*'` for `auth.ts`, `session.ts`, `api.ts`, `plan-gate.ts`, `errors.ts`, `entitlements.ts`, `db.ts`, `permissions.ts`, `activity.ts`, `env.ts`, `logger.ts`, each with `wc -l` and `md5sum` | Copies, sizes and identical files (TD-01 to TD-10)                                       |
| C-2  | `diff <crew copy> <ledger copy> \| wc -l` and Crew against Pulse                                                                                                                                                                       | 144 and 178 (`db.ts`), 343 (`http/api.ts`), 112 (`env.ts`), 12 (`auth.ts`, `session.ts`) |
| C-3  | `ls apps/<app>/src/components/ui \| wc -l`; `md5sum` of `dialog.tsx`, `toast.tsx`, `button.tsx`, `input.tsx`, `select.tsx` per app                                                                                                     | TD-55                                                                                    |
| C-4  | `find <dir> -name '*.test.ts' -o -name '*.test.tsx'`, `-name '*.db.test.ts'`, `-name '*.spec.ts'`, and source files under `src`, per app and package                                                                                   | Test inventory (2.2)                                                                     |
| C-5  | `eslint . -f json -o <file>` in each app of the main checkout, then counts by rule                                                                                                                                                     | Warning counts                                                                           |
| C-6  | `grep -rn "eslint-disable"` and `"@ts-ignore\|@ts-expect-error"` per app `src`                                                                                                                                                         | Suppression counts                                                                       |
| C-6b | `grep -rn "console\.\(error\|warn\)"` and `grep -rln "logger\."` per app `src`                                                                                                                                                         | Portal 77, Ledger 49, Projects 37, Pulse 28, WMS 19, Crew 15, CRM 2 console calls        |
| C-7  | `grep -il "sentry\|datadog\|opentelemetry\|otel\|pino\|winston\|logtail\|axiom\|bugsnag\|rollbar\|honeybadger" apps/*/package.json packages/*/package.json package.json`                                                               | No match                                                                                 |
| C-8  | `find apps/<app>/src/app -path '*health*' -name route.ts`                                                                                                                                                                              | No health route in Projects or Portal                                                    |
| C-8b | `find apps/<app>/src/app -maxdepth 2 -name global-error.tsx`                                                                                                                                                                           | Present in WMS, Pulse, Crew, Ledger only                                                 |
| C-9  | `grep -rli "backup\|point-in-time\|PITR\|disaster recovery\|restore drill\|pg_dump" docs README.md apps/*/docs apps/*/README.md`                                                                                                       | Only unrelated hits (Pulse restore actions, WMS progress notes)                          |
| C-10 | In `apps/wms/src/server/db/schema/`: `grep -c "doublePrecision("`, text columns named `*_at`, `*_date`, `*_start`, `*_end`, and `grep "timestamp("`                                                                                    | 78, 133, 0                                                                               |
| C-11 | `grep '"<dep>":'` over every `package.json` for `next`, `react`, `drizzle-orm`, `better-auth`, `typescript`, `vitest`, `@playwright/test`, `zod`, `postgres`, `eslint`                                                                 | Versions in 2.7                                                                          |
| C-12 | `grep -rni "Content-Security-Policy"` in `apps/projects` and `apps/portal` `.ts` files                                                                                                                                                 | Only `apps/projects/src/app/api/v1/attachments/[id]/route.ts:30`                         |
| C-13 | `grep -rln "process.env."` in `apps/wms/src/server`; per app reads outside `server/env.ts`                                                                                                                                             | WMS 18 files; CRM 36, Crew 23, Ledger 12, Pulse 9 reads                                  |
| C-14 | `ls <runner>/drizzle/*.sql` per runner                                                                                                                                                                                                 | CRM 10, WMS 13, core 22, Projects 11, Pulse 15, Crew 13, Ledger 18 files                 |
| C-15 | `grep -rli "impersonat" apps/*/src packages/*/src`                                                                                                                                                                                     | No match                                                                                 |

## 8. Unverified

- Whether Supabase backups and point-in-time recovery are on, and their retention (TD-37, PA-1).
- Whether Vercel deployment protection limits who can open a preview (TD-38).
- The production Postgres major version, which decides the unique index form for org-level products (step 3).
- Whether `created_by` can carry a backfill marker on every table, or a `source` column is needed (step 1).
- Whether the core vendor kinds include `supplier` (step 2).
- The depth of Portal billing integrity, scored ready from the runbook and tests without reading the code in detail.
- Whether any process other than the CRM build applies `@kitstak/db` migrations in production (TD-42).
