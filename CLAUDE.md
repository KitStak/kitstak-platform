# KitStak platform

pnpm and Turborepo monorepo. Next.js 16 apps in `apps/` (portal, crm, wms, projects, pulse, crew, ledger, web), shared
code in `packages/`, the MCP server in `tools/kitstak-mcp`. One Postgres database (Supabase in production): `core` is
shared, each app has its own schema, and the WMS gives every org its own schema. Start with `README.md`, then
`docs/integration/BLUEPRINT.md` for how the apps share auth, data and licensing.

Each app has its own rules in `apps/<app>/AGENTS.md`, loaded through that app's `CLAUDE.md`. Read them before changing
an app. The Next.js block in them is real: this Next.js differs from your training data, so check
`node_modules/next/dist/docs/` before using a Next.js API you are unsure of.

## Commands

```bash
pnpm install --frozen-lockfile
pnpm --filter kitstak-wms typecheck   # or lint, test; package names are kitstak-<app> and @kitstak/<package>
pnpm format                           # Prettier, the whole repo
```

CI (`.github/workflows/ci.yml`) runs typecheck, lint, unit tests and the production build for the apps a PR touches
(`deploy/ci-scope.mjs`; shared packages and root files run them all), plus the Prettier check. All of them must pass
before a merge. Run them for the apps you touched before you push. The browser, role HTTP and configuration matrix
suites run nightly on `main` (`.github/workflows/nightly.yml`); a nightly failure becomes an F-n item.

- DB tests need `DATABASE_URL`. Locally `pnpm --filter kitstak-crm db:start` starts an embedded Postgres on 5544;
  `deploy/ci/db-setup.sh` migrates and seeds it the way CI does. Without a database DB tests skip locally, but in CI
  (`CI=true`) they fail.
- Dates in tests are read in UTC (`TZ=UTC`).

## Rules

- **Copy.** No em dashes, en dashes or double dashes in anything a person reads. Ranges read "to", separators use
  " · ", empty values use `EMPTY_VALUE` from `@kitstak/ui/text`. ESLint and each app's `copy-rules.test.ts` check
  this.
- **Formatting.** Prettier owns formatting (`.prettierrc.json`). Don't format by hand or mix reformatting into a fix.
- **Migrations.** Never edit a migration that has shipped; add a new one. Order across apps: CRM, WMS, core
  (`@kitstak/db`), Projects, Pulse, then Crew and Ledger (`docs/DEPLOYMENT.md`). A new WMS tenant migration also goes
  into `TENANT_MIGRATIONS` so it runs on every warehouse schema.
- **Raw SQL.** Values go through the `sql` template as parameters. `sql.raw` is only for identifiers from a fixed
  list in code, never for anything from a request or the database.
- **Tenancy.** Every query on org data is scoped to the session's org. In the WMS, org data goes through the tenant
  handle (`apps/wms/src/server/db/tenant.ts`), never the base `wms` schema handle.
- **Auth and request guards are bindings over shared modules.** Each app keeps `server/auth.ts`, `session.ts`,
  `env.ts`, `http/api.ts`, `actions/_action.ts`, `plan-gate.ts` and `errors.ts`, and most of them only pass the app's
  own parts to a shared module. Fix a rule once, in the module: `@kitstak/billing/app-auth` (the Better Auth setup of
  every app, over `createAuth`, which mounts the org metadata guard), `@kitstak/auth/request-context` (the
  `session.ts` of Pulse, Ledger, Crew and Projects), `@kitstak/auth/request-guards` (the origin and CORS rule of all
  six product apps, and `sendsJson`), `@kitstak/auth/route-runner` and `@kitstak/auth/action-runner` (the order of checks for `/api/v1`
  routes and server actions in Crew, Ledger, Projects and Pulse), `@kitstak/auth/server-env` (the environment loader
  and trusted origins, every app but the WMS), `@kitstak/auth/route-responses` (the CSV and paged answers of Pulse and
  Ledger, and the file answers of Crew, Projects and Ledger), `@kitstak/auth/csp`, `@kitstak/auth/domain-errors`, `@kitstak/entitlements/plan-gate`, `createModuleAccessReader`
  in `@kitstak/entitlements`,
  `@kitstak/db/db-scope`, `@kitstak/db/guarded-db` (the `server/db.ts` guard of Pulse, Crew and Ledger), and
  `@kitstak/contracts/api-error` with `@kitstak/contracts/api-client` (the one error body, the browser helper of
  Pulse, Crew, Ledger and Projects, and the error base, sentence and retry rule). What is still copied (the CRM and WMS route wrappers, and anything a
  binding adds) gets a security fix in every copy in the same PR. Each binding is pinned by a test next
  to it (`*.pinned.test.ts`, `env.characterization.test.ts`); a change in behaviour should fail there first. Run
  `/security-review` on any change to auth, sessions, billing, entitlements or tenancy.
- **Shared Core services.** In app notifications, attached files and workflow rules have one service each in
  `packages/platform/`: `@kitstak/notifications` (Pulse, Ledger, Crew and
  Projects use it), `@kitstak/documents` (Crew,
  Ledger, Projects and the CRM use it) and `@kitstak/workflow` (the WMS evaluates its rule conditions with it). Their tables live in `core` with row security
  on and nothing granted. An app that adopts one adds its own policy and grant for its guard role in its own
  migration, and every call passes the session's org and the app. Don't add a new per app table for these.
- **Production.** A merge to `main` deploys through Vercel. Before migrations or a data fix run on production, take a
  Supabase backup, then follow "Releasing to production" in `docs/DEPLOYMENT.md`. A data fix is a dated SQL file in
  `deploy/data-fixes/` (idempotent, in a transaction, notices for what it changes, the run command in its header),
  reviewed in a PR and run with `deploy/with-prod-db.mjs`. No Preview load, restore rehearsal or extra reviewing agent
  is needed (`docs/architecture/DIRECTIVE.md` section 7). Never read or print `deploy/secrets.env`.
- **Fix list.** Bugs are tracked as `F-<n>` in `docs/MASTER_FIX_LIST.md`. Put the id in the PR title and update the
  item's status in the same PR.

## Pull requests

- One fix or feature per PR. Split anything that touches many apps or hundreds of files.
- The body has a Summary and a Test plan. Tick a test plan item only after it ran. A step that needs the Vercel
  preview is done before the merge, not after.
- Don't commit screenshots or QA output under `docs/`; attach them to the PR.
- A bulk formatting commit goes in `.git-blame-ignore-revs` (its hash on `main`, after the merge).
- Claude reviews every PR that is not a draft (`.github/workflows/claude-review.yml`). Answer or fix each finding
  before the merge. Mention `@claude` in a comment to have it answer a question or make a change.
