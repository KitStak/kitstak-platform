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
  app; any other value, or none, enforces. `deploy/push-env.mjs` gives it to all seven app projects (portal, CRM, WMS,
  Projects, Pulse, Crew, Ledger; Pulse only while `URL_PULSE` and `PROJECT_PULSE` are set, so six without it, and the
  counts in this document assume seven) by one rule, `allowAllEntry` in `deploy/env-targets.mjs`, read from
  `deploy/secrets.env`:

  | `deploy/secrets.env`             | Production | Preview and development |
  | -------------------------------- | ---------- | ----------------------- |
  | neither line                     | `1` (open) | `1` (open)              |
  | `PREVIEW_ENFORCE_ENTITLEMENTS=1` | `1` (open) | removed (enforces)      |
  | `ENFORCE_ENTITLEMENTS=1`         | removed    | removed                 |

  Both scripts print which targets enforce.

- **Two ways to change it.** A full `node deploy/push-env.mjs` pushes every variable. The targeted
  `node deploy/entitlement-switch.mjs` changes only `ENTITLEMENTS_DEV_ALLOW_ALL`, only on the target or preview branch
  it names, and nothing else (OA-21). It is a dry run that prints the plan and the exact Vercel commands unless
  `--apply` is given, and needs the Vercel CLI 64.6.0 or later. Activation, rollback and the rehearsal use the targeted
  script. Both read the same rule, so a later full push agrees with what the targeted script set.
- **With the switch off,** access follows `core.entitlements`, one row per organization and app: `manual` rows are
  granted by staff and never billed, `trial` rows end on their date, `stripe` rows follow the subscription. Background
  jobs follow the same rule (`packages/entitlements/src/jobs.ts`, F-122). A staff revoke holds against billing
  (`revoked_at`, F-124, migrated on 2026-12-11).
- **Billing can stay off.** With no Stripe key production billing is off and says so (GO-LIVE.md rule 1). Manual rows
  need no Stripe at all.

## 2. Production today (read only, 2026-12-11)

Read on production with plain `SELECT` statements through the Supabase connector (OA-02 authorizes read-only checks).
Read twice on 2026-12-11, the second time after the owner's OR-90 to OR-95 answers, with the same result: no
organization was created and no entitlement row changed since 2026-12-08, and no row is revoked.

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

1. **A preview-only switch** (T-27): `PREVIEW_ENFORCE_ENTITLEMENTS=1` in `deploy/secrets.env` removes
   `ENTITLEMENTS_DEV_ALLOW_ALL` from the preview and development targets only and keeps `1` in production. Production
   enforcement still needs `ENFORCE_ENTITLEMENTS=1`. To turn preview enforcement on, add the line, then:

   ```bash
   node deploy/entitlement-switch.mjs --target preview,development           # dry run: read the plan
   node deploy/entitlement-switch.mjs --target preview,development --apply   # two removals per project, production untouched
   ```

   Then redeploy the previews to walk. To turn it off, remove the line and run the same two commands (they set `1`
   again). Clear any rehearsal branch value (section 10) before a whole target change.

2. **The rollback rehearsal** of section 10 passes on one preview branch before any production step.
3. **Preview data.** The preview database (OR-89, `deploy/ci/preview-db.sh`) is seeded with organizations on known app
   sets. T-00's plan state command puts an organization on any app set and plan state.
4. **Verification** is T-07's 64-configuration harness run against preview with enforcement on: for each app set, each
   app's gate, navigation, direct URLs, APIs, bridges, search and launcher, with the role and negative cases of
   [`CONFIGURATION_MATRIX.md`](CONFIGURATION_MATRIX.md). Screenshot evidence per ADR-023, and an independent review
   (ADR-019).
5. **Exit for this section:** the rehearsal passed, every configuration passes in preview with enforcement on, and the
   review signs off.

## 4. Existing organizations: manual entitlements before billing

Before production enforcement every organization must hold a row for every app it uses, or it is locked out of that
app. Billing is not needed: a `manual` row is "Included" and never billed.

1. **Check.** `node deploy/with-prod-db.mjs pnpm -F @kitstak/billing backfill check` lists organizations with no rows
   at all (today none). It does not find a missing row for one app, so run the usage check of section 2 as well:
   `deploy/data-fixes/2026-12-11-b02-entitlement-usage-check.sql`, read only, one notice per gap (run command in its
   header). Checked on a scratch database, where it listed the gaps of the demo seed.
2. **Grant.** For each gap, a person runs the grant tool with the owner's approval, for example
   `node deploy/with-prod-db.mjs pnpm --filter @kitstak/entitlements grant grant team-2 ledger` (OA-19). A grant is
   written, so it is never run from a session.
3. **Trials.** A trial that ends while billing is off leaves its app view only with no way to pay. For each trial, the
   owner chooses (OA-20): let it end, extend it, or turn it into a manual grant. Today both trials are test
   organizations, and the owner let both end. `packages/entitlements/src/trial-expiry.db.test.ts` proves the rule on
   real Postgres: past its end a trial reads view only in the gate and in the job check, expiry writes nothing, and a
   later manual grant or purchase restores full access with the same data.
   `deploy/data-fixes/2026-12-19-oa20-trial-expiry-check.sql` (read only, run command in its header) shows the same on
   production: run it before 2026-12-17 as the baseline and again after 2026-12-18, and compare.
4. **Re-check** right before section 6. Organizations created in between show up there.

## 5. Dependencies

| Dependency                                                   | State on 2026-12-12                                                                                                                                                                             |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One allow-all rule, background jobs follow it (F-108, F-122) | Merged; awaiting live retest (OA-18)                                                                                                                                                            |
| Staff revokes hold against billing (F-124, core 0020)        | Merged and migrated; audit found no rows to re-revoke                                                                                                                                           |
| Preview database isolated from production (OR-89, F-118)     | In place; owner steps for F-118 remain (GL-2)                                                                                                                                                   |
| Preview-only switch and targeted script (section 3.1)        | Built (T-27, #266); preview rollback rehearsal (section 10) not run yet, waits on preview sign-in (the owner's `PREVIEW_*` keys, OR-102)                                                        |
| 64-configuration harness (T-07)                              | Server layer merged in #277 (2026-12-12) and run in CI; no known failures since the OR-100 follow-up; the preview run over HTTP waits on preview sign-in (the owner's `PREVIEW_*` keys, OR-102) |
| Sibling access rule (T-05): integrations follow access       | On main in every app (F-127); needs a retest, follow-ups in fix list                                                                                                                            |
| Every used app has a row (section 4)                         | One gap (`team-2` Ledger)                                                                                                                                                                       |

No database migration is needed to turn enforcement on. The switch is an environment variable and a redeploy.

## 6. Production activation (owner approval required)

Run by a person, after sections 3 and 4 are done and the owner approves in writing.

1. Re-run the checks of section 4. Every organization holds a row for every app it uses.
2. Add `ENFORCE_ENTITLEMENTS=1` to `deploy/secrets.env`, so a later full push keeps enforcement. Leave
   `STRIPE_SECRET_KEY` out: billing stays off.
3. Change only the flag, only in production:

   ```bash
   node deploy/entitlement-switch.mjs --target production           # dry run: 7 lines "remove ...; enforces"
   node deploy/entitlement-switch.mjs --target production --apply
   ```

   It prints `Entitlements enforced on production, preview, development` and changes no other variable. Preview
   already enforces from section 3.

4. Redeploy the seven app projects in production (a variable reaches a deployment only when it is built). Note the
   time from step 3 to the last deployment ready.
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

Remove `ENFORCE_ENTITLEMENTS=1` from `deploy/secrets.env` (keep `PREVIEW_ENFORCE_ENTITLEMENTS=1`, so preview keeps
enforcing), then change only the flag, only in production:

```bash
node deploy/entitlement-switch.mjs --target production           # dry run: 7 lines "ENTITLEMENTS_DEV_ALLOW_ALL=1"
node deploy/entitlement-switch.mjs --target production --apply
```

and redeploy the seven app projects in production. Every app opens for every organization again. No other variable
changes, so nothing else can drift. The same steps on one preview branch are rehearsed in section 10 first. For one organization with wrong access, a manual grant fixes it without a rollback. Nothing in a rollback
deletes data: entitlement rows are never deleted, and a locked app keeps its data.

## 9. For the owner's approval (OA-21)

This is the plan put to the owner for approval. Nothing in it runs before the owner approves in writing, and approving
it does not turn on live billing, buy a service or run a migration.

**Go criteria**, all true on the day:

1. Section 3 is done: T-27's preview-only switch and targeted script are merged, the preview rollback rehearsal of
   section 10 passed with its timings recorded, and T-07's harness passes every configuration in preview with
   enforcement on, with screenshot evidence and an independent review.
2. T-05 is merged for every app (F-127), so a view only sibling reads the same in every app.
3. Section 4 is done: the usage check prints `0 app(s) used without an entitlement row`, `team-2` holds its Ledger
   grant (OA-19), and each trial has the owner's answer (OA-20).
4. No open P0 or P1 item in `docs/MASTER_FIX_LIST.md` touches entitlements, sessions or the launcher.

**Activation** is section 6, run by a person on a weekday morning (America/Chicago), with someone watching for the
rest of the day.

**Rollback triggers**, any one of them, within the first week:

- A member of an existing organization cannot open an app the organization holds, and a manual grant does not fix it
  within the hour.
- A background job skips an organization that holds the app (its `jobs.ts` skip line), or a cron stops for every
  organization.
- Vercel runtime errors rise on any app after the redeploy and trace to the entitlement gate.

**Rollback** is section 8: remove one line from `deploy/secrets.env`, run
`node deploy/entitlement-switch.mjs --target production --apply`, redeploy. It changes only
`ENTITLEMENTS_DEV_ALLOW_ALL`. About as long as a deploy of the seven projects; section 10 measures it on preview. It
deletes no data and changes no entitlement row.

**Owner decision (OA-21):** sections 6 and 8 are approved as the activation and rollback plan on two conditions, both
now part of the plan: a successful preview rollback rehearsal (section 10, go criterion 1), and targeted changes, so
activation and rollback change only the entitlement flag (`deploy/entitlement-switch.mjs`). Production activation
still needs the owner's final approval once every go criterion holds. The go criteria are checked and reported before
the switch.

## 10. Preview rollback rehearsal

Proves on one preview branch that enforcement turns on and back off with the targeted script, and how long each takes.
Run by a person after the T-27 switch PR is merged. It changes `ENTITLEMENTS_DEV_ALLOW_ALL` for one branch's previews
only: Vercel gives a branch value precedence over the all-branches Preview value, and `isDevAllowAll` reads `0` as
enforce, so every other pull request preview stays open (step 4 checks both). Nothing in production changes.

**Before you start**

- The previews have the preview database: `PREVIEW_DATABASE_URL`, `PREVIEW_DIRECT_URL` and
  `PREVIEW_BETTER_AUTH_SECRET` are in `deploy/secrets.env` and pushed (`docs/DEPLOYMENT.md`, "Preview deployments";
  F-118, GL-2). Without them a preview has no database and cannot sign in.
- The preview database is loaded with `main`'s demo data (Actions, "Preview database", ref `main`, confirm `wipe`;
  OR-89, `deploy/ci/preview-db.sh`). There `northwind-robotics` holds CRM, Projects and Pulse as manual grants and
  nothing else (checked on a local load of the same seed). Demo sign ins are in `docs/billing/DEV.md`.
- A session sticks on a `*.vercel.app` preview. Since #282 a preview ignores the pushed `AUTH_COOKIE_DOMAIN`: each app
  signs in on its own `*.vercel.app` host with its own form and a host only cookie, so the Portal and an app are
  signed in one at a time (`docs/DEPLOYMENT.md`, "Signing in on a preview"). If sign in on the branch preview does not
  hold, stop and report it: the rehearsal cannot verify enforcement until that is solved, and it is not solved by
  changing more variables here.
- Vercel CLI 64.6.0 or later, signed in (`vercel login`). Vercel Authentication stays on for previews.
- The script adds the value with `--no-sensitive`. If the team requires sensitive variables on Production and Preview
  (Vercel team setting), `env add` fails and the run stops at the first project with nothing changed for that step;
  report it rather than turning the team rule off.

**Steps** (branch `t27-rehearsal`; write down the clock time at each step)

1. Make the branch and push it first: Vercel refuses a branch value for a branch it does not know. Every app depends
   on `@kitstak/entitlements`, so a comment there makes all seven previews build (the ignored build step,
   `deploy/vercel-ignore.sh`, skips apps with no change since their last deployment):

   ```bash
   git switch -c t27-rehearsal origin/main
   echo "// T-27 rehearsal $(date -u +%FT%TZ)" >> packages/entitlements/src/dev.ts
   git commit -am "T-27 rehearsal: branch for the rehearsal"
   git push -u origin t27-rehearsal
   ```

   Wait until the seven previews are Ready. They still allow all (the branch has no value of its own yet): Ledger opens
   for the user in step 4. That is the baseline.

2. Enforce on that branch only, then build it again. **Time A** is the `--apply`:

   ```bash
   node deploy/entitlement-switch.mjs --git-branch t27-rehearsal --enforce           # dry run: 7 lines "=0; enforces"
   node deploy/entitlement-switch.mjs --git-branch t27-rehearsal --enforce --apply
   echo "// T-27 rehearsal enforce $(date -u +%FT%TZ)" >> packages/entitlements/src/dev.ts
   git commit -am "T-27 rehearsal: enforce on this branch only" && git push
   ```

   Each step lists the project's records afterwards and stops the run if anything but the branch record changed. A
   `Stopped` line about the all-branches Preview value means every preview may now enforce: put it back at once with
   `node deploy/entitlement-switch.mjs --target preview,development --apply` and report it.

3. Wait until the seven previews of the new commit are Ready (Vercel dashboard, or `vercel ls` in each
   `deploy/.link/<project>`). **Time B.** Enforce time is B minus A.
4. **Verify enforcement**, signed in as `maya@northwind-robotics.example` on the branch previews:
   - Ledger, an app the organization does not hold: the page shows the lock screen, and an API call answers 402 with
     the locked error (`NOT_ENTITLED` in Ledger; `entitlement.missing` in CRM for an organization without CRM).
   - CRM, an app it holds: it opens and works as before.
   - The launcher and Portal search show CRM, Projects and Pulse only.
   - Another open pull request's preview (or a preview of `main`) still opens Ledger for the same user: the branch value
     did not leak.
5. **Roll back** that branch, then redeploy it. **Time C** is the `--apply`:

   ```bash
   node deploy/entitlement-switch.mjs --git-branch t27-rehearsal --clear --apply
   echo "// T-27 rehearsal rollback $(date -u +%FT%TZ)" >> packages/entitlements/src/dev.ts
   git commit -am "T-27 rehearsal: back to allow all" && git push
   ```

6. Wait until the seven previews are Ready again. **Time D.** Rollback time is D minus C.
7. **Verify allow all again** as the same user: Ledger opens, its API answers 200, the launcher shows every app.
8. **Clean up.** `node deploy/entitlement-switch.mjs --git-branch t27-rehearsal --clear --apply` prints
   `already not set` for all seven; delete the branch (`git push origin --delete t27-rehearsal`). Its previews expire
   after a day. Leave no branch value behind: a full `push-env.mjs` run does not know about branch values.

**Pass:** steps 4 and 7 hold on all seven projects, no other preview changed, and both times are written down. If any
check fails, roll back (step 5) and report; the rehearsal is run again after the fix.

**Evidence** (ADR-023, kept 12 months; ADR-002, no binaries in the repository): screenshots of the lock screen, the
402 answer and the open app after rollback, and the four clock times, attached to a comment on the T-27 switch pull
request. A text entry per check goes in `docs/architecture/evidence/cross-application/T-27.md` with the revision of
`main` and the link to that comment, and `VERIFICATION.md` links it.
