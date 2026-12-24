# Application dependency graph, manifest registry and capability registry

**Status: Live.** Roadmap task T-16 ([`ROADMAP.md`](ROADMAP.md)). This file maps every dependency between the apps today,
states the dependency rules of the target, proposes one manifest per app and names the capabilities a central registry
would hold, with the apps each one requires. Requirements covered (ids in [`TARGET.md`](TARGET.md)): CAP-01 in
full as a design and CAP-05 in part (activation and removal are named here and filled in by T-18), MOD-01 to MOD-06 as the rules the design must keep. CAP-02 to CAP-04 are built in T-09; this file
gives them their names. The brief asks for these three deliverables in section 16 phase 3 ([`BRIEF.md`](BRIEF.md)
lines 634 to 684) and describes the registry in sections 4 and 5.

## 1. How to read it

- **Code read at** branch `mike/t16-capability-registry`, commit `5a883686`. Fixes in review are not in this tree (for
  example F-106, F-107, F-108, F-116). A row says where one of them changes what is written here.
- **Citations** are `path:line` from the repository root. A claim marked **(unverified)** was not confirmed in the code.
- **Edge:** one app (or package) depending on another app's data or behavior at run time. Kinds:
  - **bridge:** a call into a `packages/*-bridge` package owned by the provider app (reads, and a few commands).
  - **event:** a row the consumer drains from an inbox, written through the provider's bridge
    (`pm.integration_events`, `pulse.bridge_events`, `ledger.bridge_events`).
  - **direct read** or **direct write:** SQL on another app's tables, not through its bridge.
  - **shared reader:** a function in a Core package that reads an app's tables for several apps.
  - **probe:** `to_regclass` on another app's table to learn whether it is installed.
  - **http:** a signed request from one app's server to another app's route.
  - **authorization:** another app's data that decides what a user may do in this app.
- **Rules R-1 to R-8** are in section 3. An edge marked "breaks R-n" must change in the target.
- **Findings:** AF-n are in [`CURRENT_STATE.md`](CURRENT_STATE.md). G-n are gaps found here; they are recorded there as
  AF-46 to AF-53 (PR #235), and section 6.2 gives each G-n its AF id.
- **Entities** and their owners come from [`ENTITY_REGISTRY.md`](ENTITY_REGISTRY.md) (T-15). Its choices for RC-01 to
  RC-06 (OR-08 to OR-13) were decided by the owner on 2026-12-11 (ADR-025, replacing ADR-011), with the readings OR-90
  to OR-95. This file builds on them.
- **Decisions** CR-1 to CR-9 in section 6.1 were made under autonomous execution and wait for owner review in
  [`OWNER_REVIEW.md`](OWNER_REVIEW.md).

## 2. Application dependency graph today

### 2.1 What holds today

- Apps never import each other. Packages never import apps, and no package imports a bridge of another app
  (`CURRENT_STATE.md:19-21`; every `packages/*/package.json` lists only `@kitstak/auth`, `db`, `entitlements`, `mail` or
  `programs-engine` among internal dependencies, plus `@kitstak/config` as a dev dependency of every package). Build and test time exceptions: `apps/web/scripts/sync-projects.ts`
  and `apps/crew/playwright.config.ts` (`CURRENT_STATE.md:20-21`).
- All cross-app traffic goes through the one database: bridge calls over the caller's handle, direct SQL, and three
  inboxes drained by cron (`CURRENT_STATE.md:22-24`). One exception is HTTP: after the CRM queues a "Deal won" event it
  wakes Projects with a signed POST that carries only the org id, so Projects drains its inbox at once
  (`apps/crm/src/server/services/projects-bridge.ts:86`, handled at
  `apps/projects/src/app/api/v1/integrations/events/route.ts:113`; E-53). `CURRENT_STATE.md` does not list it.
- The MCP server (`tools/kitstak-mcp`) is a seventh consumer. It reads CRM, Projects, WMS and org data straight from the
  database and writes only through the apps' own HTTP APIs as the signed in person (E-56, E-57).
- Nearly every cross-app edge is soft: the consumer checks the sibling's entitlement and probes its tables,
  and a failure reads as "not available" (for example `apps/pulse/src/server/integrations/detect.ts:1-10`,
  `apps/projects/src/server/integrations/detect.ts:88-99`, `apps/crew/src/server/integrations/sibling.ts:125-147`). So no
  licensed app needs another to work, which is MOD-04. Exceptions:
  - E-42 is hard by design: Ledger's month close locks the Pulse month in the same transaction, so a Pulse failure
    undoes Ledger's close (`apps/ledger/src/server/domain/close.ts:750-755`). Ledger closes alone only when Pulse is
    not there (`siblings.pulse !== null`, `:751`).
  - Some reads skip the entitlement check: the CRM account card (G-2), Pulse roles taken from WMS users (E-55, G-6),
    the Portal setup guide counts (G-7) and the MCP server (G-8).
- Production runs with `ENTITLEMENTS_DEV_ALLOW_ALL=1` (AF-01), so in production every cross-app feature is on wherever
  the tables exist.

### 2.2 Diagrams

Allowed edges: bridge calls and inbox events. The label lists the kinds: b bridge, e event, s synchronous command, h
HTTP wake.

```mermaid
flowchart LR
  Portal[Portal shell]
  CRM
  WMS
  Projects
  Pulse
  Crew
  Ledger
  CRM ==>|b e h| Projects
  CRM ==>|b e| Pulse
  CRM ==>|b| Ledger
  WMS ==>|b e| Projects
  WMS ==>|b e| Pulse
  WMS ==>|b e| Ledger
  WMS ==>|b| Crew
  Projects ==>|b e| Pulse
  Projects ==>|b| Crew
  Pulse ==>|b| Crew
  Pulse ==>|b| Ledger
  Crew ==>|b| Pulse
  Crew ==>|b| Projects
  Ledger ==>|b s e| Pulse
  Ledger ==>|b| Projects
  Ledger ==>|b| Crew
  Portal ==>|b| Projects
  Portal ==>|b| Pulse
  Portal ==>|b| Crew
  Portal ==>|b| Ledger
```

Edges that break a target rule: d direct read, w direct write, p probe, a authorization. CRM and WMS have no bridge, so every read of their
data is direct.

```mermaid
flowchart LR
  Portal[Portal shell]
  CorePkg[Core packages db and billing]
  Bridges[Bridge packages]
  MCP[MCP server]
  Core[(core master tables)]
  CRM
  WMS
  Projects
  Pulse
  Crew
  Ledger
  CRM -.->|d| WMS
  CRM -.->|d| Projects
  WMS -.->|d w| CRM
  WMS -.->|d| Projects
  Projects -.->|d| CRM
  Projects -.->|d| WMS
  Projects -.->|d| Pulse
  Pulse -.->|d| CRM
  Pulse -.->|d| WMS
  Pulse -.->|d| Projects
  Crew -.->|d| CRM
  Crew -.->|d| WMS
  Crew -.->|d| Pulse
  Crew -.->|p| Ledger
  Ledger -.->|d w| CRM
  Ledger -.->|d| WMS
  Ledger -.->|d| Pulse
  Ledger -.->|d| Projects
  Portal -.->|d| CRM
  Portal -.->|d| WMS
  Portal -.->|d| Projects
  Portal -.->|d| Pulse
  Portal -.->|d| Crew
  Portal -.->|d| Ledger
  CorePkg -.->|d| CRM
  CorePkg -.->|d| WMS
  CorePkg -.->|d| Projects
  Bridges -.->|d| CRM
  Bridges -.->|d| Projects
  Bridges -.->|d| Pulse
  Pulse -.->|a| WMS
  MCP -.->|d| CRM
  MCP -.->|d| Projects
  MCP -.->|d| WMS
  MCP -.->|d| Core
  WMS -.->|w| Core
  Ledger -.->|w| Core
  Crew -.->|w| Core
```

### 2.3 Edge table

Grouped by consumer. Line numbers point at the import, the first query or the call.

| Edge | From                                                | To                       | Kind                                                                                                                                               | Where                                                                                                                                                                                                                                                                                      | Rule            | Finding                |
| ---- | --------------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- | ---------------------- |
| E-01 | CRM                                                 | Projects                 | bridge: tasks, projects, programs (read and write)                                                                                                 | `apps/crm/src/server/services/projects-bridge.ts:35`; `programs-bridge.ts:20`                                                                                                                                                                                                              | OK              |                        |
| E-02 | CRM                                                 | Projects                 | event into `pm.integration_events`: record status change, deal won                                                                                 | `projects-bridge.ts:347`, `:359`                                                                                                                                                                                                                                                           | OK              |                        |
| E-03 | CRM                                                 | Projects                 | direct read `pm.integration_links`                                                                                                                 | `projects-bridge.ts:308`                                                                                                                                                                                                                                                                   | breaks R-2      | G-5                    |
| E-04 | CRM                                                 | Pulse                    | bridge: job and client profit                                                                                                                      | `apps/crm/src/server/services/pulse-bridge.ts:26`                                                                                                                                                                                                                                          | OK              |                        |
| E-05 | CRM                                                 | Pulse                    | event `crm_deal_stage_changed`                                                                                                                     | `pulse-bridge.ts:341`                                                                                                                                                                                                                                                                      | OK              |                        |
| E-06 | CRM                                                 | Ledger                   | bridge: balances, open invoices                                                                                                                    | `apps/crm/src/server/services/ledger-bridge.ts:27`                                                                                                                                                                                                                                         | OK              |                        |
| E-07 | CRM                                                 | WMS                      | direct read of tenant tables (orders, inventory, roles)                                                                                            | `apps/crm/src/server/services/wms-activity.ts:319`, `:371`; `wms-link.ts:59-62`                                                                                                                                                                                                            | breaks R-2      | AF-38, G-2             |
| E-08 | WMS                                                 | CRM                      | direct read `crm.items`, `crm.boards`, `crm.customer_links`                                                                                        | `apps/wms/src/server/crm/accounts.ts:124-140`                                                                                                                                                                                                                                              | breaks R-2      | AF-17                  |
| E-09 | WMS                                                 | CRM                      | direct write `crm.customer_links`                                                                                                                  | `accounts.ts:210-213`                                                                                                                                                                                                                                                                      | breaks R-3      | AF-12                  |
| E-10 | WMS                                                 | Projects                 | bridge: tasks, health, programs                                                                                                                    | `apps/wms/src/server/projects/bridge.ts:30`                                                                                                                                                                                                                                                | OK              |                        |
| E-11 | WMS                                                 | Projects                 | event into `pm.integration_events`: order status                                                                                                   | `bridge.ts:358`                                                                                                                                                                                                                                                                            | OK              |                        |
| E-12 | WMS                                                 | Projects                 | direct read `pm.integration_links`                                                                                                                 | `bridge.ts:311`                                                                                                                                                                                                                                                                            | breaks R-2      | G-5                    |
| E-13 | WMS                                                 | Pulse                    | bridge: job and client profit                                                                                                                      | `apps/wms/src/server/pulse/bridge.ts:24`                                                                                                                                                                                                                                                   | OK              |                        |
| E-14 | WMS                                                 | Pulse                    | event `wms_work_order_changed`                                                                                                                     | `pulse/bridge.ts:265`                                                                                                                                                                                                                                                                      | OK              |                        |
| E-15 | WMS                                                 | Ledger                   | bridge: billing access                                                                                                                             | `apps/wms/src/server/ledger/bridge.ts:21`                                                                                                                                                                                                                                                  | OK              |                        |
| E-16 | WMS                                                 | Ledger                   | event `wms_bill_sent`, `wms_bill_changed`                                                                                                          | `ledger/bridge.ts:93`, `:118`                                                                                                                                                                                                                                                              | OK              |                        |
| E-17 | WMS                                                 | Crew                     | bridge: people                                                                                                                                     | `apps/wms/src/server/crew/crew-people.ts:14`                                                                                                                                                                                                                                               | OK              |                        |
| E-18 | WMS                                                 | Core                     | direct write `core.customers`, `core.items` (write-through)                                                                                        | `apps/wms/src/server/repositories/core-sync.ts:70`, `:127`                                                                                                                                                                                                                                 | breaks R-4      | AF-02, AF-37           |
| E-19 | Projects                                            | CRM                      | direct read `crm.items`, `crm.columns`, `crm.customer_links`                                                                                       | `apps/projects/src/server/integrations/crm.ts:58-61`; `customer-pulse.ts:445-532`; `apps/projects/src/server/domain/programs/kits.ts:61`                                                                                                                                                   | breaks R-2      | AF-17                  |
| E-20 | Projects                                            | CRM                      | shared reader `@kitstak/db/crm-deal-facts`                                                                                                         | `integrations/crm.ts:109`                                                                                                                                                                                                                                                                  | breaks R-5      | G-4                    |
| E-21 | Projects                                            | WMS                      | direct read of tenant tables, and `users` to hide service accounts                                                                                 | `apps/projects/src/server/integrations/wms.ts:70`; `wms-kits.ts:75`; `wms-recent-orders.ts:197`; `customer360.ts:492`; `apps/projects/src/server/domain/people.ts:24`                                                                                                                      | breaks R-2      | AF-38                  |
| E-22 | Projects                                            | WMS                      | shared reader `freeStockSql` (`@kitstak/db`)                                                                                                       | `wms-kits.ts:8`, `:154`                                                                                                                                                                                                                                                                    | breaks R-5      | G-4                    |
| E-23 | Projects                                            | Pulse                    | bridge: program profit, job facts, closed months                                                                                                   | `apps/projects/src/server/integrations/pulse-profit.ts:21`; `apps/projects/src/server/domain/programs/summary.ts:26`                                                                                                                                                                       | OK              |                        |
| E-24 | Projects                                            | Pulse                    | event `pm_program_changed`, `pm_time_logged`                                                                                                       | `apps/projects/src/server/domain/programs/events.ts:20`; `pulse-profit.ts:112`                                                                                                                                                                                                             | OK              |                        |
| E-25 | Projects                                            | Pulse                    | direct read `pulse.job_links`, `pulse.clients`                                                                                                     | `apps/projects/src/server/domain/programs/links.ts:239`; `pulse-profit.ts:141`                                                                                                                                                                                                             | breaks R-2      | G-5                    |
| E-26 | Projects                                            | Crew                     | bridge: approved time off                                                                                                                          | `apps/projects/src/server/integrations/crew-time-off.ts:10`                                                                                                                                                                                                                                | OK              |                        |
| E-27 | Pulse                                               | CRM                      | direct read of deals, stages, links                                                                                                                | `apps/pulse/src/server/integrations/crm.ts:77-83`; `apps/pulse/src/features/jobs/server/job-sources.ts:73-98`; `apps/pulse/src/features/clients/server/sibling-links.ts:30`                                                                                                                | breaks R-2      | AF-17                  |
| E-28 | Pulse                                               | WMS                      | direct read of work orders, tenant tables and `users` (service accounts)                                                                           | `apps/pulse/src/server/integrations/wms.ts:231`; `job-sources.ts:131`; `apps/pulse/src/server/domain/people.ts:25`; roles: E-55                                                                                                                                                            | breaks R-2      | AF-38                  |
| E-29 | Pulse                                               | Projects                 | direct read `pm.projects`, `pm.builds`, `pm.tasks`, `pm.program_variants`                                                                          | `apps/pulse/src/server/integrations/programs.ts:232-379`; `apps/pulse/src/server/domain/sync-ledger.ts:522`                                                                                                                                                                                | breaks R-2      | G-5                    |
| E-30 | Pulse                                               | Crew                     | bridge: suggested job hours, labor (pull)                                                                                                          | `apps/pulse/src/server/integrations/crew.ts:21`; `apps/pulse/src/server/domain/sync-crew.ts:25`                                                                                                                                                                                            | OK              | AF-05 (data)           |
| E-31 | Pulse                                               | Ledger                   | bridge: revenue and cost feed (pull)                                                                                                               | `sync-ledger.ts:29`, `:322`                                                                                                                                                                                                                                                                | OK              |                        |
| E-32 | Crew                                                | Pulse                    | bridge: labor classes, floor jobs, rates                                                                                                           | `apps/crew/src/server/integrations/readers.ts:29`                                                                                                                                                                                                                                          | OK              |                        |
| E-33 | Crew                                                | Pulse                    | direct read `pulse.sites`, `pulse.jobs`                                                                                                            | `readers.ts:87`; `apps/crew/src/server/integrations/sync.ts:376`                                                                                                                                                                                                                           | breaks R-2      | G-5                    |
| E-34 | Crew                                                | Projects                 | bridge: planned builds                                                                                                                             | `readers.ts:16`                                                                                                                                                                                                                                                                            | OK              |                        |
| E-35 | Crew                                                | CRM                      | direct read of won deals                                                                                                                           | `readers.ts:333`, `:358`                                                                                                                                                                                                                                                                   | breaks R-2      | AF-17                  |
| E-36 | Crew                                                | WMS                      | direct read `warehouses`, `users`                                                                                                                  | `readers.ts:215`, `:218`                                                                                                                                                                                                                                                                   | breaks R-2      | AF-38                  |
| E-37 | Crew                                                | Ledger                   | probe `ledger.bills`                                                                                                                               | `apps/crew/src/server/integrations/sibling.ts:157`                                                                                                                                                                                                                                         | breaks R-6      | G-3                    |
| E-38 | Crew                                                | Core                     | direct write `core.vendors`                                                                                                                        | `apps/crew/src/server/domain/vendors.ts:72`                                                                                                                                                                                                                                                | breaks R-4      | AF-39                  |
| E-39 | Ledger                                              | CRM                      | direct read of accounts, emails, payment terms                                                                                                     | `apps/ledger/src/server/domain/crm-accounts.ts:85-118`                                                                                                                                                                                                                                     | breaks R-2      | AF-17                  |
| E-40 | Ledger                                              | CRM                      | direct write `crm.customer_links`                                                                                                                  | `crm-accounts.ts:239`                                                                                                                                                                                                                                                                      | breaks R-3      | AF-12                  |
| E-41 | Ledger                                              | WMS                      | direct read of bills and purchase orders                                                                                                           | `apps/ledger/src/server/domain/wms-bills.ts:114`; `wms-purchase-orders.ts:79`                                                                                                                                                                                                              | breaks R-2      | AF-38                  |
| E-42 | Ledger                                              | Pulse                    | bridge: ready to bill; synchronous month lock in Ledger's transaction                                                                              | `apps/ledger/src/server/domain/pulse-jobs.ts:22`, `:165`; `apps/ledger/src/server/domain/close.ts:52`, `:752`                                                                                                                                                                              | OK (EVT-07)     |                        |
| E-43 | Ledger                                              | Pulse                    | direct read `pulse.jobs`, `pulse.clients`                                                                                                          | `pulse-jobs.ts:78`, `:104`                                                                                                                                                                                                                                                                 | breaks R-2      | G-5                    |
| E-44 | Ledger                                              | Pulse                    | event `ledger_doc_changed`                                                                                                                         | `pulse-jobs.ts:194`                                                                                                                                                                                                                                                                        | OK              |                        |
| E-45 | Ledger                                              | Projects                 | bridge: program invoices, collection tasks                                                                                                         | `apps/ledger/src/server/domain/program-invoices.ts:24`; `projects-tasks.ts:23`                                                                                                                                                                                                             | OK              |                        |
| E-46 | Ledger                                              | Projects                 | direct read `pm.integration_links`, `pm.tasks`                                                                                                     | `projects-tasks.ts:256`, `:289`                                                                                                                                                                                                                                                            | breaks R-2      | G-5                    |
| E-47 | Ledger                                              | Crew                     | bridge: agency hours                                                                                                                               | `apps/ledger/src/server/domain/crew-hours.ts:18`                                                                                                                                                                                                                                           | OK              |                        |
| E-48 | Ledger                                              | Core                     | direct write `core.customers`, `core.vendors`                                                                                                      | `apps/ledger/src/server/domain/customers.ts:245`, `:292`; `apps/ledger/src/server/domain/vendors.ts:207`, `:276`                                                                                                                                                                           | breaks R-4      | AF-02, AF-39           |
| E-49 | Portal                                              | four apps                | bridge: home tiles, ask, search, setup guide                                                                                                       | `apps/portal/src/app/(app)/page.tsx:7-8`; `apps/portal/src/server/ask/overhead.ts:14`, `:19`; `apps/portal/src/server/ask/pulse-profit.ts:18`; `apps/portal/src/server/onboarding.ts:11`; `apps/portal/src/server/search/sources/crew.ts:9`, `ledger.ts:11`, `pulse.ts:8`, `projects.ts:9` | OK              |                        |
| E-50 | Portal                                              | all six                  | direct read for search, search hints, ask and the setup guide                                                                                      | `search/sources/crm.ts:32-58`; `projects.ts:36`; `pulse.ts:60`; `crew.ts:60`; `ledger.ts:33`; `wms.ts:71`; `apps/portal/src/server/search-hints.ts:30`; `onboarding.ts:128-345`; `ask/pulse-profit.ts:94-126`; `apps/portal/src/server/ask/answer.ts:49`                                   | breaks R-2      | AF-10, AF-38, G-5, G-7 |
| E-51 | Core pkg                                            | CRM, WMS, Projects       | shared readers: CRM deal facts, WMS free stock, warehouse count, the programs loader over `pm.*` (used by Pulse and `pm-bridge`)                   | `packages/db/src/crm-deal-facts.ts:1-10`; `packages/db/src/wms-free-stock.ts:75`; `packages/billing/src/server/usage.ts:66`; `packages/db/src/programs/loader.ts:195`, used at `apps/pulse/src/server/integrations/programs.ts:36` and `packages/pm-bridge/src/month-stats.ts:15`          | breaks R-5      | G-4                    |
| E-52 | CRM, Projects, Pulse                                | Core                     | link writes: `crm.customer_links`, `core.record_links`                                                                                             | `apps/crm/src/server/services/wms-link.ts:161`; `linkRecords` at `packages/db/src/record-links.ts:324`, insert `:344`                                                                                                                                                                      | OK              | AF-12, AF-13           |
| E-53 | CRM                                                 | Projects                 | http: signed wake after a "Deal won" event is queued; carries the org id only                                                                      | `apps/crm/src/server/services/projects-bridge.ts:86`; `apps/projects/src/app/api/v1/integrations/events/route.ts:113`                                                                                                                                                                      | OK (R-7)        |                        |
| E-54 | Bridges                                             | CRM, Projects, Pulse     | direct read inside a bridge of a third app's tables                                                                                                | `packages/pm-bridge/src/programs.ts:266` (`crm.items`); `packages/pulse-bridge/src/ledger.ts:79` (`pm.projects`); `packages/crew-bridge/src/signals.ts:67` (`pulse.time_punches`); `packages/ledger-bridge/src/reads.ts:133` (`crm.customer_links`)                                        | breaks R-2, R-5 | G-4                    |
| E-55 | Pulse (and Projects, Portal through `pulse-bridge`) | WMS                      | authorization: a user's Pulse role, up to admin, comes from the WMS `users` row by email, ranked above the org role, with no WMS entitlement check | `apps/pulse/src/server/domain/access.ts:105-127`; `packages/pulse-bridge/src/access.ts:145-177`, ranking `:86-95`, mapping `:53`; callers `apps/projects/src/server/integrations/pulse-profit.ts:136`, `apps/portal/src/server/ask/pulse-profit.ts:15`                                     | breaks R-1, R-2 | G-6                    |
| E-56 | MCP server                                          | CRM, Projects, WMS, Core | direct read; an app counts as available when the database role can read its tables, not by entitlement                                             | `tools/kitstak-mcp/src/index.ts:125-136`; `tools-crm.ts:51`; `tools-projects.ts:65`; `tools-wms.ts:64`; `tools-org.ts:64` (`core.entitlements`)                                                                                                                                            | breaks R-2, R-6 | G-8                    |
| E-57 | MCP server                                          | all six                  | http: writes through each app's own API as the person (platform API token)                                                                         | `tools/kitstak-mcp/src/index.ts:4-5`; `app-api.ts:52`                                                                                                                                                                                                                                      | OK              |                        |

Package edges (all allowed under R-5): `@kitstak/billing` uses `auth`, `db`, `entitlements` and `mail`;
`@kitstak/entitlements` uses `db`; `@kitstak/db` and `@kitstak/pm-bridge` use `programs-engine`; `@kitstak/pm-bridge`
uses `db`; `@kitstak/pulse-bridge` uses `programs-engine` (each `packages/*/package.json`).

### 2.4 What the graph shows

- **Bridges exist for four apps, not for CRM and WMS.** Every read of CRM or WMS data by another app is direct (E-07,
  E-08, E-19, E-21, E-27, E-28, E-35, E-36, E-39, E-41, E-50). T-15 already plans a CRM bridge and a WMS bridge (T-10).
- **Bridges are bypassed even where they exist** (E-03, E-12, E-25, E-29, E-33, E-43, E-46, E-50): G-5.
- **Two apps write a third app's link table** (E-09, E-40) and **three apps write Core master tables** as their own
  (E-18, E-38, E-48). T-15 moves both behind owner services (RC-03).
- **Pulls, not pushes, for time and money.** Pulse pulls Crew hours (E-30) and the Ledger feed (E-31); Ledger pulls Crew
  agency hours (E-47). Ledger declares inbox kinds for Crew, Pulse and Projects that nothing emits (G-1).
- **Portal is the widest consumer** (E-49, E-50). It reads every app's tables for search, the setup guide and Ask.
- **The app list is repeated** in at least ten places: `packages/entitlements/src/modules.ts:9`,
  `packages/db/src/schema/core/billing.ts:10`, `packages/billing/src/catalog.ts:7`,
  `apps/crew/src/features/shell/shell-frame.tsx:26`, `apps/ledger/src/server/plan.ts:69`,
  `apps/portal/src/lib/setup-model.ts:31`, the allow-all flag objects in each app's `server/entitlements.ts` (for example
  `apps/projects/src/server/entitlements.ts:50`), and five migration runners for the module CHECK (AF-14). A typecheck
  guard keeps the first two in step (`packages/entitlements/src/modules.ts:15-17`).

## 3. Target dependency rules

From the brief and the T-15 decisions. Each rule names the edges above that must change.

| Rule | Rule                                                                                                                                                                       | Source                       | Edges that change                                                                                                    | Where fixed                                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| R-1  | No licensed app needs another. Every edge between two licensed apps is optional, gated by a named capability, and has a standalone fallback                                | B 9, MOD-02, MOD-04, MOD-05  | E-55 breaks it: a WMS row sets Pulse roles even when WMS is locked (G-6). G-2, G-7 and G-8 skip the gate             | T-05, T-07, T-09                                |
| R-2  | An app reads another domain's data only through the owner's bridge (its read contract), never its tables. Portal is a consumer like any app                                | B 7, DOM-07, MAINT-01, RC-05 | E-03, E-07, E-08, E-12, E-19, E-21, E-25, E-27 to E-29, E-33, E-35, E-36, E-39, E-41, E-43, E-46, E-50, E-54 to E-56 | T-10 (CRM and WMS bridges), AF-17, AF-38, AF-10 |
| R-3  | An app never writes another domain's tables. It calls the owner's command through the owner's bridge, or emits an event into the owner's inbox through that bridge         | B 2, DOM-07                  | E-09, E-40                                                                                                           | T-10, AF-12                                     |
| R-4  | Master data is written only through its Core write service (RC-03)                                                                                                         | B 2, B 3, ME, ADR-025        | E-18, E-38, E-48                                                                                                     | T-10, AF-02, AF-37, AF-39                       |
| R-5  | Dependencies point one way: apps → bridges and platform packages → `db`. Core packages never read an app's tables; a bridge never imports another bridge. Enforced in lint | B 12, MAINT-09, RC-05        | E-20, E-22, E-51, E-54                                                                                               | T-22, T-10                                      |
| R-6  | Code asks for a named capability; it never combines module flags and table probes by hand                                                                                  | B 5, CAP-02                  | Every gate in section 5 "today" column; E-37, E-56                                                                   | T-05, T-09                                      |
| R-7  | Changes that other apps react to are events with versioned contracts; operations that need immediate consistency are synchronous commands in one transaction               | B 7, EVT-01 to EVT-07        | E-02, E-05, E-11, E-14, E-16, E-24, E-44 keep their path and gain contracts; E-42 stays synchronous                  | T-17, T-23                                      |
| R-8  | Portal is the shell: it owns no domain data, launches apps, and composes search and summaries only through bridges and the capability registry                             | B 1 figure 1, B 18.6         | E-50                                                                                                                 | T-08 (search), T-10                             |

Allowed in the target: E-01, E-02, E-04 to E-06, E-10, E-11, E-13 to E-17, E-23, E-24, E-26, E-30 to E-32, E-34, E-42,
E-44, E-45, E-47, E-49, E-52, E-53, E-57, and the package edges. E-53 stays a wake with no data; the event still
moves through the inbox. The pulls E-30, E-31 and E-47 stay allowed; T-17 decides whether
they become events.

## 4. Application manifest registry

### 4.1 Format and location

One manifest per app as typed data in a new package (CR-1, CR-2). The type below is the proposal; T-09 builds it.

```ts
// packages/platform/capabilities/src/types.ts (proposed, @kitstak/capabilities)
import type { Module } from '@kitstak/entitlements';

export type AppId = Module | 'portal';
/** Host first: the app whose screen or API shows the feature, then the feature (CR-3). */
export type CapabilityId = `${AppId | 'core'}.${string}`;

export interface CapabilityDef {
  readonly id: CapabilityId;
  readonly description: string;
  /**
   * Licensed apps that must be on, all of them. Empty for Core and Portal capabilities. An entry that is a list means
   * any one of those apps (for example `[['pulse', 'ledger']]` for `portal.ask`): the group is on when at least one of
   * its apps passes the CR-4 rule, and the host uses whichever ones are on.
   */
  readonly requires: readonly (Module | readonly Module[])[];
  /** read: on when every required app is at least view only. write: needs full access to `writes` (CR-4). */
  readonly mode: 'read' | 'write';
  readonly writes?: Module;
  /** Org setting that must be on (layer 2 of B 18.1), when there is one. */
  readonly setting?: string;
  /** Permission the user needs in the host app (layer 4), named `app.resource.action` (T-20). */
  readonly permission?: string;
  /** What the host shows when the capability is off (FB rows in TARGET.md). */
  readonly fallback: string;
  /** True when the capability turns off the host's fallback (Pulse manual punches): needs full access to every provider (CR-4). */
  readonly closesFallback?: boolean;
  /** Steps when it turns on: default configuration, nav, setup guide entry, optional history processing (LIFE-01). T-18 fills it. */
  readonly activation?: readonly string[];
  /** What happens to its screens and data when a required app is removed (LIFE-02, LIFE-03, LIFE-06). T-18 fills it. */
  readonly onRemove?: string;
  readonly status: 'built' | 'target';
}

export interface EventRef {
  /** Target contract name from the event catalogue (T-17), for example `quote.approved.v1`. */
  readonly contract: string;
  /** Today's inbox kind, when one exists. */
  readonly today?: string;
}

export interface AppManifest {
  readonly id: AppId;
  readonly name: string;
  readonly licensed: boolean;
  /** Capabilities this app hosts. Single-app ones and the cross-app ones it enhances with. */
  readonly provides: readonly CapabilityId[];
  /** Hard requirements: Core capabilities only (CR-6). */
  readonly requires: readonly CapabilityId[];
  /** Optional cross-app capabilities this app turns on when a sibling is on. */
  readonly enhancesWith: readonly CapabilityId[];
  /** Entity names from ENTITY_REGISTRY.md section 3. */
  readonly owns: readonly string[];
  readonly extendsEntities: readonly string[];
  readonly reads: readonly string[];
  readonly publishes: readonly EventRef[];
  readonly consumes: readonly EventRef[];
  readonly routes: readonly string[];
  /** Module path of the declarative nav model. */
  readonly nav: string;
  /** First segment of every permission this app defines (T-20). */
  readonly permissionPrefix: AppId;
  /** The package that is this app's read and command contract, and its readiness probe (CR-5). */
  readonly bridge?: { readonly name: string; readonly readiness: string };
  readonly standalone: string;
  /** What removal does (LIFE-02, LIFE-03, LIFE-06). Detailed per capability in T-18. */
  readonly onRemove: string;
}

export const MANIFESTS: Readonly<Record<AppId, AppManifest>> = {/* one file per app */};
export const CAPABILITIES: Readonly<Record<CapabilityId, CapabilityDef>> = {/* section 5 */};
```

- **Where:** `packages/platform/capabilities/src/manifests/<app>.ts` and `src/registry.ts`. Pure data with no database access, safe
  in the browser, so nav models and server checks read the same list. Packages cannot import apps (R-5), so the
  manifests cannot live in the apps; each app owns its file by review convention.
- **Keyed by `Module`:** `MANIFESTS` is a `Record` over `AppId`, so a seventh module in `MODULES` without a manifest
  fails typecheck, the same guard `packages/entitlements/src/modules.ts:15-17` uses (CR-9).
- **Unit tests check the registry:** every id in a manifest exists in `CAPABILITIES`; every `requires` entry is a
  `Module` or a non-empty list of them; a cross-app capability starts with its host's id and lists the host in `requires`; no capability id equals a
  permission name; no manifest lists another licensed app as a hard requirement (R-1).

### 4.2 Core (platform, for reference)

Core is not an app and has no manifest of its own, but every manifest requires its capabilities. Per RC-04 (OR-11) the
`core` schema holds two kinds of tables, kept apart here:

- **Platform services:** identity and sessions (`packages/db/src/schema/core/auth.ts`, `auth-policy.ts`, `sign-in.ts`,
  `password-change.ts`, `rate-limit.ts`), API tokens (`api-tokens.ts`), billing and entitlements (`billing.ts`,
  `billing-tables.ts`), onboarding (`onboarding.ts`), WMS tenancy (`wms-tenants.ts`), links (`links.ts`,
  `record-links.ts`). `wms-profiles.ts` is a WMS extension of the user that lives in the core package.
- **Master data:** `customers.ts`, `items.ts`, `vendors.ts` today; facilities, people, contacts, addresses, units,
  services, departments and documents in the RC-03 order.
- **Capabilities:** `core.identity`, `core.org`, `core.customers`, `core.vendors`, `core.products`, `core.facilities`,
  `core.people`, `core.links`, `core.billing` (section 5.1).

### 4.3 CRM

| Field           | Value                                                                                                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id, name        | `crm`, KitStak CRM · licensed                                                                                                                                                                     |
| Provides        | `crm.app`; target `crm.quotes` (RC-06)                                                                                                                                                            |
| Requires (hard) | `core.identity`, `core.org`, `core.customers`, `core.links`, `core.billing`                                                                                                                       |
| Enhances with   | `crm.projects.tasks`, `crm.projects.programs`, `crm.projects.deal_won`, `crm.pulse.profit`, `crm.ledger.balances`, `crm.wms.activity`, `crm.wms.client_link`; target `crm.quotes.priced` (Ledger) |
| Owns            | CRM accounts, opportunities (deals), CRM project boards, interactions; contacts until Core contacts exist; target: quotes (RC-06)                                                                 |
| Extends         | Customers (the CRM account becomes an extension of a core customer); target: contacts                                                                                                             |
| Reads           | WMS orders and inventory, invoices, projects, jobs                                                                                                                                                |
| Publishes       | Today: record status change and deal won into `pm.integration_events` (E-02); `crm_deal_stage_changed` into `pulse.bridge_events` (E-05). Target: `quote.approved.v1` (B 7, RC-06)                |
| Consumes        | Target: `shipment.confirmed.v1`, `invoice.paid.v1` (B 7)                                                                                                                                          |
| Routes, nav     | Every page under `/[orgSlug]` (`apps/crm/src/app/(app)`); nav `apps/crm/src/features/shell/nav-registry.ts`                                                                                       |
| Permissions     | Today `resource:action` (`apps/crm/src/server/rbac/permissions.ts:15`); target prefix `crm.`                                                                                                      |
| Bridge          | None today (AF-17); target `@kitstak/crm-bridge` with accounts, deal facts and the link command (T-10)                                                                                            |
| Standalone      | Full pipeline, accounts, contacts and boards. Customer onboarding through Core customer creation (FB-03). Without Ledger, a quote has a total and is exported (FB-07, T-15)                       |
| On removal      | View only: records stay readable; links from other apps keep pointing at accounts (`packages/entitlements/src/read.ts:187-205`)                                                                   |

### 4.4 WMS

| Field           | Value                                                                                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id, name        | `wms`, KitStak WMS · licensed                                                                                                                                                                                                                           |
| Provides        | `wms.app`; target `wms.workorders.request` (receives the Projects request, RC-01)                                                                                                                                                                       |
| Requires (hard) | `core.identity`, `core.org`, `core.customers`, `core.products`, `core.links`, `core.billing`                                                                                                                                                            |
| Enhances with   | `wms.crm.accounts`, `wms.projects.tasks`, `wms.pulse.profit`, `wms.billing.to_ledger`, `wms.people.from_crew`                                                                                                                                           |
| Owns            | Inventory, receipts, allocations, movements, shipment and purchase and return orders, kitting work orders and kit recipes (RC-01), billing charges (`billing_reports`), carrier connections; products and warehouses until Core owns them               |
| Extends         | Customers (`wms.clients` as extension, RC-03), products (operational columns), vendors, facilities, people (basic directory)                                                                                                                            |
| Reads           | CRM accounts, Projects tasks and health, Pulse profit, Crew people, Ledger billing state                                                                                                                                                                |
| Publishes       | Today: order status into `pm.integration_events` (E-11); `wms_work_order_changed` (E-14); `wms_bill_sent`, `wms_bill_changed` (E-16). Target: `inventory.received.v1`, `shipment.confirmed.v1`, and the work order status events of RC-01               |
| Consumes        | Target: `work_order.released.v1` (Projects), `production.completed.v1` (RC-01)                                                                                                                                                                          |
| Routes, nav     | `/dashboard`, `/inventory`, `/orders`, `/receiving`, `/shipments`, `/work-orders`, `/clients`, `/products`, `/billing`, `/reports`, `/settings` and others under `apps/wms/src/app/(app)`; nav `apps/wms/src/config/nav-config.ts:237`, `nav-access.ts` |
| Permissions     | Dotted keys from `PERMISSION_TREE` (`apps/wms/src/server/auth/permission-catalog-data.ts:45`), custom roles; target prefix `wms.`                                                                                                                       |
| Bridge          | None today (AF-38); target `@kitstak/wms-bridge` with reads and the work order command (RC-01, T-10)                                                                                                                                                    |
| Standalone      | Complete warehouse. Billing without Ledger exports charges (FB-04). Basic people list without Crew (FB-05, FB-09). Manual or API order intake (FB-08)                                                                                                   |
| On removal      | View only (`apps/wms/src/server/auth/entitlements.ts:113-124`); bills already sent stay in Ledger                                                                                                                                                       |

### 4.5 Projects

| Field           | Value                                                                                                                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id, name        | `projects`, KitStak Projects · licensed                                                                                                                                                                                                                             |
| Provides        | `projects.app`                                                                                                                                                                                                                                                      |
| Requires (hard) | `core.identity`, `core.org`, `core.customers`, `core.links`, `core.billing`                                                                                                                                                                                         |
| Enhances with   | `projects.crm.deals`, `projects.inventory.availability`, `projects.pulse.profit`, `projects.crew.time_off`; target `projects.workorders.request`, `projects.inventory.allocate`, `projects.labor.track`, `projects.billing.generate`, `projects.profitability.full` |
| Owns            | Projects, programs, builds, tasks, task time entries; production planning (RC-01)                                                                                                                                                                                   |
| Extends         | Nothing. Projects keeps a pointer to the core customer (`pm.projects.crm_customer_id`), which is a read (R in `ENTITY_REGISTRY.md` section 3), not an extension                                                                                                     |
| Reads           | Customers (pointer `pm.projects.crm_customer_id`), CRM deals, WMS kits, stock and orders, Pulse jobs and profit, Crew time off                                                                                                                                      |
| Publishes       | Today: `pm_program_changed`, `pm_time_logged` into `pulse.bridge_events` (E-24). Target: `work_order.released.v1`, `production.completed.v1` with WMS (RC-01)                                                                                                       |
| Consumes        | Today: CRM and WMS changes from `pm.integration_events` (`apps/projects/src/server/integrations/events.ts:2`). Target: `quote.approved.v1`, `time_entry.approved.v1`, `inventory.received.v1`, `invoice.paid.v1`                                                    |
| Routes, nav     | `/projects`, `/programs`, `/my-work`, `/inbox`, `/dashboards`, `/automations`, `/forms`, `/goals`, `/templates`, `/settings`; nav built by hand in `apps/projects/src/features/shell/sidebar.tsx` (T-14)                                                            |
| Permissions     | `OrgAction` and `ProjectAction` (`apps/projects/src/lib/permissions.ts:43`, `:98`); target prefix `projects.`                                                                                                                                                       |
| Bridge          | `@kitstak/pm-bridge`                                                                                                                                                                                                                                                |
| Standalone      | Manual material requirements (FB-01), manual hours (FB-02), estimated costs, basic reporting (B 6)                                                                                                                                                                  |
| On removal      | View only (`apps/projects/src/server/plan-gate.ts:26-29`); links from CRM and WMS keep their cached status                                                                                                                                                          |

### 4.6 Pulse

| Field           | Value                                                                                                                                                                                                                            |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id, name        | `pulse`, KitStak Pulse · licensed                                                                                                                                                                                                |
| Provides        | `pulse.app`                                                                                                                                                                                                                      |
| Requires (hard) | `core.identity`, `core.org`, `core.customers`, `core.links`, `core.billing`                                                                                                                                                      |
| Enhances with   | `pulse.crm.deals`, `pulse.wms.jobs`, `pulse.projects.time`, `pulse.programs`, `pulse.labor.from_crew`, `pulse.labor.from_crew.by_job`, `pulse.ledger.feed`                                                                       |
| Owns            | Jobs and job costing (RC-02), labor rates, quote scenarios, metrics, dashboards, alerts; sites until Core facilities exist                                                                                                       |
| Extends         | Customers (`pulse.clients` becomes an extension, RC-03), products                                                                                                                                                                |
| Reads           | CRM deals, WMS work orders and billing, Projects time and programs, Crew hours, Ledger revenue and cost                                                                                                                          |
| Publishes       | Target: metric updates are reads, not events (unverified need)                                                                                                                                                                   |
| Consumes        | Today: `pulse.bridge_events` kinds `wms_work_order_changed`, `crm_deal_stage_changed`, `pm_time_logged`, `pm_program_changed`, `ledger_doc_changed` (`packages/pulse-bridge/src/types.ts:234-240`). Target: all seven B 7 events |
| Routes, nav     | `/jobs`, `/programs`, `/log`, `/profit`, `/labor`, `/alerts`, `/reports`, `/settings` and others; nav `apps/pulse/src/lib/nav.ts:56`                                                                                             |
| Permissions     | `PulseAction` (`apps/pulse/src/lib/permissions.ts:62`); target prefix `pulse.`                                                                                                                                                   |
| Bridge          | `@kitstak/pulse-bridge`                                                                                                                                                                                                          |
| Standalone      | Manual and file punch entry without Crew (RC-02, OR-09); jobs entered by hand; basic domain reports for others (FB-06)                                                                                                           |
| On removal      | View only (`apps/pulse/src/server/plan-gate.ts:27-30`)                                                                                                                                                                           |

### 4.7 Crew

| Field           | Value                                                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id, name        | `crew`, KitStak Crew · licensed                                                                                                                          |
| Provides        | `crew.app`                                                                                                                                               |
| Requires (hard) | `core.identity`, `core.org`, `core.people` (target), `core.vendors`, `core.billing`                                                                      |
| Enhances with   | `crew.sites.from_wms`, `crew.jobs.from_pulse`, `crew.builds.from_projects`, `crew.crm.won_deals`, `crew.ledger.agency_check`                             |
| Owns            | Timekeeping and worked time (single writer when on, RC-02), schedules, attendance, time off, wages, workforce records; sites until Core facilities exist |
| Extends         | People (workforce extension of the Core person, RC-03), vendors (agency kind)                                                                            |
| Reads           | WMS warehouses and users, Pulse labor classes and jobs, Projects builds, CRM won deals                                                                   |
| Publishes       | Today: none (others pull). Target: `time_entry.approved.v1` (B 7, RC-02)                                                                                 |
| Consumes        | Target: `work_order.released.v1` (B 7)                                                                                                                   |
| Routes, nav     | `/today`, `/schedule`, `/time`, `/people`, `/attendance`, `/plan`, `/time-off`, `/skills`, `/settings` and others; nav `apps/crew/src/lib/nav.ts:48`     |
| Permissions     | `CrewAction` (`apps/crew/src/lib/permissions.ts:46`); target prefix `crew.`                                                                              |
| Bridge          | `@kitstak/crew-bridge`                                                                                                                                   |
| Standalone      | Complete workforce app with its own sites                                                                                                                |
| On removal      | View only (`apps/crew/src/server/plan-gate.ts:26-29`); Pulse reopens manual punch entry (OR-09); historical labor costs stay (B 10 figure 6)             |

### 4.8 Ledger

| Field           | Value                                                                                                                                                                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id, name        | `ledger`, KitStak Ledger · licensed                                                                                                                                                                                                             |
| Provides        | `ledger.app`                                                                                                                                                                                                                                    |
| Requires (hard) | `core.identity`, `core.org`, `core.customers`, `core.vendors`, `core.billing`                                                                                                                                                                   |
| Enhances with   | `ledger.crm.accounts`, `ledger.wms.bills`, `ledger.wms.purchase_orders`, `ledger.pulse.billing`, `ledger.pulse.repeating_costs`, `ledger.pulse.close`, `ledger.projects.tasks`, `ledger.projects.programs`, `ledger.crew.agency_hours`          |
| Owns            | Invoices, bills, payments, accounts, journal entries, payment terms, estimates (priced extension of the CRM quote, RC-06)                                                                                                                       |
| Extends         | Customers (`ledger.customer_profiles`), vendors (`ledger.vendor_profiles`); keeps issued address snapshots (AF-32)                                                                                                                              |
| Reads           | CRM accounts and contacts, WMS bills and purchase orders, Pulse jobs, Projects programs and tasks, Crew agency hours                                                                                                                            |
| Publishes       | Today: `ledger_doc_changed` (E-44). Target: `invoice.paid.v1` (B 7)                                                                                                                                                                             |
| Consumes        | Today: `ledger.bridge_events` kinds `wms_bill_sent`, `wms_bill_changed` (and three kinds nobody emits, G-1). Target: `quote.approved.v1`, `inventory.received.v1`, `shipment.confirmed.v1`, `time_entry.approved.v1`, `production.completed.v1` |
| Routes, nav     | `/invoices`, `/collections`, `/bills`, `/expenses`, `/bank`, `/close`, `/customers`, `/vendors`, `/payments`, `/journal`, `/reports`, `/settings`; nav `apps/ledger/src/lib/nav.ts:48`                                                          |
| Permissions     | Rights (`packages/ledger-bridge/src/types.ts:37`); target prefix `ledger.`                                                                                                                                                                      |
| Bridge          | `@kitstak/ledger-bridge`                                                                                                                                                                                                                        |
| Standalone      | Complete accounting with its own customers and vendors written through Core                                                                                                                                                                     |
| On removal      | View only (`apps/ledger/src/server/plan-gate.ts:26-32`); WMS falls back to charge export (FB-04)                                                                                                                                                |

### 4.9 Portal (shell)

| Field           | Value                                                                                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| id, name        | `portal`, KitStak Portal · not licensed, every org has it                                                                                                                                  |
| Provides        | `portal.launcher`, `portal.search`, `portal.ask`, `portal.setup_guide`, `portal.billing`                                                                                                   |
| Requires (hard) | `core.identity`, `core.org`, `core.billing`                                                                                                                                                |
| Enhances with   | `portal.search` runs one source per app the org has (`apps/portal/src/app/api/search/route.ts:137`); `portal.ask` uses Pulse and Ledger (`apps/portal/src/server/ask/overhead.ts:103-104`) |
| Owns            | Nothing in a domain (R-8). Writes orgs through Better Auth at sign up                                                                                                                      |
| Reads           | Every app, for search, the setup guide and Ask                                                                                                                                             |
| Publishes       | None                                                                                                                                                                                       |
| Consumes        | None                                                                                                                                                                                       |
| Routes, nav     | `/`, `/billing`, `/settings`, `/welcome` (`apps/portal/src/app/(app)`); launcher tiles from `getOrgPlan` (`apps/portal/src/server/entitlements.ts:76-95`)                                  |
| Permissions     | Org roles parsed in `apps/portal/src/server/orgs.ts`; target prefix `portal.`                                                                                                              |
| Standalone      | Portal only is one of the 64 configurations: launcher, billing, settings and the setup guide                                                                                               |
| On removal      | Not removable                                                                                                                                                                              |

## 5. Capability registry

How availability is decided, for every capability: **entitlement** is layer 1 (each entry in `requires`, all of them; an entry that lists several apps passes when any one
of them does), combined by the CR-4 rule: `read` mode needs each required app not locked, `write` mode also needs full access to the app it writes);
**configuration** is layer 2 (an org setting, where named); **permission** is layer 4 (the host app's permission). Layers
3, 5 and 6 (user app access, scope, business rules) are added by `canAccess` in T-09. "Today" is the check that does the
same job now; all of them use full access only (AF-18), except Portal, which counts view only as on
(`apps/portal/src/server/entitlements.ts:88`).

### 5.1 Core and Portal capabilities

| Id                   | Description                                 | Requires             | Today                                                                                                                  | Status         |
| -------------------- | ------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------- |
| `core.identity`      | Sign in, sessions, one cookie across apps   | none                 | `createAuth` (`packages/auth/src/create-auth.ts`)                                                                      | built          |
| `core.org`           | Organizations, members, roles               | none                 | `packages/db/src/schema/core/auth.ts:100`, `:149`                                                                      | built          |
| `core.billing`       | Plan, entitlements, the access rule         | none                 | `moduleAccess` (`packages/entitlements/src/read.ts:187`)                                                               | built          |
| `core.customers`     | Customer master, one write service          | none                 | Table `packages/db/src/schema/core/customers.ts:9`; no Core UI or service, only WMS and Ledger write it (AF-02, AF-36) | partial        |
| `core.vendors`       | Vendor master, one write service            | none                 | `packages/db/src/schema/core/vendors.ts:31`; two writers (AF-39)                                                       | partial        |
| `core.products`      | Product master                              | none                 | `packages/db/src/schema/core/items.ts:11`; needs a WMS client (AF-37)                                                  | partial        |
| `core.facilities`    | Facility master                             | none                 | None (AF-43)                                                                                                           | target (RC-03) |
| `core.people`        | Person master                               | none                 | None; Crew `people` and `core.user` (ME-05)                                                                            | target (RC-03) |
| `core.links`         | Typed links between records                 | none                 | `packages/db/src/record-links.ts:30-46`                                                                                | built (AF-13)  |
| `portal.launcher`    | Tiles for the apps the org has              | none                 | `getOrgPlan` (`apps/portal/src/server/entitlements.ts:76-95`)                                                          | built          |
| `portal.search`      | Global search; each source requires its app | none, per source     | `apps/portal/src/app/api/search/route.ts:137`; `apps/portal/src/server/search/run.ts:72`                               | built (AF-10)  |
| `portal.ask`         | Questions over profit and overhead          | any of pulse, ledger | `apps/portal/src/server/ask/overhead.ts:103-104`                                                                       | built          |
| `portal.setup_guide` | Setup steps per app                         | none, per app        | `apps/portal/src/server/onboarding.ts:86`                                                                              | built          |
| `portal.billing`     | Plan, payment, cancel                       | none                 | `apps/portal/src/app/(app)/billing`                                                                                    | built          |

### 5.2 App capabilities

One per licensed app: open the app and use it. `requires` is the app itself; `write` mode, so view only allows reading
and refuses changes, which is how every plan gate works today.

| Id             | Requires   | Today                                                                                                           |
| -------------- | ---------- | --------------------------------------------------------------------------------------------------------------- |
| `crm.app`      | `crm`      | `orgCrmAccess` (`apps/crm/src/server/entitlements.ts:47-50`); codes in `apps/crm/src/server/plan-gate.ts:13-14` |
| `wms.app`      | `wms`      | `requireWmsEntitlement` (`apps/wms/src/server/auth/entitlements.ts:113-124`)                                    |
| `projects.app` | `projects` | `assertPlanAllows` (`apps/projects/src/server/plan-gate.ts:26-29`)                                              |
| `pulse.app`    | `pulse`    | `assertPlanAllows` (`apps/pulse/src/server/plan-gate.ts:27-30`)                                                 |
| `crew.app`     | `crew`     | `assertPlanAllows` (`apps/crew/src/server/plan-gate.ts:26-29`)                                                  |
| `ledger.app`   | `ledger`   | `assertPlanAllows` (`apps/ledger/src/server/plan-gate.ts:26-32`)                                                |

### 5.3 Cross-app capabilities

Each requires its host and one or more providers. The brief's own examples (B 5) keep their ids: `projects.inventory.allocate`,
`projects.labor.track`, `projects.billing.generate`, `projects.profitability.full`. Its `inventory.manage` and
`projects.manage` are `wms.app` and `projects.app` above. Figure 3 of the brief (`BRIEF.md:155-160`) names five
workflows: quote to project (`crm.quotes.projects`), quote to invoice (`ledger.crm.quote_to_invoice`), project
labor (`projects.labor.track`), project costing and billing (`projects.billing.generate`) and labor cost
(`ledger.crew.labor_cost`). In the table, B 3 marks a capability that figure names.

| Id                                | Description                                                                | Requires                    | Mode                    | Availability beyond entitlement                   | Today                                                                                                                                 | Fallback (FB)                      | Status       |
| --------------------------------- | -------------------------------------------------------------------------- | --------------------------- | ----------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------ |
| `crm.projects.tasks`              | Projects tab on a CRM record: see and create linked tasks                  | crm, projects               | write                   | CRM item permission; Projects project role        | `apps/crm/src/server/services/projects-bridge.ts:144`                                                                                 | Tab hidden                         | built        |
| `crm.projects.programs`           | Programs tab on a CRM account                                              | crm, projects               | read                    | CRM item read                                     | `apps/crm/src/server/services/programs-bridge.ts:86`                                                                                  | Tab hidden                         | built        |
| `crm.projects.deal_won`           | A won deal triggers Projects automations                                   | crm, projects               | write                   | Projects automation rule configured               | `projects-bridge.ts:359`                                                                                                              | Nothing happens                    | built        |
| `crm.pulse.profit`                | Pulse profit on a CRM record                                               | crm, pulse                  | read                    | Pulse money visibility                            | `apps/crm/src/server/services/pulse-bridge.ts:171`, `:299`                                                                            | Tab hidden                         | built        |
| `crm.ledger.balances`             | Ledger balances and open invoices on an account                            | crm, ledger                 | read                    | Ledger money right                                | `apps/crm/src/server/services/ledger-bridge.ts:93`                                                                                    | Not shown                          | built        |
| `crm.wms.activity`                | WMS orders on a CRM record timeline                                        | crm, wms                    | read                    | WMS order view, client scope, carrier cost rule   | `apps/crm/src/server/services/wms-activity.ts:417`; `canSeeCarrierCost` `:302`                                                        | Not shown                          | built        |
| `crm.wms.client_link`             | Link an account to a customer, with a WMS orders and stock peek            | crm, wms (peek only)        | read                    | CRM item write to link                            | `apps/crm/src/server/services/wms-link.ts:55-62` (no WMS check, G-2)                                                                  | Identity only card                 | built        |
| `crm.wms.order_request`           | Request a shipment order from a won deal                                   | crm, wms                    | write                   | Owner opt-in, CRM write and WMS shipment create   | startShipment and fromRequest                                                                                                         | Create inside WMS                  | built (#353) |
| `crm.quotes.priced`               | A CRM quote priced by a Ledger estimate                                    | crm, ledger                 | write                   | Ledger estimate right                             | acceptedPricing in ledger-bridge                                                                                                      | Quote with a total, export (FB-07) | built (#353) |
| `wms.crm.accounts`                | Link a WMS client to a CRM account                                         | wms, crm                    | write                   | WMS client edit                                   | `apps/wms/src/server/crm/accounts.ts:80`                                                                                              | Not shown                          | built        |
| `wms.projects.tasks`              | Projects tasks and health on WMS clients and orders                        | wms, projects               | write                   | Projects project role                             | `apps/wms/src/server/projects/bridge.ts:103`                                                                                          | Not shown                          | built        |
| `wms.pulse.profit`                | Pulse profit on WMS clients and work orders                                | wms, pulse                  | read                    | Pulse money visibility                            | `apps/wms/src/server/pulse/bridge.ts:102`                                                                                             | Not shown                          | built        |
| `wms.billing.to_ledger`           | Send a WMS bill to Ledger as a draft invoice                               | wms, ledger                 | write                   | WMS billing permission; Ledger receives as draft  | `apps/wms/src/server/ledger/bridge.ts:44`                                                                                             | Charge export (FB-04)              | built        |
| `wms.people.from_crew`            | Crew people for task assignment                                            | wms, crew                   | read                    | None                                              | `apps/wms/src/server/crew/crew-people.ts:29`                                                                                          | WMS user list (FB-05)              | built        |
| `wms.workorders.request`          | Accept a work order request from Projects                                  | wms, projects               | write                   | WMS work order create                             | fromRequest in WMS                                                                                                                    | Work orders made in WMS            | built (#353) |
| `projects.crm.deals`              | CRM deals and accounts in Projects (customer 360, deal facts)              | projects, crm               | read                    | None                                              | `apps/projects/src/server/integrations/detect.ts:92`                                                                                  | Customer association only (B 6)    | built        |
| `projects.inventory.availability` | WMS kits, free stock and recent orders in Projects                         | projects, wms               | read                    | None                                              | `wmsSchemaFor` (`apps/projects/src/server/integrations/detect.ts:74-77`)                                                              | Manual material needs (FB-01)      | built        |
| `projects.inventory.allocate`     | Reserve WMS inventory for a project                                        | projects, wms               | write                   | WMS allocation permission                         | None                                                                                                                                  | Manual material needs (FB-01)      | target (B 5) |
| `projects.workorders.request`     | Ask WMS for a work order from a build                                      | projects, wms               | write                   | Projects build edit                               | requestWork in Projects                                                                                                               | Link a work order by hand          | built (#353) |
| `projects.pulse.profit`           | Pulse profit on projects and programs                                      | projects, pulse             | read                    | Projects money visibility                         | `apps/projects/src/server/integrations/pulse-profit.ts:77`, `:134`                                                                    | Estimated costs                    | built        |
| `projects.crew.time_off`          | Crew time off on the workload view                                         | projects, crew              | read                    | None                                              | `apps/projects/src/server/integrations/crew-time-off.ts:42`                                                                           | No marks                           | built        |
| `projects.labor.track`            | Crew approved time on project labor                                        | projects, crew              | read                    | None                                              | None                                                                                                                                  | Manual hours (FB-02)               | target (B 5) |
| `projects.billing.generate`       | Bill a project from Ledger                                                 | projects, ledger            | write                   | Ledger invoice right                              | Ledger side only: `ledger.projects.programs`                                                                                          | Estimated costs (B 6)              | target (B 5) |
| `projects.profitability.full`     | Full project profitability                                                 | projects, wms, crew, ledger | read                    | Money visibility in each app                      | None                                                                                                                                  | Estimated costs                    | target (B 5) |
| `pulse.crm.deals`                 | Jobs from CRM deals                                                        | pulse, crm                  | read                    | None                                              | `crmReady` (`apps/pulse/src/server/integrations/crm.ts:47-49`)                                                                        | Jobs entered by hand               | built        |
| `pulse.wms.jobs`                  | Jobs and billing from WMS work orders                                      | pulse, wms                  | read                    | None                                              | `wmsReady` (`apps/pulse/src/server/integrations/wms.ts:146-152`)                                                                      | Jobs entered by hand               | built        |
| `pulse.projects.time`             | Projects time on Pulse jobs                                                | pulse, projects             | read                    | None                                              | `projectsReady` (`apps/pulse/src/server/integrations/projects.ts:42-48`)                                                              | Manual log                         | built        |
| `pulse.programs`                  | Programs page and sync                                                     | pulse, projects             | read                    | None                                              | `programsReady` (`apps/pulse/src/server/integrations/programs.ts:63-72`); nav `requires: 'programs'` (`apps/pulse/src/lib/nav.ts:88`) | Entry hidden                       | built        |
| `pulse.labor.from_crew`           | Crew hours feed Pulse labor; manual punches close                          | pulse, crew                 | read, closes a fallback | Full access to Crew (CR-4)                        | `crewReady` (`apps/pulse/src/server/integrations/crew.ts:31-34`)                                                                      | Manual and file punches (OR-09)    | built        |
| `pulse.labor.from_crew.by_job`    | Approved Crew hours split onto jobs                                        | pulse, crew                 | write                   | Pulse workspace setting, off by default (ADR-010) | In review: F-116                                                                                                                      | Supervisor accepts hours by hand   | in review    |
| `pulse.ledger.feed`               | Ledger revenue and cost in Pulse                                           | pulse, ledger               | read                    | None                                              | `ledgerReady` (`apps/pulse/src/server/domain/sync-ledger.ts:73-75`)                                                                   | Pulse own figures                  | built        |
| `crew.sites.from_wms`             | Crew sites linked to WMS warehouses                                        | crew, wms                   | read                    | None                                              | `siblingStates` (`apps/crew/src/server/integrations/sibling.ts:133`)                                                                  | Crew own sites                     | built        |
| `crew.jobs.from_pulse`            | Floor jobs, labor classes and rates from Pulse                             | crew, pulse                 | read                    | Wage visibility for rates                         | `sibling.ts:130`                                                                                                                      | No job on the punch                | built        |
| `crew.builds.from_projects`       | Planned builds in the Crew plan                                            | crew, projects              | read                    | None                                              | `sibling.ts:131`                                                                                                                      | Plan from schedule only            | built        |
| `crew.crm.won_deals`              | Won deals as demand in the Crew plan                                       | crew, crm                   | read                    | None                                              | `sibling.ts:132`; reader `apps/crew/src/server/integrations/readers.ts:342`                                                           | Not shown                          | built        |
| `crew.ledger.agency_check`        | Shows that Ledger checks agency bills against hours                        | crew, ledger                | read                    | None                                              | `ledgerState` (`sibling.ts:153-157`)                                                                                                  | Not shown                          | built        |
| `ledger.crm.accounts`             | Add a customer from CRM; billing emails and terms                          | ledger, crm                 | write                   | Ledger customer right                             | `crmReady` (`apps/ledger/src/server/domain/crm-accounts.ts:58`)                                                                       | Customers typed in Ledger          | built        |
| `ledger.wms.bills`                | WMS bills become Ledger draft invoices                                     | ledger, wms                 | write                   | Ledger invoice right                              | `apps/ledger/src/server/domain/wms-bills.ts:71`                                                                                       | WMS exports charges (FB-04)        | built        |
| `ledger.wms.purchase_orders`      | Match vendor bills to WMS purchase orders                                  | ledger, wms                 | read                    | Ledger payables right                             | `apps/ledger/src/server/domain/wms-purchase-orders.ts:57`, `:184`                                                                     | Bills without PO match             | built        |
| `ledger.pulse.repeating_costs`    | Check bills against Pulse repeating costs                                  | ledger, pulse               | read                    | Ledger recurring bill workflow                    | `apps/ledger/src/server/domain/pulse-jobs.ts`                                                                                         | Review manually                    | built        |
| `ledger.pulse.billing`            | Bill Pulse jobs that are ready                                             | ledger, pulse               | write                   | Ledger invoice right                              | `apps/ledger/src/server/domain/pulse-jobs.ts:52`, `:137`                                                                              | Invoices typed in Ledger           | built        |
| `ledger.pulse.close`              | Ledger month close locks the Pulse month in one transaction                | ledger, pulse               | write                   | Ledger close right                                | `apps/ledger/src/server/domain/close.ts:751-752`                                                                                      | Ledger closes alone                | built        |
| `ledger.projects.tasks`           | Collection and close tasks in Projects                                     | ledger, projects            | write                   | Ledger money right                                | `apps/ledger/src/server/domain/projects-tasks.ts:71-72`                                                                               | Tasks kept in Ledger               | built        |
| `ledger.projects.programs`        | Invoice program output                                                     | ledger, projects            | write                   | Ledger invoice right                              | `apps/ledger/src/server/domain/program-invoices.ts:149-151`                                                                           | Invoices typed in Ledger           | built        |
| `ledger.crew.agency_hours`        | Check agency bills against Crew approved hours                             | ledger, crew                | read                    | Ledger payables right                             | `crewAvailability` (`apps/ledger/src/server/domain/crew-hours.ts:50`)                                                                 | No comparison shown                | built        |
| `crm.quotes.projects`             | Convert an approved CRM quote into a project (brief figure 3)              | crm, projects               | write                   | Owner opt-in and approver with project create     | CRM receipt and Projects quoteProject confirmation                                                                                    | Project made by hand (B 6)         | built (B 3)  |
| `ledger.crm.quote_to_invoice`     | Turn an approved CRM quote into a Ledger invoice (brief figure 3)          | ledger, crm                 | write                   | Ledger invoice right                              | None (RC-06)                                                                                                                          | Invoices typed in Ledger           | target (B 3) |
| `ledger.crew.labor_cost`          | Crew approved hours and rates become labor cost in Ledger (brief figure 3) | ledger, crew                | write                   | Ledger journal right; Crew wage visibility        | None: Ledger declares `crew_hours_approved` but nothing emits it (G-1)                                                                | Labor cost entered by hand         | target (B 3) |

Notes:

- Permissions in the "Availability" column are described, not named: their `app.resource.action` names come from T-20.
- Every "today" check combines a module flag with a table probe written by hand in the consumer. The registry replaces
  the flag part (R-6); the probe moves into the provider's bridge (CR-5).
- Business events between apps (B 7) are not capabilities themselves. A subscriber acts only when the capability that
  uses the event is available (EVT-05).

## 6. Gaps and decisions

### 6.1 Decisions

Each choice below is **Decided 2026-12-10 under autonomous execution, pending owner review (OR-14 to OR-22)**. The rules applied:
serve the brief's intent, least risk to working software, incremental adoption over rewrites, no change to what a
customer sees until a task proves it.

**CR-1: where the registry and manifests live.** Decided 2026-12-10 under autonomous execution, pending owner review
(OR-14).

- Options: (a) inside `@kitstak/entitlements`; (b) a new package `@kitstak/capabilities` at `packages/capabilities`;
  (c) database tables in `core`; (d) the brief's nested `packages/platform/capabilities`, which needs a new workspace
  glob (`pnpm-workspace.yaml` lists only `apps/*` and `packages/*`).
- **Recommended: (b) placed as in (d):** the package `@kitstak/capabilities` at `packages/platform/capabilities`. Typed
  data reviewed in PRs, importable by apps, bridges and tests, with no database. It depends only on
  `@kitstak/entitlements` for the `Module` type. RC-05 (OR-12) puts new shared code under the brief's names, so it
  starts there rather than moving later. Cost: one line `packages/platform/*` in `pnpm-workspace.yaml`, and the CI
  matrix entry that filters `./packages/*` (`.github/workflows/ci.yml:47`) must cover it. Org configuration (layer 2)
  is data per org and goes in `core` tables later (T-09), not here.

**CR-2: manifest format.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-15).

- Options: (a) TypeScript objects checked by a type; (b) JSON files with a JSON schema; (c) YAML.
- **Recommended: (a)**, with the `AppManifest` and `CapabilityDef` types of section 4.1 and unit tests for consistency.
  A script can print the registry as a table for docs; JSON adds a parse step and loses the compile-time guards.

**CR-3: capability naming.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-16).

- Options: (a) domain first as in the brief's `inventory.manage`; (b) host app first, `<host>.<provider or feature>.<qualifier>`;
  (c) provider first.
- **Recommended: (b).** The first segment is the app whose screen or API shows the feature (`core` and `portal`
  included), lower case, underscores inside a segment. It partitions the registry by manifest, matches four of the
  brief's six examples as written, and makes a lint rule simple: a capability declared in a manifest starts with that
  manifest's id. Permissions (`app.resource.action`, AZ-21) share the first segment, so a unit test asserts that no id
  is in both registries.
- **Capability and permission in one check.** The brief's `canAccess` example passes `ledger.invoices.create` as the
  capability (`BRIEF.md:138-143`); under this scheme that is a permission. The check takes both, each optional, at
  least one required: `can(ctx, { capability: 'ledger.crm.accounts', permission: 'ledger.customers.create', resource })`.
  The capability answers layers 1 and 2 of B 18.1 plus "installed" (CR-5); the permission answers layers 3 and 4; the
  resource answers layers 5 and 6. The brief's example becomes `{ capability: 'ledger.app', permission:
'ledger.invoices.create' }`. Permission names come from T-20.

**CR-4: a cross-app capability when a required app is view only.** Decided 2026-12-10 under autonomous execution,
pending owner review (OR-17).

- Options: (a) full access on every required app (what CRM, WMS, Projects, Pulse, Crew and Ledger do today, AF-18);
  (b) any access that is not locked (what Portal does, `apps/portal/src/server/entitlements.ts:88`); (c) by mode: a
  `read` capability is on, read only, when each required app is at least view only; a `write` capability also needs
  full access to the app it writes.
- **Recommended: (c).** It is T-05's rule (integrations show read only when a sibling is view only, hide only when
  locked) and keeps history visible after removal (LIFE-03, MOD-06). The resolver returns `full`, `read_only` or `off`
  as the lowest level over `requires`. It also gives Portal and the apps one answer.
- **Added rule: a capability that closes a fallback needs full access.** When a capability turns off something the host
  does alone (`closesFallback`; today `pulse.labor.from_crew`, which closes manual punches in Pulse, OR-09 and RC-02), it
  needs full access on every provider. When a provider is view only the capability reads as off for that purpose, so
  the fallback reopens, and the history it brought stays readable. This keeps today's behavior: `crewReady` uses
  `orgModuleFlags`, built on `isEntitled`, which is true for full access only
  (`apps/pulse/src/server/integrations/crew.ts:33`, `apps/pulse/src/server/entitlements.ts:58`,
  `packages/entitlements/src/read.ts:208`).

**CR-5: "installed" as well as "entitled".** Decided 2026-12-10 under autonomous execution, pending owner review (OR-18).

- Options: (a) keep each consumer probing the tables it likes (G-3); (b) each provider's bridge exports one readiness
  probe, named in its manifest, that the resolver calls and caches; (c) drop probes and trust migration order; (d)
  record installation in `core` when each app's migrations run, and read that row.
- **Recommended: (b).** All apps share one database and migrate with each deploy (root `CLAUDE.md`), so probes matter
  only in the window before a migration and in test databases, but (c) would turn a missing table into a thrown error
  in a sibling. One probe per provider makes "installed" mean the same thing to every consumer. The four existing
  bridges already export one (`packages/crew-bridge/src/executor.ts:47`, `packages/ledger-bridge/src/availability.ts:12`,
  `packages/pm-bridge/src/executor.ts:53`, `packages/pulse-bridge/src/executor.ts:57`), but consumers also probe tables
  of their own choice (G-3). The CRM and WMS bridges (T-10) add theirs.
- Why not (d): a row written at migration time says what ran, not what is there. A test database, a schema restored
  without the row, or a migration that failed after writing it would disagree with the tables, and the consumer would
  then throw on a missing table. It also needs a new `core` table and a write in each app's migration runner, where
  the module CHECK is already copied five times (AF-14). (d) can come later as a cache behind the probe, for example
  when T-18 records activation dates; the probe stays the source of truth.

**CR-6: hard and optional dependencies in a manifest.** Decided 2026-12-10 under autonomous execution, pending owner
review (OR-19).

- Options: (a) allow an app to list another licensed app as a hard requirement; (b) hard requirements are Core
  capabilities only; every sibling is optional through `enhancesWith`.
- **Recommended: (b).** It is MOD-04 and the brief's "independent functionality". A registry test fails when any
  manifest lists a licensed app in `requires`.

**CR-7: how the registry is adopted.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-20).

- Options: (a) one change that replaces every module flag and probe; (b) incremental: first the registry as data with a
  characterization test that compares it to today's checks for all 64 configurations; then a `can(capability)` helper
  replaces `flags.x` app by app, one PR each; then T-09 adds layers 2 to 6 behind the same name.
- **Recommended: (b).** Each step is small and reversible, and today's behavior is pinned first (PROC-02). The first
  consumer is T-05's sibling rule.

**CR-8: Portal reads.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-21).

- Options: (a) Portal keeps direct reads as a privileged shell; (b) Portal reads only through bridges: each bridge
  exports its search, setup signals and summaries, and Portal composes them.
- **Recommended: (b).** It is R-2 and R-8, it puts each app's search rules in one place owned by that app (the shape
  AF-10 needs), and the bridges for Crew, Ledger, Pulse and Projects already export some of these
  (`apps/portal/src/server/search/sources/crew.ts:9`, `apps/portal/src/server/onboarding.ts:11`). It waits for the CRM
  and WMS bridges (T-10).

**CR-9: one list of apps.** Decided 2026-12-10 under autonomous execution, pending owner review (OR-22).

- Options: (a) keep the lists of section 2.4 in step by hand; (b) `MODULES` stays the one list, manifests are keyed by
  it, and other lists derive from it or are checked against it in a test.
- **Recommended: (b).** The typecheck guard in `packages/entitlements/src/modules.ts:15-17` already ties `MODULES` to
  the schema type; the manifests extend it. Owning the module CHECK in one migration runner stays in T-07 (AF-14).

Decided elsewhere and only applied here: the CRM and WMS bridges and the end of writes to `crm.customer_links` by WMS
and Ledger (T-15, T-10); Core write services for master data (RC-03); event contracts and their names (T-17).

### 6.2 Gaps found here (AF-46 to AF-53)

Recorded in [`CURRENT_STATE.md`](CURRENT_STATE.md) as AF-46 to AF-53 by PR #235, in order: G-1 is AF-46 and G-8 is
AF-53. The severity there governs: G-6 is AF-51, rated high there.

| Id          | Sev    | Gap                                                                                                                                                                                                                                                                                                                                                                                                                   | Where                                                                                                                                                                                                                                                                                    | Req                               |
| ----------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| G-1 (AF-46) | low    | Ledger declares five inbox kinds, but only WMS emits into `ledger.bridge_events`. `crew_hours_approved`, `pulse_month_changed` and `pm_program_changed` have no emitter (Projects sends `pm_program_changed` to Pulse only). Ledger's connected apps view reads them for "last synced" dates, so the Crew date is always empty and the Pulse and Projects dates rest on the other sources only (unverified in the UI) | `packages/ledger-bridge/src/types.ts:249-255`; `packages/ledger-bridge/src/events.ts:1-9`; `apps/ledger/src/server/domain/connected-apps.ts:144`, `:149`, `:153`; emitters `apps/wms/src/server/ledger/bridge.ts:93`, `:118`; `apps/projects/src/server/domain/programs/events.ts:20-23` | EVT-06, DATA-07                   |
| G-2 (AF-47) | low    | The CRM account card reads open WMS orders and on-hand units with no WMS entitlement check, while the WMS activity tab checks it. A locked WMS still shows counts on CRM accounts                                                                                                                                                                                                                                     | `apps/crm/src/server/services/wms-link.ts:55-62`, `:120`, `:168`; compare `apps/crm/src/server/services/wms-activity.ts:417`                                                                                                                                                             | MOD-05, CFG-06                    |
| G-3 (AF-48) | low    | "Installed" means different tables to each consumer: Crew checks `pm.builds` for Projects, Pulse checks `pm.projects`, `pm.tasks` and `pm.time_entries`; Crew decides Ledger by `ledger.bills`. No provider owns the answer                                                                                                                                                                                           | `apps/crew/src/server/integrations/sibling.ts:130-133`, `:157`; `apps/pulse/src/server/integrations/projects.ts:42-48`; `apps/pulse/src/server/integrations/detect.ts:118-120`; `apps/projects/src/server/integrations/detect.ts:92-93`                                                  | CAP-01, MOD-03                    |
| G-4 (AF-49) | low    | Core packages and bridges read other apps' tables: `@kitstak/db` holds CRM deal facts, WMS free stock and the programs loader over `pm.*` (Pulse and `pm-bridge` use it); `@kitstak/billing` counts WMS warehouses; four bridges read a third app's tables (E-54). Some keep one definition on purpose, but they put app internals in Core and tie bridges to each other's schemas                                    | `packages/db/src/crm-deal-facts.ts:1-10`; `packages/db/src/wms-free-stock.ts:75`; `packages/db/src/programs/loader.ts:195`; `packages/billing/src/server/usage.ts:55-67`; E-54 (section 2.3)                                                                                             | MAINT-09, DOM-07                  |
| G-5 (AF-50) | medium | Apps bypass bridges that exist: direct reads of `pm.integration_links`, `pm.tasks`, `pm.projects`, `pulse.jobs`, `pulse.clients`, `pulse.sites`, `pulse.job_links` and of Crew and Ledger tables (Portal). AF-17 and AF-38 cover only CRM and WMS data, which have no bridge                                                                                                                                          | E-03, E-12, E-25, E-29, E-33, E-43, E-46, E-50 (section 2.3)                                                                                                                                                                                                                             | MAINT-01, DOM-07                  |
| G-6 (AF-51) | medium | Pulse takes a user's role from the WMS `users` row by email: a WMS owner or admin becomes a Pulse admin, ranked above the org role and below only an explicit Pulse role. There is no WMS entitlement check, so a locked or removed WMS still grants Pulse roles, and the same rule runs in `pulse-bridge` for Projects and Portal. Authorization in one app depends on another app's data                            | `apps/pulse/src/server/domain/access.ts:105-127`; `packages/pulse-bridge/src/access.ts:53`, `:86-95`, `:145-177`; E-55                                                                                                                                                                   | AZ-04, AZ-09, MOD-04; fix in T-20 |
| G-7 (AF-52) | low    | The Portal setup guide counts every app's records before it checks the plan; the plan filter comes after (`has`). WMS steps also show for one org by slug whatever its plan                                                                                                                                                                                                                                           | `apps/portal/src/server/onboarding.ts:130-152`, filter `:156`, slug `:88`                                                                                                                                                                                                                | MOD-05, CFG-06                    |
| G-8 (AF-53) | low    | The MCP server decides an app is available when its database role can read the app's tables, not by entitlement. An org that drops an app keeps MCP reads of it until someone revokes the grant                                                                                                                                                                                                                       | `tools/kitstak-mcp/src/index.ts:125-136`; E-56                                                                                                                                                                                                                                           | CAP-02, MOD-05                    |

Doc drift, not a finding: `packages/README.md:23` says Crew and Projects read Ledger through `@kitstak/ledger-bridge`;
Crew probes `ledger.bills` instead (`apps/crew/src/server/integrations/sibling.ts:157`) and Projects lists the package
(`apps/projects/package.json:29`) without importing it.

## 7. Consequences for later tasks

- **T-18 (subscription lifecycle, standalone workflow matrix):** fill `activation`, `onRemove` and `fallback` for every
  capability in
  section 5, one row per capability and configuration change. CR-4 sets the default: removal makes a capability read
  only, never deletes (LIFE-06). Activation steps (LIFE-01) hang off the manifest: default configuration, nav, the
  setup guide entry. Include the reopening of manual punches in Pulse when Crew is removed or view only (OR-09, CR-4).
- **T-19 (configuration test matrix):** generate the 64 configurations from `MODULES` (CR-9). For each, the expected
  capability set is `CAPABILITIES` resolved under CR-4, at full and at view only. Check nav entries with `requires`
  (`apps/pulse/src/lib/nav.ts:88` today), direct URLs, APIs, bridges, search sources and the launcher against it. Add
  G-2 as a negative case.
- **T-20 (permission registry):** each manifest's `permissionPrefix` is the first segment of its permissions. Map the
  seven vocabularies named in section 4 to `app.resource.action`. Fill `permission` on each capability in section 5.3.
  Keep capability and permission ids disjoint (CR-3). Fix G-6: a Pulse role must not come from WMS data unless WMS is
  on, or Pulse keeps its own roles only.
- **T-05 (one sibling-access rule):** implement CR-4 as one function in `@kitstak/capabilities`, the
  registry's first consumer, and replace `isEntitled` in the `orgModuleFlags` copies (for example
  `apps/projects/src/server/entitlements.ts:48-59`) and the `hasModule` calls in CRM and WMS (section 5.3 "today").
  Fix G-2 and G-7 there.
- **T-07 (64-configuration harness):** use the registry as the oracle; the CR-7 characterization test is its first
  slice. One owner for the module CHECK (AF-14).
- **T-09 (capability registry and `canAccess`):** build `@kitstak/capabilities` at `packages/platform/capabilities`
  (CR-1, CR-2) with the ids of section 5,
  then `can(ctx, { capability, permission, resource })` (CR-3) adding layers 2 to 6. Decide G-8 there: the MCP server
  checks the same capabilities. Readiness probes move into the bridges
  (CR-5). New CRM and WMS bridges (T-10) and Portal reads through bridges (CR-8) remove the R-2 edges.
- **Also:** T-22 turns R-5 into lint rules (no app to app import, no package reading app tables once G-4 moves into
  the CRM and WMS bridges); T-17 replaces the "today" event kinds in section 4 with contract names and decides G-1.

## 8. Core shared services (CORE-15 to CORE-17)

The brief puts a workflow engine, documents and notifications in Core (B 1, figure 1; `BRIEF.md` line 36). This
section is the design and the move plan for each, in the order they are built: notifications, documents, workflow
engine. Each service is a `packages/platform/*` package (OR-12, OR-14) with its tables in `core` under a prefix
(OR-11), read and written with the calling app's own database handle (the bridge rule in `packages/README.md`).

### 8.1 Notifications (CORE-17)

**The problem (PROC-03).** Six apps each keep their own notification table and their own copy of the same five
operations (add, list, count unread, mark read, put away):

| App      | Table                                    | Shape                                                                    | Code                                                |
| -------- | ---------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------- |
| Crew     | `crew.notifications`                     | `kind`, `params`, `url`, read, archived; subject kept inside `params`    | `apps/crew/src/server/domain/notices.ts`            |
| Ledger   | `ledger.notifications`                   | `kind`, `params`, `url`, read                                            | `apps/ledger/src/server/domain/notifications.ts`    |
| Pulse    | `pulse.notifications`                    | `kind`, `params`, `url`, `alert_id`, `job_id`, read, archived            | `apps/pulse/src/server/domain/notifications.ts`     |
| Projects | `pm.notifications`                       | `kind`, stored `title` and `body`, `project_id`, `task_id`, `comment_id` | `apps/projects/src/server/actions/notifications.ts` |
| CRM      | `crm.notifications`                      | enum `kind`, `payload`, `board_id`, `item_id`, `update_id`, email digest | `apps/crm/src/server/services/notifications.ts`     |
| WMS      | `notifications` in each warehouse schema | text ids and dates, stored `title` and `body`, `severity`, no `org_id`   | WMS repositories                                    |

What the copies cannot do, and one table can:

- **One list per person.** A person who works in three apps has three bells and no place that shows all of them.
  Portal cannot build one without reading six schemas, which the boundary rules forbid (R-5, T-22).
- **One set of rules.** The link check (a path inside the app, never a host), the reader scoping and the retention
  sweep are written six times and differ: Ledger never puts a row away, WMS stores dates as text, only three tables
  check the link in SQL, and only Pulse and Ledger delete old rows.
- **A notification from another app.** Today CRM and WMS write `pm.notifications` through `@kitstak/pm-bridge`
  (`ENTITY_REGISTRY.md`, tasks). With one table an app reports to a reader without knowing a sibling's schema.

**The service.** `@kitstak/notifications` (`packages/platform/notifications`) on `core.notification_items`
(core migration `0066_notifications`):

- A row is `{ org_id, user_id, app, kind, params, url, subject, actor_id, read_at, archived_at }`. Rows hold ids and
  numbers, never a sentence. The app that owns the kind makes the words at read time for the reader, so a reader
  without money rights never receives an amount (the Pulse, Ledger and Crew rule, now the platform rule).
- `app` is one of `MODULES`; a test keeps the code list, the SQL CHECK and `MODULES` equal (OR-22).
- `subject` names what the notification is about. A newer one for the same reader, app and subject puts the older
  one away in the same statement (Crew's rule, made general).
- Functions: `addNotifications`, `listNotifications`, `countUnreadNotifications`, `markNotificationsRead`,
  `archiveNotifications`, `purgeReadNotifications`, `removeAppNotifications`, and for an app that filters by its own
  records `countNotificationsByKind`, `settledNotifications`, `hasReadNotifications`, `changeNotificationsRead`, `markNotificationsUnread` and
  `restoreNotifications`. Every statement names the organization and the app; every read or
  change of a list also names the reader. Ids, the link and the batch size are checked before a statement runs.
- **Tenancy.** The table has row level security on, nothing granted to PUBLIC and one policy of its own, a restrictive one: a role under row level security reaches only rows of an organization its session is scoped to (`notification_items_org`), whatever an app's policy allows. `removeAppNotifications` is for a person deleting an app's data, never for an entitlement that ends (ADR-022). A guarded
  app (Pulse, Crew, Ledger, Projects, CRM) gets its rows in its own runner: `GRANT` to its role and one policy,
  `app = '<app>' AND org_id = current_setting('<app>.org_id')`. So an app role can never read or write another
  app's or another organization's rows, even with a bug in the calling code. The restricted service logins of T-06
  get nothing more: `deploy/tenant-guards/runtime.sql` registers the table and gives it no shared grant or policy,
  so a service login reaches it only through its guard role.
- Email stays where it is (`crew.outbox_email`, CRM and Projects notification email): delivery is a separate concern
  and `@kitstak/mail` already owns sending.

**Moving the apps.** One PR per app, stacked on the service PR, each with characterization tests of the app's
screens and API first. Each move adds an app migration that grants the app role, then copies the app's rows into
`core.notification_items` keeping their ids (`ON CONFLICT (id) DO NOTHING`, so it is safe to run twice), and switches
the code. The app table stays, unwritten, for one release and is dropped in a later one (RD-4, READINESS section 5).
Migrations run before the merge deploys the code (`docs/DEPLOYMENT.md`), so for a while the earlier release still
writes the app table: the same migration adds a trigger on it that copies each insert and update forward, and the
trigger goes when the table is dropped. If the code is rolled back, notices made by the new code are not in the old
table and do not show until the code is forward again; nothing is lost.

| Order | App      | What is particular                                                                                                                                                                                                                                                          |
| ----- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Crew     | `params->>'subject'` becomes `subject`. The tidy step for decided requests stays in Crew and uses the service to list and put away                                                                                                                                          |
| 2     | Ledger   | No archive today; rows arrive unarchived. The 90 day sweep becomes `purgeReadNotifications`. The org purge list drops the table                                                                                                                                             |
| 3     | Pulse    | `alert_id` and `job_id` move into `params` as `_alertId` and `_jobId`; the mute switch stays in `pulse.user_prefs`. Deleting sample jobs and their alerts removes the notifications about them with `removeLinkedNotifications`, which replaces the old foreign key cascade |
| 4     | Projects | Stored `title` and `body` go into `params` so old rows read the same, with the record ids. `pm.notifications` stays as the record behind each row                                                                                                                           |
| 5     | CRM      | Where the CRM runner goes before the core runner, a core migration copies the rows. `crm.notifications` stays as the record behind each row; the email digest asks the service what was read                                                                                |
| 6     | WMS      | One table per warehouse schema, text ids and no `org_id`: needs the tenant registry to map schema to organization, and a data fix, not a migration (RD-4)                                                                                                                   |

**Where the moves stand.** Crew, Ledger, Pulse, Projects and the CRM are on the service (one PR each). The old tables
of the first three stay for one release with a copy forward trigger, and are dropped in a later one (RD-4). What is
particular about the last three:

- **Projects** (Projects migration `0021_core_notifications`) keeps `pm.notifications` for good, as the record of what
  a notification is about: its project, task and comment, which decide who may still see it, and how far its email
  got. The notification itself, with its words and its read and put away state, is the service's row with the same id.
  Reads pass the visible ids to the service as a subquery over `pm` tables (`within`), which only ever narrows, so
  the boundary rule holds (R-5). A trigger removes the service's row with the record, also when a project, task or
  comment goes. A row written straight to `pm.notifications` by `@kitstak/pm-bridge` is copied to the service by a
  trigger that runs as its owner, so the CRM and WMS logins get no right to the core table. `title`, `body`,
  `read_at` and `archived_at` of `pm.notifications` stay for one release and are dropped after the bridge writes
  through the service.
- **CRM** (CRM migration `0014_core_notifications`, core migration `0072_crm_notifications`) keeps `crm.notifications`
  for good in the same way: its board, item and update, and how far its email got. The service's row has the words
  (`payload` as `params`) and the read state. `crm_app` gets its grant and policy in the CRM migration, or in the guard
  runner where the role or the core table comes later. The rows that exist are copied by CRM `0014`, or by core `0072`
  where the CRM runner went before the core runner. `payload` and `read_at` of `crm.notifications` stay for one release.
- **WMS** is not on it yet. As in row 6: a data fix per warehouse schema, reviewed and run as `deploy/data-fixes/` asks, and
  needs production access for the run.

### 8.2 Documents (CORE-16, ME-12)

The brief also lists documents among the master data every configuration has (B 6, figure 3; `BRIEF.md` line 74).

**The problem (PROC-03).** Five apps keep their own file tables and their own copy of the same rules:

| App      | Table                                   | Bytes                            | Limit and types                                      | Belongs to                                   | Delete                     |
| -------- | --------------------------------------- | -------------------------------- | ---------------------------------------------------- | -------------------------------------------- | -------------------------- |
| CRM      | `crm.files`, `crm.assets`               | Supabase, private Blob or disk   | 25 MB, allow list, checked from the bytes            | board, item, update (foreign keys)           | Soft; bytes never removed  |
| WMS      | `files` and `attachments` per warehouse | Supabase or disk, one bucket     | 10 MB uploads, 50 MB generated files                 | type and id in text                          | Hard, bytes removed        |
| Projects | `pm.attachments`                        | In the row, or a public Blob URL | 25 MB, a block list, the sender's word kept          | project, task, comment (foreign keys)        | Soft with undo             |
| Crew     | `crew.attachments`                      | In the row                       | 5 MB, images and PDF from the bytes                  | type and id; punches and exports point here  | Hard                       |
| Ledger   | `ledger.attachments`                    | In the row                       | 10 MB, images and PDF from the bytes and a SQL CHECK | type and id, empty until the record is saved | Hard, locked by the record |

Pulse and Portal store no files. What the copies cannot do, and one service can:

- **One answer to "what is this file".** Three apps read the type from the bytes, two store what the browser said.
  Projects accepts any type that is not on a short block list. One detector, used by every upload, closes that.
- **One way to send a file back.** Four apps send `nosniff` and a sandbox; Ledger sends no sandbox; Projects
  redirects to a public URL, so the check happens once and the link works for anyone after. The service owns the
  download headers.
- **One checksum, one retention sweep.** Only CRM and WMS take a checksum. Crew sets an expiry on punch photos that
  nothing enforces. Ledger keeps uploads that were never attached for ever.
- **Documents as master data (ME-12).** Portal and the shared catalog can only know "the documents of this
  organization" by reading five schemas, which the boundary rules forbid (R-5). One table in `core` is the place a
  later read model starts from.

**The service.** `@kitstak/documents` (`packages/platform/documents`) on `core.document_files` (core migration
`0067_documents`):

- A row is one file of one `app` in one organization: `purpose`, the record it belongs to (`owner_type`, `owner_id`
  as text, so WMS text ids fit), further record ids in `links` (a Projects file is a task's and a project's),
  `name`, `content_type`, `size_bytes`, `sha256`, the bytes, `uploaded_by` (empty for a kiosk or a generated file),
  `expires_at`, `deleted_at`.
- **The type is what the bytes are.** `detectContentType` knows PNG, JPEG, GIF, WebP, HEIC, PDF, zip based files
  and plain text. The sender's word only picks among types that share the same bytes (docx among zips, csv among
  text) and never widens the answer. HTML, SVG and scripts are stored as `text/plain`. Unknown bytes are refused.
- **Each purpose has its own policy.** The caller passes `{ maxBytes, types }` on every upload; there is no default.
  The table caps every file at 25 MB.
- **Who may read is the app's decision.** The service cannot know that a bill's file needs `ap:read`. The app reads
  the file's details (`getDocument`), checks the person against that record with its own rules, then asks for the
  bytes naming the record it checked (`readDocument`). The bytes come back only while the file still belongs
  there. A file uploaded before its record is saved belongs to its uploader alone until `attachDocument`.
- **Two ways to delete.** `removeDocuments` puts files away and `restoreDocuments` brings them back (CRM,
  Projects). `purgeDocuments` and `purgeLinkedDocuments` delete for good (Crew, Ledger, WMS, and the files of a
  record that is deleted for good, since a `core` table cannot cascade from an app's table).
  `sweepDocuments` deletes expired files, files put away long ago and uploads nobody attached.
- **Downloads.** `downloadHeaders` gives every app the same headers: shown in place only for images and PDF and
  only when asked, a download otherwise, `nosniff`, a sandbox, never cached by a shared cache.

**Tenancy.** Row level security is on and nothing is granted. A restrictive policy keeps any role under row level
security inside the organization its session is scoped to, whatever a later policy says. Each guarded app grants
its own role its own rows (`app = '<app>'` and its own `org_id` setting) in the migration that moves it. The guard
runner (`deploy/tenant-guards/runtime.sql`) revokes the table from the shared logins and gives it no shared
policy, because file bytes must never be reachable through the scoped or Portal login. Every statement in the
service names the organization and the app.

**Two notes for the moves.** `sweepDocuments` deletes for good and checks no plan, so its first caller (Crew punch
photos) must hold it back like every other purge (ADR-022): no sweep while the organization's access to the app is
below full or inside its recovery period. And the organization lock reads six settings (`core`, `crew`, `crm`,
`ledger`, `pm`, `pulse`); there is no `wms` setting, so a WMS role would be scoped through `core.org_id`. That is an
owner decision for the WMS move.

**Bytes.** This version keeps bytes in the row (`storage = 'db'`), which is what Projects (without a Blob token),
Crew and Ledger do today and what lets a file and its record commit together. `storage = 'object'` and
`storage_key` are in the table for CRM and WMS, whose files are in an object store; the service does not read
those rows yet.

**Move plan (RD-4).** One app per PR, each with characterization tests first. Per app: a migration that grants the
app's role its rows, copies new writes forward from the old table by trigger while the earlier release runs, and
copies the existing rows once, keeping their ids (so `punches.photo_id`, `settings.logo_attachment_id` and the
catalog's document ids keep pointing at the same file). The old table is left in place and dropped in a later
release.

| Order | App      | What the move needs                                                                                                                                                                                                                                        |
| ----- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Crew     | Smallest: bytes in the row, type and id, hard delete. The two foreign keys into `crew.attachments` are dropped (not the table) and kept in code; the punch photo expiry starts being enforced by `sweepDocuments`.                                         |
| 2     | Ledger   | Uploads before save map to `attachDocument`. The SQL that joins bytes into PDFs, emails and the estimate copy becomes service reads, since domain code may not name a `core` table (R-5).                                                                  |
| 3     | Projects | Soft delete and undo map directly. `project_id` becomes a link that is rewritten when a task moves; the catalog binding keeps the ids. Public Blob files must be brought into private storage first (owner step).                                          |
| 4     | CRM      | Needs `storage = 'object'` reads through CRM's store, or a copy of the objects into the table. `crm.assets` (logos and photos, some with no organization) stays outside: it is identity data, not a record's file.                                         |
| 5     | WMS      | One table pair per warehouse schema, text ids, and generated files (labels, exports) in the same table. Generated files run to 50 MB, over the table's 25 MB. A data fix per schema, and a decision on whether generated files are documents (owner step). |

**Where the moves stand.** Crew is on the service (Crew migration `0024_core_documents`): card copies, punch
photos and payroll files are stored and read through `@kitstak/documents` as app `crew`, with the record each
belongs to checked in Crew before the bytes are asked for (`apps/crew/src/server/domain/files.ts`, `skills.ts`,
`kiosk-public.ts`, `payroll-export.ts`). The move added two reads to the service: `getDocuments` (details of
several files by id, for a list that shows the file name) and `pageDocuments` (every file of an app, a page at a
time, for the export of an organization's own data). `crew.attachments` stays for one release with a trigger that
copies forward what the earlier release writes and deletes. Two things the plan named are not in this move: the
punch photo expiry is still not swept, because a sweep deletes data and waits for the owner (the service already
leaves an expired file out of every read), and the type check is now the service's, which is stricter than Crew's
was for a file that only starts like an image.

Ledger is on the service too (Ledger migration `0036_core_documents`): bill files, expense receipts, files on
invoices and estimates and the invoice logo are stored and read as app `ledger`, all through
`apps/ledger/src/server/domain/attachments.ts`. The record a file belongs to decides who reads it, and the bytes are
asked for with the record that was checked. "Send with the email" is the label `send` on the file, and the logo
belongs to the organization's settings. The move added five calls to the service: `countDocuments` (how many files
each record of a list has), `labelDocument` (one label on one file), `copyDocuments` (an estimate's files onto its
invoice), `purgeRecordDocuments` (the files of the sample data) and `removeAppDocuments` (one app's files of a
workspace that is purged). `ledger.attachments` stays for one release with a trigger that copies forward what the
earlier release writes, changes and deletes.

Projects is on the service too (Projects migration `0020_core_documents`), in a different shape from the plan above.
The file (bytes, checksum, detected type) is in the service as app `projects`, owned by its task or its project.
`pm.attachments` stays as the Projects record of what the file is attached to, under the same id. The reason is who
reads it: Portal counts the documents of an organization from that table through the shared login
(`packages/db/src/native-catalog.ts`), and the shared login must never reach `core.document_files`. Task moves,
comment files, the export and the catalog link read the record and did not change. What did change:

- Bytes are never written to `pm.attachments` or to the public Blob store again. A file already in the public store
  is read from there by the server, after the access check, until the owner step brings it in (F-217).
- The type is read from the bytes. Projects keeps every kind of file, so the service gained `UNKNOWN_TYPE`: a policy
  that lists it also keeps bytes the service does not know, always as a download. It also learned AVIF, MP4,
  QuickTime, WebM, MP3, M4A and WAV.
- The guard role `pm_app` is made after the Projects migrations, so the guard runner makes its grant and policy as
  well as the migration (OR-139).
- A row deleted for good takes its file with it by trigger, because a `core` table cannot cascade from `pm`.

The CRM is on the service for new files (CRM migration `0013_core_documents`), in the same shape: `crm.files` is the
record of what a file is attached to, and the file is in the service as app `crm` under the same id, owned by its item.

- A file uploaded before the move keeps its `storage_key` and is read from the CRM's object store. Copying those
  objects into the service needs production and stays an owner step.
- A trigger (`files_one_home`) holds that a file has a `storage_key` or a row in the service, never both or neither.
- `crm.assets` (organization logos and profile photos) stays outside: those are not attachments of a record.

### 8.3 Workflow engine (CORE-15)

**The problem.** Four engines run rules today and no two agree on what a rule is, when it runs or what a failure
means. The figures below are from reading the code at `1439cf5`, not from running it.

| Engine                   | Rules in                                   | Triggers | Conditions                 | Runs                                  | When an action fails        | Loop guard                      |
| ------------------------ | ------------------------------------------ | -------- | -------------------------- | ------------------------------------- | --------------------------- | ------------------------------- |
| WMS workflows            | `workflows`, one copy per warehouse schema | 5        | All or Any, one group deep | inside the write                      | the others still run        | none                            |
| CRM automations          | `crm.automations`                          | 7        | all must hold, 6 kinds     | inside the write, one savepoint a run | the whole run is undone     | depth 3, 25 runs for one change |
| Projects automations     | `pm.automations`                           | 19       | all must hold              | after the commit, and on a sweep      | earlier actions stay, stops | depth 3 and a chain             |
| Projects record triggers | `pm.record_triggers`                       | 3        | settings per kind          | polls CRM and WMS records             | claim and work together     | one run per record              |

The per app copies cannot fix this where they are. A rule that reaches across apps (a won CRM deal starts a project)
has to live in one of them and reach into the other. Each engine keeps its own answer to "did this rule already run
for this record": only the record triggers make it a fact of the table, the Projects automations select and then
insert. Only two of the four stop rules from setting each other off. And every new app that wants rules starts a
fifth engine.

**The service.** `@kitstak/workflow` (`packages/platform/workflow`) on `core.workflow_definitions` and
`core.workflow_runs` (Core migration `0069_workflow`). It owns what must be the same everywhere:

- **A rule.** One row of one app in one organization: the trigger kind (the app's own name for it), the record it
  belongs to or none for the whole organization, All or Any, a condition list, an action list, settings only the
  app's actions read, on or off, order, "stop after this rule", a version that rises with every change.
- **Conditions.** One evaluator, lifted from the WMS (16 comparators, one level of groups, relative dates), so the
  WMS rules move as they are and the narrower CRM and Projects conditions map onto it. A stored list the engine
  cannot read turns the rule off; it never throws on a read.
- **Once per record.** `workflow_runs` has a unique key on the rule and a key the app chooses. `claimRun` is the one
  statement that decides which of two workers runs a record.
- **No endless chains.** A rule never runs twice in one chain, events deeper than 3 run nothing, and one event runs
  at most 25 rules (the CRM numbers; each caller may lower them).
- **Failure is a stated choice.** `continue`, `stop` or `rollback`: the three behaviors above, so each app keeps its
  own when it moves.
- **Both ways of running.** `runWorkflows` runs on the handle it is given. Inside the change it gives each action a
  savepoint, so a WMS rule that blocks an order lands with the order. After the commit it runs on its own.
- **A dry run** that does everything and then undoes all of it, the log included.

**What stays in the app.** Noticing that something happened, building the facts, the actions themselves (handlers
the app passes in), who may make or change a rule, what a rule may reach, the plan check (`allow`), and every word
on the screen. The engine checks no permission.

**Tenancy.** Every statement names the organization and the app. Both tables have row level security on, nothing
for PUBLIC, and a restrictive organization lock like 8.1 and 8.2; a run can only name a rule of its own
organization and app (a foreign key on all three columns). No role is granted anything: each app's move grants its own role its
own rows. The guard registry (`deploy/tenant-guards/runtime.sql`) takes back any grant to the three shared roles.

**The first move: WMS conditions.** The WMS evaluates its rule conditions through
`@kitstak/workflow/conditions` (`apps/wms/src/server/domain/conditions.ts`): workflows, allocation and putaway
algorithms, job conditions and billing rules. No table moves. The answers of the evaluator were recorded before the
move (`apps/wms/tests/unit/foundation/domain/conditions-characterization.test.ts`: every comparator, grid filter,
group and relative date against a fixed set of facts) and are the same after it. The grid filter grammar is the
WMS's own and stays there.

**What is left, and why it is not in this round.** The rule tables of all three apps that have engines sit behind
the tenant guard runner, not behind an app role with its own migration:

- CRM, WMS and Projects sign in as shared logins; their policies are written by `deploy/tenant-guards/runtime.sql`
  and their scheduled work is found by `core.workspaces_due` in `deploy/tenant-guards/work-queues.sql`, which reads
  `crm.automations`, `pm.automations` and `pm.record_triggers` by name.
- `@kitstak/pm-bridge` (`src/events.ts`) reads `pm.record_triggers` for the CRM login to decide whether a won deal
  wakes Projects, and the runner grants the shared scoped login SELECT on that table for it.
- The record trigger candidate queries and the recipe lists join the run table inside one statement with the CRM,
  WMS and project visibility reads.

So moving any rule table to `core.workflow_definitions` changes the guard runner, the work queue function and a
bridge in the same release as the app. That is a tenancy change across three streams and needs its own review, not
a proof inside this one. Per app, in the order they should go:

1. **Projects record triggers.** Two tables, already claim driven. Needs: a runner case that gives the Projects
   login its own rows (`app = 'projects'`), `workspaces_due` reading `core.workflow_definitions`, a Core function
   for "does this organization have a deal recipe" in place of the bridge's direct read, the anti join on runs as
   an engine helper, and a backfill that keeps rule and run ids (or an old deal fires again). Status map:
   `created` to `done`; the key is the record type and id.
2. **Projects automations.** The same guard work, plus a key per due date for the time sweep (today it lives in
   JSON and is checked by a select before the insert).
3. **CRM automations.** `rollback`, inside the write. `workspaces_due` reads the past due rules by trigger type.
   The webhook outbox is a separate subject and stays.
4. **WMS workflows.** Last: one table per warehouse schema with text ids and no organization column, so the move
   needs a new id for every rule and an owner decision on how a WMS role is scoped (the lock reads no `wms`
   setting, see 8.2). Rules run inside the order write.

Each move keeps the old tables one release, with characterization tests first.

**Not built.** A rule builder screen in common, cross app actions through `@kitstak/events` (a rule in one app
acting in another needs a consumer in `@kitstak/contracts`), and retry of a failed run beyond "forget the run and
let it fire again" (`releaseRuns`).

## 9. Unverified

- Whether every bridge read filters by org; this file traced which edges exist, not each query's scoping.
- The UI effect of G-1 and G-2 (the code paths were read; the screens were not run).
- Which Projects sidebar and WMS nav entries depend on a sibling: Projects builds its nav by hand
  (`apps/projects/src/features/shell/sidebar.tsx`) and WMS nav gating was not read entry by entry.
- The MCP server's write tools were not traced one by one; E-57 rests on the header of `tools/kitstak-mcp/src/index.ts`
  and `app-api.ts`.
- Edges used only by tests, seeds and e2e helpers were left out (for example
  `apps/pulse/src/server/db/seed/rich/engine.ts:371` reads `wms.work_orders`).
- Whether Pulse needs to publish events of its own (section 4.6).
