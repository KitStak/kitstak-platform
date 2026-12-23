# Permission registry, role templates and authorization policy

**Status: Live.** Roadmap task T-20 ([`ROADMAP.md`](ROADMAP.md)). This file names every permission in one
`app.resource.action` registry, maps each one to the check that exists today, proposes role templates per app and for
the organization, states how permissions combine with entitlement, scope, ownership, field rules, API tokens and kiosks,
and plans the tests that prove the move to central authorization (T-08) changes nobody's access.

Requirements covered (ids in [`TARGET.md`](TARGET.md)): AZ-21 in full as a design; AZ-22 and AZ-23 as rules and tests;
CORE-10 and AZ-01 to AZ-20 as the design T-08 builds, with facility scope (AZ-13), customer scope (AZ-14) and the
database layer (AZ-19) in sections 5.4 to 5.6. The brief asks for this deliverable in section 16
([`BRIEF.md`](BRIEF.md) line 693) and describes it in section 18 (lines 756 to 923).

## 1. How to read it

- **Code read at** commit `92fb1e06` (branch `mike/t20-permission-registry`). It has only docs on top of `main`
  `51ca1c85`, so the code is `main`. Fixes in review are not in this tree. Where one changes a fact here, the row says
  so: F-110 ([#221](https://github.com/KitStak/kitstak-platform/pull/221), WMS grant limit), F-112
  ([#219](https://github.com/KitStak/kitstak-platform/pull/219), token managers with several roles), F-114
  ([#222](https://github.com/KitStak/kitstak-platform/pull/222), WMS users with no warehouse).
- **Citations** are `path:line` from the repository root. A claim marked **(unverified)** was not confirmed in code.
- **Today** means the seven permission models of [`CURRENT_STATE.md`](CURRENT_STATE.md) section 3: CRM, WMS, Projects,
  Pulse, Crew, Ledger, and Core with Portal.
- **Permission** is layer 4 of the brief's six layers (B 18.1): may this person do this action. It is never a
  capability (layer 1 and 2, [`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md), T-16) and never a scope (layer 5).
  CR-3 keeps the two registries disjoint; section 3.1 states how.
- **Risk:** **H** (high) is sensitive in the sense of AZ-22: money posting, payroll and pay, inventory adjustment,
  deletion and purge, role and permission management, closed period changes. **M** is any other write. **L** is a read,
  a print or an export of data the role can already read.
- **Status marks in the registry:** **(U)** unchecked: the permission exists today but no server code checks it.
  **(new)** a name for a check that exists today without a named permission.
- **Findings:** AF-n are in [`CURRENT_STATE.md`](CURRENT_STATE.md). PG-n are gaps found here with no AF yet
  (section 2.5). Decisions PR-1 to PR-12 are in section 7 and wait for owner review in
  [`OWNER_REVIEW.md`](OWNER_REVIEW.md).
- **T-16 inputs** were re-read in code before use: the capability ids of `CAPABILITY_REGISTRY.md` sections 5.2 and 5.3,
  and the checks section 3.9 cites for them. Where the T-16 text named a permission loosely ("Ledger invoice right"),
  section 3.9 names the exact check.

## 2. Today: seven permission models

### 2.1 Side by side

| Model           | Where defined                                                                                                                                                                   | Vocabulary and count                                                                                                                                                                        | Roles                                                                                                                                                                                         | Custom roles                 | Several roles                                                                                                                                          | Scopes                                                                                                                             | Field rules                                                                                                                                                                  | How checked                                                                                                                                                                     | Tests                                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CRM             | `apps/crm/src/server/rbac/permissions.ts:15-61` (list), `:116-122` (role sets)                                                                                                  | `resource:action`, 35                                                                                                                                                                       | Org roles owner, admin, member, viewer, guest (`:12`); board roles owner, editor, viewer, subscriber (`apps/crm/src/server/services/access.ts:26`)                                            | No                           | Union of every known org role (`permissions.ts:145-149`, `apps/crm/src/server/auth/session.ts:92-101`)                                                 | Board and workspace membership and privacy (`services/access.ts:1-12`, `:55-60`)                                                   | None in CRM; reads WMS carrier cost visibility for WMS activity (`services/wms-activity.ts:302`)                                                                             | `withApi({ permission })` with an audit row on denial (`apps/crm/src/server/api.ts:308-330`); owner and admin bypass in services (`services/context.ts:30-32`)                  | `apps/crm/src/server/rbac/permissions.test.ts`; `apps/crm/src/server/api.test.ts`                                                                                        |
| WMS             | Tree `apps/wms/src/server/auth/permission-catalog-data.ts:45`; keys `permission-catalog.ts:38-61`; default sets `:221-233`                                                      | `group.page.action`, 380 on 85 pages (counted by importing the catalog)                                                                                                                     | Built in Admin (380), Supervisor `manager` (370), Warehouse Clerk `operator` (197), Viewer (66) (`permission-catalog.ts:236-241`); legacy `admin` bypass (`permissions.ts:55-57`)             | Yes, any set of catalog keys | Union of role rows plus self service keys (`apps/wms/src/server/auth/permissions.ts:69-82`)                                                            | Warehouses and clients; cross scope is 404 (`apps/wms/src/server/auth/scope.ts:1-18`, `:58-65`, `:137-140`)                        | Three subtractive restrictions per role: carrier cost, carrier account data, rate shopping data, union across roles (`permissions.ts:10-11`, `:127-150`; `lib/enums.ts:291`) | `defineRoute({ permission })`, any of a list, audit on denial (`apps/wms/src/server/api/define-route.ts:217-220`); `requirePagePermission` for pages (`permissions.ts:112-123`) | `apps/wms/tests/unit/foundation-f3/permissions.test.ts`, `scope.test.ts`; `tests/unit/auth/warehouse-org-role.test.ts`                                                   |
| Projects        | `apps/projects/src/lib/permissions.ts:43-62` (org), `:98-148` (project)                                                                                                         | `resource:action`, 29 (8 org, 21 project)                                                                                                                                                   | Org roles by rank (`:14-23`); project roles owner, editor, commenter, viewer (`:24-29`), implicit role on org visible projects (`:79-96`)                                                     | No                           | Highest org role (`:32-41`)                                                                                                                            | Project membership and visibility (`:88-96`)                                                                                       | Program money by explicit role at or above `money_min_role` (`:176-183`)                                                                                                     | `requireOrg`, `requireProject`, `requireTask` (`apps/projects/src/server/domain/access.ts:43`, `:97`, `:114`); `requireProgram` (`server/domain/programs/access.ts:88`)         | `apps/projects/src/lib/permissions.test.ts`                                                                                                                              |
| Pulse           | `apps/pulse/src/lib/permissions.ts:62-112`                                                                                                                                      | `resource:action`, 23, plus money and wage visibility                                                                                                                                       | owner, admin, manager, supervisor, viewer, none by rank (`:37-47`); explicit row, else the WMS user row, else the org role (`apps/pulse/src/server/domain/access.ts:80-101`)                  | No                           | Highest org role (`permissions.ts:25-34`)                                                                                                              | None                                                                                                                               | Money (`permissions.ts:133-136`) and wages (`:139-141`), hidden on the server                                                                                                | `requirePulse`, `requireMoney` (`server/domain/access.ts:213-230`)                                                                                                              | `apps/pulse/src/lib/permissions.test.ts`; `server/domain/access.test.ts`; bridge parity `server/integrations/bridge-parity.test.ts`                                      |
| Crew            | `apps/crew/src/lib/permissions.ts:46-108`                                                                                                                                       | `resource:action`, 29, plus 3 self actions (`:121`)                                                                                                                                         | owner, admin, payroll, supervisor, lead, viewer, none by rank (`packages/crew-bridge/src/access.ts:23-31`); explicit row, else the org role (`:96-110`)                                       | No                           | Highest org role, `warehouse` counted (`crew-bridge/src/access.ts:32-39`, `:56-65`)                                                                    | Sites for supervisors and leads, `null` is all sites (`crew-bridge/src/access.ts:101-102`; `docs/crew/SPEC.md:130`); a lead's crew | Pay from payroll up, private details from supervisor up (`crew-bridge/src/access.ts:83-85`)                                                                                  | `requireCrew`, `requireSelf` (`apps/crew/src/server/domain/access.ts:51`, `:62`); site checks inside the domain (for example `server/domain/people.ts:70-77`)                   | `apps/crew/src/lib/permissions.test.ts`; `server/domain/scope-review.db.test.ts`                                                                                         |
| Ledger          | `packages/ledger-bridge/src/types.ts:37-60` (rights), `packages/ledger-bridge/src/rights.ts:12-37` (table)                                                                      | `resource:action` rights, 22                                                                                                                                                                | owner, admin, bookkeeper, approver, viewer, submitter, none, as a table, not a rank (`types.ts:10-19`, `:36`); explicit row, else the org role (`packages/ledger-bridge/src/access.ts:45-63`) | No; two per person switches  | Highest org role (`apps/ledger/src/lib/permissions.ts:32-41`)                                                                                          | Expense ownership (submitters see their own, `apps/ledger/src/server/domain/expense-reads.ts:8`)                                   | Balances outside Ledger by `money:read` or a switch (`types.ts:69-70`)                                                                                                       | `requireRight` (`apps/ledger/src/server/domain/access.ts:50`)                                                                                                                   | Rights table test `packages/ledger-bridge/src/bridge.test.ts:40`; also `apps/ledger/src/server/domain/hardening.db.test.ts`, `invoices.db.test.ts`                       |
| Core and Portal | Better Auth org roles `packages/auth/src/access-control.ts:42-76`; billing `packages/billing/src/server/access.ts:40-61`; Portal role reads `apps/portal/src/server/orgs.ts:47` | Better Auth statements, 14 (organization 2, member 3, invitation 2, team 3, ac 4, read in `better-auth@1.7.21` `plugins/organization/access/statement.mjs`); Portal has no named permission | owner, admin, member, viewer, guest, `billing`, `warehouse` (`access-control.ts:42-76`); billing managers in `core.billing_managers`                                                          | No                           | Better Auth: every role in the comma list; Portal: first in the list (`orgs.ts:47`, AF-11); billing: every part (`billing/src/server/access.ts:46-53`) | Org membership                                                                                                                     | None                                                                                                                                                                         | Better Auth endpoints; Portal checks role names inline (`apps/portal/src/server/onboarding-actions.ts:30`, `:48`; `apps/portal/src/features/api-tokens/token-model.ts:20-28`)   | `packages/auth/src/access-control.test.ts`; `apps/portal/src/features/api-tokens/token-model.test.ts`; e2e `apps/portal/e2e/roles.spec.ts`, `billing-role-guard.spec.ts` |

### 2.2 Where a role comes from

| App      | Step 1                                               | Step 2                                                                                                                        | Step 3                                                                                                                                                      |
| -------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CRM      | `core.member.role`, every known part                 | none                                                                                                                          | none                                                                                                                                                        |
| WMS      | Legacy `admin` on the WMS profile: everything        | `user_roles` rows in the tenant schema                                                                                        | No rows and a WMS profile: the default set of the legacy role (`permissions.ts:58-67`). No profile: nothing. `core.member.role` is not read for permissions |
| Projects | Org role (highest)                                   | Explicit `pm.project_members` row                                                                                             | Implicit project role from the org role on org visible projects (`permissions.ts:79-96`)                                                                    |
| Pulse    | Explicit `pulse.member_roles` row                    | **The person's active user row in the org's WMS schema, matched by email** (`apps/pulse/src/server/domain/access.ts:105-127`) | Org role: owner to owner, admin to admin, member to the workspace default, others none (`packages/pulse-bridge/src/access.ts:61-69`)                        |
| Crew     | Explicit `crew.member_roles` row with its sites      | none                                                                                                                          | Org role: owner, admin; member and `warehouse` to the workspace default (`crew-bridge/src/access.ts:72-81`)                                                 |
| Ledger   | Explicit `ledger.member_roles` row with two switches | none                                                                                                                          | Org role: owner, admin; **member, viewer and guest** to `submitter` when that is the default, else none (`ledger-bridge/src/access.ts:45-50`)               |
| Portal   | First role in `core.member.role` (`orgs.ts:47`)      | Billing manager row (`billing/src/server/access.ts:51`)                                                                       | none                                                                                                                                                        |

The WMS step for Pulse is a role source owned by another app. Pulse maps it with `pulseRoleFromWmsUser`
(`apps/pulse/src/server/domain/access.ts:52-67`, the same in `packages/pulse-bridge/src/access.ts:44-57`): API users
and client users get none, an `Owner` user type or legacy `admin` gets **admin**, `manager` gets manager, `operator`
gets supervisor. The bridge version is what Portal search, Portal Ask and Projects use
(`apps/portal/src/server/search/sources/pulse.ts:39`, `apps/portal/src/server/ask/pulse-profit.ts:207`,
`apps/projects/src/server/integrations/pulse-profit.ts:136`). PG-1 lists what this allows.

### 2.3 API tokens and kiosks today

| Principal                        | How it is checked                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Platform token `ks_pat_`         | Scopes `crm:read` to `ledger:write`, write implies read, no WMS scope (`packages/db/src/schema/core/api-tokens.ts:15-26`). Never more than the owner's role: the app runs its normal checks as that person (`packages/db/src/api-tokens.ts:7-10`). Made by any member in Portal for apps the plan includes (`apps/portal/src/server/api-token-actions.ts:57-96`, `apps/portal/src/server/token-apps.ts:9-13`; AF-25).                      |
| Platform token in CRM            | Only on routes that set `platformToken`; `crm:read` and `crm:write` map to fixed CRM permissions (`apps/crm/src/server/services/platform-token-model.ts:19-22`); the route permission must be in the token's set and the role's (`apps/crm/src/server/api.ts:308-315`)                                                                                                                                                                     |
| Platform token in the other apps | An agent endpoint runs one allowlisted action, read or write level, as the token's owner (`packages/db/src/agent/endpoint.ts:1-9`); action lists in `apps/projects/src/server/agent/actions.ts:148`, `apps/pulse/src/server/agent/actions.ts:153`, `apps/crew/src/server/agent/actions.ts:91`, `apps/ledger/src/server/agent/actions.ts:68`. Deletes and sharing are left out on purpose (`apps/projects/src/server/agent/actions.ts:6-8`) |
| CRM personal token `ks_live_`    | Scopes `boards:read`, `boards:write`, `updates:write`, `members:read`, `webhooks:manage`, `audit:read`; effective set is role permissions intersected with scope permissions (`apps/crm/src/server/services/admin-token-scopes.ts:9-25`, `:41-47`); only owners and admins may add `audit:read` (`services/admin-security.ts:468`); made by holders of `api_token:manage` (member and up)                                                  |
| WMS                              | Accepts no platform token (no `ks_pat_` reference in `apps/wms/src`)                                                                                                                                                                                                                                                                                                                                                                       |
| Crew kiosk                       | No session. A device link token in `Authorization: Kiosk`, same origin, rate limited, never pay or private fields (`apps/crew/src/server/http/kiosk.ts:1-4`); routes `identify`, `punch`, `photo`, `state` under `apps/crew/src/app/api/v1/kiosk/`                                                                                                                                                                                         |
| Pulse floor tablet               | A device link for one site, then a person's 4 digit PIN gives a 12 hour session that may only log production (`apps/pulse/src/server/domain/devices.ts:1-12`); only people who hold `production:log` appear (`:350`, `:609`)                                                                                                                                                                                                               |

### 2.4 Inconsistencies between the models

1. **Seven vocabularies.** Separators `:` and `.`; 380 WMS keys beside 22 Ledger rights; the same action has different
   names (`import:run` in Pulse, Crew and Ledger; `data:import` in CRM; `import_file` on WMS pages).
2. **Several roles are read three ways** (AF-11): union (CRM, WMS role rows), highest (Projects, Pulse, Crew, Ledger),
   first in list (Portal, `orgs.ts:47`).
3. **Org role lists differ.** CRM, Projects, Pulse and Ledger know five org roles; Crew also knows `warehouse`
   (`apps/crew/src/lib/permissions.ts:23`); WMS ignores the org role for permissions and reads its own profile.
4. **The workspace default role reaches different org roles:** Pulse members only; Crew members and `warehouse`;
   Ledger members, viewers and guests (PG-2).
5. **Rank or table.** CRM and WMS hold sets; Projects, Pulse and Crew rank roles; Ledger uses a table so that
   approving and paying stay apart (`packages/ledger-bridge/src/types.ts:36`).
6. **Custom roles only in WMS** (AZ-07).
7. **Empty scope means opposite things.** WMS with no warehouse rows sees all warehouses today and none after F-114
   (AF-26); a Crew supervisor with `site_ids` null sees all sites, by spec (`docs/crew/SPEC.md:130`), and a supervisor
   by default role always has null (PG-5).
8. **One app's role raises or lowers another's.** Pulse takes a role from the WMS user row ahead of the org role
   (section 2.2, PG-1). No other app does.
9. **Field rules point both ways.** WMS restrictions subtract and the union of roles hides more; Pulse, Crew, Ledger and
   Projects grant visibility and the highest role shows more.
10. **Same word, different power.** A CRM `viewer` may comment (`permissions.ts:99`); a Pulse `viewer` may export
    (`apps/pulse/src/lib/permissions.ts:103`); a Ledger `viewer` reads every money screen (`rights.ts:13-14`); a Crew
    `viewer` sees no time cards (`docs/crew/SPEC.md:132`).
11. **Who may hand out roles.** CRM: rank, an actor acts only on lower ranks (`permissions.ts:159-162`,
    `apps/crm/src/server/services/members.ts:125`); Pulse, Crew, Ledger: only an owner makes an owner
    (`apps/pulse/src/server/domain/roles.ts:106-108`, `apps/crew/src/lib/permissions.ts:129-133`,
    `apps/ledger/src/lib/permissions.ts:44-48`); WMS: only an admin grants Admin (`apps/wms/src/server/repositories/users.ts:557-558`),
    anything else is open until F-110 (AF-07).
12. **Tokens.** Two token kinds in CRM; WMS takes none; the other four use agent endpoints with their own action lists.

### 2.5 Gaps found here with no AF yet

They become the next free AF ids when recorded in [`CURRENT_STATE.md`](CURRENT_STATE.md).

| Id   | Sev  | Gap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Where                                                                                                                                                                                                                                                                                                                                             | Req                 |
| ---- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| PG-1 | high | Pulse takes a role from the WMS user row ahead of the org role (`apps/pulse/src/server/domain/access.ts:85-94`). The WMS user save schema accepts user type `Owner` (`apps/wms/src/lib/grid-defs/admin/users.ts:43`) though the screen offers only Operation and Client (`:9`); `createUser` and `updateUser` write it unchecked (`apps/wms/src/server/repositories/users.ts:464`, `:572`); the only admin guard is on the Admin role (`:557`), and F-110 checks roles, not user type. So anyone with `settings.users.edit` (the built in Supervisor holds it) can set their own or another member's user type to `Owner` and become Pulse **admin** (`packages/pulse-bridge/src/access.ts:53`): wages, labor rates, period close and `roles:manage`. With that they can write explicit Pulse rows, with no self guard (`apps/pulse/src/server/domain/roles.ts:95-120`), that outlive the WMS row. Pulse reads only the tenant row (status `active`, `pulse-bridge/src/access.ts:133`), never the WMS entitlement, so a locked WMS keeps granting. The org role is never a floor: a WMS row can also lower an org owner's Pulse role. A WMS user who holds only custom roles gets legacy `operator` (`users.ts:261-267`), so Pulse supervisor. The email match itself is safe. Fix in progress: F-121 | `apps/pulse/src/server/domain/access.ts:52-67`, `:80-101`, `:105-127`, `:182-186`; `packages/pulse-bridge/src/access.ts:44-57`, `:133`, `:145-148`, `:160-177`; `apps/wms/src/server/repositories/users.ts:261-267`, `:464`, `:557`, `:572`; `apps/wms/src/lib/grid-defs/admin/users.ts:9`, `:43`; `apps/pulse/src/server/domain/roles.ts:95-120` | AZ-08, AZ-09, AZ-04 |
| PG-2 | low  | Ledger's workspace default role (`submitter`) applies to org viewers and guests as well as members, so a guest can add expenses once an admin sets the default to `submitter`. This is the spec ("everyone else" gets the default, `docs/ledger/SPEC.md:167-168`). Pulse and Crew apply their default to members (and Crew to `warehouse`) only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `packages/ledger-bridge/src/access.ts:45-50`; compare `packages/pulse-bridge/src/access.ts:61-69`, `packages/crew-bridge/src/access.ts:72-81`                                                                                                                                                                                                     | AZ-20               |
| PG-3 | low  | 76 of the 380 WMS catalog keys appear in no server, route or shared `lib` code: 74 appear nowhere outside the catalog and 2 only in client components (`inventory.purchase_orders.create_new_product`, `settings.products.label`). The role editor offers them, so clearing one looks like a restriction and is not. Most are mobile RF screens (`mobile.receiving.view`, `mobile.picking.view` and others) and all four barcode template keys. Whether another key guards each action on the server is unverified                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Keys marked (U) in section 3.3; method: every catalog key searched in `apps/wms/src/{server,app,lib,config}` with the two catalog files left out                                                                                                                                                                                                  | AZ-10, AZ-20        |
| PG-4 | low  | Permissions declared and never checked: CRM `org:delete`, `org:billing`, `update:moderate` (only labels use them, `apps/crm/src/features/admin/permission-labels.ts:7`, `:8`, `:28`); Projects `member:read`; Crew `data:purge`; Ledger `data:purge` (`purgeLedgerRows` is called only by the seed, `apps/ledger/src/server/db/seed/index.ts:59`; the sample data loader sets the same purge switch under `settings:manage`, `apps/ledger/src/server/domain/sample.ts:187`, `:336`). Not an exposure today; a role editor or doc that lists them overstates control                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `apps/crm/src/server/rbac/permissions.ts:19`, `:20`, `:45`; `apps/projects/src/lib/permissions.ts:51`; `apps/crew/src/lib/permissions.ts:75`; `packages/ledger-bridge/src/rights.ts:36`                                                                                                                                                           | AZ-10               |
| PG-5 | low  | A Crew supervisor gets a site list only from an explicit row. When the workspace default member role is `supervisor`, every member and every `warehouse` person is a supervisor of all sites (people, schedules, punch edits, approvals), and also passes `managesVendors`, so they can change the shared agency vendor that Ledger pays from. By spec, but the opposite of the WMS rule after F-114                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `packages/crew-bridge/src/access.ts:72-81`, `:101-102`; `packages/crew-bridge/src/types.ts:8`; `apps/crew/src/server/domain/agencies.ts:50-54`                                                                                                                                                                                                    | AZ-13, AZ-20        |

Already recorded and not repeated: AF-07 (WMS grant limit), AF-10 (Portal search re-implements rules), AF-11 (several
roles), AF-24, AF-25 (token creation), AF-26 (WMS scope fallback).

## 3. Permission registry

### 3.1 Naming rules

- **Form:** `app.resource.action`, lower case, words joined by `_` inside a segment. `app` is the manifest's
  `permissionPrefix` from T-16 (`crm`, `wms`, `projects`, `pulse`, `crew`, `ledger`, `portal`) or `core` for the
  organization, members, billing and tokens.
- **Resource:** a plural noun or, for WMS, today's page key. A resource is never an app id, so a permission can never
  read like a cross-app capability (`crm.projects.tasks` is a capability; no permission has the resource `projects`
  under `crm`).
- **Action:** today's verb, kept as is (PR-1). The brief's examples map as follows: `wms.inventory.adjust` is
  `wms.inventory_by_location.adjust_inventory_by_line`, `wms.shipments.confirm` is `wms.shipment_orders.ship_order`,
  `ledger.invoices.approve` has no equal today (Ledger has no invoice approval; `ledger.invoices.write` covers drafting
  and sending).
- **Disjoint from capabilities (CR-3):** a registry test asserts that no permission id equals a capability id. With the
  rules above, the only possible clash is a three segment capability whose middle is not an app id
  (`wms.billing.to_ledger`, `crm.quotes.priced`, `projects.inventory.allocate`, `projects.labor.track`,
  `projects.billing.generate`, `crew.jobs.from_pulse`, `crew.sites.from_wms`, `wms.people.from_crew`). None of them
  equals a permission below.
- **Mapping is one to one** with today's names wherever a check exists, so the golden test in section 6 can compare
  sets mechanically. A few CRM organization permissions map many to one into `core` (section 3.2).

Capability column: the T-16 capability a permission belongs to. App permissions belong to `<app>.app`
(`CAPABILITY_REGISTRY.md` section 5.2); Core ones to `core.org`, `core.billing` or `core.identity` (section 5.1).
Cross-app capabilities are listed with their permission in section 3.9.

### 3.2 Core and Portal (24)

| Permission                     | Today                                                                                                                                 | Description                                                                                                                                             | Risk | Capability           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | -------------------- |
| `core.org.read`                | CRM `org:read` (`apps/crm/src/server/rbac/permissions.ts:17`)                                                                         | See the organization                                                                                                                                    | L    | `core.org`           |
| `core.org.update`              | Better Auth `organization:update`; CRM `org:update` (`:18`) and its service check (`apps/crm/src/server/services/admin-org.ts:88-90`) | Change the organization's name, logo and settings                                                                                                       | M    | `core.org`           |
| `core.org.delete`              | Better Auth `organization:delete`; CRM `org:delete` (`:19`, U in CRM)                                                                 | Delete the organization; refused for everyone since F-120 (#234): an owner asks KitStak to close it (CRM label "Ask KitStak to close the organization") | H    | `core.org`           |
| `core.members.read`            | CRM `member:read` (`:22`)                                                                                                             | See members                                                                                                                                             | L    | `core.org`           |
| `core.members.create`          | Better Auth `member:create`                                                                                                           | Add a member directly                                                                                                                                   | H    | `core.org`           |
| `core.members.update`          | Better Auth `member:update`; CRM `member:update` (`:24`)                                                                              | Change a member's org role                                                                                                                              | H    | `core.org`           |
| `core.members.delete`          | Better Auth `member:delete`; CRM `member:remove` (`:25`)                                                                              | Remove a member                                                                                                                                         | H    | `core.org`           |
| `core.invitations.create`      | Better Auth `invitation:create`; CRM `member:invite` (`:23`)                                                                          | Invite people and resend invites                                                                                                                        | M    | `core.org`           |
| `core.invitations.cancel`      | Better Auth `invitation:cancel`                                                                                                       | Cancel an invite                                                                                                                                        | M    | `core.org`           |
| `core.teams.read`              | CRM `team:read` (`:26`)                                                                                                               | See teams                                                                                                                                               | L    | `core.org`           |
| `core.teams.create`            | Better Auth `team:create`; CRM `team:write` (`:27`)                                                                                   | Make a team                                                                                                                                             | M    | `core.org`           |
| `core.teams.update`            | Better Auth `team:update`; CRM `team:write`                                                                                           | Change a team and its members                                                                                                                           | M    | `core.org`           |
| `core.teams.delete`            | Better Auth `team:delete`; CRM `team:write`                                                                                           | Delete a team                                                                                                                                           | M    | `core.org`           |
| `core.roles.read`              | Better Auth `ac:read`                                                                                                                 | See roles and what they grant                                                                                                                           | L    | `core.org`           |
| `core.roles.create`            | Better Auth `ac:create` (unused by KitStak today, unverified)                                                                         | Make a custom role                                                                                                                                      | H    | `core.org`           |
| `core.roles.update`            | Better Auth `ac:update`                                                                                                               | Change a role's permissions                                                                                                                             | H    | `core.org`           |
| `core.roles.delete`            | Better Auth `ac:delete`                                                                                                               | Delete a custom role                                                                                                                                    | H    | `core.org`           |
| `core.billing.read`            | `canView` (`packages/billing/src/server/access.ts:52`) (new)                                                                          | See plan, invoices and payment method                                                                                                                   | L    | `core.billing`       |
| `core.billing.manage`          | `canManage` (`:58`) (new); CRM `org:billing` (`permissions.ts:20`, U)                                                                 | Change plan, card and cancel                                                                                                                            | H    | `core.billing`       |
| `core.billing.start_trial`     | `canStartTrial` (`:59`) (new)                                                                                                         | Start a free trial                                                                                                                                      | M    | `core.billing`       |
| `core.billing.assign_managers` | `canAssignManagers` (`:60`) (new)                                                                                                     | Name billing managers                                                                                                                                   | H    | `core.billing`       |
| `core.api_tokens.create`       | Any member (`apps/portal/src/server/api-token-actions.ts:57-96`; AF-25, owner decision 2026-12-10) (new)                              | Make a platform API token for yourself                                                                                                                  | M    | `core.identity`      |
| `core.api_tokens.manage_all`   | `isTokenManager` (`apps/portal/src/features/api-tokens/token-model.ts:23-28`) (new)                                                   | See and revoke every member's tokens                                                                                                                    | H    | `core.identity`      |
| `portal.setup.manage`          | `requireManager` (`apps/portal/src/server/onboarding-actions.ts:43-49`) (new)                                                         | Change the setup guide answers                                                                                                                          | M    | `portal.setup_guide` |

### 3.3 WMS (380)

Rule: `group.page.action` becomes `wms.page.action`; pages in the `mobile` group become `wms.mobile_page.action`
because the RF screens are separate workflows (PR-1). Page keys are unique across groups (checked), so the mapping
loses nothing. Every WMS permission belongs to capability `wms.app`.

Each line: the resource; today's page and the line where the tree defines it; how many actions; how many of them the
built in Supervisor, Warehouse Clerk and Viewer hold today (Admin holds all); the actions. **(H)** high risk, **(U)** no server,
route or shared code reference (PG-3). Medium and low are not marked: an action whose key is `view`, starts with
`view_` or `print`, or is `change_log` is low; the rest are medium.

- `wms.shipment_orders` · `fulfillment.shipment_orders` (Shipment Orders), `permission-catalog-data.ts:53` · 38 actions · Supervisor, Clerk, Viewer hold 37, 29, 1 · `view`, `create`, `edit`, `delete` (H), `import_file`, `import_serial_numbers`, `import_shipped_file` (U), `change_log`, `cancel` (H), `ship_order` (H), `create_label`, `void_label` (H), `picking_job_operations`, `cancel_picking` (H), `change_warehouse` (H), `tag`, `print_picking_list`, `batch_picking_list`, `print_packing_slip`, `create_back_order`, `change_status` (H), `shipment_label_upload` (U), `reprint_label`, `other_documents_upload`, `create_new_product`, `create_rma`, `remove_serial_number` (H), `custom_field_management`, `create_retailer_label`, `reprint_retailer_label`, `download_billing_charges`, `pick_pack_short_label`, `pick_short`, `pack_short`, `override_allocation_cancel_warning` (H) (U), `print_manifest_bol`, `unmerge_order` (H), `create_return_label`
- `wms.carrier_shipment_details` · `fulfillment.carrier_shipment_details` (Carrier Shipment Details), `permission-catalog-data.ts:93` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.end_of_day` · `fulfillment.end_of_day` (End Of The Day), `permission-catalog-data.ts:94` · 3 actions · Supervisor, Clerk, Viewer hold 3, 2, 1 · `view`, `print_custom_report`, `print_end_of_the_day_report`
- `wms.packing_station` · `fulfillment.packing_station` (Packing Station), `permission-catalog-data.ts:99` · 4 actions · Supervisor, Clerk, Viewer hold 4, 4, 1 · `view`, `edit_ship_to_address` (U), `print_packing_slip`, `report_issue`
- `wms.job_management` · `fulfillment.job_management` (Job Management), `permission-catalog-data.ts:110` · 11 actions · Supervisor, Clerk, Viewer hold 9, 6, 1 · `view`, `print_job_pick_list`, `assign`, `cancel` (H), `update_priority`, `unassign`, `print_job_content`, `print_packing_list`, `print_mobile_cart_layout`, `override_job_cancel_warning` (H), `print_pick_short_consolidation`
- `wms.task_details` · `fulfillment.task_details` (Task Details), `permission-catalog-data.ts:123` · 4 actions · Supervisor, Clerk, Viewer hold 4, 3, 1 · `view`, `execute_task`, `cancel_task` (H), `update_task`
- `wms.shipment_history` · `fulfillment.shipment_history` (Shipment History), `permission-catalog-data.ts:129` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.shipment_plan` · `fulfillment.shipment_plan` (Shipment Plan), `permission-catalog-data.ts:130` · 11 actions · Supervisor, Clerk, Viewer hold 11, 5, 3 · `view`, `view_plan_orders`, `view_plan_lps`, `create`, `edit`, `delete` (H), `ship_order` (H), `picking_operations`, `change_status` (H), `print_manifest_bol`, `custom_field_management`
- `wms.purchase_orders` · `inventory.purchase_orders` (Purchase Orders), `permission-catalog-data.ts:154` · 18 actions · Supervisor, Clerk, Viewer hold 18, 13, 1 · `view`, `create`, `edit`, `delete` (H), `import_file`, `import_serial_numbers`, `change_log`, `cancel_order` (H), `receive_po`, `change_status` (H), `download_billing_charges`, `custom_field_management`, `upload_documents`, `tag`, `product_label`, `purchase_order_label`, `remove_serial_number` (H), `create_new_product` (U)
- `wms.receiving_history` · `inventory.receiving_history` (Receiving History), `permission-catalog-data.ts:174` · 2 actions · Supervisor, Clerk, Viewer hold 2, 2, 1 · `view`, `cancel` (H)
- `wms.return_station` · `inventory.return_station` (Return Station), `permission-catalog-data.ts:175` · 2 actions · Supervisor, Clerk, Viewer hold 2, 2, 1 · `view`, `receive_return`
- `wms.return_orders` · `inventory.return_orders` (Return Orders), `permission-catalog-data.ts:176` · 3 actions · Supervisor, Clerk, Viewer hold 3, 3, 1 · `view`, `change_status` (H), `tag`
- `wms.work_orders` · `inventory.work_orders` (Work Orders), `permission-catalog-data.ts:177` · 11 actions · Supervisor, Clerk, Viewer hold 11, 6, 1 · `view`, `create`, `edit`, `delete` (H), `create_kit`, `disassemble_kit`, `tag`, `picking_job_operations`, `cancel_picking` (H), `custom_field_management`, `import_file`
- `wms.total_inventory` · `inventory.total_inventory` (Total Inventory), `permission-catalog-data.ts:195` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.inventory_by_location` · `inventory.inventory_by_location` (Inventory by Location), `permission-catalog-data.ts:196` · 10 actions · Supervisor, Clerk, Viewer hold 10, 9, 1 · `view`, `import_file`, `add_inventory_by_line`, `adjust_inventory_by_line` (H), `remove_inventory_by_line` (H), `change_attributes`, `transfer_lp_location`, `transfer_product`, `add_inventory_by_attributes`, `transfer_product_convert_uom` (U)
- `wms.atp` · `inventory.atp` (ATP), `permission-catalog-data.ts:208` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.count_plans` · `inventory.count_plans` (Count Plans), `permission-catalog-data.ts:214` · 8 actions · Supervisor, Clerk, Viewer hold 8, 1, 1 · `view`, `create`, `edit`, `delete` (H), `import_file`, `cancel` (H), `update_inv` (H), `create_job`
- `wms.count_location_details` · `inventory.count_location_details` (Count Plan Location Details), `permission-catalog-data.ts:224` · 6 actions · Supervisor, Clerk, Viewer hold 6, 2, 1 · `view`, `delete` (H), `more_details`, `cancel` (H), `create_recount`, `update_inv` (H)
- `wms.count_sku_details` · `inventory.count_sku_details` (Count Plan SKU Details), `permission-catalog-data.ts:225` · 6 actions · Supervisor, Clerk, Viewer hold 6, 2, 1 · `view`, `delete` (H), `more_details`, `cancel` (H), `create_recount`, `update_inv` (H)
- `wms.algorithms` · `automation.algorithms` (Algorithms), `permission-catalog-data.ts:237` · 6 actions · Supervisor, Clerk, Viewer hold 6, 1, 1 · `view`, `create`, `edit`, `delete` (H), `change_log`, `test`
- `wms.workflows` · `automation.workflows` (Workflows), `permission-catalog-data.ts:238` · 5 actions · Supervisor, Clerk, Viewer hold 5, 1, 1 · `view`, `create`, `edit`, `delete` (H), `change_log`
- `wms.rate_shopping` · `automation.rate_shopping` (Rate Shopping), `permission-catalog-data.ts:239` · 5 actions · Supervisor, Clerk, Viewer hold 5, 1, 1 · `view`, `create`, `edit`, `delete` (H), `change_log`
- `wms.wave_rules` · `automation.wave_rules` (Wave Rules), `permission-catalog-data.ts:240` · 6 actions · Supervisor, Clerk, Viewer hold 6, 1, 1 · `view`, `create`, `edit`, `delete` (H), `change_log`, `run`
- `wms.integrations` · `integrations.integrations` (Integrations), `permission-catalog-data.ts:252` · 3 actions · Supervisor, Clerk, Viewer hold 3, 0, 0 · `create_setup`, `edit_setup`, `delete_setup`
- `wms.integration_logs` · `integrations.integration_logs` (Integration Logs), `permission-catalog-data.ts:253` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.integration_monitoring` · `integrations.integration_monitoring` (Integration Monitoring), `permission-catalog-data.ts:254` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.carrier_monitoring` · `integrations.carrier_monitoring` (Carrier Monitoring), `permission-catalog-data.ts:255` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.analytics` · `reports.analytics` (Analytics), `permission-catalog-data.ts:267` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view` (U)
- `wms.shortage_report` · `reports.shortage_report` (Shortage Report), `permission-catalog-data.ts:268` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.channel_sales_report` · `reports.channel_sales_report` (Channel Sales Report), `permission-catalog-data.ts:269` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.kit_inventory` · `reports.kit_inventory` (Kit Inventory), `permission-catalog-data.ts:270` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.dynamic_replenishment_report` · `reports.dynamic_replenishment_report` (Dynamic Replenishment Report), `permission-catalog-data.ts:271` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.inventory_snapshot_report` · `reports.inventory_snapshot_report` (Inventory Snapshot Report), `permission-catalog-data.ts:272` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.kit_component_availability_report` · `reports.kit_component_availability_report` (Inventory Kit Component Availability Report), `permission-catalog-data.ts:273` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.serial_number_tracking_report` · `reports.serial_number_tracking_report` (Serial Number Tracking Report), `permission-catalog-data.ts:274` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.order_inventory_report` · `reports.order_inventory_report` (Order Inventory Report), `permission-catalog-data.ts:275` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.excel_export_history` · `reports.excel_export_history` (Excel Export History), `permission-catalog-data.ts:276` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.change_log` · `reports.change_log` (Change Log), `permission-catalog-data.ts:277` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.transaction_history` · `reports.transaction_history` (Transaction History), `permission-catalog-data.ts:278` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.inventory_missing_log` · `reports.inventory_missing_log` (Inventory Missing Log), `permission-catalog-data.ts:279` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.serial_number_transaction_history` · `reports.serial_number_transaction_history` (Serial Number Transaction History), `permission-catalog-data.ts:280` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.wave_exceptions` · `reports.wave_exceptions` (Wave Exceptions), `permission-catalog-data.ts:281` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.wave_log_report` · `reports.wave_log_report` (Wave Log Report), `permission-catalog-data.ts:282` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.po_receiving_report` · `reports.po_receiving_report` (PO Receiving Report), `permission-catalog-data.ts:283` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.user_performance_report` · `reports.user_performance_report` (User Performance Report), `permission-catalog-data.ts:284` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.retailers` · `settings.retailers` (Retailers), `permission-catalog-data.ts:296` · 5 actions · Supervisor, Clerk, Viewer hold 5, 1, 1 · `view`, `create`, `edit`, `delete` (H), `custom_field_management`
- `wms.products` · `settings.products` (Products), `permission-catalog-data.ts:297` · 8 actions · Supervisor, Clerk, Viewer hold 8, 1, 1 · `view`, `create`, `edit`, `delete` (H), `import_file`, `change_log`, `label` (U), `custom_field_management`
- `wms.product_listing` · `settings.product_listing` (Product Listing), `permission-catalog-data.ts:307` · 5 actions · Supervisor, Clerk, Viewer hold 5, 1, 1 · `view`, `import_file`, `search_a_product`, `tag`, `manage_tags`
- `wms.locations` · `settings.locations` (Locations), `permission-catalog-data.ts:314` · 9 actions · Supervisor, Clerk, Viewer hold 9, 1, 1 · `view`, `create`, `edit`, `delete` (H), `import_file`, `change_log`, `custom_field_management`, `assign_capacity`, `label`
- `wms.vendors` · `settings.vendors` (Vendors), `permission-catalog-data.ts:325` · 5 actions · Supervisor, Clerk, Viewer hold 5, 0, 0 · `view`, `create`, `edit`, `delete` (H), `change_log`
- `wms.customers` · `settings.customers` (Customers), `permission-catalog-data.ts:326` · 4 actions · Supervisor, Clerk, Viewer hold 4, 1, 1 · `view`, `create`, `edit`, `delete` (H)
- `wms.warehouse` · `settings.warehouse` (Warehouse), `permission-catalog-data.ts:332` · 5 actions · Supervisor, Clerk, Viewer hold 5, 1, 1 · `view`, `create` (H), `edit` (H), `delete` (H) (U), `change_log` (U)
- `wms.mobile_carts` · `settings.mobile_carts` (Mobile Carts), `permission-catalog-data.ts:333` · 6 actions · Supervisor, Clerk, Viewer hold 6, 1, 1 · `view`, `create`, `edit`, `delete` (H), `label`, `duplicate`
- `wms.lp_types` · `settings.lp_types` (LP Types), `permission-catalog-data.ts:334` · 5 actions · Supervisor, Clerk, Viewer hold 5, 1, 1 · `view`, `create`, `edit`, `delete` (H), `custom_field_management`
- `wms.lp_numbers` · `settings.lp_numbers` (LP Numbers), `permission-catalog-data.ts:335` · 7 actions · Supervisor, Clerk, Viewer hold 7, 1, 1 · `view`, `create`, `edit`, `delete` (H), `import_file`, `change_log`, `print_barcode`
- `wms.shipment_packages` · `settings.shipment_packages` (Shipment Packages), `permission-catalog-data.ts:344` · 5 actions · Supervisor, Clerk, Viewer hold 4, 1, 1 · `view`, `create`, `edit`, `delete` (H), `custom_field_management`
- `wms.printouts_labels` · `settings.printouts_labels` (Printouts & Labels), `permission-catalog-data.ts:351` · 6 actions · Supervisor, Clerk, Viewer hold 6, 0, 0 · `view`, `create`, `edit`, `delete` (H), `change_log`, `duplicate`
- `wms.data_setup` · `settings.data_setup` (Data Setup), `permission-catalog-data.ts:359` · 1 actions · Supervisor, Clerk, Viewer hold 1, 0, 0 · `view`
- `wms.job_types` · `settings.job_types` (Job Types), `permission-catalog-data.ts:360` · 5 actions · Supervisor, Clerk, Viewer hold 5, 0, 0 · `view`, `create`, `edit`, `delete` (H), `change_log`
- `wms.screen_configuration` · `settings.screen_configuration` (Screen Configuration), `permission-catalog-data.ts:361` · 5 actions · Supervisor, Clerk, Viewer hold 5, 0, 0 · `view`, `create`, `edit`, `delete` (H), `duplicate`
- `wms.barcode_templates` · `settings.barcode_templates` (Barcode Templates), `permission-catalog-data.ts:368` · 4 actions · Supervisor, Clerk, Viewer hold 0, 0, 0 · `view` (U), `create` (U), `edit` (U), `delete` (H) (U)
- `wms.clients` · `settings.clients` (Clients), `permission-catalog-data.ts:374` · 6 actions · Supervisor, Clerk, Viewer hold 6, 0, 0 · `view`, `create` (H), `edit` (H), `delete` (H), `change_log`, `import_file` (H)
- `wms.billing` · `settings.billing` (3PL Billing), `permission-catalog-data.ts:375` · 7 actions · Supervisor, Clerk, Viewer hold 7, 0, 1 · `view`, `create` (H), `edit` (H), `delete` (H), `change_log`, `calculate` (H), `copy` (H)
- `wms.billing_report` · `settings.billing_report` (Billing Report), `permission-catalog-data.ts:384` · 4 actions · Supervisor, Clerk, Viewer hold 4, 0, 1 · `view`, `delete` (H), `approve`, `cancel` (H)
- `wms.vas_operations` · `settings.vas_operations` (VAS Operations), `permission-catalog-data.ts:385` · 5 actions · Supervisor, Clerk, Viewer hold 5, 0, 1 · `view`, `create`, `edit`, `delete` (H), `import_file`
- `wms.users` · `settings.users` (Users), `permission-catalog-data.ts:391` · 5 actions · Supervisor, Clerk, Viewer hold 5, 0, 0 · `view`, `create` (H), `edit` (H), `change_log`, `import_file` (H)
- `wms.roles` · `settings.roles` (Roles), `permission-catalog-data.ts:392` · 6 actions · Supervisor, Clerk, Viewer hold 6, 0, 0 · `view`, `create` (H), `edit` (H), `delete` (H), `change_log`, `manage_restrictions` (H)
- `wms.change_password` · `settings.change_password` (Change Password), `permission-catalog-data.ts:398` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.my_profile` · `settings.my_profile` (My Profile), `permission-catalog-data.ts:399` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.company_settings` · `settings.company_settings` (Company Settings), `permission-catalog-data.ts:400` · 2 actions · Supervisor, Clerk, Viewer hold 2, 0, 0 · `view`, `update` (H)
- `wms.add_ons` · `settings.add_ons` (Add-Ons), `permission-catalog-data.ts:401` · 1 actions · Supervisor, Clerk, Viewer hold 1, 0, 0 · `view`
- `wms.mobile_sorting` · `mobile.sorting` (Sorting), `permission-catalog-data.ts:413` · 3 actions · Supervisor, Clerk, Viewer hold 3, 3, 0 · `view` (U), `view_sorting_operations` (U), `view_sorting_control` (U)
- `wms.mobile_vas_entry` · `mobile.vas_entry` (VAS Entry), `permission-catalog-data.ts:418` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 0 · `view` (U)
- `wms.mobile_picking` · `mobile.picking` (Picking), `permission-catalog-data.ts:419` · 11 actions · Supervisor, Clerk, Viewer hold 9, 11, 0 · `view` (U), `view_pick_to_location` (U), `view_pick_and_sort` (U), `pick_your_jobs` (U), `pick_jobs_from_pool` (U), `pick_specific_orders` (U), `damaged_action` (U), `missing_action` (U), `skip_action` (U), `alternate_license_plate` (U), `inventory_lookup_by_lp_product` (U)
- `wms.mobile_receiving` · `mobile.receiving` (Receiving), `permission-catalog-data.ts:432` · 6 actions · Supervisor, Clerk, Viewer hold 6, 6, 0 · `view` (U), `damaged_action` (U), `create_new_product` (U), `capture_product_photo` (U), `edit_product_physical_attributes` (U), `edit_physical_attributes_verification` (U)
- `wms.mobile_transfer` · `mobile.transfer` (Transfer), `permission-catalog-data.ts:443` · 13 actions · Supervisor, Clerk, Viewer hold 13, 13, 0 · `view` (U), `view_transfer_product` (U), `view_transfer_lp_tote` (U), `view_transfer_location` (U), `view_directed_putaway` (U), `view_lp_putaway_directed` (U), `view_product_putaway_directed` (U), `uom_bulk_transfer` (U), `uom_one_by_one_transfer` (U), `uom_bulk_directed_putaway` (U), `uom_one_by_one_directed_putaway` (U), `sequential_lp_putaway` (U), `action_button_in_screens` (U)
- `wms.mobile_replenishment` · `mobile.replenishment` (Replenishment), `permission-catalog-data.ts:461` · 10 actions · Supervisor, Clerk, Viewer hold 10, 10, 0 · `view` (U), `view_direct_put` (U), `view_pick_and_put` (U), `replenish_from_assigned_jobs` (U), `replenish_from_job_pool` (U), `replenish_from_scan` (U), `missing_action` (U), `skip_action` (U), `damaged_action` (U), `cancel_task` (H) (U)
- `wms.mobile_loading` · `mobile.loading` (Loading), `permission-catalog-data.ts:473` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 0 · `view` (U)
- `wms.mobile_shipment` · `mobile.shipment` (Shipment), `permission-catalog-data.ts:474` · 2 actions · Supervisor, Clerk, Viewer hold 2, 2, 0 · `view` (U), `view_ship_with_shipment_plan` (U)
- `wms.mobile_cycle_count` · `mobile.cycle_count` (Cycle Count), `permission-catalog-data.ts:475` · 8 actions · Supervisor, Clerk, Viewer hold 8, 7, 0 · `view`, `view_your_jobs`, `view_job_pool`, `complete_count_and_update_inventory` (H), `skip_location_action` (U), `mark_damage_action` (U), `reset_location_count` (H) (U), `complete_location_count` (U)
- `wms.mobile_instant_count` · `mobile.instant_count` (Instant Count), `permission-catalog-data.ts:485` · 8 actions · Supervisor, Clerk, Viewer hold 8, 7, 0 · `view` (U), `create_new_instant_count`, `resume_active_instant_count` (U), `reset_location_count` (H) (U), `cancel_location_count` (H) (U), `complete_count_and_update_inventory` (H), `cancel_instant_count` (H) (U), `mark_as_damaged` (U)
- `wms.mobile_look_up` · `mobile.look_up` (Look Up), `permission-catalog-data.ts:495` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 0 · `view` (U)
- `wms.mobile_profile` · `mobile.profile` (Profile (Mobile)), `permission-catalog-data.ts:496` · 4 actions · Supervisor, Clerk, Viewer hold 4, 3, 3 · `change_password` (U), `change_warehouse` (H) (U), `device_settings` (U), `language` (U)
- `wms.labor_analytics` · `analytics.labor_analytics` (Labor Analytics), `permission-catalog-data.ts:513` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`
- `wms.operational_analytics` · `analytics.operational_analytics` (Operational Analytics), `permission-catalog-data.ts:514` · 1 actions · Supervisor, Clerk, Viewer hold 1, 1, 1 · `view`

Totals: 380 permissions; 83 high, 165 medium, 132 low by the rule above. Built in roles today: Admin 380, Supervisor
370, Warehouse Clerk 197, Viewer 66 (`permission-catalog.ts:221-233`, counted by running it). After F-110 the
Supervisor holds 375 (owner decision 2026-12-10, AF-07).

WMS checks with no named permission:

| Check                                                                                                                            | Where                                                                                                                                                     | Registry treatment                                                              |
| -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Legacy `admin` holds every key and every warehouse                                                                               | `apps/wms/src/server/auth/permissions.ts:55-57`; `scope.ts:60`                                                                                            | The Admin template with scope "all warehouses"                                  |
| Legacy `admin` bypasses job, count scan and location checks                                                                      | `apps/wms/src/server/domain/jobs.ts:603`; `repositories/counts-scan-jobs.ts:49`; `repositories/locations-shared.ts:385`; `repositories/counts-ops.ts:443` | Holding the named key the non-admin path checks (golden test proves equal)      |
| Only an admin grants the Admin role                                                                                              | `apps/wms/src/server/repositories/users.ts:557-558`                                                                                                       | The grant limit (PR-9)                                                          |
| Self service keys every profile keeps (`settings.my_profile.view`, `settings.change_password.view`, three `mobile.profile` keys) | `permission-catalog.ts:95-101`; `permissions.ts:82`                                                                                                       | A platform rule: always granted to a member with the app, not a template choice |
| Field restrictions `carrier_cost`, `carrier_account_data`, `rate_shopping_data`                                                  | `permissions.ts:127-150`; `lib/enums.ts:291`                                                                                                              | Field deny rules (PR-7), not permissions                                        |
| Warehouse and client scope                                                                                                       | `scope.ts:37-80`                                                                                                                                          | Scopes on the role assignment (PR-6)                                            |

### 3.4 CRM (28)

Ten CRM permissions are organization permissions and map into section 3.2. The other 25 keep their verb, and three checks with no name today get one.

| Permission                | Today (`apps/crm/src/server/rbac/permissions.ts`)                                                    | Description                                  | Risk | Capability |
| ------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---- | ---------- |
| `crm.workspaces.read`     | `workspace:read` (`:29`)                                                                             | See workspaces and folders                   | L    | `crm.app`  |
| `crm.workspaces.write`    | `workspace:write` (`:30`)                                                                            | Make and change workspaces and folders       | M    | `crm.app`  |
| `crm.workspaces.delete`   | `workspace:delete` (`:31`)                                                                           | Delete a workspace                           | H    | `crm.app`  |
| `crm.boards.read`         | `board:read` (`:33`)                                                                                 | See boards                                   | L    | `crm.app`  |
| `crm.boards.create`       | `board:create` (`:34`)                                                                               | Make a board                                 | M    | `crm.app`  |
| `crm.boards.write`        | `board:write` (`:35`)                                                                                | Change columns, groups, views, forms         | M    | `crm.app`  |
| `crm.boards.delete`       | `board:delete` (`:36`)                                                                               | Delete a board                               | H    | `crm.app`  |
| `crm.boards.share`        | `board:share` (`:37`)                                                                                | Change board members                         | M    | `crm.app`  |
| `crm.boards.read_all`     | Owner and admin bypass (`apps/crm/src/server/services/access.ts:57`, `:65`, `:91`, `:128`) (new)     | See and change every board, private included | H    | `crm.app`  |
| `crm.items.read`          | `item:read` (`:39`)                                                                                  | See items and cell values                    | L    | `crm.app`  |
| `crm.items.write`         | `item:write` (`:40`)                                                                                 | Make and change items                        | M    | `crm.app`  |
| `crm.items.delete`        | `item:delete` (`:41`)                                                                                | Delete items                                 | H    | `crm.app`  |
| `crm.updates.read`        | `update:read` (`:43`)                                                                                | Read comments                                | L    | `crm.app`  |
| `crm.updates.write`       | `update:write` (`:44`)                                                                               | Comment                                      | M    | `crm.app`  |
| `crm.updates.moderate`    | `update:moderate` (`:45`) (U)                                                                        | Change or remove anyone's comments           | M    | `crm.app`  |
| `crm.files.read`          | `file:read` (`:46`)                                                                                  | See files                                    | L    | `crm.app`  |
| `crm.files.write`         | `file:write` (`:47`)                                                                                 | Upload and remove files                      | M    | `crm.app`  |
| `crm.dashboards.read`     | `dashboard:read` (`:49`)                                                                             | See dashboards                               | L    | `crm.app`  |
| `crm.dashboards.write`    | `dashboard:write` (`:50`)                                                                            | Make and change dashboards                   | M    | `crm.app`  |
| `crm.automations.read`    | `automation:read` (`:52`)                                                                            | See automations and runs                     | L    | `crm.app`  |
| `crm.automations.write`   | `automation:write` (`:53`)                                                                           | Make and change automations                  | M    | `crm.app`  |
| `crm.data.import`         | `data:import` (`:55`)                                                                                | Import data                                  | M    | `crm.app`  |
| `crm.data.export`         | `data:export` (`:56`)                                                                                | Export data                                  | L    | `crm.app`  |
| `crm.audit.read`          | `audit:read` (`:58`)                                                                                 | Read and export the CRM audit log            | L    | `crm.app`  |
| `crm.api_tokens.manage`   | `api_token:manage` (`:59`)                                                                           | Make and revoke your CRM personal tokens     | M    | `crm.app`  |
| `crm.api_tokens.read_all` | Owner and admin only (`apps/crm/src/server/services/admin-security.ts:446`, `:503`) (new)            | See and revoke every member's CRM tokens     | H    | `crm.app`  |
| `crm.webhooks.manage`     | `webhook:manage` (`:60`)                                                                             | Manage webhooks                              | H    | `crm.app`  |
| `crm.trash.purge`         | Owner, admin, board creator or board owner (`apps/crm/src/server/services/admin-trash.ts:169`) (new) | Delete from the trash for good               | H    | `crm.app`  |

CRM policy rules that stay rules, not permissions: an actor acts only on members of a lower rank
(`permissions.ts:159-162`, `apps/crm/src/server/services/members.ts:125`, `:151`, `:235`); private dashboards and files
belong to their maker (`services/dashboards.ts:116`, `services/files.ts:257`); board roles decide record access
(`services/access.ts:55-60`). These are relationship rules (AZ-03) in section 5.

### 3.5 Projects (30)

| Permission                           | Today (`apps/projects/src/lib/permissions.ts`)      | Level   | Description                            | Risk | Capability     |
| ------------------------------------ | --------------------------------------------------- | ------- | -------------------------------------- | ---- | -------------- |
| `projects.workspace.manage`          | `workspace:manage` (`:44`, min admin `:54`)         | org     | Workspace settings, program calendar   | M    | `projects.app` |
| `projects.spaces.manage`             | `space:manage` (`:45`)                              | org     | Make and change spaces                 | M    | `projects.app` |
| `projects.projects.create`           | `project:create` (`:46`)                            | org     | Make a project                         | M    | `projects.app` |
| `projects.templates.manage`          | `template:manage` (`:47`)                           | org     | Templates                              | M    | `projects.app` |
| `projects.goals.manage`              | `goal:manage` (`:48`)                               | org     | Goals                                  | M    | `projects.app` |
| `projects.dashboards.manage`         | `dashboard:manage` (`:49`)                          | org     | Shared dashboards                      | M    | `projects.app` |
| `projects.automations.manage_global` | `automation:manage_global` (`:50`, min admin `:60`) | org     | Workspace wide automations             | M    | `projects.app` |
| `projects.members.read`              | `member:read` (`:51`) (U)                           | org     | See workspace people                   | L    | `projects.app` |
| `projects.projects.read`             | `project:read` (`:99`)                              | project | Open a project                         | L    | `projects.app` |
| `projects.projects.update`           | `project:update` (`:100`)                           | project | Change a project                       | M    | `projects.app` |
| `projects.projects.delete`           | `project:delete` (`:101`, min owner `:127`)         | project | Delete or archive a project or program | H    | `projects.app` |
| `projects.project_members.manage`    | `project:manage_members` (`:102`)                   | project | Share a project, set member roles      | H    | `projects.app` |
| `projects.structure.manage`          | `structure:manage` (`:103`)                         | project | Sections, statuses, fields, labels     | M    | `projects.app` |
| `projects.tasks.create`              | `task:create` (`:104`)                              | project | Make tasks                             | M    | `projects.app` |
| `projects.tasks.update`              | `task:update` (`:105`)                              | project | Change tasks                           | M    | `projects.app` |
| `projects.tasks.delete`              | `task:delete` (`:106`)                              | project | Delete tasks                           | M    | `projects.app` |
| `projects.comments.create`           | `comment:create` (`:107`)                           | project | Comment                                | M    | `projects.app` |
| `projects.time.log`                  | `time:log` (`:108`)                                 | project | Log time                               | M    | `projects.app` |
| `projects.views.save_shared`         | `view:save_shared` (`:109`)                         | project | Save a shared view                     | M    | `projects.app` |
| `projects.automations.manage`        | `automation:manage` (`:110`)                        | project | Project automations                    | M    | `projects.app` |
| `projects.forms.manage`              | `form:manage` (`:111`)                              | project | Forms                                  | M    | `projects.app` |
| `projects.files.upload`              | `file:upload` (`:112`)                              | project | Upload files                           | M    | `projects.app` |
| `projects.money.read`                | `money:read` (`:113`, rule `:176-183`)              | program | See program money (field rule)         | H    | `projects.app` |
| `projects.pricing.propose`           | `pricing:propose` (`:114`)                          | program | Propose price card changes             | M    | `projects.app` |
| `projects.pricing.manage`            | `pricing:manage` (`:115`)                           | program | Publish price cards                    | H    | `projects.app` |
| `projects.output.log`                | `output:log` (`:116`)                               | program | Log output                             | M    | `projects.app` |
| `projects.builds.plan`               | `build:plan` (`:117`)                               | program | Plan builds                            | M    | `projects.app` |
| `projects.schedules.manage`          | `schedule:manage` (`:118`)                          | program | Build schedules                        | M    | `projects.app` |
| `projects.programs.close`            | `program:close` (`:119`, min owner `:147`)          | program | Close a program month                  | H    | `projects.app` |
| `projects.sync.read`                 | `canSeeSync` (`:186-192`) (new)                     | program | See sync details and run Sync now      | M    | `projects.app` |

Level `org` permissions come from the org role; `project` and `program` ones from the project role on that record
(relationship, AZ-03, AZ-15).

### 3.6 Pulse (26)

| Permission                  | Today (`apps/pulse/src/lib/permissions.ts`)                                  | Lowest role today  | Description                                          | Risk | Capability  |
| --------------------------- | ---------------------------------------------------------------------------- | ------------------ | ---------------------------------------------------- | ---- | ----------- |
| `pulse.workspace.read`      | `pulse:read` (`:89`)                                                         | viewer             | Open Pulse                                           | L    | `pulse.app` |
| `pulse.production.log`      | `production:log` (`:90`)                                                     | supervisor         | Log production                                       | M    | `pulse.app` |
| `pulse.production.edit_any` | `production:edit_any` (`:91`)                                                | manager            | Change anyone's production entries                   | M    | `pulse.app` |
| `pulse.materials.log`       | `material:log` (`:92`)                                                       | supervisor         | Log materials                                        | M    | `pulse.app` |
| `pulse.days.review`         | `day:review` (`:93`)                                                         | manager            | Review a day                                         | M    | `pulse.app` |
| `pulse.jobs.manage`         | `job:manage` (`:94`)                                                         | manager            | Jobs                                                 | M    | `pulse.app` |
| `pulse.plans.manage`        | `plan:manage` (`:95`)                                                        | manager            | Job plans                                            | M    | `pulse.app` |
| `pulse.costs.manage`        | `cost:manage` (`:96`)                                                        | manager            | Costs                                                | H    | `pulse.app` |
| `pulse.revenue.manage`      | `revenue:manage` (`:97`)                                                     | manager            | Revenue                                              | H    | `pulse.app` |
| `pulse.vas.manage`          | `vas:manage` (`:98`)                                                         | manager            | Value added services                                 | M    | `pulse.app` |
| `pulse.standards.manage`    | `standard:manage` (`:99`)                                                    | manager            | Labor standards                                      | M    | `pulse.app` |
| `pulse.targets.manage`      | `target:manage` (`:100`)                                                     | manager            | Targets                                              | M    | `pulse.app` |
| `pulse.alerts.manage`       | `alert:manage` (`:101`)                                                      | manager            | Alerts                                               | M    | `pulse.app` |
| `pulse.imports.run`         | `import:run` (`:102`, server `apps/pulse/src/server/domain/imports.ts:2067`) | manager            | Import any stream                                    | M    | `pulse.app` |
| `pulse.imports.run_floor`   | `canImportStream` for supervisors (`:120-130`) (new)                         | supervisor         | Import production, indirect time, punches, materials | M    | `pulse.app` |
| `pulse.exports.run`         | `export:run` (`:103`)                                                        | viewer             | Export                                               | L    | `pulse.app` |
| `pulse.devices.manage`      | `device:manage` (`:104`)                                                     | manager            | Wall screens and floor tablets                       | M    | `pulse.app` |
| `pulse.rates.manage`        | `rate:manage` (`:105`)                                                       | admin              | Labor rates                                          | H    | `pulse.app` |
| `pulse.periods.close`       | `period:close` (`:106`)                                                      | admin              | Close a month                                        | H    | `pulse.app` |
| `pulse.roles.manage`        | `roles:manage` (`:107`)                                                      | admin              | Give Pulse roles                                     | H    | `pulse.app` |
| `pulse.settings.manage`     | `settings:manage` (`:108`)                                                   | admin              | Settings                                             | M    | `pulse.app` |
| `pulse.sample_data.manage`  | `sample:manage` (`:109`)                                                     | admin              | Sample data                                          | M    | `pulse.app` |
| `pulse.periods.reopen`      | `period:reopen` (`:110`)                                                     | owner              | Reopen a closed month                                | H    | `pulse.app` |
| `pulse.data.purge`          | `data:purge` (`:111`)                                                        | owner              | Remove all Pulse data                                | H    | `pulse.app` |
| `pulse.money.read`          | `canSeeMoney` (`:133-136`) (new name; field rule)                            | manager, or switch | See money                                            | H    | `pulse.app` |
| `pulse.wages.read`          | `canSeeWages` (`:139-141`) (new name; field rule)                            | admin              | See wage, tax and benefit detail                     | H    | `pulse.app` |

### 3.7 Crew (33)

| Permission                      | Today (`apps/crew/src/lib/permissions.ts`)                                               | Lowest role today       | Description                             | Risk | Capability |
| ------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------- | ---- | ---------- |
| `crew.workspace.read`           | `crew:read` (`:79`)                                                                      | viewer                  | Open Crew                               | L    | `crew.app` |
| `crew.schedule.read`            | `schedule:read` (`:80`)                                                                  | viewer                  | See the published schedule              | L    | `crew.app` |
| `crew.schedule.draft`           | `schedule:draft` (`:81`)                                                                 | supervisor              | Draft shifts                            | M    | `crew.app` |
| `crew.schedule.publish`         | `schedule:publish` (`:82`)                                                               | supervisor              | Publish the schedule                    | M    | `crew.app` |
| `crew.requests.decide`          | `request:decide` (`:83`)                                                                 | supervisor              | Decide shift requests                   | M    | `crew.app` |
| `crew.people.manage`            | `person:manage` (`:84`; `requireManage` `apps/crew/src/server/domain/agencies.ts:27-31`) | supervisor              | People and agency links                 | M    | `crew.app` |
| `crew.people.read_private`      | `person:private_read` (`:85`)                                                            | supervisor              | Emergency contact, home address (field) | H    | `crew.app` |
| `crew.agencies.manage_vendor`   | `requireVendorManage` (`agencies.ts:50-54`) (new)                                        | supervisor of all sites | Change the shared agency vendor         | M    | `crew.app` |
| `crew.punches.edit`             | `punch:edit` (`:86`)                                                                     | supervisor              | Fix punches with a reason               | H    | `crew.app` |
| `crew.hours.approve`            | `hours:approve` (`:87`)                                                                  | supervisor              | Approve the week                        | H    | `crew.app` |
| `crew.attendance.read`          | `attendance:read` (`:88`)                                                                | supervisor              | See attendance                          | L    | `crew.app` |
| `crew.attendance.edit`          | `attendance:edit` (`:89`)                                                                | supervisor              | Change attendance                       | M    | `crew.app` |
| `crew.time_off.decide`          | `timeoff:decide` (`:90`)                                                                 | supervisor              | Decide time off                         | M    | `crew.app` |
| `crew.skills.manage`            | `skills:manage` (`:91`)                                                                  | supervisor              | Skills and certifications               | M    | `crew.app` |
| `crew.plan.read`                | `plan:read` (`:92`)                                                                      | lead                    | See the labor plan                      | L    | `crew.app` |
| `crew.plan.manage`              | `plan:manage` (`:93`)                                                                    | supervisor              | Change the labor plan                   | M    | `crew.app` |
| `crew.imports.run`              | `import:run` (`:94`)                                                                     | supervisor              | Import                                  | M    | `crew.app` |
| `crew.exports.run`              | `export:run` (`:95`)                                                                     | supervisor              | Export                                  | L    | `crew.app` |
| `crew.pay.read`                 | `pay:read` (`:96`; field `canSeePay` `crew-bridge/src/access.ts:83`)                     | payroll                 | See pay type and wages                  | H    | `crew.app` |
| `crew.pay.manage`               | `pay:manage` (`:97`)                                                                     | payroll                 | Set wages                               | H    | `crew.app` |
| `crew.weeks.reopen`             | `week:reopen` (`:98`)                                                                    | payroll                 | Reopen an approved week                 | H    | `crew.app` |
| `crew.payroll.export`           | `export:payroll` (`:99`)                                                                 | payroll                 | Payroll exports                         | H    | `crew.app` |
| `crew.time_off.manage_balances` | `timeoff:balance` (`:100`)                                                               | payroll                 | Time off balances                       | H    | `crew.app` |
| `crew.kiosks.manage`            | `kiosk:manage` (`:101`)                                                                  | admin                   | Time clocks and device links            | H    | `crew.app` |
| `crew.labor_rules.manage`       | `rules:manage` (`:102`)                                                                  | admin                   | Labor rules                             | M    | `crew.app` |
| `crew.cert_types.manage`        | `certtype:manage` (`:103`)                                                               | admin                   | Certification types                     | M    | `crew.app` |
| `crew.roles.manage`             | `roles:manage` (`:104`)                                                                  | admin                   | Give Crew roles and sites               | H    | `crew.app` |
| `crew.settings.manage`          | `settings:manage` (`:105`)                                                               | admin                   | Settings                                | M    | `crew.app` |
| `crew.sample_data.manage`       | `sample:manage` (`:106`)                                                                 | admin                   | Sample data                             | M    | `crew.app` |
| `crew.data.purge`               | `data:purge` (`:107`) (U)                                                                | owner                   | Remove all Crew data                    | H    | `crew.app` |
| `crew.self.clock`               | `self:clock` (`:121-126`)                                                                | linked person           | Punch in and out                        | M    | `crew.app` |
| `crew.self.read`                | `self:read`                                                                              | linked person           | See my schedule and hours               | L    | `crew.app` |
| `crew.self.request`             | `self:request`                                                                           | linked person           | Ask for time off or a shift             | M    | `crew.app` |

### 3.8 Ledger (23)

| Permission                   | Today (`packages/ledger-bridge/src/rights.ts`)                   | Holders today                                  | Description                                | Risk | Capability            |
| ---------------------------- | ---------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------ | ---- | --------------------- |
| `ledger.money.read`          | `money:read` (`:13`)                                             | owner, admin, bookkeeper, viewer               | See money                                  | H    | `ledger.app`          |
| `ledger.payables.read`       | `ap:read` (`:14`)                                                | owner, admin, bookkeeper, viewer               | See payables                               | L    | `ledger.app`          |
| `ledger.payables.read_queue` | `ap:queue` (`:16`)                                               | plus approver                                  | See bills and expenses sent to you         | L    | `ledger.app`          |
| `ledger.invoices.write`      | `invoice:write` (`:17`)                                          | owner, admin, bookkeeper                       | Invoices, estimates, customers             | H    | `ledger.app`          |
| `ledger.payments.record`     | `payment:record` (`:18`)                                         | owner, admin, bookkeeper                       | Record payments                            | H    | `ledger.app`          |
| `ledger.collections.manage`  | `collections:manage` (`:19`)                                     | owner, admin, bookkeeper                       | Collections                                | M    | `ledger.app`          |
| `ledger.writeoffs.approve`   | `writeoff:approve` (`:20`)                                       | owner, admin                                   | Approve write offs                         | H    | `ledger.app`          |
| `ledger.bills.enter`         | `bill:enter` (`:21`)                                             | owner, admin, bookkeeper                       | Enter bills                                | H    | `ledger.app`          |
| `ledger.bills.approve`       | `bill:approve` (`:23`)                                           | owner, admin, approver; bookkeeper with switch | Approve bills (separation of duties)       | H    | `ledger.app`          |
| `ledger.bills.pay`           | `bill:pay` (`:24`)                                               | owner, admin, bookkeeper                       | Pay bills                                  | H    | `ledger.app`          |
| `ledger.expenses.submit`     | `expense:submit` (`:25`)                                         | owner, admin, bookkeeper, approver, submitter  | Add expenses                               | M    | `ledger.app`          |
| `ledger.expenses.approve`    | `expense:approve` (`:26`)                                        | owner, admin, bookkeeper, approver             | Approve expenses, never your own           | H    | `ledger.app`          |
| `ledger.bank.reconcile`      | `bank:reconcile` (`:27`)                                         | owner, admin, bookkeeper                       | Bank matching                              | H    | `ledger.app`          |
| `ledger.journal.post`        | `journal:post` (`:28`)                                           | owner, admin, bookkeeper                       | Post journal entries                       | H    | `ledger.app`          |
| `ledger.periods.close`       | `period:close` (`:29`)                                           | owner, admin                                   | Close a month                              | H    | `ledger.app`          |
| `ledger.periods.reopen`      | `period:reopen` (`:30`)                                          | owner                                          | Reopen a closed month                      | H    | `ledger.app`          |
| `ledger.settings.manage`     | `settings:manage` (`:31`)                                        | owner, admin                                   | Settings                                   | M    | `ledger.app`          |
| `ledger.roles.manage`        | `roles:manage` (`:32`)                                           | owner, admin                                   | Give Ledger roles and switches             | H    | `ledger.app`          |
| `ledger.sync.manage`         | `sync:manage` (`:33`)                                            | owner, admin                                   | QuickBooks sync                            | H    | `ledger.app`          |
| `ledger.imports.run`         | `import:run` (`:34`)                                             | owner, admin, bookkeeper                       | Import                                     | H    | `ledger.app`          |
| `ledger.exports.run`         | `export:run` (`:35`)                                             | owner, admin, bookkeeper, viewer               | Export                                     | L    | `ledger.app`          |
| `ledger.data.purge`          | `data:purge` (`:36`) (U)                                         | owner                                          | Remove all Ledger data                     | H    | `ledger.app`          |
| `ledger.balances.read`       | `seesBalances` (`packages/ledger-bridge/src/access.ts:62`) (new) | `money:read` holders, or switch                | See a customer's balance in CRM and Portal | H    | `crm.ledger.balances` |

Ledger rules that stay rules: separate bill approval (`apps/ledger/src/server/domain/bill-approval.ts:9`,
`bill-payments.ts:12`) and no approving your own expense (`apps/ledger/src/server/domain/expenses.ts:416`). They are
separation of duties (AZ-16) in section 5.

### 3.9 Permissions of the cross-app capabilities

This fills the `permission` field T-16 left described (`CAPABILITY_REGISTRY.md` section 5.3).

| Capability                                                                                                                                                                                                                                                                                                                            | Permission the user needs                                                                                                                      | Today's check                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crm.projects.tasks`                                                                                                                                                                                                                                                                                                                  | `crm.items.read`; `projects.tasks.create` on the linked project to add                                                                         | `apps/crm/src/server/services/projects-bridge.ts:144` (project role check in the bridge, unverified)                                                                                                                      |
| `crm.projects.programs`                                                                                                                                                                                                                                                                                                               | `crm.items.read`                                                                                                                               | `apps/crm/src/server/services/programs-bridge.ts:86`                                                                                                                                                                      |
| `crm.projects.deal_won`                                                                                                                                                                                                                                                                                                               | None at run time; the rule needs `projects.automations.manage_global` to configure                                                             | `projects-bridge.ts:359`                                                                                                                                                                                                  |
| `crm.pulse.profit`                                                                                                                                                                                                                                                                                                                    | `pulse.money.read`                                                                                                                             | Entitlement gate `apps/crm/src/server/services/pulse-bridge.ts:171`; money by the Pulse resolver (`packages/pulse-bridge/src/access.ts:118-158`, unverified for this call)                                                |
| `crm.ledger.balances`                                                                                                                                                                                                                                                                                                                 | `ledger.balances.read`                                                                                                                         | Entitlement gate `apps/crm/src/server/services/ledger-bridge.ts:93`; balances by `seesBalances` (`packages/ledger-bridge/src/access.ts:62`, unverified for this call)                                                     |
| `crm.wms.activity`                                                                                                                                                                                                                                                                                                                    | `wms.shipment_orders.view` in client scope; carrier cost behind the `carrier_cost` field rule                                                  | `apps/crm/src/server/services/wms-activity.ts:302`, `:417`                                                                                                                                                                |
| `crm.wms.client_link`                                                                                                                                                                                                                                                                                                                 | `crm.items.write`                                                                                                                              | `apps/crm/src/server/services/wms-link.ts:55-62`                                                                                                                                                                          |
| `wms.crm.accounts`                                                                                                                                                                                                                                                                                                                    | `wms.clients.view` to read CRM accounts, `wms.clients.edit` to link one                                                                        | `apps/wms/src/app/api/crm/accounts/route.ts:7` (`settings.clients.view`); `apps/wms/src/app/api/clients/[id]/crm/route.ts:19` (`settings.clients.edit`); `apps/wms/src/server/crm/accounts.ts:80` is the entitlement gate |
| `wms.projects.tasks`                                                                                                                                                                                                                                                                                                                  | `projects.tasks.create` on the project                                                                                                         | `apps/wms/src/server/projects/bridge.ts:103`                                                                                                                                                                              |
| `wms.pulse.profit`                                                                                                                                                                                                                                                                                                                    | `pulse.money.read`                                                                                                                             | Entitlement gate `apps/wms/src/server/pulse/bridge.ts:102`; the permission check is unverified                                                                                                                            |
| `wms.billing.to_ledger`                                                                                                                                                                                                                                                                                                               | `wms.billing_report.approve` to send; Ledger receives as a draft                                                                               | `apps/wms/src/app/api/billing-reports/[id]/ledger/route.ts:16`                                                                                                                                                            |
| `wms.people.from_crew`                                                                                                                                                                                                                                                                                                                | None beyond `wms.app`                                                                                                                          | `apps/wms/src/server/crew/crew-people.ts:29`                                                                                                                                                                              |
| `projects.pulse.profit`                                                                                                                                                                                                                                                                                                               | `projects.money.read` and `pulse.money.read`                                                                                                   | `apps/projects/src/server/integrations/pulse-profit.ts:136`                                                                                                                                                               |
| `crew.jobs.from_pulse`                                                                                                                                                                                                                                                                                                                | `pulse.wages.read` for rates                                                                                                                   | `packages/pulse-bridge/src/crew.ts:91`                                                                                                                                                                                    |
| `ledger.crm.accounts`                                                                                                                                                                                                                                                                                                                 | `ledger.invoices.write`                                                                                                                        | `apps/ledger/src/server/domain/crm-accounts.ts` (`requireRight(ctx, 'invoice:write')`)                                                                                                                                    |
| `ledger.wms.bills`                                                                                                                                                                                                                                                                                                                    | `ledger.invoices.write`                                                                                                                        | `apps/ledger/src/server/domain/wms-bills.ts` (`invoice:write`)                                                                                                                                                            |
| `ledger.pulse.close`                                                                                                                                                                                                                                                                                                                  | `ledger.periods.close`                                                                                                                         | `apps/ledger/src/server/domain/close.ts` (`period:close`)                                                                                                                                                                 |
| `ledger.projects.tasks`                                                                                                                                                                                                                                                                                                               | `ledger.collections.manage` or `ledger.periods.close`                                                                                          | `apps/ledger/src/server/domain/projects-tasks.ts`                                                                                                                                                                         |
| `ledger.projects.programs`                                                                                                                                                                                                                                                                                                            | `ledger.invoices.write`                                                                                                                        | `apps/ledger/src/server/domain/program-invoices.ts`                                                                                                                                                                       |
| Read only feeds (`projects.crm.deals`, `projects.inventory.availability`, `projects.crew.time_off`, `pulse.crm.deals`, `pulse.wms.jobs`, `pulse.projects.time`, `pulse.programs`, `pulse.labor.from_crew`, `pulse.ledger.feed`, `crew.sites.from_wms`, `crew.builds.from_projects`, `crew.crm.won_deals`, `crew.ledger.agency_check`) | The host's read permission (`<host>.workspace.read` or the page view)                                                                          | No extra check today                                                                                                                                                                                                      |
| `ledger.pulse.billing`, `ledger.wms.purchase_orders`, `ledger.crew.agency_hours`                                                                                                                                                                                                                                                      | `ledger.invoices.write`, `ledger.payables.read`, `ledger.payables.read`                                                                        | Not found in those files; the caller checks (unverified)                                                                                                                                                                  |
| Target ones (`crm.quotes.priced`, `wms.workorders.request`, `projects.inventory.allocate`, `projects.workorders.request`, `projects.labor.track`, `projects.billing.generate`, `projects.profitability.full`)                                                                                                                         | Named when built: the provider's write permission plus the host's (`wms.work_orders.create`, `ledger.invoices.write`, money reads in each app) | None                                                                                                                                                                                                                      |

### 3.10 Counts

| App             | Today (named)                       | Today checked with no name | Registry | Of which (U) | High risk |
| --------------- | ----------------------------------- | -------------------------- | -------- | ------------ | --------- |
| Core and Portal | 14 Better Auth statements, 0 Portal | 7                          | 24       | 0            | 10        |
| CRM             | 35 (10 move to Core)                | 3                          | 28       | 1            | 7         |
| WMS             | 380                                 | 6 rules                    | 380      | 76           | 83        |
| Projects        | 29                                  | 1                          | 30       | 1            | 5         |
| Pulse           | 23                                  | 3                          | 26       | 0            | 9         |
| Crew            | 29 plus 3 self                      | 1                          | 33       | 1            | 11        |
| Ledger          | 22                                  | 1                          | 23       | 1            | 17        |
| **Total**       | 535                                 |                            | **544**  | 80           | 142       |

## 4. Role templates

### 4.1 Rules for templates

- A template is a named, read only permission set shipped in code with the registry. An org can copy it into a custom
  role (AZ-07); the copy is data in Core.
- A person holds one org role and any number of app roles (AZ-08, AZ-09). Effective permissions are the union of every
  role's permissions (PR-3); field deny rules are the one exception (PR-7).
- **No access change on migration:** each app's templates are exactly today's role sets under new names. Where today's
  role comes from a fallback (a default member role, the WMS legacy role, the WMS row for Pulse), the migration writes
  the role the person has on that day as an explicit assignment (PR-4, PR-5). Section 4.9 lists every difference.

### 4.2 Organization (Core)

| Template        | Today's role                                | Permissions                                                                                          | Seat            |
| --------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------- |
| Owner           | `owner`                                     | All 24 of section 3.2                                                                                | yes             |
| Admin           | `admin`                                     | All except `core.org.delete`, `core.billing.manage`, `core.billing.assign_managers`                  | yes             |
| Member          | `member`                                    | `core.org.read`, `core.members.read`, `core.teams.read`, `core.roles.read`, `core.api_tokens.create` | yes             |
| Viewer          | `viewer`                                    | Same as Member (Better Auth gives viewers the member statements, `access-control.ts:46`)             | yes             |
| Guest           | `guest`                                     | `core.org.read`, `core.api_tokens.create`                                                            | no (unverified) |
| Billing manager | `billing`, or a `core.billing_managers` row | `core.billing.read`, `core.billing.manage`, `core.billing.start_trial`, `core.api_tokens.create`     | no              |
| Warehouse only  | `warehouse`                                 | `core.api_tokens.create`; opens WMS and Crew only (`access-control.ts:21`)                           | no              |

### 4.3 CRM

| Template | Today's role (`permissions.ts:116-122`) | Permissions (section 3.4 names)                                                                                                                                                                                                                                    |
| -------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Owner    | `owner`                                 | All 28                                                                                                                                                                                                                                                             |
| Admin    | `admin`                                 | All 28 (CRM's admin lacks only `org:delete` and `org:billing`, which move to Core)                                                                                                                                                                                 |
| Member   | `member` (`:80-96`)                     | Every `read`, plus `workspaces.write`, `boards.create`, `boards.write`, `boards.delete`, `boards.share`, `items.write`, `items.delete`, `updates.write`, `files.write`, `dashboards.write`, `automations.write`, `data.import`, `data.export`, `api_tokens.manage` |
| Viewer   | `viewer` (`:99`)                        | Every `read` and `updates.write`                                                                                                                                                                                                                                   |
| Guest    | `guest` (`:101-110`)                    | `boards.read`, `items.read`, `items.write`, `updates.read`, `updates.write`, `files.read`, `files.write`; boards they are a member of only                                                                                                                         |

"Every read" is `workspaces.read`, `boards.read`, `items.read`, `updates.read`, `files.read`, `dashboards.read`,
`automations.read` (`permissions.ts:67-78`, less the Core ones). `audit.read`, `webhooks.manage`, `boards.read_all`,
`api_tokens.read_all` and `trash.purge` belong to Owner and Admin only, as today.

### 4.4 WMS

| Template        | Today's role                                                                     | Permissions                                                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WMS Admin       | Admin, and legacy `admin` profiles                                               | All 380; scope all warehouses and all clients                                                                                                                  |
| WMS Supervisor  | Supervisor (`manager`)                                                           | 370 today: all except the 10 `SUPERVISOR_EXCLUDED` keys (`permission-catalog-data.ts:522-533`); 375 after F-110                                                |
| WMS Clerk       | Warehouse Clerk (`operator`)                                                     | 197: execution in fulfillment, inventory and mobile, reads in automation, integrations, reports and analytics, floor lookups (`permission-catalog.ts:103-205`) |
| WMS Viewer      | Viewer                                                                           | 66: every read outside Settings and Mobile, floor lookups, billing reads (`:122-129`, `:189-194`)                                                              |
| WMS Client user | User type `Client` with client roles (category `Client`, `lib/enums.ts:289-290`) | Whatever the client role holds; scope its clients (AZ-14)                                                                                                      |
| Custom roles    | Every non system row in the tenant's `roles`                                     | Copied as they are, with their restrictions                                                                                                                    |

### 4.5 Projects

| Template                                 | Today's role               | Permissions                                                                                              |
| ---------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------- |
| Projects Owner, Projects Admin           | Org `owner`, `admin`       | All `org` level; implicit owner on every project (`permissions.ts:91`); money on every program (`:179`)  |
| Projects Member                          | Org `member`               | `org` level with minimum member; implicit editor on org visible projects (`:82`)                         |
| Projects Viewer                          | Org `viewer`               | None at org level except `members.read` (U); implicit commenter on org visible projects (`:83`)          |
| Projects Guest                           | Org `guest`                | Only projects they are a member of (`:84`)                                                               |
| Project Owner, Editor, Commenter, Viewer | `pm.project_members` roles | `project` and `program` level permissions by minimum role (`:124-148`); relationship roles on one record |

### 4.6 Pulse

| Template         | Today's role                                                      | Permissions (section 3.6)                                                                                                  |
| ---------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Pulse Owner      | `owner`                                                           | All 26                                                                                                                     |
| Pulse Admin      | `admin`                                                           | All except `periods.reopen`, `data.purge`                                                                                  |
| Pulse Manager    | `manager`                                                         | Every permission with lowest role manager, supervisor or viewer, `imports.run_floor`, `money.read`                         |
| Pulse Supervisor | `supervisor`                                                      | `workspace.read`, `production.log`, `materials.log`, `imports.run_floor`, `exports.run`; `money.read` only with the switch |
| Pulse Viewer     | `viewer`                                                          | `workspace.read`, `exports.run`; `money.read` only with the switch                                                         |
| Sees money       | `sees_money` switch (`apps/pulse/src/lib/permissions.ts:133-136`) | Add on grant: `pulse.money.read`                                                                                           |

### 4.7 Crew

| Template        | Today's role                                | Permissions (section 3.7)                                                                                 | Scope                       |
| --------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------- |
| Crew Owner      | `owner`                                     | All 30 role permissions (the 3 self ones belong to every linked person)                                   | all sites                   |
| Crew Admin      | `admin`                                     | All role permissions except `data.purge`                                                                  | all sites                   |
| Crew Payroll    | `payroll`                                   | Supervisor's, plus `pay.read`, `pay.manage`, `weeks.reopen`, `payroll.export`, `time_off.manage_balances` | all sites                   |
| Crew Supervisor | `supervisor`                                | Every permission with lowest role supervisor, lead or viewer                                              | listed sites, or all (PR-6) |
| Crew Lead       | `lead`                                      | `workspace.read`, `schedule.read`, `plan.read`                                                            | their crew                  |
| Crew Viewer     | `viewer`                                    | `workspace.read`, `schedule.read`                                                                         | all sites                   |
| Linked person   | Any role, a live person linked to the login | `self.clock`, `self.read`, `self.request`                                                                 | themselves                  |

### 4.8 Ledger

| Template          | Today's role                                   | Permissions                                                                            |
| ----------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------- |
| Ledger Owner      | `owner`                                        | All 23                                                                                 |
| Ledger Admin      | `admin`                                        | All except `periods.reopen`, `data.purge`                                              |
| Ledger Bookkeeper | `bookkeeper`                                   | Every right whose holders list `bookkeeper` in `rights.ts:12-37`, plus `balances.read` |
| Ledger Approver   | `approver`                                     | `payables.read_queue`, `bills.approve`, `expenses.submit`, `expenses.approve`          |
| Ledger Viewer     | `viewer`                                       | `money.read`, `payables.read`, `payables.read_queue`, `exports.run`, `balances.read`   |
| Expense submitter | `submitter`                                    | `expenses.submit`, own expenses only                                                   |
| Approves bills    | `can_approve_bills` switch (`rights.ts:40-46`) | Add on grant for a bookkeeper: `ledger.bills.approve`                                  |
| Sees balances     | `sees_balances` switch (`types.ts:69-70`)      | Add on grant: `ledger.balances.read`                                                   |

### 4.9 Access differences the migration would cause

Preserve existing access except for the approved changes below. The table describes the effects of a straight mapping and how the migration handles them.

| #   | Who                                                                                                             | Straight mapping would                                                                              | Migration does                                                                                                                                                                                                                                                                                                                        | Decision |
| --- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| D1  | People whose Pulse role comes from their WMS row (section 2.2)                                                  | Lose that Pulse role when the WMS step is removed (PR-5)                                            | Nothing is written while PG-1 is open: F-121 lands first. Then every WMS-derived Pulse role above what the org role maps to today is listed for the owner, whatever the org role; only roles the owner confirms become explicit rows. Writing them all would make PG-1 permanent and drop today's revoke when the WMS role is lowered | PR-5     |
| D2  | People with several org roles in Portal (`member,admin`)                                                        | Gain manager rights in Portal (setup guide, every token), which today read the first role only      | Accepted: union is the target rule and matches Better Auth and billing. F-112 already does this for tokens                                                                                                                                                                                                                            | PR-3     |
| D3  | WMS users with no role rows (pre seed fallback, `permissions.ts:58-67`)                                         | Lose everything                                                                                     | Assigns the template of their legacy role                                                                                                                                                                                                                                                                                             | PR-4     |
| D4  | WMS legacy `admin` profiles                                                                                     | Lose the bypass                                                                                     | Assigns WMS Admin with all warehouses                                                                                                                                                                                                                                                                                                 | PR-4     |
| D5  | Members, `warehouse` people, and (Ledger) viewers and guests who get a workspace default role                   | Lose it if defaults are dropped                                                                     | Writes today's default role as an explicit assignment; the default becomes a template picked for new members (PG-2 left for the owner)                                                                                                                                                                                                | PR-4     |
| D6  | Crew supervisors with `site_ids` null                                                                           | Lose all sites if empty means none                                                                  | Writes an explicit "all sites" scope                                                                                                                                                                                                                                                                                                  | PR-6     |
| D7  | WMS users with no warehouse rows                                                                                | See all warehouses (today) or none (after F-114)                                                    | Follows F-114: none, after OA-02 gives each listed user a warehouse                                                                                                                                                                                                                                                                   | PR-6     |
| D8  | WMS Supervisors                                                                                                 | Gain 5 Clerk permissions                                                                            | Comes from F-110, an owner decision of 2026-12-10, not from this migration                                                                                                                                                                                                                                                            | AF-07    |
| D9  | CRM owners and admins                                                                                           | `org:billing` was CRM owner only and unchecked; `core.billing.manage` also goes to billing managers | No change in practice: Billing already uses `canManage`                                                                                                                                                                                                                                                                               | none     |
| D10 | Holders of the 80 (U) permissions                                                                               | Nothing                                                                                             | Nothing; the registry marks them so a role editor does not present them as protection                                                                                                                                                                                                                                                 | PR-11    |
| D11 | Pulse members when the workspace default member role is `manager` (`apps/pulse/drizzle/0000_pulse_init.sql:51`) | Lose costs, revenue and money if a default may not hold H permissions (PR-8)                        | Writes today's role as an explicit assignment (D5); the PR-8 limit applies only to defaults set after the move, and orgs that use `manager` are listed for the owner                                                                                                                                                                  | PR-8     |
| D12 | Crew members and `warehouse` people when the default is `supervisor` (`packages/crew-bridge/src/types.ts:8`)    | Lose punch edits and hours approval for the same reason                                             | Same as D11                                                                                                                                                                                                                                                                                                                           | PR-8     |
| D13 | Platform token holders whose agent actions need an H permission today (list below)                              | Lose those actions if no H permission may be used by a token                                        | Nothing: the actions stay on the token lists exactly as today (PR-10); the registry marks each of those H permissions `token: 'actions'` with the action names, and adding one needs an owner decision                                                                                                                                | PR-8     |
| D14 | WMS users with warehouse or client scope, Crew supervisors and leads with sites                                 | Keep app ids in their scope                                                                         | When Core facilities exist, warehouse and site ids are rewritten to the facility id they map to one to one, and client ids stay (they already equal `core.customers.id`); everyone else gets `all` for the new facility and customer kinds, so nobody gains or loses a row                                                            | PR-6     |

Agent actions that need an H permission today (D13). Each is narrower than the permission: it runs as the token's
owner, who must hold the permission, and the endpoint refuses the riskier inputs. Projects and Crew were checked the
same way: Projects `price_card.publish` needs `projects.pricing.manage` (H,
`apps/projects/src/server/domain/programs/price-cards.ts:768`); Crew leaves pay, private details and roles out
(`apps/crew/src/server/agent/actions.ts:6-9`), and whether a Crew import with pay columns reaches `crew.pay.manage`
through `imports.commit` is unverified (`apps/crew/src/server/domain/imports.ts:1102` checks it on the server).

| App      | Agent actions (`apps/<app>/src/server/agent/actions.ts`)        | H permission              | Check                                                                                          | What keeps the action narrow                                                 |
| -------- | --------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Ledger   | `invoices.create_draft`                                         | `ledger.invoices.write`   | `apps/ledger/src/server/domain/invoices.ts:63`                                                 | A draft posts nothing and reaches nobody (`actions.ts:108`)                  |
| Ledger   | `customers.create`, `customers.update`, `customers.update_many` | `ledger.invoices.write`   | `apps/ledger/src/server/domain/customers.ts:323`, `:333`                                       | No delete or merge on the list                                               |
| Ledger   | `vendors.create`, `vendors.update`                              | `ledger.bills.enter`      | `apps/ledger/src/server/domain/vendors.ts:306`, `:316`                                         | A temp agency vendor is refused (`actions.ts:103-104`)                       |
| Ledger   | `imports.check`, `imports.commit`                               | `ledger.imports.run`      | `apps/ledger/src/server/domain/setup-import.ts:137`, `:236`, `:247`, `:316` (setup lists only) | Setup streams only, no opening balances or documents                         |
| Pulse    | `labor_rates.create`, `labor_rates.update`                      | `pulse.rates.manage`      | `apps/pulse/src/server/domain/labor.ts:441`, `:462`                                            | Month close and reopen are left out (`actions.ts:6`)                         |
| Pulse    | `costs.save`, `costs.save_many`                                 | `pulse.costs.manage`      | `apps/pulse/src/server/domain/entries.ts:449`                                                  | Guarded saves (`apps/pulse/src/server/agent/guarded.ts`)                     |
| Pulse    | `revenue.save`, `revenue.save_many`, `jobs.set_price`           | `pulse.revenue.manage`    | `apps/pulse/src/server/domain/entries.ts:688`; `apps/pulse/src/server/domain/jobs.ts:1665`     | Guarded saves (`apps/pulse/src/server/agent/guarded.ts`)                     |
| Projects | `price_card.publish`                                            | `projects.pricing.manage` | `apps/projects/src/server/domain/programs/price-cards.ts:768`                                  | Publishes an existing draft version; deletes are left out (`actions.ts:6-8`) |

#### Owner-approved restrictions for T-08 (2026-12-16)

The owner approved these four restrictions for PR #379. They apply wherever the same information is returned.
The original permission snapshots remain frozen. Compare each change against its original behavior and reject
other differences.

- **T08-01 — Pulse directory.** A signed-in member without Pulse access previously received staff names and
  email addresses. Require Pulse access to read the directory. The API returns 403 without it.
- **T08-02 — Pulse imports.** Supervisors previously received counts and last-import details for all streams.
  Show only import types the caller can use, including summaries and history. The supervisor fixture retains
  four authorized streams and a successful response.
- **T08-03 — WMS customer picker.** A Client could previously search scoped customer names and emails without
  Customers View. Require `settings.customers.view` and retain the caller's record scope. Deny requests without
  the permission with 403.
- **T08-04 — Projects visibility.** Restrict results to records within the caller's permitted scope. Apply this
  to automations, runs, goals and spaces, including linked records. Omit runs for trashed tasks. Seeing a run
  does not grant access to the full rule. Test record membership even on successful responses.

## 5. Authorization policy matrix

### 5.1 Order of evaluation

One function in Core, `authorize(principal, permission, resource?)`, evaluates in this order and stops at the first
"no". Each "no" has one response, so a test can tell which layer refused.

| Step | Question                                                                  | No means                                                                                      | Today                                                                                             |
| ---- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1    | Signed in, session or token valid, not blocked                            | 401                                                                                           | Better Auth session per request; tokens checked per call (`packages/db/src/api-tokens.ts:7-10`)   |
| 2    | Member of the resource's org (tenant)                                     | 404                                                                                           | Every app filters by org; cross org reads as missing (`apps/crm/src/server/services/access.ts:5`) |
| 3    | Org has the app (layer 1): full, view only, locked                        | 402 with a plan code; `plan.read_only` for a write                                            | `apps/crm/src/server/api.ts:289-305`; each app's `plan-gate.ts`                                   |
| 4    | Capability on (layers 2 and 3): org setting, user app access              | 404 for a page, hidden in nav; 402 for a bridge read when the provider app is off (T-19 CM-3) | T-16, T-09                                                                                        |
| 5    | Permission held (layer 4): union of role grants                           | 403 with an audit row                                                                         | `apps/crm/src/server/api.ts:312-330`; `apps/wms/src/server/api/define-route.ts:217-220`           |
| 6    | Scope (layer 5): warehouse, client, site, crew, project, board, ownership | 404                                                                                           | `apps/wms/src/server/auth/scope.ts:8-9`; Crew and Projects in the domain                          |
| 7    | State and separation of duties (layer 6)                                  | 409 or 422 with a reason                                                                      | Closed months, approved weeks, own expense, separate bill approval                                |
| 8    | Field rules on the response                                               | Fields null, with a `moneyHidden` style flag                                                  | `packages/ledger-bridge/src/types.ts:5-7`; WMS `redactFor`                                        |

### 5.2 Decision table

`P` is the permission the action needs. Read means a safe method or a read permission; write means anything else.

| Entitlement | Action            | Holds P                      | In scope    | Owner or relation rule | State allows | Principal                              | Result                                                                                                            |
| ----------- | ----------------- | ---------------------------- | ----------- | ---------------------- | ------------ | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| locked      | any               | any                          | any         | any                    | any          | any                                    | Deny 402 with a plan code; history export only (T-18)                                                             |
| view only   | read              | yes                          | yes         | passes                 | any          | session                                | Allow, read only UI                                                                                               |
| view only   | write             | any                          | any         | any                    | any          | any                                    | Deny 402 `plan.read_only`                                                                                         |
| full        | any               | no                           | any         | any                    | any          | any                                    | Deny 403, audit `auth.forbidden`                                                                                  |
| full        | any               | yes                          | no          | any                    | any          | any                                    | Deny 404 (existence does not leak)                                                                                |
| full        | any               | yes                          | yes         | fails                  | any          | any                                    | Deny 404 for a read, 403 for a write                                                                              |
| full        | write             | yes                          | yes         | passes                 | no           | any                                    | Deny 409 with the rule's reason                                                                                   |
| full        | write             | yes, H                       | yes         | passes                 | yes          | session                                | Allow; audited; fresh session for grants of H (PR-8)                                                              |
| full        | any               | yes                          | yes         | passes                 | yes          | session                                | Allow; field rules applied to the response                                                                        |
| full        | any               | yes                          | yes         | passes                 | yes          | token, P in today's list for the scope | Allow as the token's owner; write logged in `core.api_token_events`; an H permission only through the D13 actions |
| full        | any               | yes                          | yes         | any                    | any          | token, P not in today's list           | Deny 403 `token_scope`                                                                                            |
| full        | delete or sharing | yes                          | yes         | any                    | any          | token                                  | Deny 403: never by token (`apps/projects/src/server/agent/actions.ts:6-8`)                                        |
| full        | kiosk action      | person holds it              | device site | own person             | yes          | kiosk device + PIN                     | Allow that action only                                                                                            |
| full        | non kiosk action  | any                          | any         | any                    | any          | kiosk device                           | Deny 403                                                                                                          |
| any         | any               | a role from another app only | any         | any                    | any          | any                                    | Does not count (PR-5)                                                                                             |

### 5.3 How each dimension combines

- **Entitlement.** View only never grants a write, whatever the role. A cross-app capability follows CR-4: read mode
  works while each required app is view only, write mode needs full access to the app it writes.
- **Several roles.** Union of permissions. A scope is attached to the role assignment that grants the permission:
  if a person is Crew Supervisor for site A and Crew Viewer for all sites, `crew.punches.edit` applies to site A only,
  and `crew.schedule.read` to all sites.
- **Scopes.** Warehouse and client (WMS), site and crew (Crew), project and program membership (Projects, relationship),
  board and workspace membership (CRM, relationship). The value `all` is explicit; an empty list means none (PR-6).
  Facility and customer scope across apps are in sections 5.4 and 5.5.
- **Ownership.** Rules on the record, not permissions: CRM private dashboards and files, Projects program owner, Ledger
  own expenses, Crew self rights.
- **Field rules.** A grant shows a field group (`pulse.money.read`, `pulse.wages.read`, `crew.pay.read`,
  `crew.people.read_private`, `ledger.money.read`, `ledger.balances.read`, `projects.money.read`). A deny hides one
  (WMS `carrier_cost`, `carrier_account_data`, `rate_shopping_data`); any role that carries a deny hides the field, as
  today (PR-7). Exports, search and bridges apply the same rules (B 18.7).
- **Separation of duties.** `ledger.bills.approve` and `ledger.bills.pay` stay apart under the separate approval
  setting; nobody approves their own expense; WMS count self approval (`counts-ops.ts:443`). A role editor warns when a
  custom role holds both halves of a pair in `SOD_PAIRS` (`sodConflicts`, section 5.7).
- **API tokens.** Effective set = owner's permissions intersected with the token scope's set. The scope's set is
  pinned to today's lists exactly: `crm:write` covers four CRM permissions
  (`apps/crm/src/server/services/platform-token-model.ts:21`), and each agent endpoint covers only its allowlisted
  actions, which leave out deletes, sharing, templates, automations, forms, imports and month close
  (`apps/projects/src/server/agent/actions.ts:1-10`). Each registry entry carries `token: 'read' | 'write' | 'never'`,
  set from those lists; every other entry is `never`. An H permission is `never` unless an agent action on today's list
  needs it: then it is `token: 'actions'` with those action names, and only they may use it (the D13 table under
  section 4.9). Widening any list, or adding an action that needs an H permission, is a later owner decision. A token
  never grants, never manages roles and never changes a scope.
- **Kiosks.** A device principal bound to one site, with a fixed list: Crew `crew.self.clock` (and identify, photo,
  state); Pulse `pulse.production.log`. The person picked on the device must hold that permission.
- **Revocation (AZ-23).** Permissions are resolved per request from the database; nothing caches across requests
  today except React's per request `cache` (`apps/crew/src/server/domain/access.ts:27`; `apps/pulse/src/server/domain/access.ts:189`). T-08
  keeps that, and a role change also bumps the person's sessions where the app caches a session (unverified for
  every app).

### 5.4 Facility scope across apps (AZ-13)

Today facility scope lives in two apps with two id spaces: WMS warehouses (`apps/wms/src/server/auth/scope.ts:33`) and
Crew sites (`packages/crew-bridge/src/access.ts:89`, `:102`). Pulse has sites and no scope. Crew and Pulse sites point at
WMS warehouses by text id with no key (AF-43, P-8). T-15 adds the Core facility master: `core.facilities`, with WMS
warehouses, Crew sites and Pulse sites carrying its id ([`ENTITY_REGISTRY.md`](ENTITY_REGISTRY.md) RC-03, step 4).

- **One scope kind, `facility`,** whose values are `core.facilities` ids or `all`. It sits on the role assignment, as
  every scope does (PR-6), so a person can be WMS Clerk for MLT1 and Crew Supervisor for MLT1 and KS2.
- **Each app maps the facility to its own rows** through the facility id on its table: WMS warehouses, Crew sites, Pulse
  sites. A record outside the listed facilities answers 404 (step 6 of 5.1).
- **Until Core facilities exist** the assignment stores today's app ids under the same kind (`facility` with a WMS
  warehouse id or a Crew site id). When T-15 adds the facility id, the migration rewrites each value to its facility
  one to one (D14); test 11 proves each person sees the same warehouses and sites before and after.
- **Portal** sets the same facility list on several app assignments in one step; each app still checks its own.
- **Pulse** gets the `facility` kind with `all` for everyone (no change); limiting Pulse by facility is a later owner
  choice.

### 5.5 Customer scope across apps (AZ-14)

Today only WMS limits a person to customers (client scope, `apps/wms/src/server/auth/scope.ts:34`). WMS client ids
already equal `core.customers.id` ([`ENTITY_REGISTRY.md`](ENTITY_REGISTRY.md) line 35), so `core.customers.id` is
the value of a `customer` scope in every app.

| App      | Which records carry the customer                                                                                                                                  | Records with no customer    |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| WMS      | Client id on orders, inventory, billing (today's client scope)                                                                                                    | As today                    |
| CRM      | Account items through `crm.customer_links` (`packages/db/src/schema/core/links.ts:12-25`); deals and contacts through their account link                          | Hidden from a scoped person |
| Ledger   | Invoices, payments, statements and `ledger.customer_profiles`, keyed by the core customer                                                                         | Hidden from a scoped person |
| Pulse    | Jobs through their client; `pulse.clients.core_customer_id` (`apps/pulse/src/server/db/schema/setup.ts:107`)                                                      | Hidden from a scoped person |
| Projects | Projects with `crm_customer_id` (`apps/projects/src/server/db/schema/projects.ts:69`), resolved to the core customer through `crm.customer_links`; programs alike | Hidden from a scoped person |

- Every existing assignment gets `customer: all` (D14), so nobody loses access. A scoped assignment is new and made by
  someone who may grant it (PR-9).
- A scoped person sees a record only when it names a listed customer; a record with no customer is hidden (default
  deny, AZ-20). Search, exports and bridges apply the same filter (B 18.7).
- The main users are client users (WMS user type `Client`, section 4.4) and account managers. Which apps adopt it first
  follows T-08's order (PR-12); the CRM and Projects links depend on T-15 step 1 (one customer write service).

### 5.6 Database layer (AZ-19)

`authorize()` runs in the service layer. The database enforces the parts that a row can carry, so a missed check in
code still cannot cross them. T-06 builds the first part ([`ROADMAP.md`](ROADMAP.md) T-06).

| Registry part               | Database enforcement                                                                                                                                                                                                                                                                               | Owner            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Org (step 2 of 5.1)         | Every app schema: a row policy on `org_id` read from a transaction setting under a guard role, as Crew and Ledger do today (`apps/crew/src/server/db/scope.ts:169`, `apps/ledger/src/server/db/scope.ts:169`); WMS keeps per-org schemas. Pulse guard on and fail closed, RLS for CRM and Projects | T-06             |
| Facility and customer scope | For tables with a facility or customer column, a second policy: the column is in the list `authorize()` sets for the transaction, or the setting is `all`. With no setting, no rows (default deny). WMS first (its `scopedWhere` already filters, `scope.ts:8`), then Crew sites                   | T-08, after T-06 |
| Permissions (layer 4)       | None in the database. A row cannot tell which action is running, and 544 permissions as database grants would be a second registry to keep in step. The app's database role holds only the table rights its code needs                                                                             | T-08             |
| Field rules                 | None in the database; field groups are removed in the service layer, where union deny rules (PR-7) apply                                                                                                                                                                                           | T-08             |

A registry test lists every table that holds org data and asserts it has the org policy or lives in a per-org schema,
and that each table with a facility or customer column has the scope policy once its app has moved (test 11).

### 5.7 The common rule for sensitive permissions (AZ-22)

One rule covers the 142 H permissions (`isSensitive`). It lives in `packages/permissions/src/sensitive.ts` and is pure.

1. You grant only permissions you hold, and lift only restrictions you do not carry (F-110, PR-9).
2. Only an app owner makes an owner.
3. An H permission is granted only by an organization owner or admin.
4. That person signed in within 15 minutes (`FRESH_SESSION_MS`, read by `isFresh`).
5. A token, device, automation or job never grants.
6. The default role new members get never holds an H permission. A default saved before the rule stays until it is
   changed (D11, D12).
7. A role that holds both halves of a pair in `SOD_PAIRS` is flagged by `sodConflicts`. The one pair today is
   `ledger.bills.approve` with `ledger.bills.pay`. This is a warning in the role editor, not a refusal.

`grantRefusal` (`grant.ts`) holds rules 1 to 6. Grant paths call it through `sensitiveGrantRefusal` or
`defaultRoleRefusal`, which take the sign in time and work out freshness themselves. Audit of the grant is the
database's job: the triggers on `core.member_roles` and `core.roles` write `core.role_change_log`.

**Where it is enforced**

| Path                                                                                                     | Check                                                    |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Core role store: assign, create, edit and remove (`packages/db/src/member-roles.ts`)                     | `grantRefusal`; the Portal role editor passes `isFresh`  |
| Pulse, Crew and Ledger role editors with Core roles (`replaceAppTemplate`)                               | `grantRefusal` after `isFresh`                           |
| Organization role changes, invitations, reactivation (`canChangeMembership`, `canAcceptInvitationGrant`) | `grantRefusal` with `isFresh` or the stored invite proof |
| Warehouse access for a new profile (`packages/db/src/wms-provision.ts`)                                  | `grantRefusal` with `isFresh` on the database clock      |
| Billing manager with Core roles (`packages/billing/src/server/access.ts`)                                | `sensitiveGrantRefusal`                                  |
| Default member role in Pulse and Crew settings, both role models                                         | `defaultRoleRefusal`                                     |
| Project owner with Core roles (`apps/projects/src/server/domain/owner-grant.ts`)                         | `sensitiveGrantRefusal`                                  |
| Crew role editor, both role models                                                                       | Rule 5: only a signed in person changes a role           |

`packages/permissions/test/sensitive-paths.test.ts` reads every source file. A file that writes a role table, an
organization role, a billing manager, a project role or a default member role must import the rule or a gateway to it,
or be listed with its reason in `test/sensitive-paths.json`. A new grant path fails that test until it does.

**Open items**

1. Pulse, Crew and Ledger role editors under the earlier role model. `replaceAppTemplate` returns early, so rules 3
   and 4 do not apply: an app admin who is an organization member can give `manager`, `supervisor` or `bookkeeper`
   with any session. Applying the rule would take that away from people who can do it today. It applies when the app
   moves to Core roles.
2. Project owner under the earlier role model. A project owner who is an organization member can make another
   owner, with any session. Same reason as item 1.
3. WMS role and user editors under the earlier role model (`repositories/roles.ts`, `repositories/users.ts`). They
   keep the F-110 grant limit (rule 1) but not rules 3 and 4. Both are refused once WMS reads Core roles.
4. CRM member editor (`services/members.ts`). It checks `canChangeMembership` and `canDelegate` only while an app
   reads Core roles. `crm.member` holds two H permissions, so rule 3 would stop a CRM admin who is not an
   organization admin.
5. Billing manager under the earlier role model writes `core.billing_managers` after the owner check only, with any
   session.
6. `setRolePermissions` has no caller outside tests: no screen edits a custom role after it is made.
7. Use of an H permission is audited by each app's own activity log, by convention. No test proves every H action
   writes one.
8. Separation of duties is a warning only, and the Ledger "Approves bills" switch gives a bookkeeper both halves of
   the one pair without it.
9. Pulse treats an automation, integration or job as the workspace owner in its role editor (`requirePulse`). The
   default role setter refuses them; the role editor does so only with Core roles.
10. The Pulse and Crew settings screens still offer `manager` and `supervisor` as a default. The server refuses with
    a plain sentence.
11. With Core roles, a Projects automation that makes a project for a set owner other than the person the automation
    runs as is refused (`recipe-actor.ts` runs as `automation`; the won deal trigger passes `config.ownerId`,
    `record-triggers.ts:611`). Owner decision before `projects` joins `KITSTAK_CORE_ROLE_APPS`: keep the refusal, or
    check the owner once when a person saves the trigger.

## 6. Role regression test plan

The aim: prove that T-08 changes no one's access, except the differences of section 4.9 that the owner accepted.

| #   | Test                                     | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Where it lives                                                                                                                                     | How it runs in CI                                                        |
| --- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1   | Golden snapshot of effective permissions | For every app and every input today's resolvers accept (each org role string, including comma lists, `deactivated:`, `warehouse`, `billing`; each app role; each switch; WMS legacy role with and without role rows; WMS custom roles from fixtures), today's pure functions give a set of today's names. Mapped through section 3, it must equal T-08's set exactly                                                                                                                                                                                                                                   | `packages/permissions/test/golden/<app>.json` and `golden.test.ts` (new package, PR-2)                                                             | Unit test in `pnpm exec turbo run test` (`.github/workflows/ci.yml:105`) |
| 2   | Snapshot is made before the change       | The JSON is generated once from today's code (CRM `permissionsFor`, WMS `DEFAULT_ROLE_PERMISSIONS`, Projects `canOrg` and `canProject`, Pulse `resolveAccess` and `canPulse`, Crew `resolveRole` and `canCrew`, Ledger `resolveAccess` and `rightsFor`, `billingAccessFor`, `isTokenManager`, Better Auth `orgRoles`) and committed in its own PR before T-08 touches a check                                                                                                                                                                                                                          | Script `packages/permissions/scripts/snapshot.ts`                                                                                                  | Committed artifact; the test fails on any diff not in `ACCEPTED_DIFFS`   |
| 3   | Accepted differences are explicit        | Each line of section 4.9 that changes access is an entry in `ACCEPTED_DIFFS` with its decision id; anything else fails                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `packages/permissions/test/accepted-diffs.ts`                                                                                                      | Unit                                                                     |
| 4   | Route characterization                   | Per app, per seeded role (the T-00 seeded role table), a manifest of routes with the permission each needs; each route answers the same status before and after (200, 402, 403, 404)                                                                                                                                                                                                                                                                                                                                                                                                                   | `apps/<app>/tests/authz/routes.db.test.ts` plus one manifest per app                                                                               | DB job with `DATABASE_URL`; fails under `CI=true` without a database     |
| 5   | Negative cases                           | No role; `deactivated:`; unknown role string; `warehouse` in CRM, Projects, Pulse, Ledger; `billing` only in every app; another org's ids (404); out of scope warehouse, client, site, project (404); view only write (402); locked (402); token without the scope; token of a removed member; kiosk token on a non kiosk route                                                                                                                                                                                                                                                                        | `apps/<app>/tests/authz/negative.db.test.ts`                                                                                                       | DB job                                                                   |
| 6   | Escalation                               | F-110: a role editor or user editor cannot grant a permission or lift a restriction they do not hold; CRM rank rule; only an owner makes an owner in Pulse, Crew, Ledger; a WMS role does not raise Pulse (PG-1); a token never exceeds its owner; a default member role set after the move cannot hold an H permission (PR-8); your own role gains only what you hold (F-110); nobody changes their own WMS user type (F-121); a token reaches an H permission only through the D13 actions, and the registry's `token: 'actions'` lists equal the frozen agent lists (`actions.test.ts` in each app) | `apps/wms/tests/unit/admin-settings/f110-grant-limit.test.ts` (in F-110), then `packages/permissions/test/escalation.test.ts` and per app DB tests | Unit and DB jobs                                                         |
| 7   | Revocation                               | Remove a role, then the next request is refused; revoke a token, then the next call is refused; deactivate a member, then every app refuses                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `apps/<app>/tests/authz/revocation.db.test.ts`                                                                                                     | DB job                                                                   |
| 8   | Registry consistency                     | Every id has a description, risk, capability and token level; ids match `app.resource.action`; no id equals a capability id (CR-3); all 380 WMS keys are mapped; every permission string used in a server check is in the registry (a source scan, the way PG-3 was found); (U) entries are exactly the unchecked ones                                                                                                                                                                                                                                                                                 | `packages/permissions/test/registry.test.ts`                                                                                                       | Unit                                                                     |
| 9   | Field rules                              | For each field group, a role without it gets null and the hidden flag in the API, the export and Portal search                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `apps/<app>/tests/authz/fields.db.test.ts`                                                                                                         | DB job                                                                   |
| 10  | Union properties                         | Adding a role never removes a permission; a field deny on any role hides the field; scopes stay with their grant. Property based where a generator is available (no property testing library found in the repo, unverified)                                                                                                                                                                                                                                                                                                                                                                            | `packages/permissions/test/union.test.ts`                                                                                                          | Unit                                                                     |
| 11  | Scope and database policies              | After the facility rewrite (D14), each person sees the same WMS warehouses and Crew sites as before; a `customer` scope hides records of other customers and records with none, in the API, export and search; every table with org data has an org policy or a per-org schema; a scoped table returns no rows when the transaction sets no scope                                                                                                                                                                                                                                                      | `packages/permissions/test/scope-parity.test.ts`; `apps/<app>/tests/authz/rls.db.test.ts`                                                          | Unit and DB jobs                                                         |

| 12 | Role names beside the central check | The central check of every app resolves through a registry id (test 8 and `wrappers.test.ts`). Server code that still compares a role name or calls an app's old role function (owner-only rules, rules on one record, flags a screen reads) is frozen per file: a new one fails, so a new permission check has to use the app's `*Allows` function and a registry id. A (U) entry is named by no server code, and every `fn` name of a (new) entry exists | `packages/permissions/test/inline-role-checks.test.ts` and `inline-role-checks.json` | Unit, in the packages job, which runs on every app change |

Existing tests that stay and feed test 1: `apps/crm/src/server/rbac/permissions.test.ts`,
`apps/wms/tests/unit/foundation-f3/permissions.test.ts` and `scope.test.ts`, `apps/projects/src/lib/permissions.test.ts`,
`apps/pulse/src/lib/permissions.test.ts`, `apps/pulse/src/server/domain/access.test.ts`,
`apps/pulse/src/server/integrations/bridge-parity.test.ts`, `apps/crew/src/lib/permissions.test.ts`,
`apps/crew/src/server/domain/scope-review.db.test.ts`, `packages/auth/src/access-control.test.ts`,
`apps/portal/src/features/api-tokens/token-model.test.ts`, and the Ledger rights table test
(`packages/ledger-bridge/src/bridge.test.ts:40`). The 64-configuration harness (T-07, T-19) runs tests 4 and 5 for every app set.

## 7. Decisions

Each choice is **Decided 2026-12-10 under autonomous execution, pending owner review (PR-1 to PR-12 are OR-60 to OR-71)**. The rules applied: serve
the brief, least risk to working software, no change to what a person can do until a test proves it.

**PR-1: names.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-60).

- Options: (a) rename to the brief's verbs now (`read`, `create`, `approve`); (b) map today's names one to one into
  `app.resource.action`, keeping today's verbs, with an alias table for later renames; (c) keep today's strings.
- **Recommended: (b).** The golden test compares sets mechanically, and nothing a person sees changes. (a) mixes a
  rename into a security migration; (c) fails AZ-21.

**PR-2: where the registry and roles live.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-61).

- Options: (a) inside `@kitstak/capabilities` (T-16 CR-1); (b) a new package `@kitstak/permissions` for the registry,
  templates and the pure resolver, with role assignments and custom roles as rows in `core`; (c) everything in tables.
- **Recommended: (b).** Permissions are reviewed in PRs like capabilities, but they change for different reasons; a
  separate package keeps the CR-3 test simple (it imports both). Assignments are per org data, so they are rows
  (`core.roles`, `core.role_permissions`, `core.member_roles` with scope columns; names proposed, T-08 designs them).
- **Built:** core migration `0022_core_roles` adds the three tables, with the design in section 7.2. No app reads
  them yet.

**PR-3: several roles.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-62).

- Options: (a) union; (b) highest; (c) first in list.
- **Recommended: (a).** AZ-08 and the brief ("do not force one global role"). For the ranked models union equals
  highest, so only Portal changes (D2), and F-112 already moves tokens there.

**PR-4: fallback roles become assignments.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-63).

- Options: (a) keep runtime fallbacks (default member role, WMS legacy role, no-role default); (b) write each
  person's current fallback role as an explicit assignment once, and keep a default template only for new members.
- **Recommended: (b).** Effective access is then visible and editable in one place, and the golden test proves the
  write changed nothing (D3 to D5).

**PR-5: a role from another app.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-64).

- Options: (a) keep Pulse's WMS step; (b) a sibling app's role never raises access at run time; at most it suggests a
  role on the People screen; (c) allow it, capped at what the org role and the app role allow, and only while the
  sibling is full.
- **Recommended: (b).** Each app's role is granted in that app (AZ-09). A sibling app's role may only map to an app
  role the person's org role or app role already allows, and never while the sibling is not at full access. F-121
  (fix in progress for PG-1) lands first. Then the migration lists every WMS-derived Pulse role above the org role
  mapping for the owner to confirm, for every org role, not only viewers and guests (D1). Writing them all as explicit
  rows would make PG-1 permanent and lose today's revoke when the WMS role is lowered.

**PR-6: scopes.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-65).

- Options: (a) keep each app's meaning of empty; (b) scopes live on the role assignment; `all` is an explicit value;
  an empty list means none.
- **Recommended: (b).** Default deny (AZ-20) and one meaning everywhere. Crew `null` becomes explicit `all` (D6); WMS
  follows F-114 (D7). Scope kinds are shared across apps where the thing is shared: `facility` (Core facility ids,
  section 5.4) and `customer` (`core.customers` ids, section 5.5); the database enforces org and scope (section 5.6).

**PR-7: field rules.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-66).

- Options: (a) only grants; (b) grants, plus deny rules where today's model subtracts.
- **Recommended: (b).** Turning WMS restrictions into grants would reveal fields to people with one restricted and one
  open role. Grants (`*.money.read`, `*.pay.read`) and WMS denies are both registry entries of kind `field`.

**PR-8: sensitive permissions (AZ-22).** Decided 2026-12-10 under autonomous execution, pending owner review (OR-67).

- Options: (a) no extra control; (b) every H permission is `sensitive`: granting it needs an owner or admin with a
  fresh session, is audited, cannot come from a default member role or a token, and the role editor shows it apart;
  (c) as (b), with one exception for tokens: a token may use an H permission only through an agent action on today's
  list that needs it (D13), each named in the registry; (d) as (b), and take those actions off the token lists.
- **Recommended: (b).** It is the brief's "additional controls" for posting, payroll and adjustments; Portal already
  asks for a fresh session to make a token (`apps/portal/src/server/api-token-actions.ts:66`). Today a Pulse default
  may be `manager` and a Crew default `supervisor`, both holding H permissions, so the default rule narrows access:
  existing defaults are written as explicit assignments first and listed for the owner (D11, D12). **Tokens: (c).**
  Ledger `invoices.create_draft` and `customers.create` and `update` need `invoice:write`
  (`apps/ledger/src/server/domain/invoices.ts:63`, `customers.ts:323`, `:333`), and Pulse rates, costs and revenue
  and the Projects price card publish need H permissions too (the D13 table under section 4.9). (d) would take working
  actions away from tokens, an access change PR-10 rules out; reclassifying those permissions as M would drop the fresh
  session and audit on granting them. So the token rule is: no token grants, manages roles or changes a scope; a token
  uses an H permission only through the listed actions, each narrower than the permission, and only while its owner
  holds it; a new one needs an owner decision.

**PR-9: who may grant.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-68).

- Options: (a) per app rules as today; (b) F-110's rule as shipped, in every app: you grant only permissions, and lift
  only restrictions, that you hold; you may edit your own role, but it can only gain what you already hold
  (`apps/wms/src/server/auth/grant-limit.ts` header, on branch `mike/f110-wms-role-escalation`); only an owner makes an
  owner; plus F-121's rule that nobody changes their own WMS user type.
- **Recommended: (b).** It adopts F-110 as the owner decided it for WMS rather than a stricter rule, and closes the
  user type path of PG-1.

**PR-10: tokens and kiosks.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-69).

- Options: (a) keep scopes per app as today; (b) scopes stay `app:read` and `app:write`, defined as sets of registry
  entries by their `token` level; CRM personal tokens fold into platform tokens later; kiosks are device principals with
  a fixed list.
- **Recommended: (b).** One rule for six apps, with the owner's "a token never exceeds its creator" kept. The `token`
  levels are pinned to today's lists exactly (CRM `crm:read` and `crm:write`, each app's agent allowlist), so no token
  gains or loses access; the actions on those lists that need an H permission are named (PR-8, D13); widening any list
  is a later owner decision. WMS gets `wms:read` and `wms:write` when its agent
  endpoint is built (not in scope here).

**PR-11: unchecked permissions.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-70).

- Options: (a) drop them; (b) keep them marked (U), shown as "not enforced yet" in role editors, each wired or removed
  in a later task.
- **Recommended: (b).** Dropping 80 keys from saved WMS roles is itself an access change to review; marking is safe and
  honest.

**PR-12: how T-08 is adopted.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-71).

- Options: (a) one change replacing seven models; (b) registry and golden snapshot first (no behavior change), then one
  app per PR swaps its checks to `authorize()`, smallest first (Ledger, Crew, Pulse, Projects, CRM, WMS), each passing
  tests 1 to 7.
- **Recommended: (b).** Small reversible steps with today's behavior pinned first (PROC-02), like CR-7.

### 7.1 Proposed ADR: scopes and sensitive permissions

ADR-014 records PR-2, PR-3 and PR-5. PR-6 and PR-8 change shared rules every app reads (what an empty scope means, which
permissions a token or a default role may carry), so DIRECTIVE rule 23 needs an ADR for them too. The text below is
proposed for `DECISIONS.md`; the number is given when it is logged there.

**ADR: Scopes and sensitive permissions**

- **Date:** 2026-12-11 · **Status:** proposed, pending owner review (OR-65, OR-67)
- **Context:** Scopes mean opposite things today: a Crew supervisor with no site list sees all sites, and a WMS user with
  no warehouse rows sees all warehouses until F-114 and none after it (section 2.4 item 7). Facility scope exists in
  two id spaces and customer scope in WMS only (AZ-13, AZ-14). AZ-22 asks for extra control on sensitive permissions,
  and some agent actions that tokens use today need one.
- **Decision:**
  1. A scope sits on the role assignment that grants the permission. `all` is an explicit value; an empty list means
     none.
  2. Scope kinds that span apps use Core ids: `facility` holds `core.facilities` ids, `customer` holds
     `core.customers` ids. App-only kinds (crew, project, board) stay in their app.
  3. The database enforces org isolation for every app schema and, once an app moves, facility and customer scope as
     row policies; permissions and field rules stay in `authorize()`.
  4. Every H permission is sensitive: granting it needs an owner or admin with a fresh session and is audited; a
     default member role set after the move cannot hold one; the role editor shows it apart.
  5. No token grants, manages roles or changes a scope. A token uses an H permission only through an agent action on
     today's list that needs it, named in the registry (`token: 'actions'`); adding one is an owner decision.
- **Consequences:** The migration writes `all` where today's empty means all (D6), follows F-114 for WMS (D7), gives
  everyone `all` for the new facility and customer kinds and rewrites warehouse and site ids to facility ids one to one
  (D14). Existing defaults that hold H permissions become explicit assignments (D11, D12). The token lists stay as
  they are (D13). T-06 builds the org policies; T-08 the scope policies and `authorize()`; T-15 the facility master.

### 7.2 Role tables in Core (T-08)

Core migration `packages/db/drizzle/0022_core_roles.sql` adds the rows PR-2 asks for. The typed mirror is
`packages/db/src/schema/core/roles.ts`; reads and writes go through `@kitstak/db/member-roles`.

| Table                   | Column                                   | Meaning                                                                                                                                                                            |
| ----------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core.roles`            | `id`, `org_id`                           | A custom role of one organization (AZ-07). Goes with the organization                                                                                                              |
|                         | `app`                                    | The app the role belongs to, by home app: `core`, `crm`, `wms`, `projects`, `pulse`, `crew`, `ledger` (a Portal role is a Core role)                                               |
|                         | `label`                                  | The name people see, 1 to 80 characters, unique per organization and app ignoring case                                                                                             |
|                         | `based_on`                               | The template it was copied from (`ledger.bookkeeper`), or empty. It must be a template id of the same app                                                                          |
|                         | `created_by`, `created_at`, `updated_at` | Who made it and when; `created_by` is emptied when that person is deleted                                                                                                          |
| `core.role_permissions` | `role_id`, `permission`                  | One permission of a custom role. Goes with the role                                                                                                                                |
|                         | `effect`                                 | `grant` for a registry id (`ledger.invoices.write`), `deny` for a field deny rule (`wms.carrier_cost`, PR-7). The database checks only the shape of the id                         |
| `core.member_roles`     | `org_id`, `user_id`, `app`               | One role a person holds in one app of one organization (AZ-08, AZ-09). Goes with the organization and the person, and when the person leaves the organization                      |
|                         | `template` or `role_id`                  | Exactly one: a template id that starts with the row's app, or a custom role of the same organization and app                                                                       |
|                         | `scopes`                                 | Where it applies (PR-6): an object of scope kind to `"all"` or a list of ids. An empty list means none, and a kind the row does not name covers no record of that kind (`inScope`) |
|                         | `granted_by`, `created_at`               | Who gave it and when                                                                                                                                                               |

- **Uniqueness.** A person holds the same template or custom role at most once per organization and app.
- **Permission ids** are checked in code against the registry (section 5.6), not in SQL. `loadAssignments` drops an
  unknown template, a template held through a record (a Projects project role), an id that is not in the registry
  and any id of another app (PR-5), and returns nothing for a person who is not an active member. A deny rule is kept
  whenever it is well formed for the app, since dropping one would show a field.
- **Writes** (`assignRole`, `removeRole`, `createCustomRole`, `setRolePermissions`) refuse with `grantRefusal()` before
  they write (PR-8, PR-9). A new custom role carries the creator's own restrictions in that app, as WMS roles do today,
  and removing a role refuses when the person would lose a restriction the grantor carries. Reach is checked per
  permission (`permissionsNotReached`): each permission must come from ONE of the grantor's own assignments in the app
  that grants it (`grantsHere`) and covers every scope kind of the row at once. Per kind, the grantor's assignment has
  `all`, or a list that holds every id asked for; `all` asked for needs `all`, an empty list asked for needs nothing,
  and a kind the grantor's assignment does not name covers nothing. Scopes are never added up across assignments, so
  a manager at one warehouse who is a viewer at every warehouse gives manager permissions at that warehouse only. An
  app owner reaches the whole app.
  - **Assign:** every permission of the role is reached at the scopes given.
  - **Edit:** every permission the role gains or loses is reached at the scopes of every assignment of the role,
    deactivated holders included, since the change reaches each holder where they hold it.
  - **Remove:** every permission of the removed assignment is reached at its scopes; an owner role, and a row the
    reader drops (a template no longer shipped), are removed only by an app owner.
  - Each write runs in one transaction that first locks the grantor's membership row and refuses a grantor who is no
    longer an active member. Assigning locks the person's membership row too, so a concurrent removal from the
    organization cannot miss the new row, and removing locks all of the person's rows in the app in one statement in
    id order. The grantor's assignments still come from the caller, since no app stores its roles here yet. A role
    carries at most 50 field deny rules of at most 100 characters each, counting the restrictions a new role takes from
    its creator. The caller still checks that the grantor may
    manage roles at all.
- **Database layer.** RLS is on with no policies, like every Core table. An app's guard role gets its grant and its
  org policy in that app's own migration when it starts to read the tables.
- **Not yet.** No app reads the tables: Core migrations are run by hand after the merge (`docs/DEPLOYMENT.md`), and
  each app moves in its own PR after 0022 has run in production. The PR-4 backfill, which writes each person's role
  of the day as rows, is a later data fix in `deploy/data-fixes/`, checked against the golden snapshot.

### 7.3 Role names beside the central check (AZ-21)

Read on `main` `61b5f91`. Every app's central check resolves through a registry id at run time: CRM `crmAllows`
(`apps/crm/src/server/rbac/authorize.ts`), WMS `allows` (`apps/wms/src/server/auth/permissions.ts`), Projects
`orgAllows` and `projectAllows`, Pulse `pulseAllows`, Crew `crewAllows`, Ledger `ledgerAllows`, Portal
`portalAllows`, and the four bridges. Four checks went around it and now go through it, with no change for a built-in
role: the CRM bulk delete and the CRM admin shell (they read the role list, so a Core custom role was ignored), the
Ledger close task tick and the Crew agency check.

What is left compares a role name in server code: 260 places in 90 files, frozen in
`packages/permissions/test/inline-role-checks.json`. They are of four kinds, none of them a named permission today:

- **Owner rules.** Only an owner makes or changes an owner (Pulse, Crew, Ledger `roles.ts` and `access.ts`); only the
  owner starts fresh with another QuickBooks company; the CRM rank rule.
- **Rules on one record.** A lead sees their own crew, the person a close task is for may tick it, a project owner
  restores a project.
- **Flags a screen reads** (`canSync`, `canEdit`, `canManage`). Whether the central check guards the write behind
  each flag was not read for every one (unverified).
- **Admin views of the CRM** (`isOrgAdmin`): `crm.boards.read_all`, `crm.trash.purge`, `crm.api_tokens.read_all` and
  `crm.updates.moderate` name them in the registry, and owner and admin are the only templates that hold them.

Moving these to registry ids changes who a Core custom role reaches, so each move is its own change with the golden
snapshot as its proof. The freeze makes the number only go down.

## 8. Consequences for later tasks

- **F-121 (in progress):** PG-1 (Pulse role from WMS) is high and does not wait for T-08. PG-2 and PG-5 are as the
  specs say; the owner confirms them.
- **T-08:** Portal search uses `@kitstak/permissions` through `apps/portal/src/server/search/permissions.ts` (AF-10).
  The route checks entitlements, each source resolves existing assignments and calls `authorize()`, and SQL limits
  record visibility. See section 6 for regression coverage and section 7.2 for the separate role storage rollout.
- **T-09:** `canAccess` calls `authorize()` for layer 4 and 5 and fills `permission` on each capability from section 3.9.
- **T-12:** record permission grants including H permissions (PR-8) and attempt to record each verified
  organization permission refusal. See [V-031](VERIFICATION.md#v-031-organization-audit-history) and ADR-029 for
  attribution, concurrency and storage limits. The history cannot count every HTTP 403.
- **T-19 and T-07:** add the negative cases of test 5 to each configuration.
- **T-06:** the org row policies of section 5.6, and the table list test 11 reads.
- **T-15:** `core.facilities` with the facility id on WMS warehouses, Crew sites and Pulse sites (RC-03 step 4), before
  the D14 rewrite; one customer write service before CRM and Projects adopt customer scope.

## 9. Unverified

- Whether another key guards each of the 76 WMS keys of PG-3 on the server; the search was by string.
- Whether every one of the 304 other WMS keys guards a server route, not only a page or grid (shared `lib` constants
  are used by both).
- Ledger: which right `pulse-jobs.ts`, `wms-purchase-orders.ts` and `crew-hours.ts` rely on (their callers check).
- The Projects role check in `crm.projects.tasks`, and the money check behind `crm.pulse.profit`, `crm.ledger.balances`
  and `wms.pulse.profit` (section 3.9 cites their entitlement gates).
- Whether CRM teams are Better Auth `core.team` rows (section 3.2 assumes so).
- Guest seat use, and whether Better Auth `ac` endpoints are reachable in any app.
- Session caches beyond one request in CRM, Projects and Ledger.
- The agent action counts per app (only the lists' locations are cited).
