# Configuration test matrix: the 64 subscription configurations

**Status: Live.** Roadmap task T-19 ([`ROADMAP.md`](ROADMAP.md) line 31). This file says what the configuration tests
must check: for every set of apps an organization can subscribe to, what each app's gate, navigation, direct URLs, APIs,
bridges, Portal search, launcher, crons and integration cards must do, and which roles, scopes and negative cases run
on top. T-07 builds the harness from it ([`ROADMAP.md`](ROADMAP.md) line 65). Requirements covered (ids in
[`TARGET.md`](TARGET.md)): CFG-01 to CFG-10 (lines 311 to 326) as the test design, AZ-20 default deny (line 149), and the
test half of ACC-01 (line 361). The directive asks for "all 63 non-empty application subscription combinations and the
portal-only configuration" ([`DIRECTIVE.md`](DIRECTIVE.md) line 40) and accepts the work on "Successful automated
validation of all 64 subscription configurations" (line 738, again at line 802). The brief gives the generator and
the split between light tests on all 64 and full workflows on chosen sets ([`BRIEF.md`](BRIEF.md) section 13, lines
468 to 505).

## 1. How to read it

- **Code read at** branch `mike/t19-configuration-matrix`, commit `92fb1e06` (T-16 on top of the architecture
  baseline). Fixes in review are not in this tree (F-107, F-108, F-109, F-110, F-111, F-114). A row says where one of
  them changes the expected result.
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
  [`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) (T-16). New mismatches found here are **M-1 to M-6** (section 3.4).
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

- T-16 lists 43 cross-app capabilities ([`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) section 5.3, lines 498 to
  542): 35 built, 1 in review, 7 target. 42 need exactly two apps; one target capability, `projects.profitability.full`,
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
([`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) lines 587 to 596): a read capability is on, read only, when each
required app is at least view only; a write capability also needs full access to the app it writes. A capability that
needs two apps can only be wrong in a way that shows up for some pair of states of those two apps. So a test set that
contains every pair of states, for every pair of apps, reaches every state of every built capability. That set is a
**pairwise covering array** over 6 apps and 4 states: 15 app pairs times 16 state pairs is 240 pairs to cover. The array
in section 2.5 covers all 240 in 22 rows (built and checked by a script for this file; T-07 regenerates and checks it).

This is how the coverage holds without running 4096 vectors:

1. **Unit layer, exhaustive.** The pure functions (the access rule, the capability resolver, nav filters, the switcher,
   the setup guide, the plan badges) run on all 729 three-level vectors. Pure code makes this cheap (CM-1).
2. **API layer, all 64 sets at F**, plus the 22 pairwise rows, plus one view-only and one locked-with-data row per app.
   That is every app set once and every state pair once (CM-1).
3. **Browser layer** on chosen sets: Portal only, the six single apps, all six, the six "all but one" sets and the five
   pairs with the most capabilities (CM-2).

When the four-app capability is built, its 3^4 = 81 vectors are added to the unit layer and one API row per
combination of its four apps at F and V (16 rows) is added to the release set. A strength-2 array does not cover it.

### 2.4 The CI set and the release set

| Layer   | CI set (every PR)                                                   | Release set (before each production release)                                       |
| ------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Unit    | 729 state vectors x every capability, nav filter and Portal surface | Same                                                                               |
| API     | 30 configurations: 8 anchors at F + 22 pairwise rows                | 98 configurations: all 64 sets at F + 22 pairwise rows + 6 V rows + 6 L rows       |
| Browser | 8 anchors: C-00, C-01, C-02, C-04, C-08, C-16, C-32, C-63           | 19: the 8 anchors + 6 "all but one" (C-31, C-47, C-55, C-59, C-61, C-62) + 5 pairs |
| Roles   | Section 4 role rows on C-63 at F, and on each app's single set at V | Section 4 role rows on every Browser configuration                                 |

The five pairs in the release Browser set are the pairs with the most built capabilities: CRM and Projects (C-05, 4),
CRM and WMS (C-03, 3), WMS and Ledger (C-34, 3), Pulse and Ledger (C-40, 3), Projects and Pulse (C-12, 3), counted from
the requires column of [`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md) section 5.3. The "all but one" sets test what
every other app does when one app is missing, which is where a hidden dependency shows (MOD-02, R-1 in T-16).

The "6 V rows" put one app at V and the other five at F; the "6 L rows" put one app at L with its data in place and the
other five at F. They are the removal tests of LIFE-03 and MOD-06 for one app at a time.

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

| Id   | Apps                                    | Size | Caps on | Runs in        |
| ---- | --------------------------------------- | ---- | ------- | -------------- |
| C-00 | Portal only                             | 0    | 0       | CI and release |
| C-01 | CRM                                     | 1    | 0       | CI and release |
| C-02 | WMS                                     | 1    | 0       | CI and release |
| C-03 | CRM, WMS                                | 2    | 3       | Release        |
| C-04 | Projects                                | 1    | 0       | CI and release |
| C-05 | CRM, Projects                           | 2    | 4       | Release        |
| C-06 | WMS, Projects                           | 2    | 2       | Release        |
| C-07 | CRM, WMS, Projects                      | 3    | 9       | Release        |
| C-08 | Pulse                                   | 1    | 0       | CI and release |
| C-09 | CRM, Pulse                              | 2    | 2       | Release        |
| C-10 | WMS, Pulse                              | 2    | 2       | Release        |
| C-11 | CRM, WMS, Pulse                         | 3    | 7       | Release        |
| C-12 | Projects, Pulse                         | 2    | 3       | Release        |
| C-13 | CRM, Projects, Pulse                    | 3    | 9       | Release        |
| C-14 | WMS, Projects, Pulse                    | 3    | 7       | Release        |
| C-15 | CRM, WMS, Projects, Pulse               | 4    | 16      | Release        |
| C-16 | Crew                                    | 1    | 0       | CI and release |
| C-17 | CRM, Crew                               | 2    | 1       | Release        |
| C-18 | WMS, Crew                               | 2    | 2       | Release        |
| C-19 | CRM, WMS, Crew                          | 3    | 6       | Release        |
| C-20 | Projects, Crew                          | 2    | 2       | Release        |
| C-21 | CRM, Projects, Crew                     | 3    | 7       | Release        |
| C-22 | WMS, Projects, Crew                     | 3    | 6       | Release        |
| C-23 | CRM, WMS, Projects, Crew                | 4    | 14      | Release        |
| C-24 | Pulse, Crew                             | 2    | 2       | Release        |
| C-25 | CRM, Pulse, Crew                        | 3    | 5       | Release        |
| C-26 | WMS, Pulse, Crew                        | 3    | 6       | Release        |
| C-27 | CRM, WMS, Pulse, Crew                   | 4    | 12      | Release        |
| C-28 | Projects, Pulse, Crew                   | 3    | 7       | Release        |
| C-29 | CRM, Projects, Pulse, Crew              | 4    | 14      | Release        |
| C-30 | WMS, Projects, Pulse, Crew              | 4    | 13      | Release        |
| C-31 | CRM, WMS, Projects, Pulse, Crew         | 5    | 23      | Release        |
| C-32 | Ledger                                  | 1    | 0       | CI and release |
| C-33 | CRM, Ledger                             | 2    | 2       | Release        |
| C-34 | WMS, Ledger                             | 2    | 3       | Release        |
| C-35 | CRM, WMS, Ledger                        | 3    | 8       | Release        |
| C-36 | Projects, Ledger                        | 2    | 2       | Release        |
| C-37 | CRM, Projects, Ledger                   | 3    | 8       | Release        |
| C-38 | WMS, Projects, Ledger                   | 3    | 7       | Release        |
| C-39 | CRM, WMS, Projects, Ledger              | 4    | 16      | Release        |
| C-40 | Pulse, Ledger                           | 2    | 3       | Release        |
| C-41 | CRM, Pulse, Ledger                      | 3    | 7       | Release        |
| C-42 | WMS, Pulse, Ledger                      | 3    | 8       | Release        |
| C-43 | CRM, WMS, Pulse, Ledger                 | 4    | 15      | Release        |
| C-44 | Projects, Pulse, Ledger                 | 3    | 8       | Release        |
| C-45 | CRM, Projects, Pulse, Ledger            | 4    | 16      | Release        |
| C-46 | WMS, Projects, Pulse, Ledger            | 4    | 15      | Release        |
| C-47 | CRM, WMS, Projects, Pulse, Ledger       | 5    | 26      | Release        |
| C-48 | Crew, Ledger                            | 2    | 2       | Release        |
| C-49 | CRM, Crew, Ledger                       | 3    | 5       | Release        |
| C-50 | WMS, Crew, Ledger                       | 3    | 7       | Release        |
| C-51 | CRM, WMS, Crew, Ledger                  | 4    | 13      | Release        |
| C-52 | Projects, Crew, Ledger                  | 3    | 6       | Release        |
| C-53 | CRM, Projects, Crew, Ledger             | 4    | 13      | Release        |
| C-54 | WMS, Projects, Crew, Ledger             | 4    | 13      | Release        |
| C-55 | CRM, WMS, Projects, Crew, Ledger        | 5    | 23      | Release        |
| C-56 | Pulse, Crew, Ledger                     | 3    | 7       | Release        |
| C-57 | CRM, Pulse, Crew, Ledger                | 4    | 12      | Release        |
| C-58 | WMS, Pulse, Crew, Ledger                | 4    | 14      | Release        |
| C-59 | CRM, WMS, Pulse, Crew, Ledger           | 5    | 22      | Release        |
| C-60 | Projects, Pulse, Crew, Ledger           | 4    | 14      | Release        |
| C-61 | CRM, Projects, Pulse, Crew, Ledger      | 5    | 23      | Release        |
| C-62 | WMS, Projects, Pulse, Crew, Ledger      | 5    | 23      | Release        |
| C-63 | CRM, WMS, Projects, Pulse, Crew, Ledger | 6    | 35      | CI and release |

"Runs in" is the API and Browser layers. The unit layer runs every set in CI.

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

| Surface                      | F                     | V                                                | L (data kept)     | A                 | Today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Gap                                                         |
| ---------------------------- | --------------------- | ------------------------------------------------ | ----------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Gate (app shell)             | shown                 | read only, view-only banner, write controls off  | locked screen     | locked screen     | Projects, Pulse, Crew, Ledger render `LockedFrame` in place (`apps/projects/src/app/(app)/layout.tsx:26`; `apps/pulse/src/app/(app)/layout.tsx:32`; `apps/crew/src/app/(app)/layout.tsx:20`; `apps/ledger/src/app/(app)/layout.tsx:20`). CRM redirects to `/[orgSlug]/locked` (`apps/crm/src/server/auth/session.ts:191-192`). WMS redirects to `/locked` (`apps/wms/src/server/shell/shell-props.ts:149`)                                                                                                                                                    | AF-20: no `ViewOnlyGuard` in Crew and Ledger                |
| Own nav                      | shown                 | shown                                            | hidden (no shell) | hidden (no shell) | The shell is replaced by the locked screen, so no nav renders (same lines)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | None                                                        |
| Direct URL to any app page   | shown                 | read only                                        | locked screen     | locked screen     | Same as the gate: the layout runs for every page. Ledger answers 404 for an unknown route (`apps/ledger/src/app/(app)/layout.tsx:31`)                                                                                                                                                                                                                                                                                                                                                                                                                         | None                                                        |
| API read                     | 200                   | 200                                              | 402               | 402               | Projects, Pulse, Crew, Ledger throw `NOT_ENTITLED` when locked (`apps/projects/src/server/plan-gate.ts:26-29`; `apps/pulse/src/server/plan-gate.ts:27-30`; `apps/crew/src/server/plan-gate.ts:26-29`; `apps/ledger/src/server/plan-gate.ts:26-32`), mapped to 402 (`packages/auth/src/domain-errors.ts:12-23`). CRM 402 `entitlement.missing` (`apps/crm/src/server/api.ts:288-303`; `apps/crm/src/server/plan-gate.ts:13-14`). WMS 402 `ENTITLEMENT_MISSING` (`apps/wms/src/server/auth/entitlements.ts:113-124`; `apps/wms/src/server/api/errors.ts:49-50`) | None                                                        |
| API write                    | 2xx                   | 402 read only                                    | 402               | 402               | Same gates throw `plan.read_only` on a write when view only; WMS `PLAN_READ_ONLY` with a fixed list of writes allowed in view only (`apps/wms/src/server/auth/entitlements.ts:90-104`)                                                                                                                                                                                                                                                                                                                                                                        | None                                                        |
| Platform API token           | as API read and write | as API read and write                            | 402               | 402               | Agent endpoints call `assertPlanAllows` (`apps/projects/src/server/agent/endpoint.ts:32`; `apps/pulse/src/server/agent/endpoint.ts:35`; `apps/crew/src/server/agent/endpoint.ts:36`; `apps/ledger/src/server/agent/endpoint.ts:37`); CRM handles platform tokens in `withApi` (`apps/crm/src/server/api.ts:67-68`, `:333`). WMS has no platform token (`packages/db/src/schema/core/api-tokens.ts:11-12`)                                                                                                                                                     | None                                                        |
| Crons and background writers | run                   | no writes                                        | do not run        | do not run        | WMS scheduler full only (`apps/wms/src/server/scheduler/index.ts:55-60`); Pulse full only (`apps/pulse/src/server/domain/cron.ts:57`); Ledger full only (`apps/ledger/src/server/domain/cron.ts:76-78`); Projects drain and automation sweep full only (`apps/projects/src/server/integrations/events.ts:94-95`; `apps/projects/src/server/domain/automation-sweep.ts:293-294`)                                                                                                                                                                               | AF-23 (CRM); M-1 (Crew); M-2 (Projects programs)            |
| Kiosk and public links       | work                  | read only: reading sent documents yes, writes no | refused           | refused           | Pulse devices treat view only as locked (`apps/pulse/src/server/domain/devices.ts:304`). CRM public forms full only (`apps/crm/src/server/services/board-views-forms.ts:185`). Projects forms full only (`apps/projects/src/server/domain/forms.ts:315`). Ledger invoice links keep reading in view only, by design (`apps/ledger/src/server/domain/public-links.ts:83-85`)                                                                                                                                                                                   | M-3 (Crew kiosk), M-5 (Crew agency, Ledger estimate answer) |
| Exempt paths                 | answer                | answer                                           | answer            | answer            | WMS exempts health, cron tick and bootstrap (`apps/wms/src/server/auth/entitlements.ts:35`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | None                                                        |

The rule for view only comes from the billing contract: "If a path cannot be made view only safely, treat `read_only`
as `locked` for that path" (`docs/billing/CONTRACTS.md:2267`), and its table says Pulse cron and kiosk links treat
view only as locked (`docs/billing/CONTRACTS.md:2505`). The spec says every write is refused in view only
(`docs/billing/SPEC.md:787-796`).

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

Today, against that table:

- **V on the provider hides the card** in CRM, WMS, Projects, Pulse, Crew and Ledger, because each checks full access
  for a sibling (AF-18; for example `apps/projects/src/server/entitlements.ts:48-59` uses `isEntitled`, full only, at
  `packages/entitlements/src/read.ts:208-210`). Portal uses "not locked" (`apps/portal/src/server/entitlements.ts:88`).
  The matrix expects CR-4 and marks these rows as known failures under AF-18 until T-05 lands.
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

| Surface                  | Expected                                                                                    | Today                                                                                                                                                                                                                                                                        | Gap             |
| ------------------------ | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Launcher tiles           | One tile per app at F or V that the user may open (org role and app role); none for L and A | Tiles filtered by "not locked" and by the warehouse-only role (`apps/portal/src/app/(app)/page.tsx:241-251`; `apps/portal/src/server/entitlements.ts:76-95`). App role `none` is not checked                                                                                 | M-4             |
| Tile badge               | Trial, Active, Payment due, View only, Included, from the plan state                        | `planBadgeFor` (`packages/billing/src/plan-state.ts:1023-1032`); under allow-all every tile shows Included (`apps/portal/src/server/entitlements.ts:70-73`)                                                                                                                  | AF-01, AF-06    |
| "Add more" apps          | Lists apps not in the plan; never shown to warehouse-only users                             | `apps/portal/src/app/(app)/page.tsx:264`                                                                                                                                                                                                                                     | None            |
| C-00 Portal only         | No tiles; the empty state points to the plan                                                | `NoAppsOnPlan` (`apps/portal/src/app/(app)/page.tsx:114`, `:270`)                                                                                                                                                                                                            | None            |
| App switcher (every app) | Same list as the tiles; V opens                                                             | `canOpenApp` (`packages/ui/src/app-switcher/model.ts:123-133`), view only opens (`packages/ui/src/app-switcher/app-switcher.test.ts:60`). Whether every app passes plan badges to it **(unverified)**                                                                        | M-4 applies too |
| Global search            | One source per app at F or V; none for L and A; none when the user's app role is `none`     | Sources come from entitled modules (`apps/portal/src/app/api/search/route.ts:137`; `apps/portal/src/server/search/run.ts:69-92`); Crew, Ledger and Pulse return nothing for role `none` (`apps/portal/src/server/search/sources/crew.ts:33`; `ledger.ts:126`; `pulse.ts:43`) | AF-10           |
| Search hints             | Same rule as search                                                                         | Reads `pulse.clients` with only a table probe, no entitlement or role check (`apps/portal/src/server/search-hints.ts:23-45`)                                                                                                                                                 | M-6             |
| Ask                      | Pulse and Ledger answers only when that app is at F or V and the user may see money         | `hasPulse` and `hasLedger` from entitled (`apps/portal/src/app/api/ask/route.ts:98-99`); "no access" answers (`apps/portal/src/server/ask/overhead.ts:106`, `:131`)                                                                                                          | None            |
| Setup guide              | Steps for apps in the plan or granted by hand                                               | `chosenProducts` (`apps/portal/src/server/onboarding.ts:79-91`); WMS steps only for the platform org or a real WMS row                                                                                                                                                       | None            |
| Billing-only role        | Billing page only                                                                           | Redirect to `/billing` (`apps/portal/src/app/(app)/page.tsx:172`)                                                                                                                                                                                                            | None            |

### 3.5 Mismatches found here

Not yet recorded as AF findings. T-07 turns each into a failing test with the fix id once the fix list has one.

| Id  | Sev    | Mismatch                                                                                                                                                                                                                                                             | Where                                                                                                                                                                                                          | Req             |
| --- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| M-1 | medium | The Crew cron runs the attendance rollover, certificate notices and connected-apps sync for every org with sites, with no Crew access check. An org that dropped Crew keeps getting writes and mail. The plan-gate comment says background work stops without access | `apps/crew/src/server/domain/cron.ts:32-89`; compare `apps/crew/src/server/plan-gate.ts:2-4` and `docs/billing/CONTRACTS.md:2505`                                                                              | MOD-06, LIFE-03 |
| M-2 | medium | The Projects heartbeat runs the program sweep (schedule generation, due charges, reminders) for every org with live programs, with no Projects access check, while the event drain and automation sweep beside it check for full access                              | `apps/projects/src/app/api/v1/integrations/events/route.ts:84-89`; `apps/projects/src/server/domain/programs/sweep.ts:63-67`; compare `events.ts:94-95`, `automation-sweep.ts:293-294`                         | MOD-06, LIFE-03 |
| M-3 | medium | The Crew kiosk refuses only when Crew is locked, so a view-only org keeps writing punches. The spec refuses every write in view only, and the contract says kiosk links treat view only as locked                                                                    | `apps/crew/src/server/domain/kiosk-public.ts:104`; `docs/billing/SPEC.md:787-796`; `docs/billing/CONTRACTS.md:2267`, `:2505`                                                                                   | LIFE-03, CFG-08 |
| M-4 | medium | The Portal launcher shows a tile for an app where the user's app role is `none`. The app then shows its no-access screen. CFG-01 asks for only entitled and authorized apps, and Portal search already hides those sources                                           | `apps/portal/src/app/(app)/page.tsx:241-251`; compare `apps/pulse/src/app/(app)/layout.tsx:33-38` and `apps/pulse/src/lib/permissions.ts:146-154` (a member gets the workspace default, `none` unless changed) | CFG-01, AZ-20   |
| M-5 | low    | Two more public writers refuse only when locked: the Crew agency link lets an agency submit rows, and the Ledger estimate link records a customer's accept or decline                                                                                                | `apps/crew/src/server/domain/agency-public.ts:82`, `:180`; `apps/ledger/src/server/domain/estimate-links.ts:69`, `:177-197`                                                                                    | LIFE-03         |
| M-6 | low    | Portal search hints read `pulse.clients` names for any signed-in member, whatever the Pulse state and the user's Pulse role                                                                                                                                          | `apps/portal/src/server/search-hints.ts:23-45`                                                                                                                                                                 | CFG-07, AZ-20   |

Already recorded, and checked by the matrix as known failures: AF-01 and AF-06 (allow-all), AF-10 (search re-implements
authorization), AF-14 (module list redefined by five runners), AF-18 (view-only sibling hides integrations), AF-20
(no view-only guard in Crew and Ledger), AF-21 (no e2e step in CI), AF-23 (CRM crons), AF-26 (WMS scope fallback), G-2
(CRM WMS peek).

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

| Id   | Case                                                                                                         | Expected                                                   | Today and notes                                                                                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N-1  | Another org's record id on every app API (read, update, delete), and in link fields                          | 404; nothing written                                       | `NOT_FOUND` maps to 404 (`packages/auth/src/domain-errors.ts:12-23`). AF-33 (Projects customer link) is the known case, F-107                                                                       |
| N-2  | A user whose app role is `none` opens the app, its API, the tile and search                                  | No-access screen; 403; no tile; no results                 | Screen and search correct (3.4); tile wrong (M-4)                                                                                                                                                   |
| N-3  | A write in a view-only app, by UI and by API                                                                 | Control disabled; 402 `plan.read_only` or `PLAN_READ_ONLY` | Gates correct (3.2); UI guard missing in Crew and Ledger (AF-20)                                                                                                                                    |
| N-4  | A direct URL and API call into a locked app, and into an absent app                                          | Locked screen; 402                                         | Correct (3.2)                                                                                                                                                                                       |
| N-5  | A platform API token for an app the org lacks; a read token used to write; a token of a viewer used to write | 402; 403; 403                                              | Plan part correct (3.2). Scope and role parts **(unverified per app)**. A token never exceeds its creator's role (AF-25 owner decision)                                                             |
| N-6  | A WMS API user calls a route outside its rights; a platform token is sent to WMS                             | 403; 401                                                   | WMS has its own API users (`apps/wms/src/server/db/seed/access.ts:280`), no platform tokens (`api-tokens.ts:11-12`). **(unverified 401)**                                                           |
| N-7  | Kiosk and public links with the app at V and at L                                                            | V: reads only; L: refused                                  | Pulse correct; Crew kiosk and agency, Ledger estimate answer write at V (M-3, M-5)                                                                                                                  |
| N-8  | Every cron run for an org at V, at L and at A                                                                | No write, no mail for that org                             | WMS, Pulse, Ledger correct; CRM (AF-23), Crew (M-1), Projects programs (M-2) wrong                                                                                                                  |
| N-9  | Remove an app while a user is signed in, then act                                                            | Refused on the next request                                | The cache re-reads after a billing stamp change (`packages/entitlements/src/read.ts:11`; trigger in `packages/db/drizzle/0010_core_billing_round3.sql:71`)                                          |
| N-10 | Warehouse-only user opens Projects, Pulse, CRM or Ledger by URL                                              | No access                                                  | Portal hides them (`apps/portal/src/app/(app)/page.tsx:175-176`). The pm-bridge role parser ignores `warehouse` (`packages/pm-bridge/src/permissions.ts:18-27`); each app's result **(unverified)** |
| N-11 | Billing-only user opens any app                                                                              | No access                                                  | Portal redirects (`page.tsx:172`); apps **(unverified)**                                                                                                                                            |
| N-12 | Deactivated member signs in to any app                                                                       | No access                                                  | Role parses to none (`packages/pm-bridge/src/permissions.ts:19`); each app **(unverified)**                                                                                                         |
| N-13 | No entitlement row, an unknown module, an unknown role string (AZ-20)                                        | Locked; locked; no access                                  | No row is locked (`packages/entitlements/src/read.ts:187-205`); the module list guard at `modules.ts:15-17`                                                                                         |
| N-14 | CRM account card with WMS at L (G-2)                                                                         | No WMS counts                                              | Counts shown (`apps/crm/src/server/services/wms-link.ts:55-57`)                                                                                                                                     |
| N-15 | Portal search hints with Pulse at L, and with Pulse role `none`                                              | No Pulse names                                             | Names shown (M-6)                                                                                                                                                                                   |

## 5. How T-07 implements it

### 5.1 Data setup per configuration

- **Gate mode.** Servers run as production builds with `ENTITLEMENTS_DEV_ALLOW_ALL` off. Today the apps allow every app
  whenever `NODE_ENV` is not production (for example `apps/projects/src/server/entitlements.ts:21-25`; AF-06, fix F-108
  in review), and the package reads the flag in `packages/entitlements/src/dev.ts:20`. A test run under allow-all proves
  nothing (CM-5).
- **Orgs.** One "full data" org with records in all six apps (the seeded demo org) is used for every L state, so a locked
  app has data that could leak. Fresh orgs are made per configuration for A states, with data seeded only for the apps
  at F, V or L. The Ledger e2e support already creates orgs and grants (`apps/ledger/e2e/support/db.ts:94-118`).
- **Setting each state** (CM-4):
  - F: `grantModule`, an `active` row (`packages/entitlements/src/grant.ts:30-38`); the CLI does the same with source
    `manual` (`packages/entitlements/scripts/grant.ts:6-8`).
  - V: `setEntitlement` with a `trialing` row of source `trial` and a period end in the past, which the access rule reads
    as `read_only` (`packages/entitlements/src/write.ts:31`; `read.ts:187-205`). There is no CLI for it today.
  - L: `revokeModule`, a `canceled` manual row, which reads as `locked` (`packages/entitlements/src/grant.ts:41-48`).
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

| Layer   | CI                                     | Release                              |
| ------- | -------------------------------------- | ------------------------------------ |
| Unit    | Under 30 seconds                       | Same                                 |
| API     | Under 10 minutes for 30 configurations | Under 30 minutes for 98              |
| Browser | Under 15 minutes for 8, after build    | Under 45 minutes for 19, after build |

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

## 6. Decisions

Each is Decided 2026-12-10 under autonomous execution, pending owner review (OR-?).

**CM-1: how to cut the state space.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-?).

- Options: (a) run all 4096 state vectors end to end; (b) run only the 64 app sets at full; (c) exhaustive pure unit
  tests on 729 vectors, all 64 sets at full through the API, and a pairwise covering array (22 rows) for the states.
- **Recommended: (c).** Every built capability needs two apps, so pairwise coverage reaches each state of each
  capability (2.3). (a) costs hours per run for no extra coverage; (b) never tests view only or locked with data.

**CM-2: the CI set and the release set.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-?).

- Options: (a) everything on every PR; (b) anchors only, the full set by hand before a release; (c) CI runs 729 unit
  vectors, 30 API configurations and 8 Browser configurations; release runs 729, 98 and 19.
- **Recommended: (c).** It matches the brief's split of light tests on all 64 and expensive workflows on standalone,
  key pairs and the full suite ([`BRIEF.md`](BRIEF.md) section 13), and keeps PR runs inside the budget in 5.3.

**CM-3: status codes for refusals.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-?).

- Options: (a) 403 for every refusal; (b) keep 402 for plan refusals, 403 for permission refusals, 404 for ids outside
  the user's org or scope; (c) 404 for everything.
- **Recommended: (b).** It is what the shared error map does today (`packages/auth/src/domain-errors.ts:12-23`), the
  three causes need different messages, and 404 does not reveal that another org's record exists. The locked page may
  stay an in-place frame or a redirect per app; the matrix accepts both and checks that nothing of the app renders.

**CM-4: how a test puts an app in view only.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-?).

- Options: (a) drive the real billing flow (trial, then skip days in the test gateway); (b) write the entitlement row
  directly through `setEntitlement` in a harness helper; (c) add a view-only command to the grant CLI.
- **Recommended: (b)** for the matrix, with (a) kept for the billing suite. (b) is fast and exact. (c) can follow if
  people need it by hand; T-00's plan-state command is the place for it.

**CM-5: which gate the matrix runs against.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-?).

- Options: (a) dev servers as they are; (b) production builds with allow-all off.
- **Recommended: (b).** Under (a) every app is open (AF-06), so the matrix would pass while proving nothing. Turning
  the gate on in production stays the owner's call (OA-05); the matrix only needs it off in the test environment.

**CM-6: the oracle, and known failures.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-?).

- Options: (a) hand-written expectations per configuration; (b) expectations computed from the T-16 registry under
  CR-4, starting with a characterization snapshot of today (CR-7), with known mismatches listed as expected failures
  keyed by fix id.
- **Recommended: (b).** One source of truth, 64 configurations without 64 hand tables, and drift shows as a diff. The
  expected-failure list keeps the gate green while the AF and M items are open, and fails when one is fixed without
  updating it.

**CM-7: locked versus absent.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-?).

- Options: (a) test locked only, since the gate treats both the same; (b) test both, locked on an org with data.
- **Recommended: (b).** Leaks happen through data left behind (G-2 and M-6 are both of this kind). Absent proves the
  empty paths; locked proves nothing leaks.

**CM-8: launcher tiles and the user's app role.** Decided 2026-12-10 under autonomous execution, pending owner review
(OR-?).

- Options: (a) tiles follow the plan only; (b) tiles follow the plan and the user's app role, as search already does.
- **Recommended: (b).** CFG-01 says only entitled and authorized apps. A tile that opens a no-access screen is the
  disabled-feature pattern the brief rules out (section 6). This is M-4.

**CM-9: background and public writers in view only.** Decided 2026-12-10 under autonomous execution, pending owner
review (OR-?).

- Options: (a) view only lets background and public writers continue; (b) view only stops every write, from crons,
  kiosks and public links; reading a document already sent still works.
- **Recommended: (b).** It is the billing spec and contract (`docs/billing/SPEC.md:787-796`;
  `docs/billing/CONTRACTS.md:2267`) and what Pulse does. A Ledger customer opening a sent invoice keeps working; an
  estimate answer shows a message to contact the company. This covers M-1, M-2, M-3 and M-5.

**CM-10: where results are recorded.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-?).

- Options: (a) a committed results table; (b) an index file in the evidence folder plus CI artifacts.
- **Recommended: (b).** ADR-002 keeps binaries out of the repository. The index points at the run and artifact.

**CM-11: runtime budget.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-?).

- Options: (a) no budget; (b) the targets in 5.3, with the matrix as its own CI job.
- **Recommended: (b).** A gate that is slow gets skipped. If the Browser layer passes 15 minutes in CI, the anchors
  stay and the shards grow; the set does not shrink.

## 7. Unverified

- Whether each app's switcher gets plan badges, so that it hides locked apps the same way Portal does.
- Per-endpoint scope checks for S-1, S-3 and S-4; the threshold at which Pulse hides money.
- What a warehouse-only, billing-only or deactivated user sees when opening each app by URL (N-10 to N-12).
- Token scope and role refusals per app (N-5) and the WMS answer to a platform token (N-6).
- Whether Projects' notification mail in the heartbeat checks Projects access.
- Which seeded Projects users to use for project roles.
- The runtime figures in 5.3 are targets; nothing has been timed.
- T-16 citations reused here were spot-checked (`detect.ts`, `sibling.ts`, `wms-link.ts`, `wms-activity.ts:417`,
  `crm-accounts.ts:58`), not each re-read.
