# Compliance matrix

[V-017](VERIFICATION.md#v-017-restricted-lists-and-workflow-delivery) adds evidence for two restricted list endpoints, kit ownership, event transport and shared adapters. No whole requirement is promoted on the strength of these samples.

**Status: Live.** One row per requirement in [`TARGET.md`](TARGET.md). Statuses follow ADR-004. Findings (AF-n) are in
[`CURRENT_STATE.md`](CURRENT_STATE.md) section 7; tasks (T-n) in [`ROADMAP.md`](ROADMAP.md).

Baseline: 2026-12-10, `main` `51ca1c85`, by code audit. No row is VERIFIED COMPLETE yet. A row moves to VERIFIED
COMPLETE only through the completion gate, with its evidence listed in [`VERIFICATION.md`](VERIFICATION.md).

Owner decisions of 2026-12-11 (ADR-019 to ADR-024) add notes to LIFE-05, MAINT-04, ACC-02 and ACC-08 and change no status: a decision is not an implementation.
The owner's B-07 and B-02 decisions (ADR-025, ADR-026) reword DOM-01 to DOM-06 in `TARGET.md` and add notes to DOM-01 to DOM-05, ME-02, ME-05, MOD-01 and AZ-04; no status changes for the same reason.

**Totals (2026-12-14, 182 rows, including changes in review):** IMPLEMENTED 18 · PARTIALLY IMPLEMENTED 116 · INCONSISTENT 19 · MISSING 16 · NOT REVIEWED 13 · ARCHITECTURALLY INCOMPATIBLE 0 · BLOCKED 0 · VERIFIED COMPLETE 0. At the first baseline (97 rows, before the brief): IMPLEMENTED 10 · PARTIALLY IMPLEMENTED 57 · INCONSISTENT 14 · MISSING 9 · NOT REVIEWED 7.

## MOD

| Id     | Status                | Evidence and note                                                                                                                                            | Findings                   | Tasks |
| ------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- | ----- |
| MOD-01 | PARTIALLY IMPLEMENTED | Combinations tested only for pricing, cart and setup (`packages/billing/src/handoff.test.ts`). ADR-025: Core stays available in all 64, Portal only included | AF-01                      | T-07  |
| MOD-02 | PARTIALLY IMPLEMENTED | No app imports another; standalone tests for Pulse and Ledger only, Ledger's not run in CI                                                                   | AF-28                      | T-07  |
| MOD-03 | PARTIALLY IMPLEMENTED | Integrations turn on by entitlement plus table check, not uniformly                                                                                          | AF-18, AF-48               | T-05  |
| MOD-04 | IMPLEMENTED           | No cross-app imports or cross-schema FKs; bridges fail soft                                                                                                  | AF-17, AF-51               | T-07  |
| MOD-05 | INCONSISTENT          | View-only sibling hides integrations; behavior differs by app                                                                                                | AF-18, AF-47, AF-52, AF-53 | T-05  |
| MOD-06 | PARTIALLY IMPLEMENTED | Entitlement rows never deleted; but WMS client delete cascades through core                                                                                  | AF-03, AF-62, AF-63, AF-69 | T-03  |

## DATA

| Id      | Status                | Evidence and note                                                                                        | Findings                                 | Tasks      |
| ------- | --------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------- |
| DATA-01 | INCONSISTENT          | `core.customers` has two writers; sites have no owner                                                    | AF-02                                    | T-03       |
| DATA-02 | PARTIALLY IMPLEMENTED | Vendors shared; items, sites and people copied per app                                                   |                                          | T-10       |
| DATA-03 | PARTIALLY IMPLEMENTED | Ownership clear for org, user, vendor, worker, invoice; not for customer, item, site                     |                                          | T-10       |
| DATA-04 | INCONSISTENT          | Text vs uuid ids; joins by cast                                                                          | AF-13                                    | T-10       |
| DATA-05 | PARTIALLY IMPLEMENTED | Ledger and Projects read `core.customers`; `core.items` mostly unused; flow breaks at 4 hops             | AF-05, AF-22                             | T-04, T-11 |
| DATA-06 | PARTIALLY IMPLEMENTED | Immutable journal and Crew punches. WMS carrier cost precision tested in V-011. Other paths remain open. | AF-16, AF-67, AF-79, AF-87               | T-11       |
| DATA-07 | PARTIALLY IMPLEMENTED | Pulse and Ledger inboxes leased and idempotent; Projects can lose events                                 | AF-04, AF-05, AF-46, AF-54, AF-58, AF-61 | T-04       |
| DATA-08 | MISSING               | Dead links never cleaned; cascade deletes through core; no unique link rule                              | AF-03, AF-12, AF-13, AF-15, AF-86        | T-03, T-10 |

## CORE

| Id      | Status                | Evidence and note                                                                                                     | Findings                   | Tasks      |
| ------- | --------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------- | ---------- |
| CORE-01 | IMPLEMENTED           | Better Auth over `core.user`; one cookie                                                                              |                            |            |
| CORE-02 | PARTIALLY IMPLEMENTED | Shared `createAuth`; CRM, WMS and Portal keep their own session layers                                                |                            | T-08       |
| CORE-03 | MISSING               | Seven app permission models; Portal search copies them                                                                | AF-10                      | T-08       |
| CORE-04 | PARTIALLY IMPLEMENTED | Org endpoints shared; org security policy and IP allow-list CRM only                                                  |                            | T-08       |
| CORE-05 | INCONSISTENT          | Preview item link scoped. Restricted runtime logins pending (V-015).                                                  | AF-08                      | T-06       |
| CORE-06 | PARTIALLY IMPLEMENTED | Rule shared; wrappers copied; production ungated                                                                      | AF-01, AF-06, AF-70, AF-71 | T-01, T-02 |
| CORE-07 | PARTIALLY IMPLEMENTED | App roles per app schema; warehouse-only role limits apps                                                             |                            | T-08       |
| CORE-08 | PARTIALLY IMPLEMENTED | Module on or off plus three levels; no capabilities beyond that                                                       |                            | T-09       |
| CORE-09 | NOT REVIEWED          | Org settings exist per app; not audited as a whole                                                                    |                            | T-09       |
| CORE-10 | MISSING               | Role management per app; custom roles WMS only                                                                        | AF-07                      | T-08       |
| CORE-11 | PARTIALLY IMPLEMENTED | `core.customers`, `items`, `vendors`; ownership unclear                                                               | AF-02                      | T-03, T-10 |
| CORE-12 | MISSING               | Eight audit sinks; sign-in audit only via WMS                                                                         | AF-09, AF-25               | T-12       |
| CORE-13 | PARTIALLY IMPLEMENTED | Pulse work orders projected atomically in Core, with eight Preview identities verified. Other link mechanisms remain. | AF-04, AF-13               | T-04, T-10 |
| CORE-14 | PARTIALLY IMPLEMENTED | Shared mail, db, ui, billing; about 20 server modules copied                                                          | AF-19                      | T-13       |
| CORE-15 | MISSING               | No shared workflow engine; automation lives in each app (for example WMS `automation.ts`)                             |                            | T-16       |
| CORE-16 | MISSING               | No shared documents service; attachments are per app                                                                  |                            | T-15       |
| CORE-17 | MISSING               | Notification tables per app (CRM, Projects, Pulse, Crew); no shared service                                           |                            | T-16       |
| CORE-18 | PARTIALLY IMPLEMENTED | Portal search exists but re-implements each app's authorization                                                       | AF-10                      | T-08       |

## DYN

| Id     | Status                | Evidence and note                                                     | Findings | Tasks |
| ------ | --------------------- | --------------------------------------------------------------------- | -------- | ----- |
| DYN-01 | PARTIALLY IMPLEMENTED | Every app gates by entitlement; production ungated                    | AF-01    | T-01  |
| DYN-02 | NOT REVIEWED          |                                                                       |          | T-09  |
| DYN-03 | PARTIALLY IMPLEMENTED | Warehouse-only and billing-only roles; per-app member roles           |          | T-08  |
| DYN-04 | PARTIALLY IMPLEMENTED | Per-app permissions                                                   | AF-11    | T-08  |
| DYN-05 | PARTIALLY IMPLEMENTED | WMS warehouse and client scope, Crew sites, Projects members          | AF-26    | T-08  |
| DYN-06 | PARTIALLY IMPLEMENTED | Ledger closed months, WMS state checks                                |          | T-08  |
| DYN-07 | IMPLEMENTED           | One codebase per app; no per-org code branches found                  |          |       |
| DYN-11 | IMPLEMENTED           | Plan gates on every app's API and pages                               | AF-01    | T-01  |
| DYN-12 | IMPLEMENTED           | Launcher hides locked apps, shows view-only                           |          |       |
| DYN-13 | PARTIALLY IMPLEMENTED | Six declarative menus including Projects. Audit actions (V-014).      |          | T-14  |
| DYN-14 | PARTIALLY IMPLEMENTED | Shared dashboard pieces; KPI permission filtering not audited per app |          | T-14  |
| DYN-15 | INCONSISTENT          | Portal search copies each app's access rules                          | AF-10    | T-08  |
| DYN-16 | PARTIALLY IMPLEMENTED | Projects create menu by hand with inline checks                       |          | T-14  |
| DYN-17 | PARTIALLY IMPLEMENTED | Field hiding in WMS, Pulse, Ledger, Projects; none in CRM             |          | T-08  |
| DYN-18 | NOT REVIEWED          |                                                                       |          |       |
| DYN-19 | PARTIALLY IMPLEMENTED | Projects shows 404 for forbidden; others show a 403 screen            |          | T-14  |
| DYN-20 | PARTIALLY IMPLEMENTED | Server checks per action; per-app models                              | AF-07    | T-08  |
| DYN-21 | NOT REVIEWED          |                                                                       |          |       |
| DYN-22 | INCONSISTENT          | CRM notification cron ignores CRM access                              | AF-23    | T-01  |
| DYN-23 | NOT REVIEWED          |                                                                       |          |       |
| DYN-24 | INCONSISTENT          | CRM past-due automation ignores CRM access                            | AF-23    | T-01  |
| DYN-25 | PARTIALLY IMPLEMENTED | WMS RF screens and kiosks; no handheld picking found                  |          |       |
| DYN-26 | PARTIALLY IMPLEMENTED | API tokens re-check owner permissions; any role can make write tokens | AF-25    | T-08  |
| DYN-27 | NOT REVIEWED          | View-only allows exports; field hiding in exports not audited         |          |       |
| DYN-28 | NOT REVIEWED          |                                                                       |          | T-12  |

## AZ

| Id    | Status                | Evidence and note                                                                                                                                                                                                     | Findings                                 | Tasks      |
| ----- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------- |
| AZ-01 | PARTIALLY IMPLEMENTED | RBAC in every app, seven models                                                                                                                                                                                       |                                          | T-08       |
| AZ-02 | PARTIALLY IMPLEMENTED | Attribute checks ad hoc (money, wages, scope)                                                                                                                                                                         |                                          | T-08       |
| AZ-03 | PARTIALLY IMPLEMENTED | Project members, board privacy, expense ownership                                                                                                                                                                     |                                          | T-08       |
| AZ-04 | PARTIALLY IMPLEMENTED | Plan gates everywhere; production ungated; CRM scheduled jobs checked in V-013. ADR-026: enforcement is verified in preview and turned on apart from billing, with the owner's approval (`ENTITLEMENT_ACTIVATION.md`) | AF-01, AF-23, AF-51, AF-57               | T-01, T-27 |
| AZ-05 | PARTIALLY IMPLEMENTED | App specific                                                                                                                                                                                                          |                                          | T-08       |
| AZ-06 | IMPLEMENTED           | Per-app role templates                                                                                                                                                                                                |                                          | T-08       |
| AZ-07 | PARTIALLY IMPLEMENTED | WMS only                                                                                                                                                                                                              | AF-07                                    | T-08       |
| AZ-08 | INCONSISTENT          | Union, highest or first, by app                                                                                                                                                                                       | AF-11, AF-51                             | T-08       |
| AZ-09 | IMPLEMENTED           | Per-app role tables                                                                                                                                                                                                   | AF-51                                    | T-08       |
| AZ-10 | IMPLEMENTED           | Action keys or rights in every app                                                                                                                                                                                    | AF-25, AF-75, AF-76                      |            |
| AZ-11 | PARTIALLY IMPLEMENTED | No common record-level model                                                                                                                                                                                          | AF-24                                    | T-08       |
| AZ-12 | PARTIALLY IMPLEMENTED | Four apps hide fields; CRM none                                                                                                                                                                                       |                                          | T-08       |
| AZ-13 | PARTIALLY IMPLEMENTED | WMS and Crew; WMS falls back to all                                                                                                                                                                                   | AF-26, AF-77                             | T-08       |
| AZ-14 | PARTIALLY IMPLEMENTED | WMS only                                                                                                                                                                                                              |                                          | T-08       |
| AZ-15 | PARTIALLY IMPLEMENTED | Projects only                                                                                                                                                                                                         |                                          | T-08       |
| AZ-16 | PARTIALLY IMPLEMENTED | Ledger bills, WMS counts; role editor can grant beyond own rights                                                                                                                                                     | AF-07                                    | T-02       |
| AZ-17 | PARTIALLY IMPLEMENTED | Money, wages and balances hidden server side                                                                                                                                                                          |                                          | T-08       |
| AZ-18 | INCONSISTENT          | Pulse enforced. CRM and Projects use staged roles in isolation tests. WMS uses tenant schemas.                                                                                                                        | AF-08, AF-24, AF-78                      | T-06       |
| AZ-19 | INCONSISTENT          | API and service layers enforced; DB layer only Crew and Ledger                                                                                                                                                        | AF-08, AF-27                             | T-06       |
| AZ-20 | PARTIALLY IMPLEMENTED | `permission` optional in CRM and WMS wrappers; WMS scope fallback                                                                                                                                                     | AF-26, AF-72, AF-73, AF-74, AF-75, AF-77 | T-02, T-08 |
| AZ-21 | PARTIALLY IMPLEMENTED | WMS catalog uses `area.resource.action` (`settings.roles.create`); the other six models name permissions differently                                                                                                  |                                          | T-20       |
| AZ-22 | PARTIALLY IMPLEMENTED | Ledger separation of duties and closed-month locks; WMS field restrictions; no common rule for sensitive permissions                                                                                                  |                                          | T-20       |
| AZ-23 | NOT REVIEWED          | Revocation timing not audited                                                                                                                                                                                         |                                          | T-20       |

## UX

| Id    | Status                | Evidence and note                                                                                 | Findings | Tasks |
| ----- | --------------------- | ------------------------------------------------------------------------------------------------- | -------- | ----- |
| UX-01 | PARTIALLY IMPLEMENTED | Home screens aligned; dialogs, drawers, wizards not swept                                         |          | T-14  |
| UX-02 | INCONSISTENT          | Primitives copied and drifted                                                                     | AF-20    | T-14  |
| UX-03 | PARTIALLY IMPLEMENTED | WMS nav Title Case vs sentence case elsewhere                                                     |          | T-14  |
| UX-04 | PARTIALLY IMPLEMENTED | Nav filtered by role and plan                                                                     |          | T-14  |
| UX-05 | INCONSISTENT          | Shared CRM and WMS denial screen. Live view-only tests pending (V-015).                           | AF-20    | T-14  |
| UX-06 | PARTIALLY IMPLEMENTED | Mobile drawers everywhere; scanner screens in WMS                                                 |          | T-14  |
| UX-07 | IMPLEMENTED           | Shared tokens, switcher and dashboard                                                             |          |       |
| UX-08 | NOT REVIEWED          | Not swept for disabled features and upsell messages                                               |          | T-14  |
| UX-09 | PARTIALLY IMPLEMENTED | Only a Projects customer strip (`apps/projects/src/features/integrations/customer-360-strip.tsx`) |          | T-25  |

## MAINT

| Id       | Status                | Evidence and note                                                                                             | Findings                   | Tasks |
| -------- | --------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------- | ----- |
| MAINT-01 | PARTIALLY IMPLEMENTED | Direct reads of CRM internals from Projects and Pulse                                                         | AF-17, AF-50               | T-10  |
| MAINT-02 | IMPLEMENTED           | No package cycles                                                                                             |                            |       |
| MAINT-03 | INCONSISTENT          | About 20 server modules copied with drift                                                                     | AF-19                      | T-13  |
| MAINT-04 | PARTIALLY IMPLEMENTED | Organization defaults and threshold lookup implemented. Accountant confirmation remains open.                 | AF-31                      | T-09  |
| MAINT-05 | PARTIALLY IMPLEMENTED | Runtime boundaries clean; build-time app imports; shared CHECK redefined                                      | AF-14, AF-82, AF-83        | T-07  |
| MAINT-06 | INCONSISTENT          | Six apps share public error fields. Wire formats differ (V-015).                                              | AF-19                      | T-13  |
| MAINT-07 | PARTIALLY IMPLEMENTED | Consistent within each app family                                                                             | AF-19, AF-80, AF-81, AF-89 | T-13  |
| MAINT-08 | PARTIALLY IMPLEMENTED | Adding Crew and Ledger needed edits in five migration runners                                                 | AF-14                      | T-07  |
| MAINT-09 | IMPLEMENTED           | Uncached package lint guards runtime imports and domain SQL counts. Tool exceptions in PACKAGE_BOUNDARIES.md. | AF-49                      | T-22  |
| MAINT-10 | PARTIALLY IMPLEMENTED | Packages per concern and per bridge; domain logic stays in apps                                               |                            | T-15  |

## ME

Shared master data. Owner, writers and consumers per entity are T-15.

| Id    | Status                | Evidence and note                                                                                                    | Findings                   | Tasks      |
| ----- | --------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------- | ---------- |
| ME-01 | IMPLEMENTED           | `core` organization and membership, shared by every app                                                              | AF-40                      |            |
| ME-02 | PARTIALLY IMPLEMENTED | Shared customer writer, normalized code reservation and scoped WMS restore. App-specific rows remain (V-003).        | AF-02, AF-03, AF-12, AF-36 | T-03, T-10 |
| ME-03 | PARTIALLY IMPLEMENTED | All audited suppliers mapped. Client-scoped duplicate names stay separate. New ambiguous links need review.          | AF-39                      | T-10       |
| ME-04 | PARTIALLY IMPLEMENTED | Core contacts and channels for explicitly shared customer or vendor contacts. CRM private fields stay local.         |                            | T-10       |
| ME-05 | PARTIALLY IMPLEMENTED | Crew identities enroll and refresh by UUID. WMS users require an explicit same-organization link.                    |                            | T-10       |
| ME-06 | PARTIALLY IMPLEMENTED | Pulse pointers checked against customer ownership, WMS products retain identity, Ledger uses explicit catalog links. | AF-37                      | T-10       |
| ME-07 | PARTIALLY IMPLEMENTED | Scheduled facility enrollment and native updates preserve existing site links through Crew archive.                  | AF-43                      | T-10       |
| ME-08 | PARTIALLY IMPLEMENTED | Core defaults by owner and purpose with address history. Issued documents and shipment recipients stay local.        |                            | T-10       |
| ME-09 | PARTIALLY IMPLEMENTED | Core catalog unit codes and native labels in #340. Custom labels and existing documents retain their spelling.       | AF-42                      | T-10       |
| ME-10 | PARTIALLY IMPLEMENTED | Pulse links local services by shared code. Prices stay native. No historical code matches (V-007).                   |                            | T-10       |
| ME-11 | PARTIALLY IMPLEMENTED | Crew managers link people to shared departments. Labor classes and site areas stay separate (V-007).                 | AF-42                      | T-10       |
| ME-12 | PARTIALLY IMPLEMENTED | Projects files link to shared document codes. Storage and file permissions stay local (V-007).                       |                            | T-10       |

## DOM

Domain ownership and single writer.

| Id     | Status                | Evidence and note                                                                                                                                                                                                  | Findings                          | Tasks      |
| ------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- | ---------- |
| DOM-01 | IMPLEMENTED           | WMS owns inventory, receipts, movements, shipments and work orders. Pulse keeps job performance and costing records (`pulse.jobs`), decided in OR-90; the link to WMS execution is T-10                            |                                   |            |
| DOM-02 | PARTIALLY IMPLEMENTED | CRM commercial approval and matched Ledger estimate were exercised (V-009).                                                                                                                                        | AF-22                             | T-11       |
| DOM-03 | INCONSISTENT          | Projects owns projects, programs and planning. ADR-025 decided that WMS keeps work orders and Projects asks WMS for them (RC-01); the bridge command is not built                                                  |                                   | T-10, T-11 |
| DOM-04 | INCONSISTENT          | Pulse owns metrics, reports and dashboards, and also jobs, job costing and its own punches and kiosk. ADR-025 decided: Pulse owns job performance and costing (OR-90); punches are the standalone fallback (OR-92) |                                   | T-10       |
| DOM-05 | PARTIALLY IMPLEMENTED | Crew owns timekeeping, scheduling and attendance; Pulse keeps a second timekeeping path while Crew is off. ADR-025 decided: Crew is the only writer of worked time when on (OR-92)                                 | AF-04                             | T-10       |
| DOM-06 | IMPLEMENTED           | Ledger owns invoices, payments, accounts and the journal                                                                                                                                                           |                                   |            |
| DOM-07 | PARTIALLY IMPLEMENTED | Scoped CRM projections for sibling reads, shared customer writer and verified links. See V-004.                                                                                                                    | AF-02, AF-03, AF-17, AF-49, AF-50 | T-03, T-10 |
| DOM-08 | PARTIALLY IMPLEMENTED | Core customers and items are shared; CRM accounts, `pulse.clients` and `ledger.customer_profiles` are copies kept in step by links and name matching                                                               | AF-12, AF-13                      | T-10       |

## CAP

Capability registry and application manifests.

| Id     | Status                | Evidence and note                                                                                  | Findings     | Tasks      |
| ------ | --------------------- | -------------------------------------------------------------------------------------------------- | ------------ | ---------- |
| CAP-01 | PARTIALLY IMPLEMENTED | 40 live cross-app definitions. Surface review open (V-008).                                        | AF-18, AF-48 | T-16, T-09 |
| CAP-02 | PARTIALLY IMPLEMENTED | Named integration checks include the Ledger repeat comparison in #341. Review remaining consumers. | AF-53        | T-09       |
| CAP-03 | PARTIALLY IMPLEMENTED | Projects enforces field definitions, task rules and templates. Surface audit remains open.         |              | T-09       |
| CAP-04 | PARTIALLY IMPLEMENTED | WMS handoffs check canAccess and fresh plans (#353, #365). Audit other consumers.                  | AF-10        | T-08, T-09 |
| CAP-05 | PARTIALLY IMPLEMENTED | Seven application manifests exist. Lifecycle coverage needs verification.                          | AF-14        | T-16       |

## EVT

Event-driven integration.

| Id     | Status                | Evidence and note                                                                                                                             | Findings                          | Tasks      |
| ------ | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ---------- |
| EVT-01 | PARTIALLY IMPLEMENTED | Bill send and seven lifecycle contracts in #338 and #351. Other families remain separate.                                                     |                                   | T-17, T-23 |
| EVT-02 | PARTIALLY IMPLEMENTED | V-008 proves two WMS renumber events processed in Ledger. Activation remains environment specific.                                            | AF-54                             | T-23       |
| EVT-03 | PARTIALLY IMPLEMENTED | Unique `source_ref` indexes in Pulse and Ledger                                                                                               | AF-05, AF-55                      | T-04, T-23 |
| EVT-04 | PARTIALLY IMPLEMENTED | Portal recovery records the actor and prevents completed replay (#351). V-012 removes the unaudited retry helper. Other inboxes still differ. | AF-05, AF-55, AF-56, AF-58, AF-59 | T-04       |
| EVT-05 | PARTIALLY IMPLEMENTED | Bridges check the sibling module; CRM cron and Projects drain checks passed in V-013. Other consumers open.                                   | AF-23, AF-57, AF-60               | T-01, T-05 |
| EVT-06 | PARTIALLY IMPLEMENTED | Quote approval delivered (V-009). Six more contracts tested in V-012. Runtime routes pending.                                                 | AF-22, AF-46                      | T-17       |
| EVT-07 | IMPLEMENTED           | Bridges take the caller's database handle, so cross-app writes join its transaction                                                           |                                   |            |

## DB

Database rules.

| Id    | Status                | Evidence and note                                                                                                              | Findings     | Tasks |
| ----- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------ | ----- |
| DB-01 | INCONSISTENT          | Scoped bridge and 82 Preview tables checked under staged roles (V-015). Runtime migration open.                                | AF-08, AF-78 | T-06  |
| DB-02 | INCONSISTENT          | WMS stores uuids as text; customers and items have several ids across apps                                                     | AF-13        | T-10  |
| DB-03 | PARTIALLY IMPLEMENTED | Organization-scoped FKs cover CRM customer targets, product owners and canonical targets. Generic links remain.                | AF-13, AF-15 | T-10  |
| DB-04 | PARTIALLY IMPLEMENTED | Core 0024 enforces one customer link per CRM account and 0026 reserves each source identity. Generic links remain.             | AF-12        | T-10  |
| DB-05 | NOT REVIEWED          | Sampled writes use transactions; not audited as a whole                                                                        |              | T-21  |
| DB-06 | INCONSISTENT          | Eight audit sinks with different fields                                                                                        | AF-09        | T-12  |
| DB-07 | PARTIALLY IMPLEMENTED | Archive and soft-delete columns in about 45 schema files; WMS hard-deletes core customers                                      | AF-02        | T-03  |
| DB-08 | PARTIALLY IMPLEMENTED | Version columns in WMS, Pulse, Crew, Ledger and Projects programs; CRM not checked                                             |              | T-21  |
| DB-09 | PARTIALLY IMPLEMENTED | Ledger journal and Crew punches immutable; invoice lines copy description and price; invoices keep no address or name snapshot | AF-32        | T-24  |
| DB-10 | PARTIALLY IMPLEMENTED | Ledger integer cents and draft receipt verified. Cross-app money audit remains open.                                           | AF-16        | T-11  |
| DB-11 | IMPLEMENTED           | One Postgres with `core` and per-app schemas                                                                                   |              |       |

## FB

Standalone fallbacks. Each row is checked in T-18.

| Id    | Status                | Evidence and note                                                                                                                                                                                           | Findings | Tasks |
| ----- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----- |
| FB-01 | PARTIALLY IMPLEMENTED | Without WMS, manual material needs exist only as program variant costs; no inventory reservations (`SUBSCRIPTION_LIFECYCLE.md` 4.2)                                                                         |          |       |
| FB-02 | PARTIALLY IMPLEMENTED | Projects logs time by hand; Crew-approved hours go to Pulse, not Projects (`SUBSCRIPTION_LIFECYCLE.md` 4.2)                                                                                                 |          |       |
| FB-03 | PARTIALLY IMPLEMENTED | Core customer creation happens through WMS or Ledger, not as a Core screen                                                                                                                                  | AF-02    | T-18  |
| FB-04 | PARTIALLY IMPLEMENTED | WMS billing reports exist; WMS bill to Ledger draft is by hand                                                                                                                                              | AF-16    | T-18  |
| FB-05 | IMPLEMENTED           | Without Crew, WMS shows its own user list as the directory; with Crew it shows Crew names (`SUBSCRIPTION_LIFECYCLE.md` 4.2)                                                                                 |          |       |
| FB-06 | NOT REVIEWED          | Not audited                                                                                                                                                                                                 |          | T-18  |
| FB-07 | PARTIALLY IMPLEMENTED | CRM approval offers export (V-008). Projects conversion remains open.                                                                                                                                       | AF-22    | T-11  |
| FB-08 | IMPLEMENTED           | WMS takes orders by hand or by API and links CRM and Projects records when present (`SUBSCRIPTION_LIFECYCLE.md` 4.2)                                                                                        |          |       |
| FB-09 | PARTIALLY IMPLEMENTED | Checked for one fallback only: WMS lists its users, not Crew schedules (`SUBSCRIPTION_LIFECYCLE.md` 4.2). Not judged for the others; Pulse keeps its own punches and kiosk beside Crew (RC-02, provisional) |          | T-18  |

## LIFE

Subscription lifecycle.

| Id      | Status                | Evidence and note                                                                                                                                                                             | Findings                          | Tasks |
| ------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ----- |
| LIFE-01 | PARTIALLY IMPLEMENTED | Entitlement rows and billing-stamp cache invalidation; no per-app default configuration or onboarding step on activation reviewed                                                             |                                   | T-18  |
| LIFE-02 | PARTIALLY IMPLEMENTED | Lapsed modules go read only, then locked, after grace days; production ungated                                                                                                                | AF-01, AF-62, AF-63, AF-64, AF-65 | T-01  |
| LIFE-03 | PARTIALLY IMPLEMENTED | Rows are kept; integrations to a view-only sibling are hidden instead of read only                                                                                                            | AF-18, AF-62, AF-63, AF-65        | T-05  |
| LIFE-04 | NOT REVIEWED          | No export step found in the billing cancel flow; app exports not audited                                                                                                                      | AF-68                             | T-26  |
| LIFE-05 | MISSING               | No retention policy found in code or `docs/billing`; policy decided 2026-12-11 (ADR-022: configurable, 90 day recovery, no automatic deletion without an approved policy), not built          | AF-68                             | T-26  |
| LIFE-06 | PARTIALLY IMPLEMENTED | Locking never deletes entitlement rows or app data; but CRM trash purges items in view only (AF-66), and an owner can hard-delete an org without a live subscription (AF-67, F-120 in review) | AF-66, AF-67                      |       |

## CFG

Configuration tests (a permanent CI gate).

| Id     | Status                | Evidence and note                                                                  | Findings            | Tasks |
| ------ | --------------------- | ---------------------------------------------------------------------------------- | ------------------- | ----- |
| CFG-01 | PARTIALLY IMPLEMENTED | Portal launcher matrix covers 98 configurations. Expand role coverage.             | AF-01, AF-72        | T-07  |
| CFG-02 | PARTIALLY IMPLEMENTED | Server gates covered. Complete browser route coverage remains open.                | AF-01               | T-07  |
| CFG-03 | PARTIALLY IMPLEMENTED | Plan checks run in CI. Endpoint coverage is incomplete.                            | AF-01               | T-07  |
| CFG-04 | MISSING               | No configuration harness                                                           | AF-01               | T-07  |
| CFG-05 | PARTIALLY IMPLEMENTED | All seven apps run the server matrix in CI. Standalone workflows need live checks. | AF-28               | T-07  |
| CFG-06 | PARTIALLY IMPLEMENTED | The matrix probes integration eligibility. Full workflows remain open.             | AF-01, AF-47, AF-52 | T-07  |
| CFG-07 | PARTIALLY IMPLEMENTED | Portal search checks owner and billing roles plus disable and restore.             | AF-10, AF-73        | T-07  |
| CFG-08 | MISSING               | Billing handoff tests only                                                         | AF-65               | T-07  |
| CFG-09 | PARTIALLY IMPLEMENTED | 246 Preview role reads passed. App connections pending (V-015).                    | AF-08               | T-06  |
| CFG-10 | PARTIALLY IMPLEMENTED | WMS per-role e2e logins; no permission contract tests                              |                     | T-19  |

## PROC

How the work is done.

| Id      | Status                | Evidence and note                                                                                                                                                                                   | Findings | Tasks        |
| ------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------ |
| PROC-01 | PARTIALLY IMPLEMENTED | Audit and plan written; the owner approved execution on 2026-12-10 ("No, execute the directive", ADR-008, B-08 resolved) without a line review of the documents, and they are not merged yet (#214) |          |              |
| PROC-02 | MISSING               | No characterization tests yet for the planned changes                                                                                                                                               |          | T-00         |
| PROC-03 | NOT REVIEWED          | Applies to future work                                                                                                                                                                              |          |              |
| PROC-04 | PARTIALLY IMPLEMENTED | This roadmap follows the brief's order and the owner approved executing it (ADR-008, B-08 resolved); the shared foundation tasks (Phase 2) have not started                                         |          | Phase 2      |
| PROC-05 | MISSING               | No reference intelligence specs in the repository                                                                                                                                                   |          |              |
| PROC-06 | PARTIALLY IMPLEMENTED | 16 of 16 deliverables written: current state, target, backlog, and T-15 to T-21; T-15 to T-21 are in review (T-16 to T-21 as #227 to #229 and #231 to #233)                                         |          | T-15 to T-21 |

## Acceptance

| Id     | Status                | Note                                                                                                                 | Tasks |
| ------ | --------------------- | -------------------------------------------------------------------------------------------------------------------- | ----- |
| ACC-01 | MISSING               | No 64-configuration harness                                                                                          | T-07  |
| ACC-02 | MISSING               | `shot.mjs` exists, omits Crew and Ledger; no evidence captured; evidence retention decided (ADR-023)                 | T-00  |
| ACC-03 | MISSING               | No plan-state or role switch harness                                                                                 | T-00  |
| ACC-04 | MISSING               |                                                                                                                      | T-00  |
| ACC-05 | PARTIALLY IMPLEMENTED | CRM, QJ1 and Pulse shared customer verified through labor reporting (V-011). Automation remains open.                | T-11  |
| ACC-06 | PARTIALLY IMPLEMENTED | V-008 covers the five-schema isolation matrix and protected requests. Two runtime role changes remain.               | T-06  |
| ACC-07 | PARTIALLY IMPLEMENTED | Typecheck, lint, unit tests green in CI; no build or e2e in CI                                                       | T-00  |
| ACC-08 | PARTIALLY IMPLEMENTED | Claude reviews every PR; no evidence review yet; who reviews decided 2026-12-11 (ADR-019), not yet done for any task |       |
| ACC-09 | PARTIALLY IMPLEMENTED | This matrix and its ids                                                                                              |       |

## Open questions

Statuses read from the Phase A documents but not settled; T-07 verifies them.

- FB-04: whether the WMS charge export with "Send to Ledger" not set up is the whole fallback, so the row could be IMPLEMENTED (T-18 section 4.2 lists no gap). T-07 verifies it.
- FB-06: whether each app's own reports meet the fallback while a view only Pulse hides its figures (AF-18). T-07 verifies it.
- LIFE-04: whether the per screen exports open in view only count as the removal export; only Ledger has a full export and removal offers none (AF-68). T-07 verifies it.

## December 13 verification supplement

The capability unit suite exercises all 729 combinations of full, view-only and locked access
across six licensed applications. It also verifies that disabling the parent application
removes its dependent features and providers, including in a group where one remaining provider
suffices. A disabled provider cannot supply an absent seat. The eleven local registry tests and
package type check passed. This covers resolver behavior only. Track individual consumers
separately before closing CAP-02 and CAP-03.
