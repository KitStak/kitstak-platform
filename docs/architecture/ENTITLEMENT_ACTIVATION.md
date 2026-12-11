# Entitlement enforcement: activation plan

**Status: Live.** The owner's B-02 decision of 2026-12-11 (ADR-026): technical entitlement enforcement is separate
from commercial billing go-live. This file is the plan for preparing and verifying enforcement in preview, for giving
existing organizations their access by hand before billing launches, and for turning enforcement on in production. It
is task T-27 in [`ROADMAP.md`](ROADMAP.md). Nothing here is done in production without the owner's explicit approval:
not the grants in section 4, not the switch in section 6.

[`docs/billing/GO-LIVE.md`](../billing/GO-LIVE.md) stays the runbook for real billing. Its step 11 turns enforcement on
as part of the billing launch; under ADR-026 enforcement can come first, with billing off, and GO-LIVE.md step 11 then
finds it already on.

## 1. How enforcement works today

- **The switch.** `ENTITLEMENTS_DEV_ALLOW_ALL=1` makes every organization entitled to every app
  (`packages/entitlements/src/dev.ts:26`, `isDevAllowAll`). Since F-108 that flag is the only allow-all rule in every
  app. `deploy/push-env.mjs:166-167` sets it to `1` in all five product projects unless `deploy/secrets.env` holds
  `ENFORCE_ENTITLEMENTS=1`, in which case it removes it everywhere.
- **The same value reaches preview.** The flag is a PUBLIC entry, so it goes to the production, preview and
  development targets alike (`push-env.mjs:27-28`, `:167`). Preview cannot enforce while production does not. Section 3
  changes that.
- **With the switch off,** access follows `core.entitlements`, one row per organization and app: `manual` rows are
  granted by staff and never billed, `trial` rows end on their date, `stripe` rows follow the subscription. Background
  jobs follow the same rule (`packages/entitlements/src/jobs.ts`, F-122). A staff revoke holds against billing
  (`revoked_at`, F-124, migrated on 2026-12-11).
- **Billing can stay off.** With no Stripe key production billing is off and says so (GO-LIVE.md rule 1). Manual rows
  need no Stripe at all.

## 2. Production today (read only, 2026-12-11)

Read on production with plain `SELECT` statements through the Supabase connector (OA-02 authorizes read-only checks).

| Check                                   | Result                                                                                 |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| Organizations                           | 9, every one with at least one `core.entitlements` row                                 |
| Rows by source                          | 26 `manual` active, 2 `trial` trialing; no `stripe` rows; 0 billing subscriptions      |
| Rows by app                             | CRM 8, Projects 7, WMS 5, Pulse 4, Crew 2, Ledger 2                                    |
| Apps used without a row (section 4)     | 1: organization `team-2` has 67 Ledger rows and no Ledger entitlement                  |
| Trials that end before billing launches | `test-walker-co` CRM ends 2026-12-17; `veda-test` Projects ends 2026-12-18 (test orgs) |

"Used" means the organization has rows in that app's schema (any table with `org_id` in `crm`, `pm`, `pulse`, `crew`
or `ledger`) or a WMS tenant schema in `core.wms_tenants`. A settings row an app makes on first visit counts as use, so
the check errs toward granting.

## 3. Prepare and verify in preview

1. **A preview-only switch** (code, one PR): `push-env.mjs` gains `PREVIEW_ENFORCE_ENTITLEMENTS=1`, which removes
   `ENTITLEMENTS_DEV_ALLOW_ALL` from the preview and development targets only and keeps `1` in production. Production
   enforcement still needs `ENFORCE_ENTITLEMENTS=1`. The script prints which targets enforce.
2. **Preview data.** The preview database (OR-89, `deploy/ci/preview-db.sh`) is seeded with organizations on known app
   sets. T-00's plan state command puts an organization on any app set and plan state.
3. **Verification** is T-07's 64-configuration harness run against preview with enforcement on: for each app set, each
   app's gate, navigation, direct URLs, APIs, bridges, search and launcher, with the role and negative cases of
   [`CONFIGURATION_MATRIX.md`](CONFIGURATION_MATRIX.md). Screenshot evidence per ADR-023, and an independent review
   (ADR-019).
4. **Exit for this section:** every configuration passes in preview with enforcement on, and the review signs off.

## 4. Existing organizations: manual entitlements before billing

Before production enforcement every organization must hold a row for every app it uses, or it is locked out of that
app. Billing is not needed: a `manual` row is "Included" and never billed.

1. **Check.** `node deploy/with-prod-db.mjs pnpm -F @kitstak/billing backfill check` lists organizations with no rows
   at all (today none). It does not find a missing row for one app, so run the usage check of section 2 as well; its
   query goes in a dated read-only file in `deploy/data-fixes/`.
2. **Grant.** For each gap, a person runs the grant tool with the owner's approval, for example
   `node deploy/with-prod-db.mjs pnpm --filter @kitstak/entitlements grant grant team-2 ledger` (OA-19). A grant is
   written, so it is never run from a session.
3. **Trials.** A trial that ends while billing is off leaves its app view only with no way to pay. For each trial, the
   owner chooses (OA-20): let it end, extend it, or turn it into a manual grant. Today both trials are test
   organizations.
4. **Re-check** right before section 6. Organizations created in between show up there.

## 5. Dependencies

| Dependency                                                   | State on 2026-12-11                                   |
| ------------------------------------------------------------ | ----------------------------------------------------- |
| One allow-all rule, background jobs follow it (F-108, F-122) | Merged; awaiting live retest (OA-18)                  |
| Staff revokes hold against billing (F-124, core 0020)        | Merged and migrated; audit found no rows to re-revoke |
| Preview database isolated from production (OR-89, F-118)     | In place; owner steps for F-118 remain (GL-2)         |
| Preview-only switch (section 3.1)                            | Not started                                           |
| 64-configuration harness (T-07)                              | Not started                                           |
| Sibling access rule (T-05): integrations follow access       | Not started; without it some screens differ by app    |
| Every used app has a row (section 4)                         | One gap (`team-2` Ledger)                             |

No database migration is needed to turn enforcement on. The switch is an environment variable and a redeploy.

## 6. Production activation (owner approval required)

Run by a person, after sections 3 and 4 are done and the owner approves in writing.

1. Re-run the checks of section 4. Every organization holds a row for every app it uses.
2. Add `ENFORCE_ENTITLEMENTS=1` to `deploy/secrets.env`. Leave `STRIPE_SECRET_KEY` out: billing stays off.
3. `node deploy/push-env.mjs`. It prints `removing ENTITLEMENTS_DEV_ALLOW_ALL everywhere`.
4. Redeploy all product projects.
5. **Access validation**, the same day:
   - As a member of each existing organization, open every app it holds. Each opens as before.
   - As an organization without an app, open that app's URL. The lock screen shows and its APIs return the locked
     error.
   - The launcher and Portal search show only the apps the organization holds.
   - Background jobs log their skips for apps an organization does not hold (`jobs.ts`), and run for the rest.
6. Watch for a week: support requests about locked apps, the jobs' skip logs, and Vercel runtime errors.

## 7. Risks

| Risk                                                         | Mitigation                                                              |
| ------------------------------------------------------------ | ----------------------------------------------------------------------- |
| An organization loses an app it uses (`team-2` Ledger today) | Section 4 grants before the switch; rollback below                      |
| A trial ends with billing off and the app turns view only    | OA-20 decides each trial before the switch                              |
| An app or screen still reads access its own way              | T-05 and T-07 first; the harness covers gates, nav, URLs, APIs, bridges |
| A background job stops for an organization that should run   | F-122 tests; jobs log each skip; the week of watching                   |
| Preview and production drift in their env values             | The preview-only switch changes nothing but the one flag                |

## 8. Rollback

Remove `ENFORCE_ENTITLEMENTS=1` from `deploy/secrets.env`, run `node deploy/push-env.mjs` (it sets
`ENTITLEMENTS_DEV_ALLOW_ALL=1` again in every product project) and redeploy. Every app opens for every organization
again. For one organization with wrong access, a manual grant fixes it without a rollback. Nothing in a rollback
deletes data: entitlement rows are never deleted, and a locked app keeps its data.
