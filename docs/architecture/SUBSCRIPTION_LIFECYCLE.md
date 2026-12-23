# Subscription lifecycle and standalone workflow matrix

Roadmap deliverable T-18. Status: **Live**. Requirements covered: LIFE-01 to LIFE-06 and FB-01 to FB-09
(`docs/architecture/TARGET.md:262-287`), from brief sections 9 and 10 (`docs/architecture/BRIEF.md:339-379`).

This document says what happens to an organization and to each app in it when the plan changes: a trial starts or
ends, a payment fails, an app is added or removed, the plan is canceled, or KitStak staff act by hand. It then says, for
every cross-app workflow, what an app does when its partner app is absent, view only or locked. It ends with the
decisions this needs and what they mean for T-19, T-07, T-26 and T-05.

## 1. How to read it

- **Today** is what the code does on this branch, with `file:line`. **Target** is what the brief and the decisions here
  require. Where they differ, the row says so and links the gap.
- **Plan phase** is the org level state from `packages/billing/src/plan-state.ts:37-47`. **Access level** is the app
  level answer from `moduleAccess` (`packages/entitlements/src/read.ts:187-205`): `full`, `read_only` (called "view
  only" in copy and here) or `locked`.
- **Absent** means the app was never on the plan: access is `locked` and the app has no data. **Locked** below means
  the app had data and staff revoked it. **View only** means the app was on the plan and lapsed or was removed.
- Gap ids: `AF-n` are findings in `CURRENT_STATE.md`. `SL-n` are new gaps found here (section 3.8). "T-16 G-n" and
  "T-17 G-n" are the gap lists of `CAPABILITY_REGISTRY.md` and of the T-17 integration matrix
  (`docs/architecture/INTEGRATION_MATRIX.md` on branch `mike/t17-integration-matrix`), which use the same letters.
- Decision ids are `LC-n` (section 5). LC-1 to LC-9 are OR-40 to OR-48; contract and pricing questions are
  owner actions OA-09 to OA-14 (section 5.2), listed in `OWNER_REVIEW.md`.
- In production every app is open today (`ENTITLEMENTS_DEV_ALLOW_ALL=1`, AF-01, `deploy/push-env.mjs:43`), so none of
  the access rules below are in force there yet. They are in force in any environment without that flag.

## 2. Lifecycle state machine

### 2.1 Two layers

The lifecycle has two layers that move together.

1. **The org's plan phase.** One per org, derived from the Stripe subscription and the trial dates by `phaseOf`
   (`packages/billing/src/plan-state.ts:251-272`). It drives the Portal billing screens and badges
   (`plan-state.ts:1011`, `:1023`).
2. **Each app's entitlement row.** One row per org and app in `core.entitlements`, with a status (`active`, `trialing`,
   `past_due`, `canceled`), a source (`stripe`, `manual`, `trial`) and a period end. `moduleAccess` turns a row into an
   access level (`read.ts:187-205`). Every app gate reads this layer, never the phase. Rows are never deleted
   (`CURRENT_STATE.md` section 2).

Only two writers set entitlement rows: the Stripe sync and the trial code (`packages/billing/src/server/sync.ts:1-9`),
plus the staff grant helpers (`packages/entitlements/src/grant.ts:31`, `:41`). The sync never overwrites a row that is
both `manual` and `active` (`packages/entitlements/src/write.ts:49-52`). It does overwrite a `manual` `canceled` row, so
a staff revoke does not stick (SL-9).

### 2.2 Org plan phases

| Phase              | Entered when                                                         | Apps on the plan                       | Code                                                                             |
| ------------------ | -------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------- |
| `none`             | Org signed up, no trial and no subscription                          | Locked (no row), except manual grants  | `plan-state.ts:271`; `read.ts:188`                                               |
| `trial`            | Owner starts the free trial (no card)                                | Full until the trial end               | `packages/billing/src/server/trial.ts:81`, `:118-129`; `read.ts:194-195`         |
| `trial_ended`      | Trial end passes with no subscription                                | View only                              | `plan-state.ts:268-269`; `read.ts:195`                                           |
| `active`           | Checkout completes or a subscription is created or updated as active | Full for every app on the subscription | `sync.ts:360-377`, `:380-400`; `read.ts:192-193`                                 |
| `past_due`         | A payment fails; within `graceDays` (7) of the first failure         | Full (grace)                           | `plan-state.ts:256-259`; `read.ts:196-198`; `packages/billing/src/catalog.ts:92` |
| `unpaid`           | Past due longer than 7 days, or Stripe marks the subscription unpaid | View only                              | `plan-state.ts:255-259`; `sync.ts:360-377`                                       |
| `cancel_scheduled` | Owner cancels; the plan runs to the period end                       | Full until the period end              | `packages/billing/src/server/cancel.ts:191-235`; `plan-state.ts:265`             |
| `pause_scheduled`  | Owner pauses a monthly plan; the pause starts at the period end      | Full until the pause starts            | `cancel.ts:274`, `:281`; `plan-state.ts:261-263`                                 |
| `paused`           | The pause has started                                                | View only                              | `sync.ts:360-377` (row `canceled`, end = pause start); `read.ts:199-201`         |
| `ended`            | The subscription is canceled and has ended                           | View only                              | `plan-state.ts:254`; `sync.ts:360-377` (row `canceled`, end = ended at)          |

The billing spec states the same rule in words: a trial end, a late payment, a pause and an end all give view only,
never a wall (`docs/billing/SPEC.md:1114-1118`, item 6), and view only keeps reads, exports and downloads
(`SPEC.md:787-796`).

Three details of the phases:

- **Checkout during a trial.** Adding a card early creates a Stripe subscription that stays `trialing` until the trial
  end, so no trial days are lost (`packages/billing/src/server/checkout.ts:81-85`). The phase reads `active`
  (`plan-state.ts:253-266`). Apps left out of that checkout keep their `trial` source rows: full until the trial end,
  then view only. The sync turns only `stripe` source rows to view only (`sync.ts:402-425`).
- **Cancel with an open bill.** An owner who cancels while `past_due` or `unpaid` ends the plan today, not at the
  period end (`cancel.ts:112`, `:199`).
- **Go-live backfill.** When the allow all switch goes, every org with no entitlement row gets rows from the backfill:
  either a `manual` grant of every app, never billed or changed by billing, or a `trial` of every app
  (`packages/billing/scripts/backfill-lib.ts:1-14`). With manual grants none of the lifecycle rules here apply to
  existing orgs, even after they buy a plan: the sync never overwrites a `manual` `active` row
  (`packages/entitlements/src/write.ts:49-52`) and removes only `stripe` rows (`sync.ts:402-425`), so the org stays full
  through checkout, a failed payment and a cancel (test `a manual grant is never touched, whatever the gateway says`,
  `packages/billing/src/server/sync.test.ts:366`). The rules start for an app only when staff hand its grant back to
  billing (SL-11).

### 2.3 App access levels

| Level         | Rows that give it today                                                                                             | What people can do                                                                                                              | What the system does                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Full**      | `active`; `trialing` before its end; `past_due` within 7 days; `canceled` before its period end (`read.ts:192-201`) | Everything their role allows                                                                                                    | Background jobs, events and integrations run                                            |
| **View only** | `trialing` after its end; `past_due` after 7 days; `canceled` from Stripe after its end (`read.ts:194-201`)         | Open, read, search, export; every write refused with `plan.read_only` (`apps/crm/src/server/api.ts:299-305`; `SPEC.md:787-796`) | Should run nothing that writes (`SPEC.md:787-796`); today several jobs still do (3.7)   |
| **Locked**    | No row; `past_due` with no start date; `canceled` with source `manual` (`read.ts:188`, `:197`, `:200`)              | Lock screen with a link to the Portal (`apps/crm/src/server/api.ts:289-298`)                                                    | Nothing runs; public links stop (`apps/ledger/src/server/domain/public-links.ts:83-85`) |

Today a paid app that lapses or is removed is **view only with no end**: nothing moves it to locked except a staff
revoke (`grant.ts:41`). There is no retention clock and no archived or deleted state. That meets LIFE-06 by default
and leaves LIFE-05 open (section 3.6).

**Target levels.** The three levels stay. The target adds one org level fact and one app level state:

- **Retention end** (owner policy, OA-09 in section 5.2): the date until which a removed app's data is kept in view only.
- **Archived** (target only), a state of its own after the retention end: members cannot open the app; KitStak staff
  can read it; the org owner can still ask for the full export; re-adding the app restores it at full. It is not
  locked: locked means staff action or never bought. Data is not deleted (LIFE-06). Deletion happens only on a
  written request from the customer, or after the owner's own close and its waiting period, run by a person (LC-5,
  LC-9).

### 2.4 Diagram

Org plan phases (left) and the access level each gives to an app on the plan (right side labels).

```mermaid
flowchart LR
  none["none: apps locked"]
  trial["trial: full"]
  trialEnded["trial_ended: view only"]
  active["active: full"]
  pastDue["past_due: full for 7 days"]
  unpaid["unpaid: view only"]
  cancelSch["cancel_scheduled: full"]
  pauseSch["pause_scheduled: full"]
  paused["paused: view only"]
  ended["ended: view only"]
  archived["archived: staff read only, restorable (target)"]
  manual["manual grants: full, outside billing"]

  none ==>|start trial| trial
  none ==>|checkout| active
  none ==>|go live backfill: manual| manual
  manual ==>|staff hand the grant back to billing, SL-11| active
  none ==>|go live backfill: trial| trial
  trial ==>|trial end, no card| trialEnded
  trial ==>|checkout: Stripe trialing to trial end| active
  trialEnded ==>|checkout| active
  active ==>|payment fails| pastDue
  pastDue ==>|payment succeeds| active
  pastDue ==>|7 days pass| unpaid
  unpaid ==>|payment succeeds| active
  unpaid ==>|Stripe ends it| ended
  pastDue ==>|owner cancels: ends today| ended
  unpaid ==>|owner cancels: ends today| ended
  active ==>|owner cancels| cancelSch
  cancelSch ==>|owner undoes| active
  cancelSch ==>|period end| ended
  active ==>|owner pauses| pauseSch
  pauseSch ==>|pause starts| paused
  pauseSch ==>|owner undoes| active
  paused ==>|undo pause or resume| active
  ended ==>|new checkout| active
  ended ==>|retention end, target| archived
  trialEnded ==>|retention end, target| archived
```

Per app, inside an `active` plan:

```mermaid
flowchart LR
  absent["absent: locked, no data"]
  full["full"]
  viewOnly["view only"]
  locked["locked by staff"]
  archivedApp["archived: staff read only (target)"]

  absent ==>|add app or trial| full
  full ==>|remove app: at once| viewOnly
  viewOnly ==>|add app again| full
  full ==>|staff revoke| locked
  viewOnly ==>|staff revoke| locked
  locked ==>|staff grant or add app| full
  viewOnly ==>|retention end, target| archivedApp
  archivedApp ==>|add app again| full
  locked ==>|next Stripe sync while still billed: today, SL-9| full
```

### 2.5 Transitions and triggers

| Id     | Transition                                             | Trigger today                                                                                                                                                                                                               | Result today                                                                                                                                                                                   | Target differs                                                                                                                                                 |
| ------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TR-1   | Sign up                                                | Better Auth org create; public CRM sign up writes org rows directly (AF-40)                                                                                                                                                 | Phase `none`; every app locked                                                                                                                                                                 | One sign up path (AF-40)                                                                                                                                       |
| TR-2   | Start trial                                            | `startTrial` (`trial.ts:81`); 14 days, 30 with WMS (`trial.ts:96-97`; `catalog.ts:280-282`)                                                                                                                                 | `trialing` rows for the chosen apps (`trial.ts:118-129`)                                                                                                                                       | Same; activation steps of section 3.1 run                                                                                                                      |
| TR-3   | Change apps during a trial                             | `changeTrialProducts` (`trial.ts:175-220`)                                                                                                                                                                                  | A removed app becomes `canceled` now, so view only; it can be added back                                                                                                                       | Same as TR-8                                                                                                                                                   |
| TR-4   | Trial ends without a card                              | Time; no event                                                                                                                                                                                                              | View only, computed on read (`read.ts:194-195`)                                                                                                                                                | Same; trial reminders already run (`packages/billing/src/jobs/tick.ts:1-13`)                                                                                   |
| TR-5   | Buy (checkout)                                         | Stripe `checkout.session.completed`, `customer.subscription.created` (`packages/billing/src/server/webhook.ts:167-405`)                                                                                                     | `active` rows per subscription item (`sync.ts:380-400`); billing stamp bumped, so app caches drop within 60 s (`read.ts:11-20`, `:143-156`)                                                    | Same                                                                                                                                                           |
| TR-6   | Add an app mid term                                    | `applyPlanChange` (`packages/billing/src/server/changes.ts:327`); then the subscription update webhook                                                                                                                      | New `active` row, or the old `canceled` row set back to `active` (`sync.ts:380-400`)                                                                                                           | Same; plus activation (3.1)                                                                                                                                    |
| TR-7   | Payment fails                                          | `invoice.payment_failed`, `customer.subscription.updated` to `past_due` (`webhook.ts:167-405`)                                                                                                                              | Rows `past_due` with end = past due since (`sync.ts:360-377`); full for 7 days                                                                                                                 | Same                                                                                                                                                           |
| TR-8   | Remove an app mid term                                 | `applyPlanChange` (`changes.ts:327`); the sync marks `stripe` rows no longer on the subscription (`sync.ts:402-425`)                                                                                                        | Row `canceled` with period end now: view only at once, with credit (`SPEC.md:1116-1117`)                                                                                                       | View only plus removal steps (3.6): export offered, retention clock, jobs and webhooks stop                                                                    |
| TR-9   | Grace ends                                             | Time; no event                                                                                                                                                                                                              | View only for every app (`read.ts:196-198`)                                                                                                                                                    | Same                                                                                                                                                           |
| TR-10  | Payment recovers                                       | `invoice.paid`, subscription back to `active`                                                                                                                                                                               | Full again                                                                                                                                                                                     | Plus catch-up (3.5)                                                                                                                                            |
| TR-11  | Owner cancels                                          | `scheduleCancel` (`cancel.ts:191-235`)                                                                                                                                                                                      | Full until the period end                                                                                                                                                                      | Same; the cancel screen offers the export (LC-6)                                                                                                               |
| TR-11a | Owner cancels while `past_due` or `unpaid`             | `endNowWithOpenBill` (`cancel.ts:112`, called at `:199`)                                                                                                                                                                    | The plan ends today; the open bill is dropped; view only                                                                                                                                       | Same; export offered                                                                                                                                           |
| TR-12  | Owner undoes the cancel                                | `undoCancel` (`cancel.ts:237`)                                                                                                                                                                                              | Back to `active`                                                                                                                                                                               | Same                                                                                                                                                           |
| TR-13  | Plan ends                                              | `customer.subscription.deleted` (`webhook.ts:167-405`)                                                                                                                                                                      | Rows `canceled` with end = ended at: view only, no end date (`sync.ts:360-377`)                                                                                                                | View only until the retention end, then archived (LC-5)                                                                                                        |
| TR-14  | Pause, undo pause, resume                              | `pausePlan` (`cancel.ts:274`, monthly only `:281`); `undoPause` (`cancel.ts:338`); `customer.subscription.paused` and `resumed`                                                                                             | Paused: view only; undo or resume: full                                                                                                                                                        | Same; a pause does not start the retention clock                                                                                                               |
| TR-15  | Staff grant                                            | `grantModule` (`grant.ts:31`)                                                                                                                                                                                               | Row with source `manual`, full; the sync never overwrites a manual active row (`write.ts:49-52`), even after the org buys the app (SL-11)                                                      | Same, audited                                                                                                                                                  |
| TR-16  | Staff revoke                                           | `revokeModule` (`grant.ts:41`)                                                                                                                                                                                              | Row `canceled`, source `manual`: locked (`read.ts:200`), but only until the next Stripe sync if the app is still on the subscription (SL-9)                                                    | The revoke sticks until staff lift it; reserved for abuse or a customer request                                                                                |
| TR-17  | Re-add an app                                          | TR-6 on an app that has a `canceled` row                                                                                                                                                                                    | Same records come back at full; no import                                                                                                                                                      | Plus catch-up (3.5, LC-4)                                                                                                                                      |
| TR-18  | Delete the organization                                | Better Auth `/organization/delete`, mounted in all seven apps (`apps/*/src/app/api/auth/[...all]`); guarded only by a live row in `billing_subscriptions` (`packages/billing/src/server/auth-hooks.ts:355-361`, `:418-425`) | Any org without a live Stripe subscription can be deleted by its owner; foreign keys cascade and hard-delete app data; the WMS tenant schema is orphaned (SL-6). Fix in progress: F-120 (#234) | Now: refused for customers with a support message (F-120, #234). Target: soft close with export and a 30 day restore window, then a staff purge (LC-9)         |
| TR-19  | Checkout during a trial                                | `checkout.ts:81-85`                                                                                                                                                                                                         | Stripe subscription `trialing` to the trial end; apps left out keep `trial` rows, full to the trial end, then view only                                                                        | Same                                                                                                                                                           |
| TR-20  | Go-live backfill                                       | `packages/billing/scripts/backfill-lib.ts:1-14`, run once when the allow all switch goes                                                                                                                                    | Each org with no rows gets `manual` grants of every app or a `trial` of every app                                                                                                              | Owner picks the mode at go-live; with `manual`, buying a plan does not end the grants: the rules start only when staff hand each grant back to billing (SL-11) |
| TR-21  | Lower a plan quantity (seats, warehouses, Crew people) | `applyPlanChange` (`changes.ts:327`); checkout (`checkout.ts:106`, `:190`)                                                                                                                                                  | Refused below what is in use (`below_usage`); above it the decrease lands and becomes credit (3.9)                                                                                             | Same; nothing is removed or locked by a quantity                                                                                                               |

## 3. Effects of each transition

Each subsection compares today and the target for data, users, integrations, events in flight, scheduled jobs (crons),
outbound webhooks, search and the launcher.

### 3.1 Activation (TR-2, TR-5, TR-6): LIFE-01

| Aspect                | Today                                                                                                                                                                                                                                                                                                                                                                               | Target                                                                                 | Gap                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------- |
| Entitlement           | Row written by the sync or trial (`sync.ts:380-400`; `trial.ts:118-129`); caches drop by the billing stamp within 60 s (`read.ts:11-20`, `:143-156`)                                                                                                                                                                                                                                | Same                                                                                   | AF-01 in production |
| Default configuration | Per app and uneven: CRM builds a workspace at onboarding (`apps/crm/src/server/services/onboarding.ts:87`); Ledger makes defaults on first read (`apps/ledger/src/server/domain/setup.ts:99-109`); Crew on first use (`apps/crew/src/server/domain/settings.ts:48`); WMS needs an owner to provision the warehouse schema (`apps/wms/src/server/tenancy/provision.ts:1-15`, `:105`) | One activation hook per app in its manifest, run once by the platform (T-16 manifests) | None new; T-16      |
| Navigation            | Portal tile shows when access is not locked (`apps/portal/src/server/entitlements.ts:76-95`, `:88`); app switchers use full only (`apps/crew/src/server/entitlements.ts:73-85`)                                                                                                                                                                                                     | Nav entries resolved from the registry under CR-4                                      | AF-18               |
| Capability resolution | Each app reads sibling flags as full only (`apps/projects/src/server/entitlements.ts:48-59`; `apps/pulse/src/server/entitlements.ts:58-63`; `apps/ledger/src/server/entitlements.ts:71-76`)                                                                                                                                                                                         | `resolveCapabilities` under CR-4 (T-16)                                                | AF-18               |
| Onboarding            | Portal setup guide lists the apps on the plan (`apps/portal/src/server/onboarding.ts:80-91`)                                                                                                                                                                                                                                                                                        | Same, plus the new app's cross-app steps                                               | None                |
| Historical processing | Only some flows: Pulse keeps the last 119 days of Crew hours in step (`apps/pulse/src/server/domain/sync-crew.ts:39`); Crew wages copy once when Pulse is added (T-17 I-28); the others start from the next change or pull                                                                                                                                                          | Each flow states its backfill window (section 4.2)                                     | None new            |

### 3.2 Lapse to view only (TR-3, TR-4, TR-8, TR-9, TR-13, TR-14): LIFE-02, LIFE-03

These triggers all end in the same access level, so their effects are the same. TR-8 (remove one app) and TR-13 (plan
ends) also start the removal steps of 3.6.

| Aspect               | Today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Target                                                                                                    | Gap                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | -------------------- |
| Data                 | Kept. Rows are never deleted; "Nothing is deleted" (`docs/billing/SPEC.md:573-589`). Exceptions are housekeeping and trash: see the next rows                                                                                                                                                                                                                                                                                                                                                                | Kept (LIFE-03, LIFE-06)                                                                                   | SL-5                 |
| Housekeeping deletes | Pulse daily cleanup runs for every org whatever its access: old report runs, read notifications, sync runs, bridge events, activity older than 7 years (`apps/pulse/src/server/domain/cron.ts:118-137`). Ledger cleanup (`apps/ledger/src/server/domain/cron.ts:203-216`). Projects inbox retention (`apps/projects/src/server/integrations/events.ts:236-238`)                                                                                                                                              | Allowed at any level: logs and processed queues only, never business records                              | None                 |
| CRM trash            | Listing the trash purges items older than 30 days (`apps/crm/src/server/services/admin-trash.ts:227-228`, `:241-281`, `:283-288`; `admin-contracts.ts:332`). In view only the list still runs but restore is refused                                                                                                                                                                                                                                                                                         | The trash clock stops below full                                                                          | SL-5                 |
| Users                | Members keep their seats and sign in. Reads pass; writes get 402 `plan.read_only` (`apps/crm/src/server/api.ts:299-305`; `apps/projects/src/server/plan-gate.ts:26-30`; `apps/pulse/src/server/plan-gate.ts:27-31`; `apps/crew/src/server/plan-gate.ts:26-30`; `apps/ledger/src/server/plan-gate.ts:26-33`; `apps/wms/src/server/auth/entitlements.ts:113-124`)                                                                                                                                              | Same; `ViewOnlyGuard` in every shell                                                                      | AF-20 (Crew, Ledger) |
| Exports              | Work in view only: CRM board export (`apps/crm/src/app/api/v1/exports/route.ts:14-18`, `planRead`); WMS exports on the allowlist (`apps/wms/src/server/auth/entitlements.ts:85-104`); Ledger "everything" ZIP on a read gate (`apps/ledger/src/app/api/v1/export/everything.zip/route.ts:7-13`; `apps/ledger/src/server/http/api.ts:239`); Pulse and Crew export routes are GET (unverified per file)                                                                                                        | Same, plus one full export per app (LC-6)                                                                 | SL-7                 |
| Integrations         | Siblings read the app as off, because sibling flags are full only (AF-18). Integration panels hide instead of showing read only. Crew shows the sibling as "not on plan" (`apps/crew/src/server/integrations/sibling.ts:125-147`)                                                                                                                                                                                                                                                                            | Read capabilities stay on, write capabilities off (CR-4); section 4                                       | AF-18                |
| Events in flight     | Depends on the consumer (T-17): the Projects drain processes events without an access check (T-17 G-4); notes for Pulse wait, since the Pulse tick runs only at full (`apps/pulse/src/server/domain/cron.ts:57`); Ledger drains only at full (`apps/ledger/src/server/domain/cron.ts:76-80`) and parked rows go after 30 days (T-17 I-13)                                                                                                                                                                    | Consumer decides at delivery: locked skips, view only holds up to 30 days, full processes (T-17 D5, LC-1) | T-17 G-4, G-8        |
| Scheduled jobs       | Mixed; see 3.7                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Only at full, except housekeeping (LC-2)                                                                  | SL-1, SL-2, AF-23    |
| Outbound webhooks    | CRM keeps delivering queued board webhooks: the worker claims across all orgs and checks only that the hook is enabled and in the same org (`apps/crm/src/server/services/automations-webhooks-outbox.ts:168-187`, `:189-198`)                                                                                                                                                                                                                                                                               | Held below full, up to 30 days, then dropped with a note (LC-7)                                           | SL-3                 |
| Public links         | Ledger invoice and estimate links keep working in view only and stop when locked (`public-links.ts:83-85`; `apps/ledger/src/server/domain/estimate-links.ts:69`). A customer can still accept or decline an estimate (`apps/ledger/src/app/api/v1/public/estimates/[token]/answer/route.ts:24-53`). Crew kiosks keep taking punches (`apps/crew/src/server/domain/kiosk-public.ts:104`, `:609-610`) and agency links keep taking submissions (`apps/crew/src/server/domain/agency-public.ts:82`, `:180-225`) | Read links on; a customer's answer to a document already sent is recorded; devices stop below full (LC-7) | SL-4                 |
| Search               | Portal search keeps view only apps as sources (`apps/portal/src/app/api/search/route.ts:137`); in-app search is a read                                                                                                                                                                                                                                                                                                                                                                                       | Same; results open read only                                                                              | AF-10                |
| Launcher             | Portal home tile stays and opens the app; tiles have no badge; one plan line under the tagline says "View only" (`apps/portal/src/server/entitlements.ts:88`; `docs/billing/SPEC.md:802-808`). The app switcher shows a View only badge (`SPEC.md:800-801`)                                                                                                                                                                                                                                                  | Same; no upsell clutter (B 6)                                                                             | None                 |

### 3.3 Grace period (TR-7, TR-9)

Today the 7 day grace is computed on every read from the first failure date: `past_due` rows are full until
`pastDueSince + 7 days` (`read.ts:196-198`), and the Portal phase agrees (`plan-state.ts:256-259`). There is no event at
day 7, so nothing else happens at that moment; apps simply start refusing writes. A `past_due` row with no start date is
locked (`read.ts:197`), while the Portal phase for the same case is `unpaid`, which is view only (`plan-state.ts:258`).
The two layers disagree (SL-10); the target answer is view only, matching the phase and P14. The grace length is set
twice: `GRACE_DAYS` (`read.ts:30`) and `CATALOG.graceDays` (`catalog.ts:74`, `:92`); a change must move both, or one
must read the other. Target: the same behavior, with the length confirmed by the owner (OA-11).

### 3.4 Staff revoke to locked (TR-16)

Today `revokeModule` writes a `canceled` row with source `manual` (`grant.ts:41`), which `moduleAccess` reads as locked
(`read.ts:200`). People see the lock screen; API calls get 402 `entitlement.missing`
(`apps/crm/src/server/api.ts:289-298`); Ledger public links stop (`public-links.ts:85`); Crew kiosks and agency links
stop (`kiosk-public.ts:104`; `apps/crew/src/server/domain/agency-public.ts:82`). Data is kept. Background jobs that do
not check access still run (3.7). The revoke does not hold for an app still on the Stripe subscription: the next sync
writes it back to `active`, because the guard protects only manual rows that are active (`write.ts:52`; SL-9). Target:
the revoke sticks until staff lift it, every job is gated (LC-2) and the revoke is audited. F-124 (#240) makes the
revoke stick.

### 3.5 Recovery and re-adding an app (TR-10, TR-17)

Today the same rows come back to full with all records intact, since nothing was deleted. Nothing is imported. What
happens to work that the partner apps did meanwhile depends on the flow:

- Notes for Pulse written while Pulse was not full stay and are drained on the next tick (T-17 G-8; one per record).
- Pulse keeps Crew hours for the last 119 days in step (`sync-crew.ts:39`), so recent hours fill in.
- WMS writes no Ledger note while Ledger is not full (`apps/wms/src/server/ledger/bridge.ts:39-48`), so bills approved
  meanwhile need "Send to Ledger" again (unverified whether a catch-up list exists).
- Projects events that used their 5 tries stay unprocessed (T-17 G-6).

Target (LC-4): held deliveries younger than 30 days are processed; each flow backfills within its stated window
(section 4.2); the Connected apps screen shows what was skipped while the app was off, with a retry (T-17 D9).

### 3.6 Removal steps (TR-8, TR-13): LIFE-02 to LIFE-06

| Requirement                    | Today                                                                                                                                       | Target                                                                                                       | Gap          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------ |
| LIFE-02 disable new operations | Writes refused by every plan gate; some jobs and devices still write (3.7, SL-1, SL-2, SL-4)                                                | Every write path, job, device and outbound call checks full access                                           | SL-1 to SL-4 |
| LIFE-03 preserve history       | Records and links kept; siblings hide them (AF-18)                                                                                          | Siblings show them read only (CR-4); links keep pointing at the records                                      | AF-18        |
| LIFE-04 offer an export        | Per screen exports work in view only; only Ledger has one full export (`everything.zip/route.ts:6-13`). The removal flow does not offer one | Each app has "Export everything"; the remove and cancel screens and the confirmation email link to it (LC-6) | SL-7         |
| LIFE-05 contractual retention  | None. View only has no end; there is no retention date anywhere in `core.entitlements`                                                      | A retention end per removed app, set from the owner's policy (OA-09), shown on the billing screen            | SL-7         |
| LIFE-06 never auto delete      | Met for plan changes (rows never deleted). Two paths delete outside the plan: CRM trash on list (SL-5) and org delete (SL-6)                | No deletion by any lifecycle step; deletion only on a written customer request run by staff (LC-5, LC-9)     | SL-5, SL-6   |

### 3.7 Scheduled jobs by access level

| App      | Job                                                          | Checks access today                                                                                                                                                                                                              | Target (LC-2)          |
| -------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| WMS      | Scheduler tasks, every minute                                | Full only (`apps/wms/src/server/scheduler/index.ts:52-62`)                                                                                                                                                                       | Same                   |
| Projects | Event drain (CRM and WMS changes)                            | No (`apps/projects/src/app/api/v1/integrations/events/route.ts:60-100`; T-17 G-4); F-122 (#238) in progress                                                                                                                      | Full only              |
| Projects | Automation sweep                                             | Full only (`apps/projects/src/server/domain/automation-sweep.ts:291-294`)                                                                                                                                                        | Same                   |
| Projects | Program sweep: builds, charges, reminders, program events    | **No.** Cron runs it for every org with programs (`events/route.ts:84-90`; `programs/sweep.ts:63-65`), and reads start it too (`sweep.ts:360-376`; `apps/projects/src/app/api/v1/programs/route.ts:8`); F-122 (#238) in progress | Full only              |
| Projects | Notification emails                                          | No; sent for every org on each run (`events/route.ts:93`); F-122 (#238) in progress                                                                                                                                              | Full only              |
| Pulse    | Tick: jobs, alerts, repeating costs                          | Full only (`apps/pulse/src/server/domain/cron.ts:57`)                                                                                                                                                                            | Same                   |
| Pulse    | Scheduled reports                                            | Full only (`apps/pulse/src/app/api/v1/cron/reports/route.ts:39`)                                                                                                                                                                 | Same                   |
| Pulse    | Daily cleanup                                                | No; housekeeping only (`cron.ts:118-137`)                                                                                                                                                                                        | Allowed                |
| Crew     | Tick: attendance rollover, card expiry notices, sibling sync | **No** (`apps/crew/src/server/domain/cron.ts:32-100`, sync at `:77`; route `apps/crew/src/app/api/v1/cron/tick/route.ts:20-33`); F-122 (#238) in progress                                                                        | Full only              |
| Ledger   | Tick: drains, program invoices, sync                         | Full only (`apps/ledger/src/server/domain/cron.ts:76-80`)                                                                                                                                                                        | Same                   |
| Ledger   | Cleanup                                                      | Housekeeping (`cron.ts:203-216`)                                                                                                                                                                                                 | Allowed                |
| CRM      | Notification emails, Ledger past due scan                    | No (AF-23, fix in review F-109)                                                                                                                                                                                                  | Full only              |
| CRM      | Outbound webhook worker                                      | No (`automations-webhooks-outbox.ts:168-198`); started only by a new event, no cron (`:135-161`); F-122 (#238) holds deliveries below full                                                                                       | Full only, plus a cron |
| Portal   | Billing tick: emails, reminders, reconcile, every minute     | Not app scoped (`packages/billing/src/jobs/tick.ts:1-13`)                                                                                                                                                                        | Same                   |

### 3.8 New gaps found here

None of these is an AF finding yet. Severity uses the `CURRENT_STATE.md` scale.

| Id    | Sev    | Gap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Where                                                                                                                                                                                      |
| ----- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SL-1  | medium | The Projects program sweep has no plan check. The cron runs it for every org with programs, and any program page or GET starts it after the response. A view only or locked Projects org still gets schedule builds, settled charges, reminders and program events for Pulse and Ledger. Fix in progress: F-122 (#238)                                                                                                                                                                                                                                                                                                                                                   | `apps/projects/src/app/api/v1/integrations/events/route.ts:84-90`; `programs/sweep.ts:63-65`, `:360-376`; `apps/projects/src/app/api/v1/programs/route.ts:8`                               |
| SL-2  | medium | The Crew tick has no plan check. It runs the attendance rollover (writes), card expiry notices and the sibling sync for every workspace with sites. Fix in progress: F-122 (#238)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `apps/crew/src/server/domain/cron.ts:32-100`; `apps/crew/src/app/api/v1/cron/tick/route.ts:20-33`                                                                                          |
| SL-3  | low    | The CRM webhook worker delivers queued events to outside URLs with no CRM plan check, across all orgs. On Vercel it starts only when some org enqueues a new event, so one org's retries wait on another org's activity. Fix in progress for the plan check: F-122 (#238) holds deliveries below full; it adds no cron                                                                                                                                                                                                                                                                                                                                                   | `apps/crm/src/server/services/automations-webhooks-outbox.ts:135-161`, `:168-187`, `:189-198`; `apps/crm/vercel.json`                                                                      |
| SL-4  | medium | Crew kiosks take punches and agency links take submissions while Crew is view only: both lookups refuse only locked. This breaks LIFE-02 and, with OR-09, makes two places that accept time after Crew is removed. Fix in progress: F-122 (#238)                                                                                                                                                                                                                                                                                                                                                                                                                         | `apps/crew/src/server/domain/kiosk-public.ts:104`, `:124-125`, `:609-610`; `apps/crew/src/server/domain/agency-public.ts:82`, `:180-225`                                                   |
| SL-5  | low    | CRM trash hard-deletes items older than 30 days whenever the trash is listed, including in view only, where restore is refused. A lapsed org can lose deleted items it could not restore                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `apps/crm/src/server/services/admin-trash.ts:227-228`, `:241-281`, `:283-288`                                                                                                              |
| SL-6  | high   | An owner can call Better Auth `/organization/delete` in all seven apps whenever the org has no live Stripe subscription: during a trial, after a plan ends, with manual grants, or on a free org. The guard reads only `billing_subscriptions`; `disableOrganizationDeletion` is not set. Foreign keys to the org cascade (the fact check counted about 30 in CRM, 52 Projects, 47 Pulse, 54 Crew, 67 Ledger and 25 core; not recounted here), so Ledger invoices and Crew punches are hard-deleted. The WMS tenant schema is orphaned: only `core.wms_tenants` cascades. Fix in progress: F-120 (#234, customers cannot delete an org)                                  | `packages/billing/src/server/auth-hooks.ts:355-361`, `:418-425`; `apps/*/src/app/api/auth/[...all]`; `packages/db/src/schema/core/wms-tenants.ts:19`                                       |
| SL-7  | medium | Removal has no export step and no retention clock. Removing an app sets view only at once; only Ledger has a full export; nothing records how long data is kept                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `packages/billing/src/server/sync.ts:402-425`; `apps/ledger/src/app/api/v1/export/everything.zip/route.ts:6-13`                                                                            |
| SL-8  | low    | Crew keeps plan inputs and signals from a sibling that was removed: the sync skips siblings that are not connected, and only a sync deletes stale inputs. The screen effect is unverified                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `apps/crew/src/server/integrations/sync.ts:187`, `:544`, `:584`, `:678`                                                                                                                    |
| SL-9  | medium | A staff revoke does not stick. The sync's guard protects only rows that are `manual` and `active`, so the next Stripe sync turns a revoked app that is still on the subscription back to `active`. TR-16 "reserved for abuse" does not hold today. Fix in progress: F-124 (#240)                                                                                                                                                                                                                                                                                                                                                                                         | `packages/entitlements/src/write.ts:49-52`; `grant.ts:41`                                                                                                                                  |
| SL-10 | low    | A `past_due` row with no start date gives app access locked, while the plan phase for the same subscription is `unpaid` (view only). Target: view only. Fix in progress: F-124 (#240)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `packages/entitlements/src/read.ts:197`; `packages/billing/src/plan-state.ts:258`                                                                                                          |
| SL-11 | medium | Buying a plan does not end a manual grant. The sync skips a row that is `manual` and `active` and removes only `stripe` rows, so an org on go-live manual grants that buys a plan stays full after checkout, a failed payment and a cancel, and pays for apps whose access billing never governs. Today the only hand back is a staff revoke that the next Stripe sync overwrites (SL-9); F-124 (#240) adds `releaseModule`, which ends a manual grant so the next trial or billing write takes the row. Target: checkout hands back to billing the manual grants of the apps it buys, in the same sync and audited; grants of apps not bought stay until staff end them | `packages/entitlements/src/write.ts:49-52`; `packages/billing/src/server/sync.ts:402-425`; `packages/billing/src/server/sync.test.ts:366`; `packages/billing/scripts/backfill-lib.ts:1-14` |

**Closed by T-26 (LIFE-06).**

- **SL-5 (AF-66).** The CRM trash is never emptied below full access. `trashHoldUntil`
  (`apps/crm/src/server/services/admin-policy.ts`) holds it while CRM is view only or locked, and when the access read
  fails; `purgeExpiredTrash` deletes nothing while the hold is on. Back in full, the hold ends 7 days after the plan
  row last changed (`TRASH_RESTORE_WINDOW_DAYS`), so a returning organization always has a week to restore what it
  could not restore while away. The purge date each entry shows moves with the hold, so the Trash page keeps listing
  held entries. A renewal also moves the plan row, which only ever delays a purge. Deleting by hand stays a write, so
  the plan gate refuses it below full.
- **SL-6 (AF-67).** F-120 (#234) closed the customer path: Better Auth's delete endpoint is refused on every app. What
  was left is closed here. No runtime database role may delete or truncate `core.organization`
  (`deploy/tenant-guards/runtime.sql` revokes both and refuses to finish if a service login still can; the nightly
  isolation rehearsal tries it for every service). No application source deletes an organization:
  `packages/db/src/org-delete-paths.test.ts` reads every app and package and allows only tests and the two local
  seeds, each of which refuses production. Closing an organization stays a reviewed data fix run by a person
  (`docs/DEPLOYMENT.md`); the self-service soft close of LC-9 is not built.

### 3.9 Lowering a plan quantity (TR-21)

Seats, warehouses and Crew people are quantities on the plan, not apps, so lowering one never changes an access level.

| Quantity    | What is in use (the floor)                                                                                                                                   | Lowering it today                                                                                                                                                                                | Using more than the plan pays for                                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seats       | People plus open invites, `seatFloor` (`packages/billing/src/plan-state.ts:317`); Pulse and Ledger alone cover a fixed number of seats (`checkout.ts:54-63`) | Refused below the floor with `below_usage`, which asks to pick more seats or cancel an invite first (`belowUsageMessage`, `packages/billing/src/server/checkout.ts:39-53`; `changes.ts:106-108`) | A new invite or a paid role is refused with `seat_limit` (`checkSeatAvailable`, `packages/billing/src/server/usage.ts:148-178`); members already in stay |
| Warehouses  | Active warehouses in the org's WMS schema (`countWarehouses`, `usage.ts:56-73`)                                                                              | Refused below the count (`checkout.ts:64-67`)                                                                                                                                                    | A new warehouse is refused with `warehouse_limit` (`usage.ts:192-207`; `apps/wms/src/server/auth/plan.ts:199`, `:223`)                                   |
| Crew people | People on the floor today, temps included (`countPeopleOnFloor`, `usage.ts:84-108`); Crew charges for at least 5 (`usage.ts:219-220`)                        | Refused below the count (`checkout.ts:68-71`)                                                                                                                                                    | A new person on the floor is refused with `plan.people_limit` (`checkPeopleAvailable`, `usage.ts:213-227`; `apps/crew/src/server/plan.ts:74-87`)         |

The Portal plan picker starts at the floor (`apps/portal/src/features/billing/format.ts:153-158`), and a decrease that
lands becomes credit (`changes.ts:388-390`). So a lower quantity never removes a user, a warehouse, a person or a
record, and never makes an app view only: the customer frees the quantity first in each app (remove a member, cancel an
invite, deactivate a warehouse, end a person), under that app's own rules. With no live subscription, as in a trial
without a card, there is no limit (`usage.ts:129`, `:163`, `:199`, `:218`). Target: the same; it meets LIFE-02 and
LIFE-06. A quantity lowered outside the Portal (in the Stripe dashboard) below the floor is unverified: the limits
above would refuse only new additions.

### 3.10 Retention policy as built (T-26, ADR-022): LIFE-05, LIFE-06

ADR-022 replaced the 12 month recommendation of LC-5 and OA-09: retention is a configurable policy with a 90 day
recovery period, and nothing is deleted automatically until the owner approves a written policy. This is what the code
does.

**The policy table.** `core.retention_policies` (core migration `0065_core_retention_policies.sql`, mirrored in
`packages/db/src/schema/core/retention.ts`). One platform default row (no organization, 90 days) and rows that extend
it for one organization, for every app or one app, with a basis of `contract`, `regulation` or `legal_hold`. A row only
ever extends: the longest period that applies wins (`resolveRetentionTerms`), so a row below the default has no effect.
A legal hold removes the retention end while it is on. Staff write the table with the retention CLI; no app writes it,
and under the restricted database roles every runtime reads only its own organization's rows and the default
(`deploy/tenant-guards/runtime.sql`).

**The clock.** The recovery period of an app starts when the organization's access to it ended for good
(`accessEndedAt` in `packages/entitlements/src/retention.ts`):

| What happened                                   | Clock starts                                          |
| ----------------------------------------------- | ----------------------------------------------------- |
| The app was removed from the plan (TR-13)       | The moment of removal (the period end the sync wrote) |
| The plan ended (TR-8, TR-12)                    | The day the plan ended                                |
| The trial ended with nothing bought (TR-4)      | The trial's end                                       |
| Staff revoked the app (TR-16)                   | The revoke, also while the plan still bills the app   |
| Late payment, unpaid plan or pause (TR-7, TR-9) | Not started: an open plan still carries the app       |

The clock is derived from the entitlement row and the subscription row. Nothing is written when access ends, and any
write that gives full access again (a purchase, a new trial, a manual grant) ends the clock by itself.

**The retention end.** `endedAt` plus the recovery days. From that moment the app is reported as eligible
(`AppRetention.eligible`), and that is all that happens (ADR-022: "expiry only marks data as eligible and reports
it"):

- the app stays view only (LC-8); the retention end changes no access level;
- no row is changed or deleted; there is no purge job, and `core.retention_policies.purge_enabled` is held false by a
  CHECK until a later reviewed migration ships the approved policy;
- adding the app again restores full access with the same records (LC-4), before or after the retention end.

The archived state of LC-5 (read only to staff) is not built: ADR-022 keeps expired data visible to the customer as
view only until the written policy says otherwise.

**The eligibility report and the CLI.** Staff only, on a staff connection:

```bash
pnpm --filter @kitstak/entitlements retention report [eligible]
pnpm --filter @kitstak/entitlements retention show <org-slug or org id>
pnpm --filter @kitstak/entitlements retention set <org> <app|all> <days> <contract|regulation> [note]
pnpm --filter @kitstak/entitlements retention hold <org> <app|all> <on|off> [note]
pnpm --filter @kitstak/entitlements retention clear <org> <app|all>
```

`report` lists every app of every organization whose recovery period is running or over, soonest end first. It reads
only. `set` and `clear` refuse a row under a legal hold: the hold is lifted first. The platform default is not changed
from the CLI: it is an owner decision made in a reviewed migration.

**The billing screen (OA-14).** Portal Billing, "Your apps": an app with a running clock shows "Your data is kept until
at least Mar 1, 2027. Add CRM again to pick up where you left off." Past the end it shows "The recovery period ended on
Mar 1, 2027. Nothing has been deleted." (`packages/billing/src/retention-words.ts`). A legal hold is not named to the
customer; the line then gives no date. If the policy table cannot be read (the migration is not applied yet) no date is
shown, never a default that a contract may extend. People without the right to see billing do not see the line.

**Tests.** `packages/entitlements/src/retention.test.ts` (the rule) and `retention.db.test.ts` (real Postgres:
removal, the 90 days, expiry, view only, kept data, contract extension, legal hold, staff revoke, paused and unpaid
plans, restoration, purge refused by the database); `packages/billing/src/retention-words.test.ts` (the sentences, and
that the clock and the plan phase agree on what an open plan is).

**Owner steps.**

1. Approve the written retention and deletion policy (ADR-022). Until then purge stays off and the retention end only
   reports. Deletion on request stays a reviewed data fix run by a person (LC-5, OA-12).
2. Approve the terms of service text below, or replace it (OA-14). It is a draft written from ADR-022, not legal
   advice; the legal check of OA-09 and OA-12 (which laws set a minimum or a maximum) is still open.
3. Apply core migration 0065 to production with the usual backup (`docs/DEPLOYMENT.md`). Until then the billing screen
   shows no retention line.

**Draft terms of service section (OA-14), for the owner.**

> **Data retention and recovery.**
>
> 1. _Your data stays yours._ When you remove an app from your plan, when your plan or free trial ends, or when we end
>    your access to an app, we do not delete the data you created in it. The app becomes view only: you can still read
>    and export your data, and you cannot add or change it.
> 2. _Recovery period._ We keep that data for a recovery period of at least 90 days from the day your access to the
>    app ended. Your billing page shows the last day of the recovery period for each app. If you add the app again, you
>    pick up where you left off, with the same data.
> 3. _Longer periods._ The recovery period is longer where your written agreement with us says so, where a law or
>    regulation that applies to the data requires it, or while a legal hold applies. The longest period that applies is
>    the one we use.
> 4. _Late payments and pauses._ The recovery period does not run while your plan is open, including while a payment
>    is late or your plan is paused.
> 5. _After the recovery period._ The end of the recovery period does not delete your data by itself. We may delete
>    data after the recovery period only under our published data deletion policy, and only after we have told the
>    organization owner by email at least 30 days before. Until then your data remains available to export.
> 6. _Export._ You can export your data from each app at any time while your organization exists, including while the
>    app is view only.
> 7. _Deletion on request._ The organization owner can ask us in writing to delete the organization's data. We
>    confirm the request, offer a full export first, and complete the deletion within 30 days, except for records we
>    must keep by law.

Clause 5 names a 30 day notice and clause 7 a 30 day limit: both are proposals (OA-12) and wait for the owner.

### 3.11 Export before removal as built (T-26): LIFE-04

Every app has one download with everything the organization keeps in it. It is a GET, so the plan gate lets it
through while the app is view only and refuses it (402) only when the app is locked.

| App      | Route                               | Who may download                                                                               |
| -------- | ----------------------------------- | ---------------------------------------------------------------------------------------------- |
| CRM      | `GET /api/v1/export/everything.zip` | Org owner or admin with `data:export` who sees every board                                     |
| WMS      | `GET /api/exports/everything.zip`   | Admin with `settings.company_settings.update`, every warehouse and client, no data restriction |
| Projects | `GET /api/v1/export/everything.zip` | Org owner or admin who reaches every project and sees money everywhere                         |
| Pulse    | `GET /api/v1/export/everything.zip` | `export:run`; money columns follow the reader's sight                                          |
| Crew     | `GET /api/v1/export/everything.zip` | Crew owner or admin for every site; pay and private data follow the sight                      |
| Ledger   | `GET /api/v1/export/everything.zip` | `export:run`                                                                                   |

Where it is offered (`apps/portal/src/features/billing/data-export.ts`, `export-offer.tsx`):

- **Before removal.** The plan screen in change mode (where an app is removed) and the cancel screen list each app
  on the plan that still opens, with its "Export everything" link.
- **During the recovery period.** Billing home shows the link next to the retention end of each app that left the
  plan and is view only, and on every app of a plan that is ending, paused or over (`offersExport`).
- **By email.** The cancel and plan ended emails say where the export is
  (`packages/billing/src/emails/templates/plan.ts`).

Billing only links. Each app checks the session, the organization, the plan gate and the right. A locked app (a
staff revoke) refuses every read, so Billing shows no link there: support hands out that export (no self service path is built).

### 3.12 Activation as built (T-26): LIFE-01

What each app does when an organization that already exists gets the app.

| App      | Default configuration on activation                                                                                                                                                                                                                                                                                                 | Onboarding step                                                                                                                                                                                                                    |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal   | None needed                                                                                                                                                                                                                                                                                                                         | The setup guide lists the steps of each app on the plan                                                                                                                                                                            |
| CRM      | No write on open. "Set up your workspace" makes the default workspace once, under a lock (`default-workspace.ts`)                                                                                                                                                                                                                   | Guide card on Home; a person without the right is told to ask an admin                                                                                                                                                             |
| WMS      | Nothing is made when the app is added. An org owner or admin sets the warehouse up once (`provisionWarehouse`, `apps/wms/src/server/tenancy/provision.ts`); the starter seed makes them its only warehouse user                                                                                                                     | The setup screen (`/setup-warehouse`): the form for an owner or admin, "ask an owner or admin" for a member. After setup, a person with no warehouse profile gets "Ask an admin for warehouse access" (`first-activation.test.ts`) |
| Projects | None needed: a workspace works with no rows, and the first screens read without writing one (`first-activation.db.test.ts`)                                                                                                                                                                                                         | The Projects steps of the Portal guide                                                                                                                                                                                             |
| Pulse    | The first read by a person with a Pulse role makes the settings row, one "Main site", the General job type and twelve system alert rules, once (`loadSettings`, `apps/pulse/src/server/domain/settings.ts`). View only makes them too on a read; a locked org and a person with no role get nothing (`first-activation.db.test.ts`) | The Pulse steps of the Portal guide                                                                                                                                                                                                |
| Crew     | Settings and one "Main site" when a person who manages Crew first opens it and the claim cannot run (`ensureSetupOnOpen`, `roles.ts`)                                                                                                                                                                                               | Settings, Sites and areas                                                                                                                                                                                                          |
| Ledger   | Chart of accounts, terms, numbering and reminders on the first page, API call, action or agent call (`ensureLedgerSetup`)                                                                                                                                                                                                           | `/welcome`                                                                                                                                                                                                                         |

## 4. Standalone workflow matrix

### 4.1 Rules

1. **Partner absent or locked:** the capability is off and the host shows its fallback (FB). No empty panels, no
   upsell (B 6).
2. **Partner view only:** read capabilities stay on and show the partner's records read only; write capabilities are
   off, and links already made stay visible (CR-4 in `CAPABILITY_REGISTRY.md`). Today every app except Portal treats
   view only as absent (AF-18).
3. **Host view only:** the host's own writes stop, so its write capabilities stop whatever the partner's level.
4. **Events:** the consumer decides at delivery (T-17 D5, LC-1).
5. **No fallback rebuilds another app's engine** (FB-09). WMS gets a user list, not Crew's scheduling.

### 4.2 Fallback workflows (FB-01 to FB-09)

| Id    | Workflow                  | Partner          | Without the partner: today                                                                                                                                                                                                                          | Partner view only: target                        | Without the partner: target                             | Gap                                                            |
| ----- | ------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------- | -------------------------------------------------------------- |
| FB-01 | Project material planning | WMS              | Projects reads WMS kits and stock when WMS exists (`apps/projects/src/server/integrations/detect.ts:74-77`); manual material needs exist only as program variant costs (`apps/projects/src/server/domain/programs/variants.ts:43`); no reservations | Stock shown read only; no new reservation        | Manual material list on the project                     | Reservations do not exist (T-16 `projects.inventory.allocate`) |
| FB-02 | Project labor             | Crew             | Projects logs time by hand (T-17 I-19); Crew hours go to Pulse, not Projects (T-17 I-26)                                                                                                                                                            | Approved hours shown; no new pull                | Manual hours or file import                             | `projects.labor.track` does not exist                          |
| FB-03 | Customer onboarding       | CRM              | Customers made in WMS or Ledger (AF-02, AF-36); CRM links when present (T-17 I-07)                                                                                                                                                                  | Account links shown read only                    | Core customer creation through one Core service (RC-03) | AF-02, AF-36                                                   |
| FB-04 | WMS billing               | Ledger           | Charge export to Excel through `/api/exports` (`apps/wms/src/server/exports/providers/billing-reports.ts`; `apps/wms/src/app/api/exports/route.ts:1-24`); "Send to Ledger" says Ledger is not set up (`apps/wms/src/server/ledger/bridge.ts:91-92`) | Sent bills shown with their invoice; no new send | Same as today                                           | None                                                           |
| FB-05 | Employee assignment       | Crew             | WMS shows its own user names (T-17 I-29; `apps/wms/src/server/crew/crew-people.ts:1-7`)                                                                                                                                                             | Crew names shown; no new sync                    | WMS user list as the directory                          | None                                                           |
| FB-06 | Financial reporting       | Pulse            | Each app has its own reports; Pulse strips hidden (T-17 I-25)                                                                                                                                                                                       | Last Pulse figures shown, marked as of a date    | Each app's own reports                                  | AF-18                                                          |
| FB-07 | Quote conversion          | Projects, Ledger | CRM approves and exports quotes with integer totals in cents. Ledger pricing and creating a private project are optional.                                                                                                                           | Approved quote shown; no new project from it     | Export the approved quote (RC-06, OR-13)                | `crm.quotes.priced`, `crm.quotes.projects`                     |
| FB-08 | Order fulfillment         | CRM, Projects    | WMS takes orders by hand or by API (`apps/wms/src/app/api/orders`); links to CRM and Projects when present (T-17 I-09, I-16)                                                                                                                        | Linked records shown read only                   | Same as today                                           | None                                                           |
| FB-09 | No engine rebuilt         | All              | Held: WMS lists its users, not Crew schedules (T-17 I-29)                                                                                                                                                                                           | Same                                             | Same                                                    | None                                                           |

The brief's figure 6 example (remove Crew from WMS, Projects and Ledger) maps to: Crew becomes view only (TR-8);
approved hours already in Pulse stay (LIFE-03); Pulse reopens manual punches (OR-09, `CAPABILITY_REGISTRY.md` Crew
manifest); Crew kiosks stop (LC-7, today SL-4).

### 4.3 Per capability: onRemove and fallback

This fills the `onRemove` and fallback fields T-16 asks for (`CAPABILITY_REGISTRY.md` section 7), for all 46 cross-app
capabilities of its section 5.3. "Partner view only" follows CR-4. "Absent or locked" is the T-16 fallback, confirmed.
"Records already made" is what stays when either app is removed.

| Capability                        | Mode  | Partner view only                                                                                      | Partner absent or locked           | Records already made                                        |
| --------------------------------- | ----- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | ----------------------------------------------------------- |
| `crm.projects.tasks`              | write | Tasks shown; no new task                                                                               | Tab hidden                         | Tasks and links kept                                        |
| `crm.projects.programs`           | read  | Shown                                                                                                  | Tab hidden                         | Links kept                                                  |
| `crm.projects.deal_won`           | write | Recipe skipped (today, T-17 I-02)                                                                      | Nothing happens                    | Projects made earlier kept                                  |
| `crm.pulse.profit`                | read  | Shown, as of the last tick                                                                             | Tab hidden                         | None                                                        |
| `crm.ledger.balances`             | read  | Shown                                                                                                  | Not shown                          | None                                                        |
| `crm.wms.activity`                | read  | Shown                                                                                                  | Not shown                          | None                                                        |
| `crm.wms.client_link`             | read  | Link and peek shown                                                                                    | Identity only card                 | Link kept (T-16 G-2 for the check)                          |
| `crm.quotes.priced`               | write | Estimate shown; no new pricing                                                                         | Quote with a total, export (FB-07) | Estimates kept in Ledger                                    |
| `wms.crm.accounts`                | write | Link shown; no new link                                                                                | Not shown                          | Link kept                                                   |
| `wms.projects.tasks`              | write | Tasks shown; no new task                                                                               | Not shown                          | Tasks kept                                                  |
| `wms.pulse.profit`                | read  | Shown, as of the last tick                                                                             | Not shown                          | None                                                        |
| `wms.billing.to_ledger`           | write | Sent state shown; no new send                                                                          | Charge export (FB-04)              | Invoices kept in Ledger                                     |
| `wms.people.from_crew`            | read  | Shown, no new sync                                                                                     | WMS user list (FB-05)              | Names already shown on records kept                         |
| `wms.workorders.request`          | write | Requests shown; no new request accepted                                                                | Work orders made in WMS            | Work orders kept                                            |
| `projects.crm.deals`              | read  | Shown                                                                                                  | Customer association only          | Links kept                                                  |
| `projects.inventory.availability` | read  | Shown                                                                                                  | Manual material needs (FB-01)      | None                                                        |
| `projects.inventory.allocate`     | write | Reservations shown; no new one                                                                         | Manual material needs (FB-01)      | WMS releases them by its own rule (unverified, target only) |
| `projects.workorders.request`     | write | Linked orders shown; no new request                                                                    | Link a work order by hand          | Links kept                                                  |
| `projects.pulse.profit`           | read  | Shown, as of the last tick                                                                             | Estimated costs                    | None                                                        |
| `projects.crew.time_off`          | read  | Shown                                                                                                  | No marks                           | None                                                        |
| `projects.labor.track`            | read  | Shown                                                                                                  | Manual hours (FB-02)               | Hours kept                                                  |
| `projects.billing.generate`       | write | Drafts shown; no new draft                                                                             | Estimated costs                    | Invoices kept in Ledger                                     |
| `projects.profitability.full`     | read  | Shown with the parts available                                                                         | Estimated costs                    | None                                                        |
| `crm.quotes.projects`             | write | The approved quote stays in CRM. Conversion requires both apps to have full access.                    | Project made by hand               | Existing projects kept                                      |
| `pulse.crm.deals`                 | read  | Shown; no new jobs from deals                                                                          | Jobs entered by hand               | Jobs kept                                                   |
| `pulse.wms.jobs`                  | read  | Shown                                                                                                  | Jobs entered by hand               | Jobs and streams kept                                       |
| `pulse.projects.time`             | read  | Shown                                                                                                  | Manual log                         | Hours kept                                                  |
| `pulse.programs`                  | read  | Shown                                                                                                  | Entry hidden                       | Program jobs kept                                           |
| `pulse.labor.from_crew`           | read  | Crew hours shown; manual punches reopen (CR-4, I-26, LC-7)                                             | Manual and file punches (OR-09)    | Crew hours kept, still marked `source = 'crew'`             |
| `pulse.labor.from_crew.by_job`    | write | Shown; no new acceptance                                                                               | Supervisor accepts hours by hand   | Kept                                                        |
| `pulse.ledger.feed`               | read  | Shown                                                                                                  | Pulse own figures                  | Streams kept                                                |
| `crew.sites.from_wms`             | read  | Shown                                                                                                  | Crew own sites                     | Site links kept                                             |
| `crew.jobs.from_pulse`            | read  | Shown                                                                                                  | No job on the punch                | Job on old punches kept                                     |
| `crew.builds.from_projects`       | read  | Shown                                                                                                  | Plan from schedule only            | Kept, frozen: the sync skips a sibling that is off (SL-8)   |
| `crew.crm.won_deals`              | read  | Shown                                                                                                  | Not shown                          | Kept, frozen (SL-8)                                         |
| `crew.ledger.agency_check`        | read  | Shown                                                                                                  | Not shown                          | None                                                        |
| `ledger.crm.accounts`             | write | Link shown; no "Add from CRM"                                                                          | Customers typed in Ledger          | Customers kept                                              |
| `ledger.wms.bills`                | write | Drafts kept; no new draft                                                                              | WMS exports charges (FB-04)        | Invoices kept                                               |
| `ledger.wms.purchase_orders`      | read  | Match shown                                                                                            | Bills without PO match             | Matches kept                                                |
| `ledger.pulse.billing`            | write | Shown; no new draft from Pulse                                                                         | Invoices typed in Ledger           | Invoices kept                                               |
| `ledger.pulse.close`              | write | Ledger closes; Pulse month lock skipped                                                                | Ledger closes alone                | Locks already set kept                                      |
| `ledger.projects.tasks`           | write | Tasks shown; no new task                                                                               | Tasks kept in Ledger               | Tasks kept                                                  |
| `ledger.projects.programs`        | write | Drafts kept; no new period invoices                                                                    | Invoices typed in Ledger           | Invoices kept                                               |
| `ledger.crew.agency_hours`        | read  | Shown                                                                                                  | No comparison shown                | None                                                        |
| `ledger.crm.quote_to_invoice`     | write | Quotes approved before the lapse still arrive (LC-1); no new approvals, so no new invoices from quotes | Invoices typed in Ledger           | Invoices kept (target only, RC-06)                          |
| `ledger.crew.labor_cost`          | write | Hours approved before the lapse still arrive (LC-1); Crew approves no new hours in view only           | Labor cost entered by hand         | Labor cost entries kept (target only)                       |

### 4.4 Per flow (T-17 I-01 to I-38)

"Consumer view only, today" is almost always "as absent", because siblings read full only (AF-18). The publisher
column matters only when the publisher lapses: a view only publisher makes no new records, so it emits nothing new,
except where an ungated job writes (SL-1, SL-2).

| Flow | Consumer         | Consumer absent (today, T-17)                                                                                | Consumer view only: today                                                                                                                                                                                           | Consumer view only and locked: target                                                                                                                   |
| ---- | ---------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I-01 | Projects         | No row without the `pm` schema or a linked task                                                              | Processed anyway (T-17 G-4)                                                                                                                                                                                         | View only: held 30 days. Locked: skipped                                                                                                                |
| I-02 | Projects         | No row without an enabled recipe                                                                             | Recipe skipped                                                                                                                                                                                                      | Same as I-01                                                                                                                                            |
| I-03 | Pulse            | Note written and never drained (T-17 G-8)                                                                    | Note waits; drained when full again                                                                                                                                                                                 | Same as I-01                                                                                                                                            |
| I-04 | Projects         | No links, nothing to refresh                                                                                 | Cached title refreshed (link write)                                                                                                                                                                                 | Refresh allowed: it updates a cache, not a business record                                                                                              |
| I-05 | Crew             | Skipped                                                                                                      | Skipped                                                                                                                                                                                                             | View only Crew: no sync (LC-2)                                                                                                                          |
| I-06 | WMS              | Hidden                                                                                                       | Hidden                                                                                                                                                                                                              | View only: linked client shown; no new client                                                                                                           |
| I-07 | CRM, WMS, Ledger | Pickers hidden                                                                                               | Pickers hidden                                                                                                                                                                                                      | View only: links shown; no new link                                                                                                                     |
| I-08 | Ledger           | Picker not offered                                                                                           | Not offered                                                                                                                                                                                                         | Same                                                                                                                                                    |
| I-09 | Projects         | As I-01                                                                                                      | As I-01                                                                                                                                                                                                             | As I-01                                                                                                                                                 |
| I-10 | Projects         | Recipes skipped                                                                                              | Processed (T-17 G-4)                                                                                                                                                                                                | As I-01                                                                                                                                                 |
| I-11 | Pulse            | As I-03                                                                                                      | As I-03                                                                                                                                                                                                             | As I-01                                                                                                                                                 |
| I-12 | Pulse            | Pulse works without WMS numbers                                                                              | Not pulled (tick is full only)                                                                                                                                                                                      | View only Pulse: no pull; last figures shown                                                                                                            |
| I-13 | Ledger           | No note; "Send to Ledger" explains                                                                           | No note (WMS checks full Ledger); F-119 (#236) keeps change notes for a view only Ledger                                                                                                                            | Same; FB-04 export offered                                                                                                                              |
| I-14 | Ledger           | Match hidden                                                                                                 | Hidden                                                                                                                                                                                                              | View only WMS: match shown                                                                                                                              |
| I-15 | Core             | Not applicable                                                                                               | Not applicable                                                                                                                                                                                                      | Core masters never lapse                                                                                                                                |
| I-16 | Readers          | Each reader answers empty                                                                                    | Empty                                                                                                                                                                                                               | View only WMS: readers answer (read capability)                                                                                                         |
| I-17 | Projects         | Buttons hidden                                                                                               | Hidden                                                                                                                                                                                                              | View only Projects: tasks shown; no new task                                                                                                            |
| I-18 | Pulse            | As I-03                                                                                                      | As I-03; still emitted by the ungated sweep (SL-1)                                                                                                                                                                  | As I-01                                                                                                                                                 |
| I-19 | Pulse            | As I-03                                                                                                      | As I-03                                                                                                                                                                                                             | As I-01                                                                                                                                                 |
| I-20 | Ledger           | Nothing drafted                                                                                              | Nothing drafted (tick is full only)                                                                                                                                                                                 | Same; on return every missed period is drafted for review and listed on Connected apps (LC-4)                                                           |
| I-21 | Crew             | Skipped                                                                                                      | Skipped                                                                                                                                                                                                             | Same                                                                                                                                                    |
| I-22 | Readers          | Empty                                                                                                        | Empty                                                                                                                                                                                                               | View only Projects: shown                                                                                                                               |
| I-23 | Crew             | Skipped                                                                                                      | Skipped                                                                                                                                                                                                             | View only Pulse: read, no mirror write into Crew                                                                                                        |
| I-24 | Ledger           | Picker hidden                                                                                                | Hidden                                                                                                                                                                                                              | Same                                                                                                                                                    |
| I-25 | Readers          | Empty                                                                                                        | Empty                                                                                                                                                                                                               | View only Pulse: last figures shown                                                                                                                     |
| I-26 | Pulse            | Skipped; manual and file punches stay                                                                        | Skipped                                                                                                                                                                                                             | View only Crew: approved hours stay, no new pull; manual punches reopen (OR-09)                                                                         |
| I-27 | Ledger           | No comparison                                                                                                | None                                                                                                                                                                                                                | View only Crew: comparison shown                                                                                                                        |
| I-28 | Pulse            | Not offered                                                                                                  | Not offered                                                                                                                                                                                                         | Same                                                                                                                                                    |
| I-29 | WMS, Projects    | Own names                                                                                                    | Own names                                                                                                                                                                                                           | View only Crew: names shown, no sync                                                                                                                    |
| I-30 | Pulse            | No note                                                                                                      | No note                                                                                                                                                                                                             | As I-01                                                                                                                                                 |
| I-31 | Pulse            | Close runs without the Pulse step                                                                            | Same                                                                                                                                                                                                                | Same; the month lock is not forced on a view only Pulse                                                                                                 |
| I-32 | CRM              | Nothing about money                                                                                          | Nothing about money                                                                                                                                                                                                 | View only Ledger: balances shown; past due automations off                                                                                              |
| I-33 | Core             | Not applicable                                                                                               | Not applicable                                                                                                                                                                                                      | Same                                                                                                                                                    |
| I-34 | Every app        | Not applicable                                                                                               | Not applicable                                                                                                                                                                                                      | The webhook and stamp stay the single source of access                                                                                                  |
| I-35 | Projects         | With no Pulse installed the reads answer `{ available: false }` and no day is locked                         | Pulse view only or locked: the reads still answer, since they check the Pulse tables, not Pulse access (`packages/pulse-bridge/src/programs.ts:144-157`; `apps/projects/src/server/domain/programs/locks.ts:32-41`) | View only Pulse: reads stay on (CR-4), so its closed months stay locked in Projects. Locked Pulse: same, a closed month never reopens because of a plan |
| I-36 | Projects, Pulse  | Projects refuses the link when Pulse cannot answer (`apps/projects/src/server/domain/programs/links.ts:473`) | Projects can still link to a view only or locked Pulse's job: the server checks the job, not Pulse access (`links.ts:466-476`); Pulse copies the days at its next sync                                              | A new `bills_to` edge needs full access to both apps, because it makes Pulse write; edges already made stay and show read only                          |
| I-37 | Pulse, CRM       | Refused: "Pulse is not part of this workspace" (`apps/crm/src/server/services/pulse-bridge.ts:298-299`)      | Refused, since CRM reads the Pulse flag as full only (AF-18)                                                                                                                                                        | View only Pulse: links already made shown on the deal; no new link                                                                                      |
| I-38 | Portal billing   | Null usage when the WMS schema or `crew.people` is absent (`packages/billing/src/server/usage.ts:64`, `:96`) | Counted whatever the app's access                                                                                                                                                                                   | Same; a count matters only for an app on the paid plan (3.9)                                                                                            |

## 5. Decisions

Rules applied: meet LIFE-01 to LIFE-06 and FB-01 to FB-09; respect CR-4 (T-16), the T-17 event decisions and the T-15
ownership decisions; never lose a money or time record; change nothing a customer pays for.

### 5.1 Technical decisions

**LC-1: queued events when an app is removed.**

| Option | What                                                                                                | Cost   | Risk                                         |
| ------ | --------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------- |
| 1      | Drop every delivery for the removed app at once                                                     | Small  | A short lapse (failed card) loses events     |
| 2      | Keep them forever and process on return                                                             | Small  | Unbounded queues; stale effects months later |
| 3      | Consumer decides at delivery: locked skips, view only holds up to 30 days, full processes (T-17 D5) | Medium | Low; one rule for every consumer             |

**Recommended: option 3.** It covers the 7 day grace and a quick card fix without loss, and bounds the queue. Events a
removed publisher already wrote are still delivered to full consumers. Decided 2026-12-10 under autonomous execution,
pending owner review (OR-40).

**LC-2: background jobs and access level.**

| Option | What                                                                                                                            | Cost  | Risk                                     |
| ------ | ------------------------------------------------------------------------------------------------------------------------------- | ----- | ---------------------------------------- |
| 1      | Leave each job's check as it is                                                                                                 | None  | SL-1, SL-2, SL-3, AF-23 stay             |
| 2      | Jobs that create records, send mail or call outside URLs run only at full; housekeeping of the app's own logs runs at any level | Small | Low; matches WMS, Pulse and Ledger today |

**Recommended: option 2,** through one helper in `@kitstak/entitlements` that every cron fan out uses (T-05). Reads
started by a person never start a write job (SL-1). Decided 2026-12-10 under autonomous execution, pending owner review
(OR-41).

**LC-3: grace behavior.** Keep the computed grace: full access for `graceDays` after the first failure, then view only,
with no event at the boundary (`read.ts:196-198`). Options were an event at day 7, or locking at day 7. An event adds a
moving part for no new effect; locking breaks P14 ("never a wall"). The length is an owner question (OA-11 below).
Decided 2026-12-10 under autonomous execution, pending owner review (OR-42).

**LC-4: re-adding an app.**

| Option | What                                                                                                                            | Cost   | Risk                                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------- |
| 1      | Same records come back; nothing else (today)                                                                                    | None   | Gaps from the time off stay unseen      |
| 2      | Same records; held deliveries (30 days) processed; each flow backfills within its window; Connected apps lists what was skipped | Medium | Low                                     |
| 3      | Full replay of everything since removal                                                                                         | Large  | Old effects fire long after they matter |

**Recommended: option 2.** Configuration and links are kept, so the app starts where it stopped. Backfill windows: Crew
hours 119 days (today), the rest the next pull. Ledger program periods are never cut to one period: every period missed
while Ledger was off is drafted for review, never sent, and listed on Connected apps. Decided 2026-12-10 under autonomous
execution, pending owner review (OR-43).

**LC-5: what happens after the retention end.**

| Option | What                                                                                                                                            | Cost   | Risk                               |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------- |
| 1      | View only forever (today)                                                                                                                       | None   | No contractual retention (LIFE-05) |
| 2      | Delete at the retention end                                                                                                                     | Medium | Breaks LIFE-06                     |
| 3      | Archive: its own state, read only to staff and restorable; full export on the owner's request; deletion only on a written request, run by staff | Medium | Low; meets LIFE-05 and LIFE-06     |

**Recommended: option 3.** Until the owner sets a retention period (OA-09), option 1 stays in force, so nothing changes
for customers. Archived is not locked: it can be restored by re-adding the app. Deletion on request follows the
production rule in `CLAUDE.md`: a reviewed SQL file run by a person.
Decided 2026-12-10 under autonomous execution, pending owner review (OR-44).

**LC-6: the export on removal.** Each app gets one "Export everything" (a ZIP of CSV per list plus its files, as Ledger
has today), open at full, view only and archived, to owners and admins with the export right. The remove screen, the
cancel screen and the confirmation email link to it. Options were per screen exports only (today), or one Portal export
that reads every app's tables (breaks schema ownership). Decided 2026-12-10 under autonomous execution, pending owner
review (OR-45).

**LC-7: outbound calls, public links and devices below full.**

- Outbound webhooks: held while the app is not full, up to 30 days, then dropped with a line on the webhook's log.
  A cron drives the CRM worker so retries do not wait on other orgs (SL-3).
- Public read links (invoice, estimate): on in view only, off when locked (today).
- A customer's answer to a document already sent (estimate accept or decline) and a submission to a public form the
  org published (CRM and Projects forms): recorded in view only, because it is an outside person's act, not the org's,
  and dropping it loses their input. The org is told. Locked stops both, with a plain message to the person.
- Devices and agency links (Crew kiosk): off below full, with a plain message on the device (SL-4). Pulse manual
  punches reopen when Crew is not full (OR-09).

Options were "everything public stops at view only" (loses customer answers and breaks invoice links already sent) or
"everything keeps working" (breaks LIFE-02). Decided 2026-12-10 under autonomous execution, pending owner review
(OR-46).

**LC-8: a removed app is view only, never locked by a lifecycle step.** Locked stays for staff action and for apps
never bought. The rule covers the retention period; after it the app moves to archived (LC-5), which is a state of
its own, not locked. This is today's behavior (`sync.ts:402-425`) and CR-4's premise. Decided 2026-12-10 under autonomous
execution, pending owner review (OR-47).

**LC-9: organization deletion.** Now: F-120 (#234) refuses customer org deletion in every app, with a message to contact
support (SL-6). Target: a self-service close is a soft delete. The org is closed to members at once, the owner gets the
full export (LC-6), and a 30 day restore window starts; after it, staff run the purge with the reviewed procedure of
LC-5. LIFE-06 forbids deletion caused by a subscription ending. It does not forbid the owner's own decision to close,
carried out after a waiting period in which it can be undone. Options were to keep the paid plan guard only (SL-6), or
to close only through a written request to staff (safe but no self service). Decided 2026-12-10 by the coordinator
under autonomous execution, owner delegated, pending owner review (OR-48).

### 5.2 Owner actions

These are contract or pricing policy. Each has a recommendation; none is decided here.

| Id    | Question                                                                                                        | Recommendation                                                                                                                                                                                                                                          |
| ----- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OA-09 | Contractual retention: how long a removed app or ended plan keeps its data, and the purge age for archived data | 12 months of view only at no charge after removal or plan end, then archived (LC-5). Until set, view only with no end, as today. Keeping archived data forever may conflict with privacy storage limit rules; the owner picks a purge age (legal check) |
| OA-10 | Is view only free and unlimited during retention                                                                | Free during retention; no separate view only price                                                                                                                                                                                                      |
| OA-11 | Grace length after a failed payment                                                                             | Keep 7 days (`SPEC.md` P13). A change must move both `GRACE_DAYS` (`read.ts:30`) and `CATALOG.graceDays` (`catalog.ts:74`, `:92`)                                                                                                                       |
| OA-12 | Deletion on request: who may ask, how fast, what must be kept by law                                            | The org owner in writing; full export first; done within 30 days; keep records the law requires (legal check needed, unverified which laws)                                                                                                             |
| OA-13 | Re-adding an app inside retention                                                                               | A normal purchase with no restore fee                                                                                                                                                                                                                   |
| OA-14 | Terms of service wording for all of the above                                                                   | Add a data retention and deletion section that matches the chosen policy; show the retention end on the billing screen                                                                                                                                  |

## 6. Consequences for later tasks

**T-05 (one sibling access rule).** Implement CR-4 for siblings: view only partners power read capabilities (fixes
AF-18). Add the LC-2 helper for background jobs and use it in every cron fan out: Projects drain and program sweep
(SL-1, T-17 G-4), Crew tick (SL-2), CRM crons and webhook worker (AF-23, SL-3). Crew kiosk and agency lookups refuse
below full (SL-4). F-122 (#238) does SL-1 to SL-4 except the CRM webhook cron, and F-109 (#217) the CRM crons. A staff
revoke survives the Stripe sync (SL-9); a past due row with no date reads view only (SL-10); both are F-124 (#240).
Checkout hands back the manual grants of the apps it buys (SL-11). Each fix goes into every copy of the guard in the
same PR (`CLAUDE.md`).

**T-19 (configuration test matrix).** Add the access level of each app as a dimension: for each configuration, each app
at full, view only and locked. Assert, per row of section 4.3, the partner view only and absent behavior. Assert that no
job writes below full (3.7) and that exports work in view only (3.2).

**T-07 (the 64 configuration harness).** For each configuration, run the lifecycle transitions TR-8, TR-9, TR-13,
TR-16 and TR-17 against seeded data and check: no record deleted (LIFE-06), no write below full (LIFE-02), held events
processed on return (LC-1, LC-4), and the fallbacks of section 4.2 shown. Run with `ENTITLEMENTS_DEV_ALLOW_ALL` off.

**T-26 (removal: export and retention).** Retention is built as section 3.10 says (ADR-022). Build LC-6 (one export per app, linked from remove and cancel), the
retention end and the archived state of LC-5 once the owner answers the retention OA, the staff deletion procedure, and
the LC-9 soft close (export, 30 day restore window, staff purge) on top of F-120 (#234). Fix SL-5 (trash clock stops
below full) and SL-7.

## 7. Unverified

- Pulse and Crew export routes pass in view only: they are GET routes through `apiRoute`, not checked file by file.
- Whether WMS has a catch-up list for bills approved while Ledger was off (3.5).
- The screen effect of frozen Crew plan inputs (SL-8).
- How WMS would release reservations made by Projects (`projects.inventory.allocate` is target only).
- Which laws set a minimum retention for financial records, or a maximum for archived data (OA on deletion and
  retention).
- The per app counts of cascading foreign keys in SL-6 (taken from the fact check, not recounted).
