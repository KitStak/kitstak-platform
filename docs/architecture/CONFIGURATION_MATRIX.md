# Configuration test matrix: the 64 subscription configurations

[V-015](VERIFICATION.md#v-015-preview-isolation-and-order-permissions) adds 246 restricted-role read comparisons across two QA organizations and empty scope. These supplement the subscription matrix. Runtime login and write coverage remain open.

**Status: Live.** Roadmap task T-19 ([`ROADMAP.md`](ROADMAP.md) line 31). This file says what the configuration tests
must check: for every set of apps an organization can subscribe to, what each app's gate, navigation, direct URLs, APIs,
bridges, Portal search, launcher, crons and integration cards must do, and which roles, scopes and negative cases run
on top. T-07 builds the harness from it ([`ROADMAP.md`](ROADMAP.md) line 65). Requirements covered (ids in
[`TARGET.md`](TARGET.md)): CFG-01 to CFG-10 (lines 311 to 326) as the test design (section 3.7 maps each id to its checks), AZ-20 default deny (line 149), and the
test half of ACC-01 (line 361). The directive asks for "all 63 non-empty application subscription combinations and the
portal-only configuration" ([`DIRECTIVE.md`](DIRECTIVE.md) line 40) and accepts the work on "Successful automated
validation of all 64 subscription configurations" (line 738, again at line 802). The brief gives the generator and
the split between light tests on all 64 and full workflows on chosen sets ([`BRIEF.md`](BRIEF.md) section 13, lines
468 to 505).

## 1. How to read it

- **Code read at** branch `mike/t19-configuration-matrix`, commit `92fb1e06` (T-16 on top of the architecture
  baseline). Fixes in review are not in this tree (F-107, F-108, F-109, F-110, F-111, F-114, F-122 (#238), F-124
  (#240)). A row says where one of them changes the expected result. Capability counts follow T-16 as it stands on
  `mike/t16-capability-registry`.
- **Citations** are `path:line` from the repository root. A claim marked **(unverified)** was not confirmed in the code.
- **Configuration** C-00 to C-63: the app set as a bit mask over `MODULES` in its order, CRM 1, WMS 2, Projects 4,
  Pulse 8, Crew 16, Ledger 32 (`packages/entitlements/src/modules.ts:7-9`). C-00 is Portal only, C-63 is all six.
- **App state** per app: **F** full, **V** view only, **L** locked with its data kept, **A** absent (never had the app,
  no data). The code knows three levels, `full`, `read_only` and `locked` (`packages/entitlements/src/read.ts:187-205`).
  L and A are the same to the gate; they differ in what data could leak, so both are tested.
- **Expected results** use these words: **shown**, **read only** (shown, every write refused), **hidden** (not
  rendered, no upsell, [`BRIEF.md`](BRIEF.md) section 6), **locked screen** (the app's own locked page or redirect),
  **402**, **403**, **404**. Section 6 explains why a plan refusal is 402 and not 403.
- **Findings:** AF-n are in [`CURRENT_STATE.md`](CURRENT_STATE.md). G-n and CR-n are in
  [`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) (T-16). Mismatches are **M-1 to M-6** (section 3.5); M-1, M-2, M-3 and M-5 repeat T-18 findings SL-1, SL-2 and SL-4
  ([`SUBSCRIPTION_LIFECYCLE.md`](SUBSCRIPTION_LIFECYCLE.md)) and say so. LC-n are T-18 decisions in the same file.
- **Decisions** CM-1 to CM-11 in section 6 were made under autonomous execution and wait for owner review in
  [`OWNER_REVIEW.md`](OWNER_REVIEW.md).
- **Credentials:** the seeded logins and passwords are in `docs/billing/DEV.md:375-385`. This file names the users and
  never copies a password.

## 2. The configuration space

### 2.1 Size

- 6 apps give 2^6 = 64 app sets. By size: 1 Portal only, 6 single apps, 15 pairs, 20 sets of three, 15 of four, 6 of
  five, 1 of six (the brief's figure 8, [`BRIEF.md`](BRIEF.md) section 13; counted again for this file).
- Each app in a set can be F, V or L; an app outside the set is A. Counting all four states per app gives 4^6 = 4096
  state vectors. Counting the three levels the code knows gives 3^6 = 729.
- On top of that: the user's org role (owner, admin, member, viewer, guest, warehouse, billing,
  `packages/auth/src/access-control.ts:15-21`; `packages/pm-bridge/src/permissions.ts:11`), the user's app role in Pulse,
  Crew and Ledger, and data scope (WMS warehouses and clients, Crew sites, Projects private projects). Running every
  role on every state vector is out of reach and not needed (section 2.3).

### 2.2 Why not cut by equivalence classes alone

The obvious cut is to group app sets that switch on the same capabilities. It saves little:

- T-16 lists 46 cross-app capabilities ([`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) section 5.3, lines 540 to
  587): 35 built, 1 in review, 10 target. T-09 adds a 36th built capability for repeat checks. T-11 brings the count to 40 with shipment requests, two work order endpoints and estimate pricing. 45 need exactly two apps; one target capability, `projects.profitability.full`,
  needs four (Projects, WMS, Crew, Ledger).
- Every one of the 15 app pairs has at least one built capability (1 for CRM and Crew, up to 4 for CRM and Projects).
  So any two app sets with two or more apps switch on different capabilities. The only class larger than one set is the
  seven sets with no capability at all: Portal only and the six single apps. That is 58 classes for 64 sets.
- Those seven sets cannot merge either, because each tests a different app's standalone mode (CFG-05).

So the 64 app sets all run. The cut comes from arity instead.

### 2.3 The cut: arity

Each check in this file depends on a small number of app states:

| What is checked                                       | Depends on                                    | Arity |
| ----------------------------------------------------- | --------------------------------------------- | ----- |
| One app's gate, nav, direct URLs, API, crons, kiosks  | That app's state, and the user's role in it   | 1     |
| A cross-app capability (bridge, card, action)         | The states of the apps in its `requires` list | 2     |
| Portal tiles, switcher, search, Ask and setup guide   | Each app's state, filtered one app at a time  | 1     |
| `projects.profitability.full` (target, not built yet) | Projects, WMS, Crew, Ledger                   | 4     |

T-16 CR-4 resolves a capability from the lowest state over its `requires` list
([`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) CR-4, lines 640 to 657): a read capability is on, read only, when each
required app is at least view only; a write capability also needs full access to the app it writes. A capability that
needs two apps can only be wrong in a way that shows up for some pair of states of those two apps. So a test set that
contains every pair of states, for every pair of apps, reaches every state of every built capability. That set is a
**pairwise covering array** over 6 apps and 4 states: 15 app pairs times 16 state pairs is 240 pairs to cover. The array
in section 2.5 covers all 240 in 22 rows (built and checked by a script for this file; T-07 regenerates and checks it).

This is how the coverage holds without running 4096 vectors:

1. **Unit layer, exhaustive.** The pure functions (the access rule, the capability resolver, nav filters, the switcher,
   the setup guide, the plan badges) run on all 729 three-level vectors. Pure code makes this cheap (CM-1).
2. **API layer, all 64 sets at F** in CI; the release run adds the 22 pairwise rows and one view-only and one
   locked-with-data row per app. That is every app set once and every state pair once (CM-1, CM-2).
3. **Browser layer** on chosen sets: Portal only, the six single apps, all six, the six "all but one" sets and the five
   pairs with the most capabilities (CM-2).

When the four-app capability is built, its 3^4 = 81 vectors are added to the unit layer and one API row per
combination of its four apps at F and V (16 rows) is added to the release set. A strength-2 array does not cover it.

### 2.4 The CI set and the release set

| Layer   | CI set (every PR)                                                   | Release set (before each production release)                                       |
| ------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Unit    | 729 state vectors x every capability, nav filter and Portal surface | Same                                                                               |
| API     | 64 configurations: all 64 sets at F                                 | 98 configurations: all 64 sets at F + 22 pairwise rows + 6 V rows + 6 L rows       |
| Browser | 8 anchors: C-00, C-01, C-02, C-04, C-08, C-16, C-32, C-63           | 19: the 8 anchors + 6 "all but one" (C-31, C-47, C-55, C-59, C-61, C-62) + 5 pairs |
| Roles   | Section 4 role rows on C-63 at F, and on each app's single set at V | Section 4 role rows on every Browser configuration                                 |

The five pairs in the release Browser set are the pairs with the most built capabilities: CRM and Projects (C-05, 4),
CRM and WMS (C-03, 4), WMS and Ledger (C-34, 3), Pulse and Ledger (C-40, 4), Projects and Pulse (C-12, 3), counted from
the requires column of [`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) section 5.3. The "all but one" sets test what
every other app does when one app is missing, which is where a hidden dependency shows (MOD-02, R-1 in T-16).

The "6 V rows" put one app at V and the other five at F. They are the removal tests of LIFE-03 and MOD-06 for one app
at a time: removing an app from a plan makes it view only, never locked (T-18 LC-8; `packages/billing/src/server/sync.ts:402-425`
writes a `canceled` row with the period ending now). The "6 L rows" put one app at L with its data in place and the
other five at F. L is a staff revoke or an app never bought, not a removal; T-18 SL-9 notes a revoke does not stick
across the next Stripe sync today (F-124, #240, in review), so L rows use orgs with no subscription.

### 2.5 The pairwise rows

Columns in `MODULES` order. F full, V view only, L locked with data, A absent.

| Row  | CRM | WMS | Projects | Pulse | Crew | Ledger |
| ---- | --- | --- | -------- | ----- | ---- | ------ |
| P-01 | F   | F   | F        | F     | F    | L      |
| P-02 | F   | V   | V        | L     | A    | F      |
| P-03 | F   | L   | L        | A     | V    | A      |
| P-04 | F   | A   | A        | V     | L    | A      |
| P-05 | V   | F   | V        | V     | V    | V      |
| P-06 | V   | V   | F        | A     | L    | V      |
| P-07 | V   | L   | A        | L     | F    | V      |
| P-08 | V   | A   | L        | F     | A    | L      |
| P-09 | L   | F   | L        | L     | L    | L      |
| P-10 | L   | V   | A        | F     | V    | V      |
| P-11 | L   | L   | F        | V     | A    | L      |
| P-12 | L   | A   | V        | A     | F    | A      |
| P-13 | A   | F   | A        | A     | A    | L      |
| P-14 | A   | V   | L        | V     | F    | F      |
| P-15 | A   | L   | V        | F     | L    | V      |
| P-16 | A   | A   | F        | L     | V    | F      |
| P-17 | A   | F   | F        | F     | A    | A      |
| P-18 | L   | L   | A        | A     | L    | F      |
| P-19 | F   | A   | L        | A     | A    | V      |
| P-20 | V   | V   | L        | L     | L    | A      |
| P-21 | L   | V   | V        | V     | V    | L      |
| P-22 | V   | F   | A        | F     | A    | F      |

Rows P-01 to P-16 come from a 16-row orthogonal array over the field of four elements for the first five apps; the
Ledger column and rows P-17 to P-22 were added to cover the rest. Any pairwise array that covers all 240 pairs will do;
T-07 checks coverage in a unit test rather than trusting this table.

### 2.6 All 64 app sets

"Caps on" is the number of built cross-app capabilities whose required apps are all in the set, at F
([`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) section 5.3; the CRM WMS peek is counted as needing both).

| Id   | Apps                                    | Size | Caps on | Browser layer  |
| ---- | --------------------------------------- | ---- | ------- | -------------- |
| C-00 | Portal only                             | 0    | 0       | CI and release |
| C-01 | CRM                                     | 1    | 0       | CI and release |
| C-02 | WMS                                     | 1    | 0       | CI and release |
| C-03 | CRM, WMS                                | 2    | 4       | Release        |
| C-04 | Projects                                | 1    | 0       | CI and release |
| C-05 | CRM, Projects                           | 2    | 4       | Release        |
| C-06 | WMS, Projects                           | 2    | 4       | None           |
| C-07 | CRM, WMS, Projects                      | 3    | 12      | None           |
| C-08 | Pulse                                   | 1    | 0       | CI and release |
| C-09 | CRM, Pulse                              | 2    | 2       | None           |
| C-10 | WMS, Pulse                              | 2    | 2       | None           |
| C-11 | CRM, WMS, Pulse                         | 3    | 8       | None           |
| C-12 | Projects, Pulse                         | 2    | 3       | Release        |
| C-13 | CRM, Projects, Pulse                    | 3    | 9       | None           |
| C-14 | WMS, Projects, Pulse                    | 3    | 9       | None           |
| C-15 | CRM, WMS, Projects, Pulse               | 4    | 19      | None           |
| C-16 | Crew                                    | 1    | 0       | CI and release |
| C-17 | CRM, Crew                               | 2    | 1       | None           |
| C-18 | WMS, Crew                               | 2    | 2       | None           |
| C-19 | CRM, WMS, Crew                          | 3    | 7       | None           |
| C-20 | Projects, Crew                          | 2    | 2       | None           |
| C-21 | CRM, Projects, Crew                     | 3    | 7       | None           |
| C-22 | WMS, Projects, Crew                     | 3    | 8       | None           |
| C-23 | CRM, WMS, Projects, Crew                | 4    | 17      | None           |
| C-24 | Pulse, Crew                             | 2    | 2       | None           |
| C-25 | CRM, Pulse, Crew                        | 3    | 5       | None           |
| C-26 | WMS, Pulse, Crew                        | 3    | 6       | None           |
| C-27 | CRM, WMS, Pulse, Crew                   | 4    | 13      | None           |
| C-28 | Projects, Pulse, Crew                   | 3    | 7       | None           |
| C-29 | CRM, Projects, Pulse, Crew              | 4    | 14      | None           |
| C-30 | WMS, Projects, Pulse, Crew              | 4    | 15      | None           |
| C-31 | CRM, WMS, Projects, Pulse, Crew         | 5    | 26      | Release        |
| C-32 | Ledger                                  | 1    | 0       | CI and release |
| C-33 | CRM, Ledger                             | 2    | 3       | None           |
| C-34 | WMS, Ledger                             | 2    | 3       | Release        |
| C-35 | CRM, WMS, Ledger                        | 3    | 10      | None           |
| C-36 | Projects, Ledger                        | 2    | 2       | None           |
| C-37 | CRM, Projects, Ledger                   | 3    | 9       | None           |
| C-38 | WMS, Projects, Ledger                   | 3    | 9       | None           |
| C-39 | CRM, WMS, Projects, Ledger              | 4    | 20      | None           |
| C-40 | Pulse, Ledger                           | 2    | 4       | Release        |
| C-41 | CRM, Pulse, Ledger                      | 3    | 9       | None           |
| C-42 | WMS, Pulse, Ledger                      | 3    | 9       | None           |
| C-43 | CRM, WMS, Pulse, Ledger                 | 4    | 18      | None           |
| C-44 | Projects, Pulse, Ledger                 | 3    | 9       | None           |
| C-45 | CRM, Projects, Pulse, Ledger            | 4    | 18      | None           |
| C-46 | WMS, Projects, Pulse, Ledger            | 4    | 18      | None           |
| C-47 | CRM, WMS, Projects, Pulse, Ledger       | 5    | 31      | Release        |
| C-48 | Crew, Ledger                            | 2    | 2       | None           |
| C-49 | CRM, Crew, Ledger                       | 3    | 6       | None           |
| C-50 | WMS, Crew, Ledger                       | 3    | 7       | None           |
| C-51 | CRM, WMS, Crew, Ledger                  | 4    | 15      | None           |
| C-52 | Projects, Crew, Ledger                  | 3    | 6       | None           |
| C-53 | CRM, Projects, Crew, Ledger             | 4    | 14      | None           |
| C-54 | WMS, Projects, Crew, Ledger             | 4    | 15      | None           |
| C-55 | CRM, WMS, Projects, Crew, Ledger        | 5    | 27      | Release        |
| C-56 | Pulse, Crew, Ledger                     | 3    | 8       | None           |
| C-57 | CRM, Pulse, Crew, Ledger                | 4    | 14      | None           |
| C-58 | WMS, Pulse, Crew, Ledger                | 4    | 15      | None           |
| C-59 | CRM, WMS, Pulse, Crew, Ledger           | 5    | 25      | Release        |
| C-60 | Projects, Pulse, Crew, Ledger           | 4    | 15      | None           |
| C-61 | CRM, Projects, Pulse, Crew, Ledger      | 5    | 25      | Release        |
| C-62 | WMS, Projects, Pulse, Crew, Ledger      | 5    | 26      | Release        |
| C-63 | CRM, WMS, Projects, Pulse, Crew, Ledger | 6    | 40      | CI and release |

Every set runs in the unit and API layers on every PR. "Browser layer" says where it also runs in Playwright.

## 3. What each configuration must do

### 3.1 Equivalence classes

| Class                | Sets                                         | What it proves                                                                                      |
| -------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| K-0 Portal only      | C-00                                         | Portal works with no app: no tiles, no sources, setup and billing only (CFG-01, CFG-05)             |
| K-1 Standalone       | C-01, C-02, C-04, C-08, C-16, C-32           | Each app works alone, with no sibling card, no sibling nav entry and no sibling call (CFG-05)       |
| K-2 Pairs and more   | 50 sets of 2 to 5 apps not listed below      | Exactly the capabilities whose apps are all present are on (CFG-06, MOD-04)                         |
| K-5 All but one      | C-31, C-47, C-55, C-59, C-61, C-62           | Removing one app turns off only the capabilities that need it (MOD-02, MOD-06)                      |
| K-6 All six          | C-63                                         | Every built capability is on; the full workflows of section 5.2 run                                 |
| K-V and K-L overlays | The 22 pairwise rows and the 12 V and L rows | View only and locked behave as in 3.2 for the app, and as in 3.3 for every capability that needs it |

### 3.2 One app's own surfaces, by its state

The rule for every app X in every configuration. "Today" cites the code; "Gap" names the finding when today differs.

| Surface                      | F                     | V                                                                                                                                                          | L (data kept)     | A                 | Today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Gap                                                                                                                                     |
| ---------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Gate (app shell)             | shown                 | read only, view-only banner, write controls off                                                                                                            | locked screen     | locked screen     | Projects, Pulse, Crew, Ledger render `LockedFrame` in place (`apps/projects/src/app/(app)/layout.tsx:26`; `apps/pulse/src/app/(app)/layout.tsx:32`; `apps/crew/src/app/(app)/layout.tsx:20`; `apps/ledger/src/app/(app)/layout.tsx:20`). CRM redirects to `/[orgSlug]/locked` (`apps/crm/src/server/auth/session.ts:191-192`). WMS redirects to `/locked` (`apps/wms/src/server/shell/shell-props.ts:149`)                                                                                                                                                                                                                                                                                                                                                      | AF-20: no `ViewOnlyGuard` in Crew and Ledger                                                                                            |
| Own nav                      | shown                 | shown                                                                                                                                                      | hidden (no shell) | hidden (no shell) | The shell is replaced by the locked screen, so no nav renders (same lines)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | None                                                                                                                                    |
| Direct URL to any app page   | shown                 | read only                                                                                                                                                  | locked screen     | locked screen     | Same as the gate: the layout runs for every page. Ledger answers 404 for an unknown route (`apps/ledger/src/app/(app)/layout.tsx:31`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | None                                                                                                                                    |
| API read                     | 200                   | 200                                                                                                                                                        | 402               | 402               | Projects, Pulse, Crew, Ledger throw `NOT_ENTITLED` when locked (`apps/projects/src/server/plan-gate.ts:26-29`; `apps/pulse/src/server/plan-gate.ts:27-30`; `apps/crew/src/server/plan-gate.ts:26-29`; `apps/ledger/src/server/plan-gate.ts:26-32`), mapped to 402 (`packages/auth/src/domain-errors.ts:12-23`). CRM 402 `entitlement.missing` (`apps/crm/src/server/api.ts:288-303`; `apps/crm/src/server/plan-gate.ts:13-14`). WMS 402 `ENTITLEMENT_MISSING` (`apps/wms/src/server/auth/entitlements.ts:113-124`; `apps/wms/src/server/api/errors.ts:49-50`)                                                                                                                                                                                                   | None                                                                                                                                    |
| API write                    | 2xx                   | 402 read only                                                                                                                                              | 402               | 402               | Same gates throw `plan.read_only` on a write when view only; WMS `PLAN_READ_ONLY` with a fixed list of writes allowed in view only (`apps/wms/src/server/auth/entitlements.ts:90-104`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | None                                                                                                                                    |
| Platform API token           | as API read and write | as API read and write                                                                                                                                      | 402               | 402               | Agent endpoints call `assertPlanAllows` (`apps/projects/src/server/agent/endpoint.ts:32`; `apps/pulse/src/server/agent/endpoint.ts:35`; `apps/crew/src/server/agent/endpoint.ts:36`; `apps/ledger/src/server/agent/endpoint.ts:37`); CRM handles platform tokens in `withApi` (`apps/crm/src/server/api.ts:67-68`, `:333`). WMS has no platform token (`packages/db/src/schema/core/api-tokens.ts:11-12`)                                                                                                                                                                                                                                                                                                                                                       | None                                                                                                                                    |
| Crons and background writers | run                   | no writes, no mail; housekeeping of the app's own logs only (T-18 LC-2)                                                                                    | housekeeping only | housekeeping only | WMS scheduler full only (`apps/wms/src/server/scheduler/index.ts:55-60`); Pulse full only (`apps/pulse/src/server/domain/cron.ts:57`); Ledger full only (`apps/ledger/src/server/domain/cron.ts:76-78`); Projects automation sweep full only (`apps/projects/src/server/domain/automation-sweep.ts:293-294`). The Projects event drain checks full access only before deal won recipes (`apps/projects/src/server/integrations/events.ts:93-95`); `drainIntegrationEvents` claims and processes every other event with no access check (`events.ts:199-212`; cron at `apps/projects/src/app/api/v1/integrations/events/route.ts:81`; T-17 G-4). Projects notification mail has no plan check (`apps/projects/src/server/domain/notification-emails.ts:122-160`) | AF-23 (CRM); M-1 (Crew, same as SL-2); M-2 (Projects programs, mail and event drain; SL-1 and T-17 G-4); F-122 (#238) fixes M-1 and M-2 |
| Kiosk and public links       | work                  | public read links on; a customer's own answer (estimate accept or decline, form submission) recorded; kiosks, devices and agency links refused (T-18 LC-7) | refused, 402      | refused, 402      | Pulse devices treat view only as locked (`apps/pulse/src/server/domain/devices.ts:304`). Ledger invoice and estimate links read in view only (`apps/ledger/src/server/domain/public-links.ts:83-85`) and record the estimate answer (`apps/ledger/src/server/domain/estimate-links.ts:69`, `:177-197`), as LC-7 wants. CRM and Projects public forms refuse below full with 403 (`apps/crm/src/server/services/board-views-forms.ts:185-186`; `apps/projects/src/server/domain/forms.ts:315-316`)                                                                                                                                                                                                                                                               | M-3 and M-5 (Crew kiosk and agency, same as SL-4); X-1 and X-2 (forms)                                                                  |
| Exempt paths                 | answer                | answer                                                                                                                                                     | answer            | answer            | WMS exempts health, cron tick and bootstrap (`apps/wms/src/server/auth/entitlements.ts:35`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | None                                                                                                                                    |

The rule for view only: the billing spec refuses every write by the org in view only (`docs/billing/SPEC.md:787-796`)
and the contract treats a path that cannot be made view only safely as locked (`docs/billing/CONTRACTS.md:2267`).
T-18 settles the edges: jobs that create records, send mail or call out run only at full, housekeeping of an app's own
logs runs at any level (LC-2); public read links stay on in view only and a customer's own answer is recorded, because
it is the customer's act, while devices and agency links stop (LC-7).

### 3.3 Cross-app capabilities, by the states of the required apps

For each capability in [`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) section 5.3, with consumer app C and provider
app P (CR-4):

| C state | P state | Integration card in C               | Bridge read from C        | Cross-app write from C | Sibling-dependent nav entry in C |
| ------- | ------- | ----------------------------------- | ------------------------- | ---------------------- | -------------------------------- |
| F       | F       | shown                               | 200                       | 2xx                    | shown                            |
| F       | V       | read only (history and links shown) | 200                       | 402 if it writes P     | shown                            |
| F       | L or A  | hidden; standalone fallback shown   | not called; 402 if forced | not offered            | hidden                           |
| V       | F or V  | read only                           | 200                       | 402 (C is view only)   | shown                            |
| V       | L or A  | hidden                              | not called                | not offered            | hidden                           |
| L or A  | any     | C shows its locked screen (3.2)     | 402                       | 402                    | hidden                           |

A forced bridge read with the provider off answers 402, as every plan refusal does (CM-3). T-20's refusal order agrees:
step 4 answers 404 for a page of a capability that is off and 402 for a bridge read when the provider app is off
([`PERMISSION_REGISTRY.md`](PERMISSION_REGISTRY.md) section 5.1, step 4).

Today, against that table:

- **Every app follows CR-4** (F-127, T-05): on main in every app since 2026-12-12 (#255 to #276), needs retest, with
  the follow-ups in `docs/MASTER_FIX_LIST.md` under F-127. A sibling read goes through `siblingLevel` in
  `@kitstak/entitlements` with the `read` use, so a view only provider shows read only with its link and setup actions
  hidden; pickers, prefill, syncs and jobs keep the `write` use, full access only. Portal uses "not locked"
  (`apps/portal/src/server/entitlements.ts:88`).
- **Pulse's Ledger feed and Programs follow CR-4 too** (OR-100): the Ledger card on Connected apps and the Programs
  page and menu use the `read` use, so a view only provider shows them read only (no Sync now, no Track in Pulse). The
  program sync, the Ledger sync and the switch for Pulse's own repeating costs (`ledgerMakesRepeats`) keep `write`; the
  matrix probes the last two as `cap:pulse.programs#write` and `cap:pulse.ledger.feed#write`. The matrix has no known
  failures since.
- **The WMS bill's Ledger line follows CR-4 too** (F-127 follow-up): the line uses the `read` use, so a view only
  Ledger shows it read only with no "Send to Ledger"; the send keeps `write` and the server refuses it below full
  access (OR-103). The matrix probes both as `cap:wms.billing.to_ledger` and `cap:wms.billing.to_ledger#write`.
- **Gates checked by the matrix** (from T-16): Projects detects WMS and CRM (`apps/projects/src/server/integrations/detect.ts:77`,
  `:92`); Crew reads sibling states (`apps/crew/src/server/integrations/sibling.ts:125-147`, Ledger at `:156`); Pulse
  checks entitlement and installed tables (`apps/pulse/src/server/integrations/detect.ts:1-50`); CRM WMS activity checks
  WMS (`apps/crm/src/server/services/wms-activity.ts:417`); Ledger checks CRM readiness
  (`apps/ledger/src/server/domain/crm-accounts.ts:58`).
- **G-2 is a negative case:** the CRM account card reads WMS orders and stock with no WMS check
  (`apps/crm/src/server/services/wms-link.ts:55-57`). With WMS at L the card must show no WMS counts.
- **Sibling-dependent nav:** Pulse nav entries with `requires: 'programs'` (`apps/pulse/src/lib/nav.ts:48`, `:88`,
  filtered in `navFor` at `:229-237`) show only when Projects programs are ready
  (`apps/pulse/src/server/integrations/programs.ts:63-79`). The Projects sidebar shows Floor today only when programs
  are running (`apps/projects/src/features/shell/sidebar.tsx:275-283`). No other app's nav has a sibling-dependent
  entry: CRM, WMS, Crew (`apps/crew/src/lib/nav.ts:191`) and Ledger (`apps/ledger/src/lib/nav.ts:216-221`) filter on the
  user's rights only. Connected-apps settings pages are in Crew (`apps/crew/src/lib/nav.ts:170`) and Pulse
  (`apps/pulse/src/lib/nav.ts:468`); they list each sibling with its state and must follow the table above.

### 3.4 Portal surfaces, by configuration

| Surface                  | Expected                                                                                                                                  | Today                                                                                                                                                                                                                                                                                                                                         | Gap             |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Launcher tiles           | One tile per app at F or V that the user may open (org role and app role); none for L and A; live numbers only for users who may see them | Tiles filtered by "not locked" and by the warehouse-only role (`apps/portal/src/app/(app)/page.tsx:241-251`; `apps/portal/src/server/entitlements.ts:76-95`). App role `none` is not checked, and the Crew and Projects tiles show org-wide live counts whatever the user's app role (`apps/portal/src/app/(app)/page.tsx:70-73`, `:228-235`) | M-4             |
| Tile badge               | Trial, Active, Payment due, View only, Included, from the plan state                                                                      | `planBadgeFor` (`packages/billing/src/plan-state.ts:1023-1032`); under allow-all every tile shows Included (`apps/portal/src/server/entitlements.ts:70-73`)                                                                                                                                                                                   | AF-01, AF-06    |
| "Add more" apps          | Lists apps not in the plan; never shown to warehouse-only users                                                                           | `apps/portal/src/app/(app)/page.tsx:264`                                                                                                                                                                                                                                                                                                      | None            |
| C-00 Portal only         | No tiles; the empty state points to the plan                                                                                              | `NoAppsOnPlan` (`apps/portal/src/app/(app)/page.tsx:114`, `:270`)                                                                                                                                                                                                                                                                             | None            |
| App switcher (every app) | Same list as the tiles; V opens                                                                                                           | `canOpenApp` (`packages/ui/src/app-switcher/model.ts:123-133`), view only opens (`packages/ui/src/app-switcher/app-switcher.test.ts:60`). Whether every app passes plan badges to it **(unverified)**                                                                                                                                         | M-4 applies too |
| Global search            | One source per app at F or V; none for L and A; none when the user's app role is `none`                                                   | Sources come from entitled modules (`apps/portal/src/app/api/search/route.ts:137`; `apps/portal/src/server/search/run.ts:69-92`); Crew, Ledger and Pulse return nothing for role `none` (`apps/portal/src/server/search/sources/crew.ts:33`; `ledger.ts:126`; `pulse.ts:43`)                                                                  | AF-10           |
| Search hints             | Same rule as search                                                                                                                       | Reads `pulse.clients` with only a table probe, and `core.customers`, with no entitlement, role or scope check (`apps/portal/src/server/search-hints.ts:23-45`, `:34`). Scoped to the org                                                                                                                                                      | M-6             |
| Ask                      | Pulse and Ledger answers only when that app is at F or V and the user may see money                                                       | `hasPulse` and `hasLedger` from entitled (`apps/portal/src/app/api/ask/route.ts:98-99`); "no access" answers (`apps/portal/src/server/ask/overhead.ts:106`, `:131`)                                                                                                                                                                           | None            |
| Setup guide              | Steps for apps in the plan or granted by hand                                                                                             | `chosenProducts` (`apps/portal/src/server/onboarding.ts:79-91`); WMS steps only for the platform org or a real WMS row                                                                                                                                                                                                                        | None            |
| Billing-only role        | Billing page only                                                                                                                         | Redirect to `/billing` (`apps/portal/src/app/(app)/page.tsx:172`)                                                                                                                                                                                                                                                                             | None            |

### 3.5 Mismatches found here

Not yet recorded as AF findings. M-1, M-2, M-3 and M-5 are the same as T-18 SL items and are counted there; only M-4
and M-6 are new here. T-07 turns each into a failing test with the fix id once the fix list has one.

| Id  | Sev    | Mismatch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Where                                                                                                                                                                                                                                                                                                                                                                                                                              | Req              |
| --- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| M-1 | medium | Same as SL-2. The Crew cron runs the attendance rollover, certificate notices and connected-apps sync for every org with sites, with no Crew access check. An org that dropped Crew keeps getting writes and mail. Fix in progress: F-122 (#238)                                                                                                                                                                                                                                                                                                                                                                                        | `apps/crew/src/server/domain/cron.ts:32-89`; compare `apps/crew/src/server/plan-gate.ts:2-4`                                                                                                                                                                                                                                                                                                                                       | MOD-06, LIFE-03  |
| M-2 | medium | Same as SL-1. The program sweep (schedule generation, due charges, reminders) has no Projects access check. The heartbeat runs it for every org with live programs, and program pages and the programs GET start it after the response, so a read starts writes. The heartbeat's notification mail has no plan check either, and neither has the event drain: it checks full access only before deal won recipes and claims every other event (status automations, task automations, assignee notices) for a view only or locked org (T-17 G-4). The automation sweep beside them checks for full access. Fix in progress: F-122 (#238) | `apps/projects/src/app/api/v1/integrations/events/route.ts:84-89`; `apps/projects/src/server/domain/programs/sweep.ts:63-67`, `:360`; `apps/projects/src/app/(app)/programs/[key]/layout.tsx:67`; `apps/projects/src/app/api/v1/programs/route.ts:8`; `apps/projects/src/server/domain/notification-emails.ts:122-160`; `apps/projects/src/server/integrations/events.ts:93-95`, `:199-212`; compare `automation-sweep.ts:293-294` | MOD-06, LIFE-03  |
| M-3 | medium | Same as SL-4 (kiosk half). The Crew kiosk refuses only when Crew is locked, so a view-only org keeps writing punches. The spec refuses every write in view only, and the Crew plan gate says the same                                                                                                                                                                                                                                                                                                                                                                                                                                   | `apps/crew/src/server/domain/kiosk-public.ts:104`; `docs/billing/SPEC.md:787-796` (section 9.4); `apps/crew/src/server/plan-gate.ts:2-4`                                                                                                                                                                                                                                                                                           | LIFE-03, CFG-08  |
| M-4 | medium | The Portal launcher shows a tile for an app where the user's app role is `none`; the app then shows its no-access screen. The Crew and Projects tiles also show org-wide live counts to those users. CFG-01 asks for only entitled and authorized apps, and Portal search already hides those sources                                                                                                                                                                                                                                                                                                                                   | `apps/portal/src/app/(app)/page.tsx:241-251`, `:70-73`, `:228-235`; compare `apps/pulse/src/app/(app)/layout.tsx:33-38` and `apps/pulse/src/lib/permissions.ts:146-154` (a member gets the workspace default, `none` unless changed)                                                                                                                                                                                               | CFG-01, AZ-20    |
| M-5 | low    | Same as SL-4 (agency half). The Crew agency link refuses only when locked, so an agency can submit rows while Crew is view only. The Ledger estimate answer, which also refuses only when locked, is not a mismatch: LC-7 records a customer's own answer in view only                                                                                                                                                                                                                                                                                                                                                                  | `apps/crew/src/server/domain/agency-public.ts:82`, `:180`; compare `apps/ledger/src/server/domain/estimate-links.ts:69`                                                                                                                                                                                                                                                                                                            | LIFE-02, LIFE-03 |
| M-6 | low    | Portal search hints read `pulse.clients` and `core.customers` names for any signed-in member of the org, whatever the Pulse state, the user's app roles and the user's scope. The names stay within the org                                                                                                                                                                                                                                                                                                                                                                                                                             | `apps/portal/src/server/search-hints.ts:23-45`, `:34`                                                                                                                                                                                                                                                                                                                                                                              | CFG-07, AZ-20    |

Already recorded, and checked by the matrix as known failures: AF-01 and AF-06 (allow-all), AF-10 (search re-implements
authorization), AF-14 (module list redefined by five runners), AF-18 (view-only sibling hides integrations), AF-20
(no view-only guard in Crew and Ledger), AF-21 (no e2e step in CI), AF-23 (CRM crons), AF-26 (WMS scope fallback), G-2
(CRM WMS peek), T-17 G-4 (the Projects event drain runs below full; F-122, #238).

### 3.6 Responses T-07 changes

CM-3 sets 402 for every plan refusal. Three places answer 403 for a plan refusal today; WMS `PLAN_SEAT_LIMIT` and
Crew `plan.people_limit` are already 402 (`apps/wms/src/server/api/errors.ts:52`; `apps/crew/src/server/errors.ts:13`).
T-07 changes these, each pinned by an API-layer test:

| Id  | Today                                                                                                                                                                                                       | Target                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| X-1 | CRM public form submit throws `ForbiddenError` with reason `plan` below full, which is 403 (`apps/crm/src/server/services/board-views-forms.ts:185-186`; `apps/crm/src/server/http/errors.ts:12`, `:82-85`) | At L or A: 402. At V: the submission is recorded (LC-7) |
| X-2 | Projects public form answer throws `FORBIDDEN` below full, which is 403 (`apps/projects/src/server/domain/forms.ts:315-316`; `packages/auth/src/domain-errors.ts:14`)                                       | At L or A: 402. At V: the answer is recorded (LC-7)     |
| X-3 | CRM seat limit throws `ForbiddenError` with code `SEAT_LIMIT_REACHED`, which is 403 (`apps/crm/src/server/services/seat-limit.ts:70-77`)                                                                    | 402, like WMS and Crew                                  |
| X-4 | A bridge read with the provider off has no single answer today; T-20 step 4 sets 402 for it ([`PERMISSION_REGISTRY.md`](PERMISSION_REGISTRY.md) section 5.1)                                                | 402 (3.3), as T-20 step 4 says                          |

### 3.7 Requirement map

| Req    | Checked by                                                                                                                                                                                                                                                                                                                                                                                     |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CFG-01 | 3.4 launcher, switcher and badges; N-2                                                                                                                                                                                                                                                                                                                                                         |
| CFG-02 | 3.2 gate and direct URL; N-4, N-10 to N-12                                                                                                                                                                                                                                                                                                                                                     |
| CFG-03 | 3.2 API read, write and token rows; N-3 to N-6                                                                                                                                                                                                                                                                                                                                                 |
| CFG-04 | In every API configuration, each present app reads the org's core customers, items and vendors it uses, per the ownership matrix of [`ENTITY_REGISTRY.md`](ENTITY_REGISTRY.md) section 3, and a record made in one present app is reachable in the others that read it. Known failures: P-1 (AF-36, WMS does not list customers made in Ledger) and P-2 (AF-37, no product master without WMS) |
| CFG-05 | K-1 standalone sets; K-5 "all but one" sets                                                                                                                                                                                                                                                                                                                                                    |
| CFG-06 | 3.3 capability table over every pairwise row; G-2 as N-14                                                                                                                                                                                                                                                                                                                                      |
| CFG-07 | 3.4 search and hints; S-6; N-15                                                                                                                                                                                                                                                                                                                                                                |
| CFG-08 | The 6 V rows (removal) and 6 L rows; N-7 to N-9; the transition checks of 3.8                                                                                                                                                                                                                                                                                                                  |
| CFG-09 | N-1 in every configuration; one data org per configuration (5.1)                                                                                                                                                                                                                                                                                                                               |
| CFG-10 | Section 4: roles, S-1 to S-6, N-1 to N-15                                                                                                                                                                                                                                                                                                                                                      |
| AZ-20  | N-13; M-4 and M-6                                                                                                                                                                                                                                                                                                                                                                              |

### 3.8 Transition checks

Sections 3.2 to 3.4 test a configuration at rest. These tests move one org from one state to another and compare
before and after, because activation, deactivation, upgrades and downgrades must not compromise existing function or
history ([`DIRECTIVE.md`](DIRECTIVE.md) section 1.3, line 45; section 3.2, line 765, "safe application activation and
deactivation"). They are the checks T-18 asks of T-19 and T-07 ([`SUBSCRIPTION_LIFECYCLE.md`](SUBSCRIPTION_LIFECYCLE.md)
section 6), with transition ids from its section 2.5.

**History snapshot.** Before the step, the harness records, for the test org, the row count and a hash of the rows of
every business table in every app schema and in `core`. After the step it records them again. "No record deleted" means
every table is equal except those the step may write: `core.entitlements`, the billing tables, audit and log tables,
and the event inboxes and outbox. A row whose `deleted_at` changes counts as changed.

| Id   | Transition (T-18)          | Setup                                                                                     | Step                                                                                   | Assert                                                                                                                                                                                                                                                                                                                                                        |
| ---- | -------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-1 | TR-6 add app X             | X at A; the other apps of the set at F, with records X's capabilities read                | Write an `active` row for X                                                            | X opens at F; each capability that needs X turns on as 3.3 says; X's activation defaults are made once (a second run makes none); snapshot of the other apps unchanged                                                                                                                                                                                        |
| TC-2 | TR-8 remove app X mid term | X at F with records, links to and from the other apps of the set, and events queued for X | Write the removal row: `canceled`, source `stripe`, period end now (`sync.ts:415-424`) | Snapshot unchanged (no record deleted, LIFE-06); X reads and every export answer 200 (exports in view only, T-18 3.2); every write 402 `plan.read_only`; sibling links to X still resolve and show read only (CR-4); X's crons write and mail nothing (LC-2); events for X are held, neither processed nor deleted (LC-1)                                     |
| TC-3 | TR-9 grace ends            | Every app at F; a `past_due` row whose start is 8 days before the fixed `now`             | None: time passes                                                                      | Every app reads as V; the TC-2 asserts for every app, without the removal steps                                                                                                                                                                                                                                                                               |
| TC-4 | TR-13 plan ends            | Every app at F with records                                                               | The ended subscription sync: every row `canceled` with the end now                     | Every app at V; the TC-2 asserts for every app; the export of each app answers                                                                                                                                                                                                                                                                                |
| TC-5 | TR-16 staff revoke         | X at F with records, on an org with a live subscription that bills X                      | `revokeModule`, then one Stripe sync for the subscription                              | X shows its locked screen and answers 402; snapshot unchanged; after the sync X is still locked                                                                                                                                                                                                                                                               |
| TC-6 | TR-17 re-add app X         | TC-2 done; while X was at V, events for X were queued, one older than 30 days             | Write an `active` row for X again                                                      | Every record from before TC-2 is back at F with the same id and content; new rows come only from held events and backfills; held events younger than 30 days are processed once, and a second drain processes nothing; the older one is closed as skipped and listed on Connected apps; each flow backfills within its T-18 LC-4 window (Crew hours 119 days) |
| TC-7 | TR-21 lower a quantity     | Seats, warehouses or Crew people on the plan one above what is in use                     | A plan change to one below what is in use, then one to exactly what is in use          | The first is refused with `below_usage`; the second succeeds; nothing removed, no access level changed, snapshot unchanged                                                                                                                                                                                                                                    |

Where they run: the release set, API layer. TC-1, TC-2, TC-5 and TC-6 run for each of the six apps on C-63 and on that
app's single set (48 runs); TC-3 and TC-4 on C-63 (2 runs); TC-7 once for seats, warehouses and Crew people on C-63 (3
runs). In CI the unit layer runs each transition through the pure functions: the access level and the capability
resolver before and after, for every vector of 2.3 that the transition changes.

Known failures today, run as expected failures keyed by fix id (5.2): TC-2, TC-3 and TC-4 crons (M-1, M-2, AF-23;
F-122, F-109) and the Projects event drain, which processes events for a view only org instead of holding them (T-17
G-4; F-122); TC-2 and TC-4 when the CRM trash is listed, which purges items older than 30 days in view only (T-18
SL-5); TC-5 after the sync (SL-9; F-124); TC-6 held events and the Connected apps list, which do not exist yet (T-17
D5 and D9, T-23).

## 4. Roles, scopes and negative cases

### 4.1 Roles to test, per app

Roles come from the code and the seeds. Logins are in `docs/billing/DEV.md:375-385` (no passwords here).

| App      | Roles in code                                                                                                                                                   | Seeded users to use                                                                                                                                                                                                                     | Must prove                                                                                                                                       |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Portal   | Org roles owner, admin, member, viewer, guest (`packages/pm-bridge/src/permissions.ts:11`); warehouse and billing (`packages/auth/src/access-control.ts:15-21`) | CRM seed org Northwind: owner, admin, members, viewer, guest (`apps/crm/src/server/db/seed/README.md:21-31`)                                                                                                                            | Tiles and search follow role; warehouse-only sees WMS and Crew only (`page.tsx:175-176`); billing goes to billing                                |
| CRM      | Org roles above; deactivated members prefixed (`packages/pm-bridge/src/permissions.ts:17-19`)                                                                   | Northwind owner, admin, a member, the viewer and the guest                                                                                                                                                                              | Viewer cannot write (403); guest sees only what it is shared                                                                                     |
| WMS      | System roles admin, manager, operator, viewer and a client role (`apps/wms/src/server/auth/permission-catalog.ts:237-240`)                                      | Ten users across warehouses MLT1 and KS2 and clients APX and NVF, plus an API user (`apps/wms/src/server/db/seed/access.ts`; org roles at `:46-56`)                                                                                     | Each role's rights; client users see only their clients; warehouse scope (4.2)                                                                   |
| Projects | Org rank plus project roles owner, editor, commenter, viewer (`apps/projects/src/lib/permissions.ts`, `effectiveProjectRole` at `:88`)                          | Projects seed members on the demo org **(unverified which users)**                                                                                                                                                                      | Private project hidden from non-members; viewer cannot edit                                                                                      |
| Pulse    | owner, admin, manager, supervisor, viewer, none (`apps/pulse/src/lib/permissions.ts:37`)                                                                        | Pulse owner from `ensurePulseOwner` (`apps/pulse/src/server/db/seed/context.ts:98-109`); others set by the harness                                                                                                                      | Role `none` gets the no-access screen (`apps/pulse/src/app/(app)/layout.tsx:33-38`); money hidden below manager **(unverified threshold)**       |
| Crew     | owner, admin, payroll, supervisor, lead, viewer, none; org role list includes warehouse (`apps/crew/src/lib/permissions.ts:23`)                                 | Admin owner, finance payroll, three supervisors on MLT1 and KS2, an operations lead, a viewer (`apps/crew/src/server/db/seed/phase1.ts:322-334`); Northwind Robotics and a Crew-only org (`apps/crew/src/server/db/seed/small-orgs.ts`) | Supervisor sees only their site; viewer cannot write; role `none` sees only pages open to every member (`apps/crew/src/app/(app)/layout.tsx:21`) |
| Ledger   | owner, admin, bookkeeper, approver, viewer, submitter, none (`packages/ledger-bridge/src/types.ts:11-19`), rights at `:37-60`                                   | Owner, bookkeeper, approver, viewer, submitter on the demo org and a Ledger-only org (`apps/ledger/src/server/db/seed/setup-data.ts:61-75`)                                                                                             | Submitter cannot approve; viewer cannot write; role `none` gets the no-access screen (`layout.tsx:22`)                                           |

The seeded WMS demo admin is the org owner in code (`apps/wms/src/server/db/seed/access.ts:46-56`); DEV.md calls it a
member (doc drift, low, not a product bug). CI seeds only CRM, WMS, Projects and Pulse (`deploy/ci/db-setup.sh:16-28`),
so Crew and Ledger roles need their seeds added to the CI setup first (T-07, section 5.1).

### 4.2 Scoped users

The "Today" columns of 4.2 and 4.3 are as read when the tables were written. Section 4.4 says what is tested now.

| Case | Setup                                                   | Expected              | Today                                                                                                                       |
| ---- | ------------------------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| S-1  | WMS user linked to MLT1 opens a KS2 order by id         | 404                   | Scope list from links (`apps/wms/src/server/auth/scope.ts:58-64`) **(unverified per endpoint)**                             |
| S-2  | WMS user with a profile and no warehouse links          | No warehouse data     | Sees every warehouse (`apps/wms/src/server/auth/scope.ts:62-64`); AF-26, fix F-114 in review. Portal search changes with it |
| S-3  | WMS client user for APX lists orders                    | APX orders only       | `allClients` false when client codes are set (`apps/wms/src/server/db/seed/access.ts:281`) **(unverified per endpoint)**    |
| S-4  | Crew supervisor on MLT1 opens a KS2 person or punch     | 404 or hidden         | Site scope in Crew access (`apps/crew/src/server/domain/access.ts:20`) **(unverified per endpoint)**                        |
| S-5  | Projects member opens a private project they are not on | 404                   | Explicit members only (`packages/pm-bridge/src/permissions.ts:1-9`)                                                         |
| S-6  | Portal search by each scoped user above                 | Same scope as the app | Each source applies its own rules (AF-10)                                                                                   |

### 4.3 Negative cases

Each runs in the CI set on C-63 and on the single-app set of the app under test, and in the release set on every
Browser configuration.

| Id   | Case                                                                                                         | Expected                                                                                                                                   | Today and notes                                                                                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N-1  | Another org's record id on every app API (read, update, delete), and in link fields                          | 404; nothing written                                                                                                                       | `NOT_FOUND` maps to 404 (`packages/auth/src/domain-errors.ts:12-23`). AF-33 (Projects customer link) is the known case, F-107                                                                       |
| N-2  | A user whose app role is `none` opens the app, its API, the tile and search                                  | No-access screen; 403; no tile; no results                                                                                                 | Screen and search correct (3.4); tile wrong (M-4)                                                                                                                                                   |
| N-3  | A write in a view-only app, by UI and by API                                                                 | Control disabled; 402 `plan.read_only` or `PLAN_READ_ONLY`                                                                                 | Gates correct (3.2); UI guard missing in Crew and Ledger (AF-20)                                                                                                                                    |
| N-4  | A direct URL and API call into a locked app, and into an absent app                                          | Locked screen; 402                                                                                                                         | Correct (3.2)                                                                                                                                                                                       |
| N-5  | A platform API token for an app the org lacks; a read token used to write; a token of a viewer used to write | 402; 403; 403                                                                                                                              | Plan part correct (3.2). Scope and role parts **(unverified per app)**. A token never exceeds its creator's role (AF-25 owner decision)                                                             |
| N-6  | A WMS API user calls a route outside its rights; a platform token is sent to WMS                             | 403; 401                                                                                                                                   | WMS has its own API users (`apps/wms/src/server/db/seed/access.ts:280`), no platform tokens (`api-tokens.ts:11-12`). **(unverified 401)**                                                           |
| N-7  | Kiosk and public links with the app at V and at L                                                            | V: read links work and a customer's own answer (estimate, form) is recorded; kiosks, devices and agency links refused. L: all refused, 402 | Pulse devices correct; Ledger estimate answer correct; Crew kiosk and agency write at V (M-3, M-5, same as SL-4); CRM and Projects forms refuse at V with 403 (X-1, X-2)                            |
| N-8  | Every cron run for an org at V, at L and at A, with a fixed `now`                                            | No write and no mail for that org, except housekeeping of the app's own logs (LC-2)                                                        | WMS, Pulse, Ledger correct; CRM (AF-23), Crew (M-1, same as SL-2), Projects programs, notification mail and the event drain (M-2, same as SL-1; drain T-17 G-4; F-122) wrong                        |
| N-9  | Remove an app while a user is signed in, then act                                                            | Refused on the next request                                                                                                                | The cache re-reads after a billing stamp change (`packages/entitlements/src/read.ts:11`; trigger in `packages/db/drizzle/0010_core_billing_round3.sql:71`)                                          |
| N-10 | Warehouse-only user opens Projects, Pulse, CRM or Ledger by URL                                              | No access                                                                                                                                  | Portal hides them (`apps/portal/src/app/(app)/page.tsx:175-176`). The pm-bridge role parser ignores `warehouse` (`packages/pm-bridge/src/permissions.ts:18-27`); each app's result **(unverified)** |
| N-11 | Billing-only user opens any app                                                                              | No access                                                                                                                                  | Portal redirects (`page.tsx:172`); apps **(unverified)**                                                                                                                                            |
| N-12 | Deactivated member signs in to any app                                                                       | No access                                                                                                                                  | Role parses to none (`packages/pm-bridge/src/permissions.ts:19`); each app **(unverified)**                                                                                                         |
| N-13 | No entitlement row, an unknown module, an unknown role string (AZ-20)                                        | Locked; locked; no access                                                                                                                  | No row is locked (`packages/entitlements/src/read.ts:187-205`); an unknown module fails `isModule` (`packages/entitlements/src/modules.ts:19-21`)                                                   |
| N-14 | CRM account card with WMS at L (G-2)                                                                         | No WMS counts                                                                                                                              | Counts shown (`apps/crm/src/server/services/wms-link.ts:55-57`)                                                                                                                                     |
| N-15 | Portal search hints with Pulse at L, with Pulse role `none`, and for a scoped user                           | No Pulse names; no customer names outside the user's rights and scope                                                                      | Names shown (M-6)                                                                                                                                                                                   |

### 4.4 Coverage (CFG-10)

What pins each row of 4.1, 4.2 and 4.3 today. The role rows are one data file,
`packages/config-matrix/src/roles/contract.ts` (`ROLE_CONTRACT`): per row the subject, the registry ids it `may` and
`mayNot` hold, and `holds`, the count of ids its app's central check allows. A change to what a role may do shows as a
diff in that file. `describeRoleContract` (`packages/config-matrix/src/roles/runner.ts`) runs the rows of one app
against that app's own central check, from a test inside the app. Every test below is named
`<row id>: <what the row proves>`.

The role dimension is a second runner beside `describeMatrix`, not a multiplier on its 98 configurations. The central
checks take the plan (layer 1) as already gated, so a role answer does not vary with the configuration, and a package
may not import an app (`packages/config/boundaries.mjs`), so each app's adapter lives in that app. Role by HTTP
response and role by screen stay in the nightly `role-http` and `screens` jobs.

**Roles (4.1).** All run in CI with the app's unit tests. No database.

| App      | Test file                                              | Central check                   | Rows (`<app>/<name>`)                                                                                                                                                                                                                                                                                                             |
| -------- | ------------------------------------------------------ | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal   | `apps/portal/src/server/authz/role-contract.test.ts`   | `portalAllows`, `searchModules` | owner, admin, member, viewer, guest, billing, warehouse, deactivated, deactivated-in-list, unknown-role; and the search sources per org role (`PORTAL_SEARCH_CONTRACT`)                                                                                                                                                           |
| CRM      | `apps/crm/src/server/authz/role-contract.test.ts`      | `parseRoles`, `crmAllows`       | owner, admin, member, viewer, guest, warehouse, billing, warehouse-billing, deactivated, deactivated-in-list, unknown-role                                                                                                                                                                                                        |
| WMS      | `apps/wms/tests/unit/authz/role-contract.test.ts`      | `wmsAssignments`, `allows`      | admin, manager, operator, viewer, client, no-profile, unknown-role. The four large roles list a sample under `may` and pin the total with `holds`                                                                                                                                                                                 |
| Projects | `apps/projects/src/server/authz/role-contract.test.ts` | `orgAllows`, `projectAllows`    | Org: owner, admin, member, viewer, guest, warehouse, billing, deactivated, unknown-role. Project: project-owner, project-editor, project-commenter, project-viewer, private-not-a-member, private-not-a-member-viewer, private-org-admin, private-made-it, open-member, open-viewer, open-guest, open-warehouse, open-deactivated |
| Pulse    | `apps/pulse/src/server/authz/role-contract.test.ts`    | `resolveAccess`, `pulseAllows`  | owner, admin, manager, supervisor, viewer, viewer-sees-money, supervisor-sees-money, none, none-explicit, none-sees-money, member-default-viewer, org-viewer, warehouse, billing, deactivated, unknown-role, unknown-app-role                                                                                                     |
| Crew     | `apps/crew/src/server/authz/role-contract.test.ts`     | `resolveRole`, `crewAllows`     | owner, admin, payroll, supervisor, lead, viewer, none, none-linked, viewer-linked, member-default-viewer, warehouse, warehouse-default-viewer, org-viewer, billing, deactivated, unknown-role, unknown-app-role                                                                                                                   |
| Ledger   | `apps/ledger/src/server/authz/role-contract.test.ts`   | `resolveAccess`, `ledgerAllows` | owner, admin, bookkeeper, bookkeeper-approves-bills, approver, viewer, viewer-approves-bills, submitter, submitter-sees-balances, none, none-explicit, none-sees-balances, member-default-submitter, member-default-other, warehouse, billing, deactivated, unknown-role, unknown-app-role                                        |

The data itself is checked in `packages/config-matrix/src/roles/contract.test.ts` (every 4.1 role has a row, ids are
registry ids of the app that answers, no id on both sides) and the runner in `runner.test.ts`.

**Scoped users (4.2).**

| Case | Covered by                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-1  | `apps/wms/tests/unit/authz/scoped-users.test.ts`, "S-1: a WMS user linked to MLT1 and a KS2 order" (5 tests, shipment orders: by id, by code, list, bulk select, header context) and "S-1 and S-3 on inbound: purchase orders and receipts" (#667). Other WMS endpoints: not covered per endpoint                                                                                                                                        |
| S-2  | Same file, "S-2: a WMS user with a profile and no warehouse links". The "Today" cell of 4.2 is stale: F-114 is in the code, a person with no links sees no warehouse                                                                                                                                                                                                                                                                     |
| S-3  | Same file, "S-3: a WMS client user for one client" (4 tests)                                                                                                                                                                                                                                                                                                                                                                             |
| S-4  | `apps/crew/src/server/authz/scoped-users.db.test.ts`, "S-4: a supervisor tied to the main site and a KS2 person or punch" (database). One part is left out, see the note below                                                                                                                                                                                                                                                           |
| S-5  | Role contract rows `projects/private-not-a-member`, `projects/private-not-a-member-viewer`, `projects/private-org-admin`, `projects/private-made-it`; and `apps/projects/src/server/authz/scoped-users.db.test.ts`, "S-5: a private project and an org member who is not on it" (database)                                                                                                                                               |
| S-6  | `apps/portal/src/server/search/sources/wms.test.ts` "searchWms warehouse scope (F-114)" (S-1, S-2) and "S-6: a WMS client user in the home page search" (S-3, #667); `apps/portal/src/server/search/sources/crew-scope.db.test.ts` for a Crew site supervisor (S-4, database, #667); `apps/portal/src/server/search/permissions.test.ts` "checks each private project and task against the actual membership after the SQL filter" (S-5) |

Note on S-4. A supervisor tied to one site can add a punch for a person of another site when the request names the
supervisor's own site as the punch site (`apps/crew/src/server/domain/punch-edits.ts:137-139`: the site check reads
the punch site first and the person's home site only when the punch site is out of scope). The same supervisor reads
that person as missing. Whether this is meant (a borrowed worker) is an owner decision, so it is not pinned either
way. `readPersonAttendance` answers an empty list, not 404, for a person outside the reader's sites or workspace: that
is the "hidden" outcome and is not pinned either.

**Negative cases (4.3).** "Nightly" means the `screens` or `role-http` job of `.github/workflows/nightly.yml`; those
need a built app and a browser or HTTP client and are not repeated in Vitest.

| Id   | Covered by                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N-1  | Crew and Projects: "N-1" blocks of the two `scoped-users.db.test.ts` files (read, update, remove, a link field; nothing written). Pulse and Ledger: `other-workspace.db.test.ts` (#667). CRM: `integration.test.ts` "N-1: another org cannot delete, comment on or link a foreign board or item" (#667). Rule: `packages/permissions/test/authorize.test.ts` "reads another org record as missing". Portal per endpoint: not covered here                      |
| N-2  | Role contract rows `pulse/none`, `pulse/none-explicit`, `crew/none`, `ledger/none`, `ledger/none-explicit`, `wms/no-profile` and the switch rows beside them. Tile: `apps/portal/src/lib/launcher-access.test.ts` "role none hides the Pulse, Crew and Ledger tiles". Screen and 403: nightly                                                                                                                                                                  |
| N-3  | API: `describeMatrix` (section 5.5), as the org owner. Rule: `authorize.test.ts` "refuses writes in view only, allows reads, and refuses everything when locked or unknown". Disabled controls: nightly `screens`                                                                                                                                                                                                                                              |
| N-4  | Same as N-3                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| N-5  | `authorize.test.ts` "limits a token to its scopes and its owner, and never to role management"; `packages/db/src/api-tokens.db.test.ts` "refuses an app the token has no scope for"; CRM `platform-token.integration.test.ts` "a write token never exceeds its owner: a viewer cannot write"; Projects, Pulse, Crew and Ledger `revocation.db.test.ts` "N-5: a live platform API token opens the agent route and not a normal one: 401 with no session" (#667) |
| N-6  | `apps/wms/tests/unit/foundation-f3/define-route.test.ts` "403 + audit row when the permission is missing", "401 without a session, 200 with one" and "N-6: a bearer token is not a way in, and no WMS code reads platform API tokens" (#667)                                                                                                                                                                                                                   |
| N-7  | Crew: existing `apps/crew/src/server/domain/device-access.test.ts` (kiosk and agency link at full, view only and not in the plan). Other apps: `describeMatrix` public surfaces. Not repeated here                                                                                                                                                                                                                                                             |
| N-8  | `cron-access.test.ts` in Crew, Pulse and Ledger: a scheduled job runs for full workspaces only (Pulse and Ledger from #667). Projects: `apps/projects/src/app/api/v1/integrations/events/route.test.ts`. A caller without the secret is refused: `cron-secret.test.ts` in CRM, Crew, Pulse and Ledger, and the Projects route test. The WMS runs are not covered here                                                                                          |
| N-9  | `packages/entitlements/src/read.test.ts` "reads the stamp before it trusts the cached rows, and keeps them while the stamp stands"; `revocation.db.test.ts` in Projects, Pulse, Crew and Ledger "N-9: an app taken away while the person is signed in is refused with 402 on the next call" (#667). A signed in browser session: not covered                                                                                                                   |
| N-10 | Role contract rows `crm/warehouse`, `crm/warehouse-billing`, `projects/warehouse`, `projects/open-warehouse`, `pulse/warehouse`, `ledger/warehouse`, `crew/warehouse`, `crew/warehouse-default-viewer` (Crew admits a warehouse person as a member), `portal/warehouse`                                                                                                                                                                                        |
| N-11 | Role contract rows `<app>/billing` of Portal, CRM, Projects, Pulse, Crew and Ledger. The WMS has no org role input: a person without a WMS profile is `wms/no-profile`                                                                                                                                                                                                                                                                                         |
| N-12 | Role contract rows `<app>/deactivated` of the same six apps, `crm/deactivated-in-list`, `portal/deactivated-in-list`, `projects/open-deactivated`; and `revocation.db.test.ts` in Portal, Projects, Pulse, Crew and Ledger "a deactivated member" on the next call (#667)                                                                                                                                                                                      |
| N-13 | Unknown role: rows `<app>/unknown-role` (all seven) and `unknown-app-role` (Pulse, Crew, Ledger). No entitlement row: `packages/entitlements/src/read.test.ts` "blocks canceled and missing entitlements". Unknown permission: `authorize.test.ts` "refuses an unknown permission, deny by default"                                                                                                                                                            |
| N-14 | Existing: `apps/crm/src/server/services/__tests__/sibling-rule.test.ts` "the orders and stock peek shows for a view only WMS and not for a locked one"                                                                                                                                                                                                                                                                                                         |
| N-15 | `apps/portal/src/server/search-hints.test.ts` "never fetches hidden hints and checks Pulse independently of the directory"; `search-hint-access.test.ts` and `search-hints-scope.db.test.ts` "N-15" for people with and without a Pulse role (#667)                                                                                                                                                                                                            |

## 5. How T-07 implements it

### 5.1 Data setup per configuration

- **Gate mode.** Servers run as production builds with `ENTITLEMENTS_DEV_ALLOW_ALL` off. Today the apps allow every app
  whenever `NODE_ENV` is not production (for example `apps/projects/src/server/entitlements.ts:21-25`; AF-06, fix F-108
  in review), and the package reads the flag in `packages/entitlements/src/dev.ts:20`. A test run under allow-all proves
  nothing (CM-5).
- **Vitest.** The unit and API layers run under `NODE_ENV=test`, where allow-all is on. Every matrix test calls
  `vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0')` and clears the cache before it runs, as
  `apps/crm/src/server/api-entitlements.test.ts:126-128` does. Cron tests pass a fixed `now` (for example
  `runTick(now)` at `apps/crew/src/server/domain/cron.ts:32`).
- **Orgs.** One data org per configuration, made by the harness, with records seeded for every app at F, V or L and
  none for an app at A. A pairwise row mixes L and A in one org, and each shard owns its orgs (5.3), so no shared demo
  org is used for L states. A second org with data in all six apps is the target of the cross-org cases (N-1). The
  Ledger e2e support already creates orgs and grants (`apps/ledger/e2e/support/db.ts:94-118`).
- **Setting each state** (CM-4):
  - F: `grantModule`, an `active` row (`packages/entitlements/src/grant.ts:30-38`); the CLI does the same with source
    `manual` (`packages/entitlements/scripts/grant.ts:6-8`).
  - V: `setEntitlement` (`packages/entitlements/src/write.ts:31`) with the row a removal writes: `canceled`, source
    `stripe`, the period ending now (`packages/billing/src/server/sync.ts:415-424`). An ended trial (`trialing`, source
    `trial`, period end in the past) also reads as `read_only` (`read.ts:187-205`) and covers the trial path. There is no
    CLI for either today.
  - L: `revokeModule`, a `canceled` manual row, which reads as `locked` (`packages/entitlements/src/grant.ts:41-48`), on
    an org with no subscription (SL-9).
  - A: no row and no data.
  - Then `clearEntitlementsCache` in process (`packages/entitlements/src/read.ts:97-100`). Running servers re-read
    through the billing stamp (N-9).
- **Users.** One user per role row in 4.1, made by the harness in each fresh org, with the app roles set directly.
  Passwords come from the seed and fixture files, never typed into docs.
- **CI database.** `deploy/ci/db-setup.sh:16-28` migrates all seven schemas but seeds only CRM, WMS, its fixtures,
  Projects and Pulse. T-07 adds the Crew and Ledger seeds there. Embedded Postgres on 5544 runs it locally.

### 5.2 Test layers

| Layer   | What runs                                                                                                                                                                                                                                                                                | Templates in the repo                                                                                                                                                                                      |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit    | A generator over `MODULES` (as in `packages/billing/src/handoff.test.ts:18-19`) feeds 729 vectors to the access rule, the T-16 capability resolver, `canOpenApp`, `navFor`, `chosenProducts`, `planBadgeFor` and the plan gates with a stubbed reader. The oracle is the registry (CM-6) | `packages/billing` tests; `packages/ui/src/app-switcher/app-switcher.test.ts:29-65`; `apps/wms/tests/unit/entitlements/define-route-entitlements.test.ts`                                                  |
| API     | Vitest DB tests per app: for each configuration, one read and one write per app, each bridge read, the cron for that org, kiosk and public links, and the N cases. Status code and body are checked                                                                                      | `apps/crm/src/server/api-entitlements.test.ts`; `apps/pulse/src/server/domain/standalone.db.test.ts`; `apps/ledger/src/server/domain/ledger-only.db.test.ts`; `apps/crew/src/server/domain/rls.db.test.ts` |
| Browser | Playwright per configuration: sign in, Portal tiles and badges, switcher, search, a direct URL into every app (present or not), one view-only write attempt, the integration cards on one record per pair                                                                                | `apps/ledger/e2e/gate.spec.ts:1-13` (grant CLI, a 402 check, Portal tile and palette, CRM switcher, a Ledger-only flow); `apps/portal/e2e/support.ts:86-91`                                                |

CI has no e2e or build step today (`.github/workflows/ci.yml:95-105`; AF-21). The Browser layer needs a production
build of Portal and the six apps and a new job. `deploy/dev/shot.mjs:13` takes screenshots of Portal, CRM, WMS,
Projects, Pulse and Web, not Crew or Ledger, so screenshots use Playwright's own.

Known mismatches (section 3.5 and the AF list) run as expected failures keyed by their fix id, not as skips. When a fix
lands the test passes, the expected-failure entry fails the run, and the entry is removed in the fix PR (CM-6).

### 5.3 Runtime budget

Targets, not measured (CM-11):

| Layer   | CI                                                  | Release                              |
| ------- | --------------------------------------------------- | ------------------------------------ |
| Unit    | Under 30 seconds                                    | Same                                 |
| API     | Under 15 minutes for 64 configurations, in 4 shards | Under 30 minutes for 98, in 4 shards |
| Browser | Under 15 minutes for 8, after build                 | Under 45 minutes for 19, after build |

The per-app CI jobs have timeouts of 20 to 40 minutes today (`.github/workflows/ci.yml:39-47`). The matrix runs as its
own job so one app's job does not grow past its timeout. Configurations run in parallel shards, one org per
configuration, so no two shards share entitlement rows.

### 5.4 Evidence

- Index: `docs/architecture/evidence/subscription-configurations/T-07.md`, one row per configuration and layer with the
  fields of the evidence index (`docs/architecture/evidence/README.md:12-28`: task, requirement, app, scenario,
  expected, actual, org configuration, subscription, role, environment, revision, evidence location, automated tests,
  status, reviewer). The folder does not exist yet; T-07 creates it.
- Results: the run writes a JSON matrix (configuration x surface x expected x actual) and JUnit files as CI artifacts.
  Screenshots and traces stay CI artifacts or PR attachments, never committed (ADR-002 in
  [`DECISIONS.md`](DECISIONS.md) line 22; root `CLAUDE.md`). Retention past 90 days is blocker B-03
  ([`BLOCKERS.md`](BLOCKERS.md) line 10).
- The release run's artifact is the "automated verification evidence for all 64" the directive asks for
  ([`DIRECTIVE.md`](DIRECTIVE.md) line 802).

### 5.5 Implemented: server layer (T-07, PR 1)

Where the first PR differs from 5.1 to 5.4. The package is `packages/config-matrix` (generator, oracle, data setup,
runner, known failures); each app has one `*.matrix.test.ts` (the WMS in `tests/matrix/`), run by `pnpm test:matrix`
and the `config-matrix` CI job.

- **Set and time.** CI runs the whole release set (98: 64 app sets, 22 pairwise rows, 6 V rows, 6 L rows), not only the
  64, because the server layer takes about 11 seconds for all apps on a dev machine. No shards.
- **Orgs.** One throwaway org per app test file, set to each configuration in turn, not one org per configuration. A is
  no row only; no records are seeded, so the "no data" half of A and the cross-org cases (N-1) are not covered yet. The
  WMS tenant is a schema cloned from `wms` with `LIKE`, registered in `core.wms_tenants`, with an admin profile for the
  owner. V is the canceled Stripe row only; the ended trial path is not covered.
- **Users.** The org owner only. The role rows of 4.1 run beside it, without a database (section 4.4).
- **Where it runs.** In process, against each app's own gate, plan view, API wrapper (`apiRoute`, `withApi`,
  `requireWmsEntitlement`), switcher model and sibling gates, with the session mocked. Over HTTP, against a deployed
  environment, `pnpm --filter @kitstak/config-matrix preview` (header of `packages/config-matrix/scripts/preview.ts`)
  sets a test org's rows per configuration and checks one read and one write per app; T-27 runs it on the preview with
  enforcement on. It refuses any database but the preview one (`checkPreviewDatabaseUrl` of `deploy/preview-db.mjs`,
  refusing also when that check cannot run) and any org that `--create-org` did not make (slug
  `matrix-<label>-<10 hex digits>`, owner `<slug>@example.test`, the matrix marker under the private `kitstak` metadata
  key). It puts the org's rows back when it ends, also on SIGINT and SIGTERM, and exits non-zero when it cannot.
- **Surfaces.** Gate, lock decision, API read and write, switcher, Programs menu (Pulse) and every org level sibling
  gate in Projects, Pulse, Crew and Ledger; gate, lock decision, API, switcher and two sibling gates in the CRM; gate,
  lock decision and route guard in the WMS; launcher tiles and search sources in the Portal. Not yet: the CRM cards that
  read one record, the WMS switcher and sibling cards, cron, kiosk and public links, and the N cases.
- **Results.** One JSON file per app (configuration, surface, expected, actual, status, fix) in the CI artifact
  `config-matrix-results`; no JUnit files. The evidence index is
  [`evidence/subscription-configurations/T-07.md`](evidence/subscription-configurations/T-07.md).
- **Known mismatches** are listed in `packages/config-matrix/src/known-failures.ts`, matched by app, the surfaces named
  one by one (no patterns), expected, actual and a condition on the configuration. An entry fails the run when a named
  surface no longer shows it, or has no case it applies to (the check was removed or renamed).
- **CI seeds.** `deploy/ci/db-setup.sh` is unchanged: the server layer needs no Crew or Ledger seed.

## 6. Decisions

Each is Decided 2026-12-10 under autonomous execution, pending owner review (CM-1 to CM-11 are OR-49 to OR-59).

**CM-1: how to cut the state space.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-49).

- Options: (a) run all 4096 state vectors end to end; (b) run only the 64 app sets at full; (c) exhaustive pure unit
  tests on 729 vectors, all 64 sets at full through the API, and a pairwise covering array (22 rows) for the states.
- **Recommended: (c).** Every built capability needs two apps, so pairwise coverage reaches each state of each
  capability (2.3). (a) costs hours per run for no extra coverage; (b) never tests view only or locked with data.

**CM-2: the CI set and the release set.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-50).

- Options: (a) everything on every PR; (b) anchors and pairwise rows only in CI, the rest before a release; (c) CI runs
  the 729 unit vectors, all 64 app sets at the API layer and the 8 Browser anchors; release adds the 22 pairwise rows,
  the 12 V and L rows and 11 more Browser configurations (729, 98 and 19).
- **Recommended: (c),** set by the coordinator. TARGET.md asks for a permanent CI gate for each of the 64
  configurations ([`TARGET.md`](TARGET.md) line 313) and T-07 is that gate ([`ROADMAP.md`](ROADMAP.md) line 65), so
  every set runs on every PR. It keeps the brief's split of light tests on all 64 and expensive workflows on chosen
  sets ([`BRIEF.md`](BRIEF.md) section 13), inside the budget in 5.3. View only and locked are covered in CI by the
  unit layer and at the API layer in the release run.

**CM-3: status codes for refusals.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-51).

- Options: (a) 403 for every refusal; (b) keep 402 for plan refusals, 403 for permission refusals, 404 for ids outside
  the user's org or scope; (c) 404 for everything.
- **Recommended: (b).** It is what the shared error map does today (`packages/auth/src/domain-errors.ts:12-23`), the
  three causes need different messages, and 404 does not reveal that another org's record exists. The locked page may
  stay an in-place frame or a redirect per app; the matrix accepts both and checks that nothing of the app renders.
  Three answers change from 403 to 402 (X-1 to X-3 in 3.6), and a forced bridge read answers 402 (X-4).

**CM-4: how a test puts an app in view only.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-52).

- Options: (a) drive the real billing flow (trial, then skip days in the test gateway); (b) write the entitlement row
  directly through `setEntitlement` in a harness helper; (c) add a view-only command to the grant CLI.
- **Recommended: (b)** for the matrix, with (a) kept for the billing suite. (b) is fast and exact. (c) can follow if
  people need it by hand; T-00's plan-state command is the place for it.

**CM-5: which gate the matrix runs against.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-53).

- Options: (a) dev servers and Vitest as they are; (b) production builds with allow-all off, and Vitest with
  `ENTITLEMENTS_DEV_ALLOW_ALL` stubbed to `0` in every matrix test.
- **Recommended: (b).** Under (a) every app is open (AF-06, and `NODE_ENV=test` turns allow-all on), so the matrix
  would pass while proving nothing. Turning
  the gate on in production stays the owner's call (OA-05); the matrix only needs it off in the test environment.

**CM-6: the oracle, and known failures.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-54).

- Options: (a) hand-written expectations per configuration; (b) expectations computed from the T-16 registry under
  CR-4, starting with a characterization snapshot of today (CR-7), with known mismatches listed as expected failures
  keyed by fix id.
- **Recommended: (b).** One source of truth, 64 configurations without 64 hand tables, and drift shows as a diff. The
  expected-failure list keeps the gate green while the AF and M items are open, and fails when one is fixed without
  updating it.

**CM-7: locked versus absent.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-55).

- Options: (a) test locked only, since the gate treats both the same; (b) test both, locked on an org with data.
- **Recommended: (b).** Leaks happen through data left behind (G-2 and M-6 are both of this kind). Absent proves the
  empty paths; locked proves nothing leaks.

**CM-8: launcher tiles and the user's app role.** Decided 2026-12-10 under autonomous execution, pending owner review
(OR-56).

- Options: (a) tiles follow the plan only; (b) tiles follow the plan and the user's app role, as search already does.
- **Recommended: (b).** CFG-01 says only entitled and authorized apps. A tile that opens a no-access screen is the
  disabled-feature pattern the brief rules out (section 6). This is M-4.

**CM-9: background and public writers in view only.** Decided 2026-12-10 under autonomous execution, pending owner
review (OR-57).

- Options: (a) view only lets background and public writers continue; (b) view only stops every write, public answers
  included; (c) the matrix tests T-18's rules: jobs that write, mail or call out stop below full and housekeeping of
  an app's own logs runs at any level (LC-2); public read links stay on and a customer's own answer (estimate accept or
  decline, form submission) is recorded in view only, while kiosks, devices and agency links stop (LC-7).
- **Recommended: (c).** LC-7 stands, as the coordinator decided: the answer is the customer's act, not the org's, and
  stopping it breaks documents already sent. The matrix checks M-1, M-2, M-3 and M-5 against it, and X-1 and X-2 move
  the CRM and Projects forms to it.

**CM-10: where results are recorded.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-58).

- Options: (a) a committed results table; (b) an index file in the evidence folder plus CI artifacts.
- **Recommended: (b).** ADR-002 keeps binaries out of the repository. The index points at the run and artifact.

**CM-11: runtime budget.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-59).

- Options: (a) no budget; (b) the targets in 5.3, with the matrix as its own CI job.
- **Recommended: (b).** A gate that is slow gets skipped. If the Browser layer passes 15 minutes in CI, the anchors
  stay and the shards grow; the set does not shrink.

### 6.1 Proposed ADR: refusal status codes

CM-3 changes a shared contract: the HTTP answer every app gives for a refusal, which clients, the harness and T-20's
refusal order read. Three endpoints move from 403 to 402 (X-1 to X-3). DIRECTIVE rule 23 needs an ADR for that, not only
OR-51. The text below is proposed for `DECISIONS.md`; the number is given when it is logged there.

**ADR: Refusal status codes across apps**

- **Date:** 2026-12-11 · **Status:** proposed, pending owner review (OR-51)
- **Context:** T-19 found that plan refusals answer 402 in most places (`packages/auth/src/domain-errors.ts:12-23`; CRM
  `entitlement.missing` and `plan.read_only`; WMS `ENTITLEMENT_MISSING`, `PLAN_READ_ONLY`, `PLAN_WAREHOUSE_LIMIT`,
  `PLAN_SEAT_LIMIT` (`apps/wms/src/server/api/errors.ts:49-52`); Crew
  `plan.people_limit`) but 403 in three (CRM and Projects public forms below full, CRM seat limit), and that a bridge
  read with the provider app off has no single answer (3.6). The configuration matrix needs one expected code per cause,
  and CFG-02, CFG-03 and AZ-20 need refusals that do not leak.
- **Decision:**
  1. **402** for every plan refusal: the org lacks the app (locked or absent), the app is view only and the request
     writes (`plan.read_only`), a plan quantity is used up (seats, warehouses, Crew people), and a bridge read or
     cross-app write whose provider app is off. The body carries a plan code that names the cause.
  2. **403** for a permission refusal: the user is in the org and the app is on, but the user's role or a token's
     scope does not allow the action.
  3. **404** for a record outside the user's org or scope, and for a page of a capability that is off, so a refusal
     never reveals that another org's or another scope's record exists.
  4. The order of checks is T-20's (`PERMISSION_REGISTRY.md` section 5.1): sign in (401), org membership (404), app
     access (402), capability (404 for a page, 402 for a bridge read), permission (403), scope (404), then state and
     separation of duties (409 or 422).
  5. The locked page may be an in-place frame or a redirect per app; the matrix checks only that nothing of the app
     renders.
- **Consequences:** CRM public form submit (X-1), Projects public form answer (X-2) and CRM seat limit (X-3) change from
  403 to 402, each pinned by an API-layer test; at view only the two form endpoints record the answer instead (T-18
  LC-7). A client that reads 403 as "no plan" must read 402. New refusals use these codes; a change to them is a new ADR.

## 7. Unverified

- Whether each app's switcher gets plan badges, so that it hides locked apps the same way Portal does.
- Per-endpoint scope checks for S-1, S-3 and S-4; the threshold at which Pulse hides money.
- What a warehouse-only, billing-only or deactivated user sees when opening each app by URL (N-10 to N-12).
- Token scope and role refusals per app (N-5) and the WMS answer to a platform token (N-6).
- Which seeded Projects users to use for project roles.
- The runtime figures in 5.3 are targets. Only the server layer is timed (5.5); the API over HTTP and browser layers are not.
- T-16 citations reused here were spot-checked (`detect.ts`, `sibling.ts`, `wms-link.ts`, `wms-activity.ts:417`,
  `crm-accounts.ts:58`), not each re-read.

## December 13 verification

The Portal server matrix checks the launcher and search sources, disables all six modules for the fixture
organization, and verifies the restored search sources. Each of the 98 configurations now has four assertions.
The local run passed all 392. This covers the server plan used for search. It does not measure browser behavior
or network responses for every configuration.
