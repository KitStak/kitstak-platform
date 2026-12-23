# Deploying KitStak Platform to Vercel

Eight Vercel projects (portal, crm, wms, projects, pulse, crew, ledger + the `kitstak-website` marketing site at `apps/web`), all importing the same repo `KitStak/kitstak-platform`,
distinguished only by **Root Directory**. KitStak Pulse is the fifth product app: see "KitStak Pulse" below for the one-time
steps to add its project. KitStak Crew and KitStak Ledger launched on 2026-12-02: see "KitStak Crew and Ledger" below.

## Per-project settings

| Setting         | kitstak-portal           | kitstak-crm                                                     | kitstak-wms                                                   | projects               | pulse                                           |
| --------------- | ------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------- | ----------------------------------------------- |
| Root Directory  | `apps/portal`            | `apps/crm`                                                      | `apps/wms`                                                    | `apps/projects`        | `apps/pulse`                                    |
| Framework       | Next.js (auto)           | Next.js (auto)                                                  | Next.js (auto)                                                | Next.js (auto)         | Next.js (auto)                                  |
| Install Command | default (`pnpm install`) | default                                                         | default                                                       | default                | default                                         |
| Build Command   | default                  | default (`vercel-build` runs migrations — needs `DATABASE_URL`) | default (`vercel-build` runs migrations — needs `DIRECT_URL`) | default                | default (migrations are run by hand, see below) |
| Node            | 22.x                     | 22.x                                                            | 22.x                                                          | 22.x                   | 22.x                                            |
| Function region | `sfo1`                   | `sfo1`                                                          | `sfo1`                                                        | `sfo1`                 | `sfo1`                                          |
| Domain (prod)   | `kitstak.app`            | `crm.kitstak.app`                                               | `wms.kitstak.app`                                             | `projects.kitstak.app` | `pulse.kitstak.app`                             |

Function region: every app that reads the database (Crew and Ledger too) pins `"regions": ["sfo1"]` in its
`vercel.json`, next to the Supabase project in `us-west-1`. The code runs statements one at a time, so from
`iad1` (the Vercel default) each statement cost about 70 ms. If the database moves, move the region with it.

Enable "Include files outside the Root Directory" (on by default for pnpm
workspaces — the apps import `packages/*`).

## Environment variables

`BETTER_AUTH_SECRET` **must be the same value in all five product projects** (the
session cookie is shared). Generate once:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Database (Supabase project `kitstak-platform`, ref `uvrcwgyzbtcujcbdwjom`):

- Pooled (runtime, transaction mode): `postgres://postgres.uvrcwgyzbtcujcbdwjom:<PASSWORD>@aws-1-us-west-1.pooler.supabase.com:6543/postgres`
- Session pooler (migrations, `DIRECT_URL`, the CRM's `DATABASE_URL_UNPOOLED`): `postgres://postgres.uvrcwgyzbtcujcbdwjom:<PASSWORD>@aws-1-us-west-1.pooler.supabase.com:5432/postgres`

Both go through the pooler and log in as `postgres.<project ref>`. The direct host `db.<project ref>.supabase.co` is
IPv6 only, so it is not used. `deploy/push-env.mjs` and `deploy/with-prod-db.mjs` build exactly these two addresses.

`deploy/push-env.mjs` pushes everything below from `deploy/secrets.env`. Besides the
existing keys it needs `URL_PROJECTS` (Projects origin) and `PROJECT_PROJECTS` (the Vercel
project name, `projects`); `CRON_SECRET`, `BLOB_READ_WRITE_TOKEN` and
`WMS_PLATFORM_ORG_SLUG` (default `kitstak`) are optional. For Pulse add `URL_PULSE` (the Pulse origin,
`https://pulse.kitstak.app`) and `PROJECT_PULSE` (the Vercel project name). Both or neither: with neither the
script pushes the other four apps exactly as before, so it keeps working until the Pulse project exists.

### All five product projects

| Var                          | Value                                                                                                                                                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BETTER_AUTH_SECRET`         | shared value (above)                                                                                                                                                                                                                       |
| `BETTER_AUTH_URL`            | that app's own origin (e.g. `https://kitstak-portal.vercel.app`)                                                                                                                                                                           |
| `TRUSTED_ORIGINS`            | comma list of the other deployed origins                                                                                                                                                                                                   |
| `DATABASE_URL`               | pooled connection string                                                                                                                                                                                                                   |
| `ENTITLEMENTS_DEV_ALLOW_ALL` | `1` until billing is enforced (else an organization with no access rows is locked out). `deploy/push-env.mjs` keeps it at `1` in all five until `ENFORCE_ENTITLEMENTS=1` is in `deploy/secrets.env`. See `docs/billing/GO-LIVE.md` step 11 |

### kitstak-portal only

| Var                                                                                                                    | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_APP_URL`                                                                                                  | portal origin                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `NEXT_PUBLIC_CRM_URL` / `NEXT_PUBLIC_WMS_URL` / `NEXT_PUBLIC_PROJECTS_URL`                                             | the other origins (launcher tiles, app switcher, command palette)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`                                                                           | signup and billing. Both or neither. With neither, production billing is off and says so (it fails closed). Production target only                                                                                                                                                                                                                                                                                                                                                        |
| `STRIPE_PORTAL_CONFIGURATION_ID`, `STRIPE_AUTOMATIC_TAX`                                                               | optional. The Billing Portal configuration from `pnpm -F @kitstak/billing stripe:setup apply`, and `1` to turn Stripe Tax on                                                                                                                                                                                                                                                                                                                                                              |
| `CRON_SECRET`                                                                                                          | required for billing. Vercel Cron sends it to `/api/billing/jobs/tick` every minute (`apps/portal/vercel.json`): queued emails, trial and late payment reminders, and a second look at plans a lost webhook could have left behind. Without it the route answers 503 and no email goes out                                                                                                                                                                                                |
| `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO`                                                                       | platform mail through Resend (`packages/mail`). With no key, production mail stays queued in `core.billing_emails` until a key is set. `push-env.mjs` also sends these three to CRM, WMS, Projects and Pulse (production only): invites leave at once from any app, and WMS sends password resets, welcome emails and report links through Resend when a company has no SMTP server of its own                                                                                            |
| `EMAIL_CUSTOMER_SENDS`, `EMAIL_CUSTOMER_ALLOWLIST`                                                                     | customer mail switch (`packages/mail`). Customer mail (Ledger invoices, estimates, statements and reminders, WMS reports to anyone who is not warehouse staff, trial, plan and payment mail) is held, on every transport including company SMTP, until `EMAIL_CUSTOMER_SENDS=on`. Sign-in codes, resets, invites, welcome and teammate mail always go. The allowlist (comma separated addresses or `@domain`) lets test sends through while it is off. Sent with the mail variables above |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` / `MICROSOFT_TENANT_ID` | optional sign in buttons. Each shows only when its id and secret are both set                                                                                                                                                                                                                                                                                                                                                                                                             |
| `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_TERMS_URL`, `NEXT_PUBLIC_PRIVACY_URL`                                             | optional links (marketing site, legal pages)                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The full list with meanings, and the order to set them in, is `docs/billing/GO-LIVE.md`. The payment, mail
and sign in settings are pushed to the production target only and removed from preview and development, so
a preview build can never charge a card or send real mail. Every other secret is production only too (see
"Preview deployments").

### kitstak-crm only

| Var                                                                           | Value                                                                                                                     |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_APP_URL`                                                         | CRM origin                                                                                                                |
| `DATABASE_URL_UNPOOLED`                                                       | session pooler connection string (**required**: realtime LISTEN/NOTIFY cannot go through the transaction pooler)          |
| `WEBHOOK_KDF_SECRET`                                                          | its own random 32+ chars (webhook secret encryption). To change it, see "Rotating WEBHOOK_KDF_SECRET and INTEGRATION_KEY" |
| `WEBHOOK_KDF_SECRET_PREVIOUS`                                                 | only during a rotation: the old `WEBHOOK_KDF_SECRET`. Production only, removed when the rotation is done                  |
| `NEXT_PUBLIC_PORTAL_URL` / `NEXT_PUBLIC_WMS_URL` / `NEXT_PUBLIC_PROJECTS_URL` | sibling origins (app switcher; the item panel's Projects tab links)                                                       |

### kitstak-wms only

| Var                                                                                                   | Value                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DIRECT_URL`                                                                                          | session pooler connection string (deploy-time migrations)                                                                                                       |
| `INTEGRATION_KEY`                                                                                     | its own 32 random bytes as 64 hex characters or base64 (integration credential encryption). To change it, see "Rotating WEBHOOK_KDF_SECRET and INTEGRATION_KEY" |
| `INTEGRATION_KEY_PREVIOUS`                                                                            | only during a rotation: the old `INTEGRATION_KEY`, same format. Production only, removed when the rotation is done                                              |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`                                                          | from the Supabase dashboard (file storage bucket `wms-files`)                                                                                                   |
| `NEXT_PUBLIC_PORTAL_URL` / `NEXT_PUBLIC_CRM_URL` / `NEXT_PUBLIC_WMS_URL` / `NEXT_PUBLIC_PROJECTS_URL` | the other origins (and its own, for links Projects stores)                                                                                                      |

### projects only

| Var                                                                      | Value                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_APP_URL`                                                    | Projects origin                                                                                                                                                                                                                                                        |
| `DIRECT_URL`                                                             | direct connection string (run `db:migrate` with it)                                                                                                                                                                                                                    |
| `NEXT_PUBLIC_PORTAL_URL` / `NEXT_PUBLIC_CRM_URL` / `NEXT_PUBLIC_WMS_URL` | sibling origins (deep links on linked CRM/WMS records)                                                                                                                                                                                                                 |
| `WMS_PLATFORM_ORG_SLUG`                                                  | org that owns the single-tenant WMS (default `kitstak`); only it can link WMS records                                                                                                                                                                                  |
| `CRON_SECRET`                                                            | optional, 16+ chars. Vercel Cron sends it to `/api/v1/integrations/events` (every 5 min, `apps/projects/vercel.json`) so CRM/WMS events and scheduled rules (due soon, overdue, deal stage, order shipped) run Projects automations even when nobody has Projects open |
| `BLOB_READ_WRITE_TOKEN`                                                  | optional; attachments go to Vercel Blob instead of the database. The store must be created with private access: Vercel fixes this when a store is made, and uploads to a public store fail (F-199)                                                                     |

### pulse only

| Var                                                                                                   | Value                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_APP_URL` / `NEXT_PUBLIC_PULSE_URL`                                                       | Pulse origin                                                                                                                                                                                                                                                                                                                                                                                  |
| `DIRECT_URL`                                                                                          | direct connection string (run `db:migrate` with it)                                                                                                                                                                                                                                                                                                                                           |
| `NEXT_PUBLIC_PORTAL_URL` / `NEXT_PUBLIC_CRM_URL` / `NEXT_PUBLIC_WMS_URL` / `NEXT_PUBLIC_PROJECTS_URL` | sibling origins (app switcher, links from a job to its deal, work order or project)                                                                                                                                                                                                                                                                                                           |
| `CRON_SECRET`                                                                                         | 16+ chars, strongly advised. Vercel Cron sends it to the three routes in `apps/pulse/vercel.json`: `/api/v1/cron/tick` (every 15 min: sibling sync, change notes from the other apps, day rollover, alerts), `/api/v1/cron/reports` (hourly: scheduled report builds) and `/api/v1/cron/cleanup` (daily). Without it each answers 503 and that work only happens while someone has Pulse open |

The other four apps each need `NEXT_PUBLIC_PULSE_URL` (app switcher row, the Profit tab in CRM, the Job profit card
in WMS, the Job profit strip in Projects, the Portal tile) and the Pulse origin in `TRUSTED_ORIGINS`.
`deploy/push-env.mjs` adds both once `URL_PULSE` and `PROJECT_PULSE` are set.

### Preview deployments

Previews never get a production secret (F-118). `deploy/push-env.mjs` sends a variable to preview and development
only when it is marked public in the script: origins, `NEXT_PUBLIC_*` links, `TRUSTED_ORIGINS`,
`AUTH_COOKIE_DOMAIN`, `WMS_PLATFORM_ORG_SLUG`, the database guard flags and `ENTITLEMENTS_DEV_ALLOW_ALL`. Every
other variable goes to production only, and every secret is stored with `--sensitive`. A variable added to the
script without a kind counts as a secret.

A preview needs its own database to work. The preview database is the Supabase project "KitStak Platform
Preview" (`umnaggtdhbchktjuqwef`, us-west-1), never the production project. Add these to `deploy/secrets.env` and run the
script again. A run without them puts the stand ins below back, even over values set by hand in Vercel:

| Key in `deploy/secrets.env`  | Pushed to preview as                                   |
| ---------------------------- | ------------------------------------------------------ |
| `PREVIEW_DATABASE_URL`       | `DATABASE_URL`                                         |
| `PREVIEW_DIRECT_URL`         | `DIRECT_URL`, and `DATABASE_URL_UNPOOLED` on the CRM   |
| `PREVIEW_BETTER_AUTH_SECRET` | `BETTER_AUTH_SECRET` (its own random value, 32+ chars) |

`PREVIEW_DATABASE_URL` is the preview project's transaction pooler (port 6543) and `PREVIEW_DIRECT_URL` its session
pooler (port 5432), both on `aws-1-us-west-1.pooler.supabase.com` as user `postgres.umnaggtdhbchktjuqwef`, the same
shape as production.

**Loading the preview database.** It holds only the CI demo data, and every preview shares it. The "Preview
database" workflow (`.github/workflows/preview-db.yml`; Actions, Preview database, Run workflow) wipes it and loads
one branch's migrations and demo data with that branch's `deploy/ci/db-setup.sh`. It is optional: run it only to
walk a pull request on its preview by hand, never as a merge step (F-132). Put the branch in "ref" and type `wipe` in
"confirm". A load takes 1.5 to 3.5 hours, almost all of it the WMS, Projects and Pulse seeds sending one statement at a time over the network (the WMS seed alone took 2 hours 42 minutes on 2026-12-11; the job stops at 6 hours, the most a hosted runner allows); previews are unusable until it finishes. Supabase's own schemas (auth, storage
and the rest) are left alone, and so are the database roles. Once "Restrict Preview services"
(`.github/workflows/restrict-preview.yml`) has given each preview its own service login, the wipe drops those logins'
grants with the schemas, so the load gives their `kitstak_scoped` group back its use of schema `core` before the
migrations run (Core 0063 stops without it, F-131). After the load, run "Restrict Preview services" on `main` to
put back the rest of the grants; until then the previews can't read the new data. The workflow reads one secret, `PREVIEW_DATABASE_URL` in the `preview-database`
environment (Settings, Environments): the session pooler address above, port 5432. `deploy/preview-db.mjs` stops the
run before anything is dropped unless the address signs in to the preview project on a Supabase pooler host, port
5432, database `postgres`, with no query parameters (libpq lets `?user=` or `?host=` override the rest), so a wrong
secret can never wipe production. The branch's own scripts run with that secret set, so the workflow loads only a
commit on `main` or the head of an open pull request from this repository, and the environment must also have the
owner as a required reviewer and allow deployments from `main` only. Every run then waits for that approval. The
recreated `public` schema gives `anon` and `authenticated` no table rights, so Supabase's Data API and its
publishable key can't read the demo data; the apps sign in as `postgres` and don't need them. The demo sign ins use the password in `apps/crm/src/server/db/seed/index.ts`, which is in the
repository, so keep Vercel Authentication on for preview deployments.

While a key is missing, previews have no database. So that every app still builds and boots, each missing key gets a stand in on
preview: `DATABASE_URL`, `DIRECT_URL` and `DATABASE_URL_UNPOOLED` get
`postgres://no-preview-database:none@preview-has-no-database.invalid:5432/none`, which every app accepts and which can
never connect, and `BETTER_AUTH_SECRET` gets a random value made for that run, never printed. The script prints one
line naming the stand ins it used. No other secret is required to boot, so no other secret gets a stand in. The
script refuses to push anything when a `PREVIEW_` value equals a production secret, the production database
password or the production Supabase project ref, or contains one of them that is 12 characters or longer. The
stand ins are made by the script and are not checked. Development gets none of them: Vercel stores sensitive variables
only for production and preview, so local work uses the local database (`deploy/dev`). No other secret (Stripe,
mail, sign in providers, cron, health, blob, integration and Supabase service keys) ever reaches a preview. `PREVIEW_HEALTH_TOKEN` is an older name for the production Crew and Ledger
health token, not a preview value.

On every run the script first lists each project's variables per target (`vercel env ls`). It removes every
listed planned variable, and every listed secret it has ever pushed or an app reads (`SECRET_KEYS` in
`deploy/env-targets.mjs`) from preview and development, then adds back only the planned values. Preview and
development go first; production goes last, one key at a time, each removed and added back before the next
(`pushOrder`), so a run that stops part way leaves production missing at most one key. It runs
`vercel env rm` only for a listed variable, so any failed removal stops the run. At the end it lists preview and
development on every project again and fails, naming keys only, on any key it did not plan and on any `POSTGRES_*`
or `SUPABASE_*` key. A planned key missing from that listing is only noted: check `vercel env ls` by hand. The Supabase integration for Vercel and team Shared Environment Variables add those
outside the script: limit them to Production, then run the script again. The printed "no production secret" line
means exactly this: what this run pushed, plus that check of what Vercel holds.

After the first run with this change:

1. Rotate every secret earlier versions pushed to preview and development, because those copies were stored
   readable: the database password (`DB_PASSWORD`), `BETTER_AUTH_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, the Crew and
   Ledger health token, `CRON_SECRET` and `BLOB_READ_WRITE_TOKEN`. Then run the script again so production gets the
   new values. `WEBHOOK_KDF_SECRET` and `INTEGRATION_KEY` encrypt stored data: never just replace them, or every
   webhook secret and integration credential becomes unreadable. Rotate them with "Rotating WEBHOOK_KDF_SECRET and
   INTEGRATION_KEY" below.
2. Redeploy or delete every existing preview deployment. A deployment keeps the values it was built with, so an old
   preview still holds the production secrets until it is gone.
3. Check preview and development by hand once (`vercel env ls preview` and `vercel env ls development` per project).
   Whether `vercel env ls` pages or cuts short a long list is not verified. If it does, a variable left off the
   listing is neither removed nor checked, and adding a planned variable that is still there fails the run.

#### Signing in on a preview

A preview signs in on its own address, with that app's own sign in form and the demo users of the preview database.
`deploy/push-env.mjs` still gives previews the production addresses and the `.kitstak.app` cookie domain (a Vercel
variable has one value for every branch), so the apps ignore those on a preview. When Vercel says the deployment is a
preview (`VERCEL=1` and `VERCEL_ENV=preview`), `withVercelPreviewOrigins` (`packages/auth/src/vercel-preview.ts`,
applied in every app's `src/server/env.ts` and in the WMS `server/auth/auth.ts` and `server/http/front-door.ts`) sets:

- `BETTER_AUTH_URL` and `NEXT_PUBLIC_APP_URL` to the branch address (`VERCEL_BRANCH_URL`, the
  `<project>-git-<branch>-kitstakllc.vercel.app` address that stays the same across pushes);
- `TRUSTED_ORIGINS` to what was pushed plus the branch address and this deployment's own address (`VERCEL_URL`);
- no `AUTH_COOKIE_DOMAIN`, so the sign in cookie belongs to the preview host only.

`vercel.app` is on the public suffix list, so a cookie set on one preview host never reaches another: the Portal
preview and the CRM preview of the same branch are signed in one at a time. So on a `*.vercel.app` host the front
door does not send anyone to the Portal (`portalSignInUrl` in `packages/auth/src/front-door.ts`): `/login` shows the
app's own form, as `?local=1` does. Links to other apps (app switcher, launcher tiles, deep links) still go to the
production addresses. Production is unchanged: `VERCEL_ENV` is `production` there, and only `*.vercel.app` hosts of the
deployment itself are ever added.
A Vercel custom environment or a branch with its own domain also reports `VERCEL_ENV=preview`, so it would sign in
on its `*.vercel.app` address only and sign in on its own domain would fail (closed); none exists today.

To walk a pull request on its preview:

1. The preview database must be set up (the table above, then a new deploy of the branch) and loaded with the branch
   ("Loading the preview database"). Until then a preview has no database and sign in fails.
2. Open the app's branch address from the pull request (Vercel's comment, "Visit Preview"). Vercel Authentication
   asks for a Vercel sign in first. An agent, or a person without a Vercel account, uses a share link instead: the
   deployment's Share button in Vercel, or the Vercel MCP `get_access_to_vercel_url` tool. The link sets a cookie for
   that one host, so get one for each app's preview.
3. Go to `/login` on that host and sign in as a demo user: `maya@northwind-robotics.example` (owner of Northwind
   Robotics; every CRM demo user and the password are in `apps/crm/src/server/db/seed/README.md`), or for the WMS
   `admin@kitstak.io` with `DEFAULT_SEED_PASSWORD` from `apps/wms/src/server/db/seed/access.ts`.
4. For the Portal and an app on the same branch, sign in on each preview. A preview exists only for the apps the
   branch changed (`deploy/vercel-ignore.sh`).

Mail, payments and Google or Microsoft sign in are off on previews (no secret reaches them), so a step that needs one
of those is walked locally (`deploy/dev`).

### Rotating WEBHOOK_KDF_SECRET and INTEGRATION_KEY

`WEBHOOK_KDF_SECRET` (CRM) encrypts the webhook signing secrets in `crm.webhooks`. `INTEGRATION_KEY` (WMS) encrypts
the channel and carrier credentials, the secret app settings and the company SMTP password in every warehouse schema.
Each app reads with its current key and then with `WEBHOOK_KDF_SECRET_PREVIOUS` or `INTEGRATION_KEY_PREVIOUS` when
that is set, and always writes with the current key. `deploy/rekey-secrets.mjs` re-encrypts what is stored. So a
rotation has no downtime:

1. Make the new values: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` for
   `WEBHOOK_KDF_SECRET`, `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` for
   `INTEGRATION_KEY`. Keep the old values until the last step.
2. Set the new value as `WEBHOOK_KDF_SECRET` and `INTEGRATION_KEY`, and the old one as `WEBHOOK_KDF_SECRET_PREVIOUS`
   and `INTEGRATION_KEY_PREVIOUS`, in Production only. Either put all four in `deploy/secrets.env` and run
   `node deploy/push-env.mjs`, or set them in the Vercel dashboard (Production, sensitive). The script pushes a
   `_PREVIOUS` key to production only and removes it from preview and development. A CRM still on the old shared key
   (no `WEBHOOK_KDF_SECRET` yet) uses the current `BETTER_AUTH_SECRET` as `WEBHOOK_KDF_SECRET_PREVIOUS`: the key is
   derived the same way.
3. Redeploy CRM and WMS so they read both keys (see "Redeploying a commit that has not changed" below). From now on
   both keys work, and everything written is on the new key.
4. Dry run, from the repo root of the checkout that holds `deploy/secrets.env` (or set `KITSTAK_SECRETS`). Put the
   old and new values in your shell as `OLD_WEBHOOK_KDF_SECRET`, `NEW_WEBHOOK_KDF_SECRET`, `OLD_INTEGRATION_KEY` and
   `NEW_INTEGRATION_KEY` without echoing them (the script header shows how), then:
   `node deploy/with-prod-db.mjs node deploy/rekey-secrets.mjs --crm --wms`. It prints, per table and warehouse
   schema, how many values are on the new key, on the old key and unreadable, with row ids only. Nothing changes.
   An unreadable value opens with neither key: check the keys before going on.
5. Re-encrypt: the same command with `--apply`. One transaction per app; each new value is checked before it is
   written, and values already on the new key are skipped, so running it again is safe. It stops before writing
   anything while a value is unreadable. `--leave-unreadable` re-encrypts the rest and leaves those values as they
   are (they were already unreadable; the owner of that webhook or connection must enter the secret again).
6. Check: run the dry run again. Every location must show 0 on the old key. Then send a test delivery from a CRM
   webhook and open an integration connection in the WMS: both still show their saved secret (`••••` and the last
   characters).
7. Remove `WEBHOOK_KDF_SECRET_PREVIOUS` and `INTEGRATION_KEY_PREVIOUS` from Production (`vercel env rm <name>
production` per project, or the dashboard) and from `deploy/secrets.env`. `push-env.mjs` does not remove a
   production key it no longer plans. Redeploy CRM and WMS.

Rotate one key alone with `--crm` or `--wms`. The WMS single sign on cookie is encrypted with `INTEGRATION_KEY` too,
but it lives ten minutes in the browser and is never stored: a sign in that is in progress during the redeploy just
starts again.

### Redeploying a commit that has not changed

A changed environment variable reaches an app only when it is built again. Every project's Ignored Build Step
(`deploy/vercel-ignore.sh`, turbo-ignore) skips a build when nothing in that app or its packages changed, and that
includes a "Redeploy" of the same commit from the dashboard or the API. To force one: set `TURBO_FORCE` to `true` on
the project (Production), redeploy, then set it back to `false` or delete it. turbo-ignore honours only the exact
string `true`.

### How the apps talk to each other

- **Shared database, no service-to-service HTTP.** CRM and WMS use `@kitstak/pm-bridge`
  (packages/pm-bridge) to read linked projects/tasks, create tasks and links in the `pm`
  schema, and queue events in `pm.integration_events` (deal stage changed, order shipped).
  Projects drains that inbox (after the unread-count poll, plus the cron above) into its
  automation engine.
- **Pulse works the same way, in both directions.** Portal, CRM, WMS and Projects read Pulse
  through `@kitstak/pulse-bridge` (packages/pulse-bridge) on their own servers: job profit for a
  deal, work order or project, client profit, and the launcher numbers. They leave change notes
  in `pulse.bridge_events` (deal stage changed, work order changed, time logged). Pulse reads
  `crm.*`, the org's own warehouse schema and `pm.*` directly (read only), copies what it needs
  into `pulse.*` rows with a `source_ref`, and never counts a thing twice. The Pulse HTTP API is
  same origin only and sends no CORS headers: no browser ever calls Pulse from another app.
- **Session cookie.** One Better Auth cookie (`AUTH_COOKIE_DOMAIN`) signs you into all five.
- **Graceful when not bundled.** Every cross-app panel hides itself when the org isn't
  entitled to the other module or that app's schema isn't installed.

## Releasing to production

A merge to `main` deploys every changed app through Vercel (`deploy/vercel-ignore.sh` skips the rest). A PR needs CI
green and the Claude review, plus `/security-review` for auth, tenancy, billing and data deletion; the slow suites run
nightly (`.github/workflows/nightly.yml`). See `docs/architecture/DIRECTIVE.md` section 7.

When the merge carries migrations:

1. Take a backup in the Supabase dashboard (Database, Backups) right before.
2. Convert the changed `drizzle/*.sql` files to LF first on a Windows checkout (`sed -i 's/\r$//' apps/<app>/drizzle/*.sql`),
   or the runner reports a hash mismatch. Put them back with `git checkout -- apps/<app>/drizzle` afterwards.
3. Run the changed streams in the order below with `node deploy/with-prod-db.mjs pnpm --filter <package> db:migrate`.
   CRM and WMS also migrate during their own production build. Run Core and the other apps before the merge
   deploys code that needs them.
4. Open the changed screens on production once the deploy is live.

A data fix is a dated SQL file in `deploy/data-fixes/` (idempotent, one transaction, notices, the run command in its
header), reviewed in a PR and run the same way after a backup.

## Database schema (first deploy)

Run all seven migration streams in the same order as [CI](../deploy/ci/db-setup.sh).
Each runner tracks its own progress. In the migration environment, set `DATABASE_URL`,
`DIRECT_URL` and `DATABASE_URL_UNPOOLED` to the direct connection for the same database.
Check any local environment files and integration settings before starting.

- CRM prefers `DATABASE_URL_UNPOOLED`, then `POSTGRES_URL_NON_POOLING`, then its runtime connection.
- WMS checks `DIRECT_URL`, `POSTGRES_URL_NON_POOLING`, `DATABASE_URL` and `POSTGRES_URL` in that order.
- Core, Projects, Pulse, Crew and Ledger prefer an explicit argument, then `DIRECT_URL`, then `DATABASE_URL`.

```bash
pnpm --filter kitstak-crm db:migrate
pnpm --filter kitstak-wms db:migrate
pnpm --filter @kitstak/db db:migrate
pnpm --filter kitstak-projects db:migrate
pnpm --filter kitstak-pulse db:migrate
pnpm --filter kitstak-crew db:migrate
pnpm --filter kitstak-ledger db:migrate
```

Core migration `0021` owns the allowed modules in `core.entitlements`. On a fresh database,
older app migrations recreate a second constraint. Crew `0013` and Ledger `0019` remove
that legacy constraint. Finish all seven streams before loading entitlement data.
Add new modules through a new Core migration and update the Core schema and registry.

CRM and WMS run their own migrations during a production build. WMS also applies each
new `TENANT_MIGRATIONS` entry to every warehouse schema. Run the shared Core migrations
and the other app migrations separately before deploying code that needs them.

## Core 0020 before the F-124 deploy (staff revokes)

`@kitstak/db` migration `0020_core_entitlement_revokes` adds the nullable column `core.entitlements.revoked_at`
(F-124: a staff revoke sticks). Core migrations are run by hand, and from F-124 on every insert into
`core.entitlements` names that column: `setEntitlement` in `packages/entitlements/src/write.ts` (the Portal billing
sync and trial starts) and `grantModule`, `revokeModule` and `releaseModule` (the grant CLI, the CRM provision
script, the billing backfill and seeds). Until 0020 has run, those writes fail, so the Portal stops recording
Stripe changes and new trials. Reads are not affected: they name their columns. Run it before the F-124 code
deploys:

```bash
node deploy/with-prod-db.mjs pnpm --filter @kitstak/db db:migrate   # 0020_core_entitlement_revokes
```

Running it first is safe. The column is nullable with no default, and the code that is live before F-124 does not
know it: its writes leave it empty and its reads never select it, so nothing changes until the new code ships.
The WMS mirror `0014_core_entitlement_revokes` adds the same column with `IF NOT EXISTS` on the WMS production
deploy, so whichever runs first adds it and the other does nothing. Do not count on the WMS deploy to add it in
time: the Portal and the other apps deploy at the same moment.

## Core 0022 (shared role tables, T-08)

`@kitstak/db` migration `0022_core_roles` adds three new tables: `core.roles`, `core.role_permissions` and
`core.member_roles` (`docs/architecture/PERMISSION_REGISTRY.md` section 7.2). They start empty, and no app reads or
writes them yet, so the code that is live before and after this merge does not notice them. Run it by hand after the
merge, in the usual order: core migrates after CRM and WMS and before Projects, Pulse, Crew and Ledger.

```bash
node deploy/with-prod-db.mjs pnpm --filter @kitstak/db db:migrate   # 0022_core_roles
```

It must have run before the first app PR that reads these tables deploys: until then such code would meet a missing
table. The migration writes no assignments; the PR-4 backfill of today's roles is a later data fix in
`deploy/data-fixes/`. Safe to run again: every statement is `IF NOT EXISTS`, `OR REPLACE` or guarded.

## Programs release (migration and seed order)

The Programs feature (docs/programs/SPEC.md section 2) adds `@kitstak/db` migration `0007_core_record_links`,
Projects migration `0006_programs` and Pulse migration `0015_program_builds`. On a database that
already runs KitStak, apply them in this order:

```bash
DATABASE_URL=<direct> pnpm --filter @kitstak/db db:migrate                          # 1. core.record_links (0007)
DATABASE_URL=<direct> pnpm --filter kitstak-projects db:migrate                     # 2. pm programs (0006)
# 3. deploy CRM (it reads pm.projects.kind through pm-bridge, so 0006 goes first)
DATABASE_URL=<direct> DIRECT_URL=<direct> pnpm --filter kitstak-wms db:migrate      # 4. WMS (no new tables, deploy after CRM)
DATABASE_URL=<direct> DIRECT_URL=<direct> pnpm --filter kitstak-pulse db:migrate    # 5. pulse program builds (0015)
```

Projects 0006 moves ahead of the CRM deploy because pm-bridge reads `pm.projects.kind`. Every cross
app read of a new column or table is also feature detected (SPEC 6.5), so a partial database or a
different order never breaks a sibling app; panels hide until their tables exist.

Production status (checked 2026-11-25): all three migrations are already applied, and the hashes in
`drizzle.__kitstak_*_migrations` match the committed files, so the production deploy skips them.
`0007_core_record_links` keeps its tag but sits at journal idx 12, after the billing files
`0007_core_billing` to `0011_core_sign_in_round4`, because the two were written in parallel. A fresh
database applies the billing files first, then the link graph. Never edit an applied migration: add a new one.

Preview builds never migrate: every `db:migrate` script exits early when `VERCEL_ENV=preview`. Previews get no
production database only once the steps after the first run in "Preview deployments" are done (the script run,
the production secrets rotated, old previews redeployed or deleted); until then a preview may still reach
production. A separate preview database is migrated by hand. Only production deploys apply migrations.

### Pulse program tracker (0016)

The Pulse Programs section (docs/programs/PULSE_PROGRAMS_SPEC.md) adds one Pulse migration,
`0016_program_tracker`: the column `pulse.jobs.program_job` with a backfill from `pm_program` links.
It moves no money. The production Pulse deploy applies it like any other Pulse migration.

Check that money did not move:

1. Before the deploy, run `docs/programs/pulse-tracker-money-check.sql` (read only) against
   production and save the output.
2. After the deploy and the first program sync, run it again. Every row must match. Rows can only
   grow when a new build posts between the two runs, so run them close together.
3. Check that `select number from pulse.jobs where program_job` lists exactly the program jobs.

### Demo seeds

The seeds build on each other. Run them in this order, every time:

```bash
pnpm --filter kitstak-crm db:seed        # 1. Northwind org, users, CRM accounts and won program deals
pnpm --filter kitstak-projects db:seed   # 2. projects and programs (GLOVE, DUDE, MAHCO, ECOMM, TEES), then the seed check
pnpm --filter kitstak-pulse db:seed      # 3. Pulse jobs; program jobs J-1040 to J-1042 sync and must match Projects to the cent
```

The CRM seed recreates the Northwind org (same org id every run), which removes its Projects and
Pulse rows, so the Projects and Pulse seeds must follow it. Each seed is idempotent: two full runs
give the same counts and the same program, variant, build and output ids. The Projects seed prints
the SPEC 7.4 facts and fails when a GLOVE value differs on a 2026-11-25 run; the Pulse seed fails
when a program month differs between Pulse and Projects. To print the facts again without seeding:
`pnpm --filter kitstak-projects db:seed -- --org=northwind-robotics --check-only --with-pulse`.

## After first deploy

- `TRUSTED_ORIGINS` / `NEXT_PUBLIC_*_URL`: come back and fill with the real
  assigned origins, then redeploy.
- Production domains: portal `kitstak.app` (apex; `www.` and `app.kitstak.app`
  308-redirect to it), CRM `crm.kitstak.app`, WMS `wms.kitstak.app`, Projects `projects.kitstak.app`.
  Pulse `pulse.kitstak.app`.
  `AUTH_COOKIE_DOMAIN=.kitstak.app` in all five for cross-app SSO (covers the apex).
  `deploy/secrets.env` `URL_PORTAL` must be `https://kitstak.app`.
  On `*.vercel.app` origins the apps work but sessions don't carry across
  (different sites) — SSO is fully seamless once custom subdomains exist.
- WMS cron (`/api/cron/tick` every minute) comes from `apps/wms/vercel.json`
  automatically.
- Entitlements: do not remove `ENTITLEMENTS_DEV_ALLOW_ALL` by hand. Follow `docs/billing/GO-LIVE.md`:
  backfill access rows first (step 5), then add `ENFORCE_ENTITLEMENTS=1` to `deploy/secrets.env` and run
  `deploy/push-env.mjs` (step 11). A single organization can still be granted an app by hand:
  `pnpm --filter @kitstak/entitlements grant grant <org-slug> <crm|wms|projects|pulse>`.
- Projects cron (`/api/v1/integrations/events` every 5 minutes) comes from
  `apps/projects/vercel.json`; set `CRON_SECRET` or the route answers 401.
- Portal cron (`/api/billing/jobs/tick` every minute) comes from `apps/portal/vercel.json`
  automatically. It needs `CRON_SECRET`.
- Signup and billing: follow `docs/billing/GO-LIVE.md` step by step. It covers the Stripe objects
  (`pnpm -F @kitstak/billing stripe:setup check`), the mail domain, migration 0007, the access row
  backfill (`pnpm -F @kitstak/billing backfill check`), the portal webhook, the live smoke test, turning
  off the old Supabase webhook, and only then removing `ENTITLEMENTS_DEV_ALLOW_ALL`.

## KitStak Pulse (the fifth product project)

One-time steps, done by a person in the Vercel dashboard. Nothing in this repo creates the
project for you, and `deploy/push-env.mjs` only pushes variables to a project that exists.

1. **Create the project.** Import `KitStak/kitstak-platform` again, name it `pulse`, set
   **Root Directory** to `apps/pulse`, leave install and build on their defaults, keep "Include
   files outside the Root Directory" on (the app imports `packages/*`), Node 22.x.
2. **Domain.** Add `pulse.kitstak.app`. Until it exists the app runs on its `*.vercel.app`
   origin, but the shared sign-in only carries across apps on `*.kitstak.app`.
3. **Migrate** using the [first deployment order](#database-schema-first-deploy).
   Pulse runs after Projects and before Crew and Ledger.
4. **Secrets.** Add `URL_PULSE=https://pulse.kitstak.app` and `PROJECT_PULSE=pulse` to
   `deploy/secrets.env`, set `CRON_SECRET` if it is not there yet, run
   `node deploy/push-env.mjs`, then redeploy all five product projects so each one picks up
   `NEXT_PUBLIC_PULSE_URL` and the new trusted origin.
5. **Crons** come from `apps/pulse/vercel.json` on the first deploy (three routes, listed
   above). No other setup.
6. **Check.** Open `https://pulse.kitstak.app/api/health`, sign in through the Portal, open
   Pulse from the app switcher, and look at Settings, Connected apps: each sibling app should
   read "Connected" with a "last synced" time for an org that uses it, and "Not set up yet"
   or "Not on your plan" otherwise. Pulse must work either way.
7. **Entitlements.** While `ENTITLEMENTS_DEV_ALLOW_ALL=1` every org can open Pulse. When
   entitlements are enforced, grant it per org:
   `pnpm --filter @kitstak/entitlements grant grant <org-slug> pulse`.

Optional: load the demo data with `pnpm --filter kitstak-pulse db:seed --org=<slug>`.

## KitStak Crew and Ledger (launched 2026-12-02)

Vercel projects `crew` and `ledger` (Root Directories `apps/crew` and `apps/ledger`, domains `crew.kitstak.app` and
`ledger.kitstak.app`). Since 2026-12-02 they are paid modules: access follows `core.entitlements` (modules `crew` and
`ledger`) exactly like Pulse, with the same `ENTITLEMENTS_DEV_ALLOW_ALL` posture, and `deploy/push-env.mjs` pushes
them with the other apps. The preview list (`KITSTAK_PREVIEW_ORGS`, `previewAccess`) and `deploy/push-preview-env.mjs`
are retired. Crew is priced per person (adding an active person past the people the plan pays for is refused with the
plan's sentence); Ledger is a flat price with 5 included seats, and a sixth person with a role is refused.

### Launch steps, in order

Run each from the repo root of the checkout that holds `deploy/secrets.env`. Keep `KITSTAK_PREVIEW_ORGS` in
`deploy/secrets.env` until step 2 is done: the grant script reads it. Nothing reads it after that.

1. **Migrate** the existing installation in the following order.
   ```bash
   node deploy/with-prod-db.mjs pnpm --filter @kitstak/db db:migrate       # 0015_core_crew_ledger_modules
   node deploy/with-prod-db.mjs pnpm --filter kitstak-crew db:migrate      # 0004_crew_launch
   node deploy/with-prod-db.mjs pnpm --filter kitstak-ledger db:migrate    # 0005_ledger_launch
   ```
   Production had Crew 0000 to 0003 and Ledger 0000 to 0004 before the launch.
2. **Grant every preview org** a manual grant for `crew` and `ledger`, so nobody who used the preview is locked out:
   ```bash
   node deploy/grant-preview-orgs.mjs --dry-run   # lists the org ids from KITSTAK_PREVIEW_ORGS
   node deploy/grant-preview-orgs.mjs             # grants both, then prints `grant list` per org
   ```
   It runs `pnpm --filter @kitstak/entitlements grant grant <org id> crew` (and `ledger`) through
   `deploy/with-prod-db.mjs`. The grant CLI takes an org slug or an org id. A manual grant is never billed. Then
   delete the `KITSTAK_PREVIEW_ORGS` line from `deploy/secrets.env`.
3. **Push the environment:** `node deploy/push-env.mjs`. Every app gets `NEXT_PUBLIC_CREW_URL` and
   `NEXT_PUBLIC_LEDGER_URL` and trusts both origins (the app switcher rows, the Portal tiles and the shared sign in).
   Crew and Ledger get their database guard flag, `HEALTH_TOKEN` (`CREW_LEDGER_HEALTH_TOKEN` in
   `deploy/secrets.env`, made on the first run; an older `PREVIEW_HEALTH_TOKEN` is reused) and lose
   `KITSTAK_PREVIEW_ORGS`. `URL_CREW`, `URL_LEDGER`, `PROJECT_CREW` and `PROJECT_LEDGER` are optional (defaults
   `https://crew.kitstak.app`, `https://ledger.kitstak.app`, `crew`, `ledger`). Check the line it prints about
   `ENTITLEMENTS_DEV_ALLOW_ALL`: with `ENFORCE_ENTITLEMENTS=1` it is removed everywhere, Crew and Ledger included;
   without it every organization can open every app.
4. **Stripe:** `pnpm -F @kitstak/billing stripe:setup check` with the live key lists the Crew and Ledger prices
   Stripe still needs; `pnpm -F @kitstak/billing stripe:setup apply` creates them. Run `check` again: it must be clean.
5. **Redeploy all seven product projects** (portal, crm, wms, projects, pulse, crew, ledger) so each one picks up the
   new variables and code. Redeploy Crew and Ledger last.

### Check after the deploy

- A preview org opens Crew and Ledger as before. An org without the module sees the lock screen, whose main button
  opens the Portal plan picker with the app turned on (`/billing/plan?add=crew` or `add=ledger`); the API answers 402
  `NOT_ENTITLED`.
- The app switcher in every app lists Crew and Ledger with a plan badge; a row that is not in the plan opens the plan
  picker with that app turned on. The Portal launcher shows their tiles once they are on the plan.
- `/api/health` on both answers `ok`. 503 `degraded` means the `crew_app` or `ledger_app` role cannot be used; with
  the `x-health-token` header it also says why.
- To grant one more org by hand: `node deploy/with-prod-db.mjs pnpm --filter @kitstak/entitlements grant grant <org-slug> crew`.

### Standing notes

- **Run Core migrations separately**, then migrate Crew and Ledger before
  any deploy that needs them: `node deploy/with-prod-db.mjs pnpm --filter kitstak-crew db:migrate`, then `kitstak-ledger`.
- **Guard:** production always runs workspace statements as `crew_app` or `ledger_app`.
- **Domains:** DNS for `kitstak.app` is at GoDaddy: each app needs a CNAME with the value the project's Domains tab shows.

## Marketing site (`apps/web` → kitstak.com)

Vercel project `kitstak-website`, Root Directory `apps/web`, no env vars
(fully static). Domains: `kitstak.com` (primary) and `www.kitstak.com`
(redirects to apex). The legacy hub app that previously held these domains is
retired. The product apps stay on `*.kitstak.app`.
