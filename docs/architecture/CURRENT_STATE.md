# Current state

**Status: Live.** How the platform works today, measured against [`TARGET.md`](TARGET.md). Baseline taken on
2026-12-10 at `main` commit `51ca1c85`. Update a section whenever a task changes what it describes.

**How this was gathered.** Four read-only audits of the code (licensing, auth and tenancy, data, UX and boundaries),
plus the baseline checks in [`VERIFICATION.md`](VERIFICATION.md). Findings marked **(checked)** were re-read in the code
by a second reviewer. All other findings come from one audit pass and must be confirmed before a fix is built on them.
Nothing here is VERIFIED COMPLETE: that needs the completion gate.

## 1. Shape of the platform

- **Monorepo:** 8 Next.js apps (`portal`, `crm`, `wms`, `projects`, `pulse`, `crew`, `ledger`, `web`) and 12 packages
  (`auth`, `billing`, `config`, `db`, `entitlements`, `mail`, `ui`, `programs-engine`, and the bridges `crew-bridge`,
  `ledger-bridge`, `pm-bridge`, `pulse-bridge`), plus the MCP server in `tools/kitstak-mcp`.
- **Database:** one Postgres. `core` is shared (identity, orgs, billing, tokens, `customers`, `items`, `vendors`,
  `record_links`). Each app has its own schema (`crm`, `pm`, `pulse`, `crew`, `ledger`). WMS gives each org its own
  schema (`wms_<org>`), registered in `core.wms_tenants`.
- **Dependency direction:** packages never import apps and there are no package cycles (checked by reading every
  `package.json`). Build and test time exceptions: `apps/web/scripts/sync-projects.ts` reads Projects source, and
  `apps/crew/playwright.config.ts` runs a Ledger e2e helper.
- **Cross-app traffic:** only through the shared database. Direct reads of sibling schemas (guarded with
  `to_regclass`), and three event inboxes drained by cron: `pm.integration_events`, `pulse.bridge_events`,
  `ledger.bridge_events`. No HTTP between apps. No foreign key between two app schemas; apps reference only `core`.

## 2. Licensing and entitlements (MOD, CORE-06 to 08, DYN-01, DYN-11, DYN-12)

- All six apps are paid modules: `packages/entitlements/src/modules.ts:7`, priced in `packages/billing/src/catalog.ts`,
  enforced by a CHECK on `core.entitlements`.
- One shared access rule, `moduleAccess` (`packages/entitlements/src/read.ts:187`): `full`, `read_only` or `locked`,
  with 7 grace days for past due. Rows are never deleted; an app removed from the plan becomes view only, so turning an
  app off keeps its data readable.
- Every app gates its API and its pages, but through its own copy of `server/entitlements.ts` and `plan-gate.ts`, with
  different failure behavior (Crew and Ledger fail to locked; Projects and Pulse throw; CRM fails per module).
- **Production is ungated on purpose today.** `deploy/push-env.mjs:43` sets `ENTITLEMENTS_DEV_ALLOW_ALL=1` for every
  project until billing go-live (`docs/billing/GO-LIVE.md:13`). Every org can open every app. See BLOCKERS B-02.
- Capability resolution is module on or off plus the three access levels. No feature flags or add-ons in Core.
- Combinations are tested only for pricing, cart handoff and the setup model. No test opens each app under each of
  the 64 configurations.
- Bridges check only that the sibling's tables exist, never entitlement; entitlement is left to the caller. A view-only
  sibling hides integrations instead of showing them read only (Projects and Pulse use `isEntitled`, true only for full
  access).

## 3. Identity, authorization and tenancy (CORE-01 to 05, CORE-10, CORE-12, AZ)

- **Shared:** one Better Auth identity over `core.user`, `session`, `account`, `member`; one cookie; every app builds
  auth with `createAuth` (`packages/auth/src/create-auth.ts`), which always mounts the password policy, lockout, org
  metadata guard, sign-in block and database rate limits. `@kitstak/auth/request-context` and `request-guards` are used
  by Pulse, Crew, Ledger and Projects; CRM, WMS and Portal keep their own.
- **Not shared:** authorization. Seven separate permission models (CRM `server/rbac`, WMS permission catalog with
  custom roles, and `lib/permissions.ts` in Projects, Pulse, Crew, Ledger, plus Portal). App roles live in app schemas
  (`pulse.member_roles`, `crew.member_roles`, `ledger.member_roles`, `pm.project_members`).
- **Multi-role is read four ways** from the same `core.member.role` string: union (CRM, WMS), highest (Projects,
  Ledger), first in list (Portal, `apps/portal/src/server/orgs.ts:47`).
- **Custom roles:** WMS only. **Field-level:** WMS restrictions, Pulse money and wage hiding, Ledger balances, Projects
  money. **Facility scope:** WMS warehouses, Crew sites. **Customer scope:** WMS only. **Project scope:** Projects only.
  **Separation of duties:** Ledger bills, WMS count approval.
- **Tenant isolation, three mechanisms:** WMS per-org schemas; Crew and Ledger row level security forced on in
  production; CRM, Projects and Pulse filter by `org_id` in code (Pulse RLS only with `PULSE_DB_GUARD=1`, and it falls
  back to the owner role when the guard role is unusable).
- **Server-side enforcement:** route wrappers cover most routes (CRM 174 of 178 route files, WMS 533 of 568, Projects
  91 of 97, Pulse 111 of 130); sampled unwrapped mutation routes all had their own guard. No case found of a control
  that is hidden in the UI but unchecked on the server.
- **Audit logging:** eight separate sinks (`crm.audit_log`, per-tenant `wms.audit_log`, `pm`, `pulse`, `crew`,
  `ledger` activity, `core.billing_audit_log`, `core.api_token_events`). No shared audit service. Only the WMS auth
  instance audits sign-ins, into the platform org's log.

## 4. Data (DATA, CORE-11, CORE-13)

| Entity            | Owner today                                           | Copies                                                        | Kept in step by                                 |
| ----------------- | ----------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------- |
| Org, user, member | `core`                                                | `wms.users` per tenant; Crew people pointers                  | WMS to core, name and email only                |
| Customer          | Contested: WMS writes through, Ledger writes directly | CRM account rows, `pulse.clients`, `ledger.customer_profiles` | `crm.customer_links`, copied ids, name matching |
| Item / SKU        | WMS `products`, mirrored to `core.items`              | `pulse.items`, `ledger.items` (unlinked)                      | Write-through to core only; core rarely read    |
| Vendor            | `core.vendors`                                        | WMS tenant vendors (unlinked)                                 | Nothing for WMS                                 |
| Facility / site   | None                                                  | WMS warehouses, `crew.sites`, `pulse.sites`                   | Pointers, no FK, no sync                        |
| Worker            | Crew `people`                                         | Pulse punches copy code and name                              | Pulse cron by `source_ref`                      |
| Project, job, WO  | Three separate entities (Projects, Pulse, WMS)        | None                                                          | Five overlapping link mechanisms                |
| Invoice           | Ledger                                                | WMS `billing_reports` (float money)                           | WMS bill to Ledger draft, by hand               |

- Ids: WMS stores uuids as text, core uses uuid; joins rely on `::text` casts.
- Idempotency is good where it exists: unique `source_ref` indexes and leased, retried inboxes in Pulse and Ledger.
- **End-to-end flow (customer to reporting) breaks at four points:** no CRM quote; no deal to WMS order (README.md:136
  says there is); no project to work order link; Crew hours reach Pulse without their job.
- Migrations: hash-checked runners in `packages/db`, Projects, Pulse, Crew, Ledger; CRM and WMS use drizzle's
  migrator with no hash check; WMS tenant migrations are tracked by name only.

## 5. Experience and maintainability (DYN surfaces, UX, MAINT)

- `@kitstak/ui` provides tokens, dashboard pieces, app switcher, plan lock, view-only guard, plan banner and text
  helpers; every home screen uses the shared dashboard. Below that, about 35 primitives are copied into five apps and
  about 19 of them have drifted into 2 to 4 versions.
- Navigation is declarative and permission and plan aware in WMS, Pulse, Crew, Ledger and CRM; Projects builds its
  sidebar and create menu by hand.
- States: `error.tsx` in all apps; a 403 screen only in WMS, Pulse, Crew and Ledger (Projects shows 404 for
  forbidden); `ViewOnlyGuard` not mounted in Crew or Ledger.
- Three API error formats (WMS, CRM, the Pulse family). About 20 server modules are copied across 4 to 7 apps with
  diverging content, well beyond the five `CLAUDE.md` lists.
- Mobile and scanner: WMS RF receiving, counting, packing and returns; Crew and Pulse kiosks. No handheld pick or
  putaway screen found.

## 6. Verification infrastructure

- CI (`.github/workflows/ci.yml`): typecheck, lint and unit tests per app against Postgres 16, plus Prettier. No build,
  e2e, accessibility or visual step. `@kitstak/ui` has no `typecheck` script, `kitstak-web` no `lint`, and only
  `programs-engine` among packages lints, so turbo skips the rest silently.
- About 107 Playwright specs across seven apps never run in CI; no screenshot baselines.
- Seeded users per role exist; `@kitstak/entitlements` has a grant CLI; `deploy/dev/shot.mjs` captures screenshots but
  omits Crew and Ledger. No single command sets an org's plan state; roles change only by signing in as another seed.
- `deploy/dev/db-setup.sh` never migrates or seeds Crew or Ledger, unlike `deploy/ci/db-setup.sh`.

## 7. Findings

Severity: critical, high, medium, low. Each gets an `F-<n>` in `docs/MASTER_FIX_LIST.md` when its fix PR opens
(ADR-005).

| Id    | Sev    | Finding                                                                                                                                                                                                                                                                                                                                                                                                                        | Where                                                                                                   | Req             |
| ----- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | --------------- |
| AF-01 | crit   | Production runs with every app open (`ENTITLEMENTS_DEV_ALLOW_ALL=1`) until billing go-live. By design, but no MOD or DYN-01 requirement can be verified in production                                                                                                                                                                                                                                                          | `deploy/push-env.mjs:43`                                                                                | MOD, AZ-04      |
| AF-02 | high   | Two writers for `core.customers` (WMS write-through, Ledger direct). WMS save deletes a same-code core row with another id; renames are last writer wins **(checked)** · fix in review: F-106, [#212](https://github.com/KitStak/kitstak-platform/pull/212)                                                                                                                                                                    | `apps/wms/src/server/repositories/core-sync.ts:49-53`; Ledger `domain/customers.ts:245,292`             | DATA-01, 08     |
| AF-03 | high   | Deleting a WMS client hard-deletes the core customer, cascading to `core.items` and CRM links and nulling Projects and Pulse pointers **(checked)** · fix in review: F-106, [#212](https://github.com/KitStak/kitstak-platform/pull/212)                                                                                                                                                                                       | `core-sync.ts:79-80`                                                                                    | DATA-08, MOD-06 |
| AF-04 | high   | Projects marks an event processed when it claims it; a crash before release loses the event **(checked)**                                                                                                                                                                                                                                                                                                                      | `apps/projects/src/server/integrations/events.ts:59-61`                                                 | DATA-07         |
| AF-05 | high   | Crew hours reach Pulse with `job_id NULL`, so job labor cost is understated **(checked)**                                                                                                                                                                                                                                                                                                                                      | `apps/pulse/src/server/domain/sync-crew.ts:198`                                                         | DATA-05, 07     |
| AF-06 | high   | Allow-all fallback differs: apps open everything when `NODE_ENV` is not production; the package needs an explicit flag · fix in review: F-108, [#216](https://github.com/KitStak/kitstak-platform/pull/216)                                                                                                                                                                                                                    | `apps/*/src/server/entitlements.ts` (CRM :30-34); `packages/entitlements/src/dev.ts:20`                 | CORE-06         |
| AF-07 | medium | WMS role editor can save permissions they do not hold; Supervisor default includes role create, edit and restriction management. Self-escalation path needs a test **(checked)** · fix in review: F-110, [#221](https://github.com/KitStak/kitstak-platform/pull/221); owner decision 2026-12-10: Supervisor keeps role management and gains the 5 Warehouse Clerk permissions                                                 | `apps/wms/src/server/repositories/roles.ts:260-288`; `permission-catalog.ts:223`                        | AZ-16, AZ-20    |
| AF-08 | medium | Pulse RLS is opt-in and falls back to the owner role                                                                                                                                                                                                                                                                                                                                                                           | `apps/pulse/src/server/db/scope.ts:36-40`, `db.ts:21-28`                                                | AZ-18, AZ-19    |
| AF-09 | medium | Sign-in auditing only through WMS, written to the platform org's log                                                                                                                                                                                                                                                                                                                                                           | `apps/wms/src/server/auth/auth.ts:263`                                                                  | CORE-12         |
| AF-10 | medium | Portal search re-implements each app's authorization                                                                                                                                                                                                                                                                                                                                                                           | `apps/portal/src/server/search/sources/*.ts`                                                            | CORE-03, DYN-15 |
| AF-11 | medium | Multi-role read four different ways                                                                                                                                                                                                                                                                                                                                                                                            | `apps/portal/src/server/orgs.ts:47` and per-app role parsers                                            | AZ-08           |
| AF-12 | medium | No unique index on `crm.customer_links.item_id`; one-link rule held by three separate writers                                                                                                                                                                                                                                                                                                                                  | CRM `wms-link.ts:136-161`, WMS `accounts.ts:208`, Ledger `crm-accounts.ts:239`                          | DATA-08         |
| AF-13 | medium | Link tables with text ids and no FK; nothing cleans up dead links                                                                                                                                                                                                                                                                                                                                                              | `core.record_links`, `pulse.job_links`, `pm.integration_links`                                          | DATA-04, 08     |
| AF-14 | medium | `core.entitlements_module_check` redefined by five migration runners; final list depends on order                                                                                                                                                                                                                                                                                                                              | `apps/projects/drizzle/0000_pm_init.sql:10-11` and others                                               | MAINT-05        |
| AF-15 | medium | Core FK migrations record as applied even when they skip their FKs                                                                                                                                                                                                                                                                                                                                                             | `packages/db/drizzle/0001_core_fks.sql:10-13`                                                           | DATA-08         |
| AF-16 | medium | Money crosses apps as float from WMS bills                                                                                                                                                                                                                                                                                                                                                                                     | `apps/wms/src/server/db/schema/billing.ts:110`                                                          | DATA-06         |
| AF-17 | medium | Projects and Pulse read CRM internal tables directly instead of through a bridge                                                                                                                                                                                                                                                                                                                                               | Projects `server/integrations/customer360.ts`; Pulse `job-sources.ts:73`                                | MAINT-01        |
| AF-18 | medium | View-only sibling hides integrations instead of showing them read only                                                                                                                                                                                                                                                                                                                                                         | `apps/projects/src/server/entitlements.ts:53-58`                                                        | MOD-05          |
| AF-19 | medium | Three API error formats; about 20 server modules copied across apps                                                                                                                                                                                                                                                                                                                                                            | WMS `api/envelope.ts`, CRM `api.ts:170`, Pulse `http/api.ts:60`                                         | MAINT-03, 06    |
| AF-20 | medium | Copied UI primitives drifted (dialog and toast in 4 versions); `ViewOnlyGuard` missing in Crew and Ledger                                                                                                                                                                                                                                                                                                                      | `apps/*/src/components/ui`; `apps/crew/src/features/shell/app-shell.tsx`                                | UX-02, UX-05    |
| AF-21 | medium | No e2e, build or visual step in CI; about 107 Playwright specs unenforced                                                                                                                                                                                                                                                                                                                                                      | `.github/workflows/ci.yml:95-103`                                                                       | ACC-07          |
| AF-22 | medium | README claims a won deal becomes the WMS order and the job; the code does not do this                                                                                                                                                                                                                                                                                                                                          | `README.md:71,136`                                                                                      | DATA-05         |
| AF-23 | medium | CRM past-due automation and notification cron run without checking CRM access · fix in review: F-109, [#217](https://github.com/KitStak/kitstak-platform/pull/217)                                                                                                                                                                                                                                                             | CRM `services/ledger-bridge.ts:365-389`; `cron/notification-emails`                                     | AZ-04           |
| AF-24 | low    | CRM image assets readable by any signed-in user with the uuid · fix in review: F-111, [#218](https://github.com/KitStak/kitstak-platform/pull/218)                                                                                                                                                                                                                                                                             | `apps/crm/src/app/api/v1/assets/[assetId]/route.ts:6`                                                   | AZ-18           |
| AF-25 | low    | Any member role, viewer and guest included, can create write-scoped API tokens; no audit row · owner decision 2026-12-10: no role limit, since a token never exceeds its creator's role (checked in every app); the audit row needs a core audit table (later task) · related fix in review: F-112, [#219](https://github.com/KitStak/kitstak-platform/pull/219), managers with several roles                                  | `apps/portal/.../api-token-actions.ts:57-96`                                                            | AZ-10, CORE-12  |
| AF-26 | low    | WMS users with no warehouse rows see all warehouses                                                                                                                                                                                                                                                                                                                                                                            | `apps/wms/src/server/auth/scope.ts:58-60`                                                               | AZ-13, AZ-20    |
| AF-27 | low    | Ledger passes request ids through `sql.raw` (validated, but breaks the rule) · fix in review: F-113, [#220](https://github.com/KitStak/kitstak-platform/pull/220)                                                                                                                                                                                                                                                              | `apps/ledger/src/server/domain/collections.ts:585,589`                                                  | AZ-19           |
| AF-28 | low    | Dev DB setup skips Crew and Ledger · fix in review: F-105, [#211](https://github.com/KitStak/kitstak-platform/pull/211)                                                                                                                                                                                                                                                                                                        | `deploy/dev/db-setup.sh:26-30`                                                                          | ACC-07          |
| AF-29 | low    | `@kitstak/ui` has no typecheck script, web has no lint, most packages do not lint; CI skips them silently                                                                                                                                                                                                                                                                                                                      | `packages/ui/package.json`, `apps/web/package.json`                                                     | ACC-07          |
| AF-30 | low    | Flaky WMS test: fees ordered by `createdAt` then random uuid; fails locally on Windows **(checked)** · fix in review: F-103, [#209](https://github.com/KitStak/kitstak-platform/pull/209)                                                                                                                                                                                                                                      | `apps/wms/src/server/repositories/billing-audit.ts:269`; test `:324`                                    | ACC-07          |
| AF-31 | low    | Ledger 1099 threshold fixed at $600 with no tax year; needs a legal check of the current threshold                                                                                                                                                                                                                                                                                                                             | `apps/ledger/src/lib/calc/report-math.ts:122`                                                           | MAINT-04        |
| AF-32 | medium | Issued Ledger invoices keep no snapshot of the customer name or billing address; the address lives only on the customer profile, so a later change rewrites history (lines do copy description and price) **(checked)**                                                                                                                                                                                                        | `apps/ledger/src/server/db/schema/receivables.ts:6`, `setup.ts:155`                                     | DB-09           |
| AF-33 | medium | Projects `updateProject` sets `crm_customer_id` with no org or archive check, and `@kitstak/pm-bridge` reads the linked customer's name by id alone, so a project could link and show another org's customer **(checked)** · fix in review: F-107, [#213](https://github.com/KitStak/kitstak-platform/pull/213)                                                                                                                | `apps/projects/src/server/domain/projects.ts` `updateProject`; `packages/pm-bridge/src/programs.ts:263` | DATA-08, AZ-18  |
| AF-34 | medium | Ledger `db:seed` fails on some dates: the opening date is today minus 120 days, the volume step skips billing runs dated before it, and the month then misses the seed's profit check. Breaks the dev seed and the Ledger e2e global setup (which reseeds dated today) on those days. Failed on 2026-12-10 (August at -40%) **(checked)** · fix in review: F-104, [#210](https://github.com/KitStak/kitstak-platform/pull/210) | `apps/ledger/src/server/db/seed/volume.ts`                                                              | ACC-07          |
| AF-35 | low    | WMS product detail puts the session's warehouse ids into `sql.raw` as quoted text (`sqlList(whIds)`), breaking the raw SQL rule; found during AF-27                                                                                                                                                                                                                                                                            | `apps/wms/src/server/repositories/products-detail.ts:226`                                               | AZ-19           |

## 8. Preserve

These work and match the target's intent. Replace them only with something verified better.

- The single `moduleAccess` rule, its three levels, grace days, billing-stamp cache invalidation, and never deleting
  entitlement rows.
- Shared Better Auth identity, the `createAuth` factory and everything it mounts; `request-context` and
  `request-guards`.
- WMS: permission catalog, custom roles with field restrictions, warehouse and client scope with 404 on cross-scope,
  per-org schemas and `TENANT_MIGRATIONS`.
- Crew and Ledger fail-closed database guards; Pulse money and wage hiding; Ledger rights, separation of duties,
  closed-month locks and immutable journal; Crew immutable punches.
- No foreign key between app schemas; fail-soft bridges that take the caller's database handle; `source_ref`
  idempotency and leased inboxes.
- `@kitstak/ui` contracts and the declarative nav models; Ledger's e2e harness and WMS per-role e2e logins as the
  template for screenshot evidence.
