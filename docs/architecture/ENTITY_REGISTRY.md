# Canonical entity registry and data ownership matrix

**Status: Live.** Roadmap task T-15 ([`ROADMAP.md`](ROADMAP.md)). For every master and shared entity this file names its
owner today and in the target, who may write it, who reads it and how, its ids, validation, lifecycle and history rules,
and the gaps. It also proposes a choice for each of the six reconciliation rows RC-01 to RC-06, decided by the owner on 2026-12-11 (ADR-025, OR-90 to OR-95).
Requirements covered (ids in [`TARGET.md`](TARGET.md)): ME-01 to ME-12, DOM-01 to DOM-08, DB-02 (section 2.1), with
DB-03, DB-04, DB-06, DB-07 and DB-09 where an entity touches them, and RC-01 to RC-06. The brief asks for this per
shared entity in section 16 phase 2 ([`BRIEF.md`](BRIEF.md) line 628).

## T-10 canonical writers

This table supersedes the historical writer and lifecycle inventory below for these seven Core identities
and for the three catalog tables that hold services, departments and documents.
The owner is Core. App code checks actor permissions and writes its own operational extension inside
the same transaction where applicable. Calls into Core use the adapters below. SQL functions run with
the caller's privileges. The scheduled identity job enrolls people and facilities and reconciles source
links without copying payroll or login details. Private contacts, addresses and historical snapshots
stay local unless explicitly shared through the directory.

| Core table       | Owner | Runtime adapters                                                         |
| ---------------- | ----- | ------------------------------------------------------------------------ |
| customers        | Core  | master-data.ts                                                           |
| items            | Core  | master-data.ts, core.reconcile_identities                                |
| vendors          | Core  | master-data.ts, core.reconcile_identities, core.complete_extension_links |
| contacts         | Core  | shared-directory.ts                                                      |
| people           | Core  | core.reconcile_identities                                                |
| facilities       | Core  | core.reconcile_identities                                                |
| addresses        | Core  | shared-directory.ts                                                      |
| catalog_entries  | Core  | catalog.ts                                                               |
| catalog_history  | Core  | catalog.ts                                                               |
| catalog_bindings | Core  | native-catalog.ts                                                        |

The source check in `packages/db/src/master-writers.test.ts` runs independently of the Turbo cache.
The TypeScript adapters live under `packages/db/src`. The SQL adapters live under `packages/db/drizzle`.
WMS restores a deleted client through an explicit confirmation that checks the archived ID, version,
original code, organization and warehouse deletion history. Ordinary saves never restore it.

No application deletes a customer row: WMS client delete and the sample data cleanup archive it
(`archiveCustomer`, `archiveSampleCustomer`). Core 0064 enforces the same in the database. A `DELETE`
on `core.customers` is refused while a CRM account link, a Projects project or a Pulse client points
at the customer (`customer_still_referenced`); Ledger tables and `core.items` already refuse through
their foreign keys. Removing a whole organization still removes its customers.
`packages/db/src/customer-delete-guard.db.test.ts` covers each reference and the organization case.

Core 0071 does the same for the two other masters whose delete still cascaded. A `DELETE` on
`core.items` is refused while a CRM record is linked to it (`item_still_referenced`), and on
`core.catalog_entries` while a service, department or document uses the code
(`catalog_entry_still_referenced`). `packages/db/src/master-delete-guard.db.test.ts` reads every foreign
key into a Core master and fails when a new one would remove or blank the pointing row without a guard.
Some columns hold a Core id with no foreign key, so no guard sees them: `core_item_id` in `wms.products`,
`pm.program_variants`, `pulse.items` and `crew.skills`, `pulse.invoice_collections`, and the client ids in the
warehouse schemas. No application deletes an item.

WMS creates a supplier and its source link in the warehouse transaction. A duplicate company name
requires review. A linked vendor displays the current Core company name. The warehouse keeps its
client-specific display name. Only a single-purpose supplier created by that warehouse can be
renamed there. Other company changes go through a vendor administrator.

## 1. How to read it

- **Code read at** branch `mike/t15-entity-registry`, commit `d4f64f36`. Fixes in review are not in this tree: F-106
  (#212, AF-02 and AF-03), F-107 (#213, AF-33), F-115 (#223, AF-04) and T-24 (OR-04, AF-32). A row says where one of
  them changes what is written here.
- **Citations** are `path:line` from the repository root. A claim marked **(unverified)** was not confirmed in the code.
- **Owner:** the one domain whose rules decide what the record is. **Permitted writer:** code allowed to change the
  record. In the target, every writer goes through the owner's service, never through its tables (DOM-07).
  **Consumer:** an app that reads the record. **Extension:** an app table keyed by the owner's id that adds that app's
  fields (B 3). **Copy:** an app table that repeats the owner's fields. **Pointer:** an id stored with no foreign key.
- **Read paths:** "direct" means SQL on another schema's tables; "bridge" means a `packages/*-bridge` package owned by
  the source app; "event" means an inbox row drained by cron (`pm.integration_events`, `pulse.bridge_events`,
  `ledger.bridge_events`).
- **Findings:** AF-n are in [`CURRENT_STATE.md`](CURRENT_STATE.md). P-n are gaps found here. They are recorded in
  `CURRENT_STATE.md` as AF-36 to AF-45, and P-9 extends AF-03; section 6 gives each P-n its AF id.
- **Decisions:** the RC choices in section 4 were made under autonomous execution (OR-08 to OR-13 in
  [`OWNER_REVIEW.md`](OWNER_REVIEW.md)). The owner decided them on 2026-12-11 (ADR-025, replacing ADR-011) and
  approved the readings OR-90 to OR-95 the same day; `TARGET.md` DOM-01 to DOM-06 carry the owner's wording. One
  reading under them waits for review: Pulse's job costing is management costing, posted accounting is Ledger's (OR-96).

## 2. Registry

### 2.1 Summary

| Entity (req)                          | Owner today                                                                                                                             | Target owner                                                                                                                    | Cross-app key                                                     | Gaps                                                                |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------- |
| Organizations, users, members (ME-01) | `core.organization`, `core.user`, `core.member`                                                                                         | Core                                                                                                                            | `core.organization.id`, `core.user.id` (uuid)                     | AF-09, AF-11, P-5                                                   |
| Customers (ME-02)                     | Contested: `core.customers` written by WMS and Ledger                                                                                   | Core, one write service; app extensions                                                                                         | `core.customers.id` (uuid; WMS client id is equal)                | AF-02, AF-03, AF-12, AF-13, AF-32, AF-33, P-1, P-6, P-9             |
| Companies and accounts (CRM)          | CRM board rows (`crm.items` on an `accounts` board)                                                                                     | CRM extension of a core customer                                                                                                | `crm.customer_links` (no unique item index)                       | AF-12, AF-17                                                        |
| Contacts (ME-04)                      | CRM board rows; contact fields copied in four places                                                                                    | Core contacts; CRM adds interactions                                                                                            | None                                                              | No AF (ME-04 MISSING)                                               |
| Vendors (ME-03)                       | `core.vendors` written by Crew and Ledger; WMS keeps its own                                                                            | Core, one write service                                                                                                         | `core.vendors.id` (uuid)                                          | P-4                                                                 |
| Products and items (ME-06)            | WMS `products` per tenant, mirrored to `core.items`                                                                                     | Core product master; WMS operational extension                                                                                  | `core.items.id`, `wms.products.core_item_id`                      | AF-03, AF-13, P-2                                                   |
| Employees, people, members (ME-05)    | Crew `people`; `core.user` for sign-in; `wms.users` per tenant                                                                          | Core person record; Crew owns workforce data as an extension                                                                    | `core.user.id`; Crew person id; text WMS user id                  | P-5; ME-05 MISSING                                                  |
| Facilities, warehouses, sites (ME-07) | None: WMS `warehouses`, `crew.sites`, `pulse.sites`                                                                                     | Core facilities; app extensions                                                                                                 | Text pointers, no FK                                              | AF-13, P-8                                                          |
| Addresses (ME-08)                     | None: each app stores its own                                                                                                           | Core addresses; issued documents keep a snapshot                                                                                | None                                                              | AF-32                                                               |
| Units of measure (ME-09)              | None: free text per table                                                                                                               | Core list                                                                                                                       | Text, case differs                                                | P-7                                                                 |
| Services (ME-10)                      | Core catalog, kind `service` (`core.catalog_entries`); Pulse `vas_services` bound by code                                               | Core service list; app pricing as extensions                                                                                    | `core.catalog_entries` (org, kind, code); `core.catalog_bindings` | CRM, Projects and Ledger hold no service code yet; OR-106           |
| Departments (ME-11)                   | Core catalog, kind `department`; Crew `people` bound by code                                                                            | Core departments; labor classes owned once                                                                                      | `core.catalog_entries` (org, kind, code); `core.catalog_bindings` | Projects, Pulse and Ledger hold no department code yet; P-7; OR-106 |
| Documents (ME-12)                     | Core catalog, kind `document`, for the reference; Projects `pm.attachments` bound by code. Content stays in each app's attachment table | Core document references (ADR-028); the shared file store is CORE-16                                                            | `core.catalog_entries` (org, kind, code); `core.catalog_bindings` | Only Projects binds; OR-106; OR-134                                 |
| Projects and programs                 | Projects `pm.projects`                                                                                                                  | Projects (DOM-03)                                                                                                               | `pm.projects.id` (uuid)                                           | AF-04, AF-13, AF-33                                                 |
| Jobs                                  | Pulse `pulse.jobs`                                                                                                                      | Pulse: job performance and costing record; WMS owns production execution; linked to the WMS work order when both are on (OR-90) | `pulse.jobs.id` (uuid)                                            | AF-05, RC-02                                                        |
| Work orders and kit components        | WMS `work_orders`, `kit_components` per tenant                                                                                          | WMS executes; Projects plans (RC-01, decided in ADR-025)                                                                        | Text WMS id; `record_links` type `wms_work_order`                 | RC-01, AF-13                                                        |
| Quotes and estimates                  | Ledger `estimates`; Pulse `quote_scenarios`; none in CRM                                                                                | CRM commercial quote; Ledger financial estimate as its priced extension when both are on (RC-06, ADR-025, OR-95)                | CRM quote id; `ledger.estimates.id` (uuid)                        | RC-06, AF-22                                                        |
| Opportunities (deals)                 | CRM board rows (`deals` board)                                                                                                          | CRM (DOM-02)                                                                                                                    | `crm.items.id` (uuid)                                             | AF-17, AF-22                                                        |
| Orders (shipment, purchase, return)   | WMS per tenant                                                                                                                          | WMS (DOM-01)                                                                                                                    | Text WMS id                                                       | AF-22, P-3                                                          |
| Invoices                              | Ledger `invoices`; WMS `billing_reports` are charges, not invoices                                                                      | Ledger (DOM-06)                                                                                                                 | `ledger.invoices.id`; `source_ref` keys                           | AF-16, AF-32                                                        |
| Time punches and hours                | Crew `punches`; Pulse `time_punches`; Projects `time_entries`                                                                           | Crew is the single writer of worked time when on (RC-02, decided in ADR-025; Pulse fallback OR-92)                              | `source_ref` `crew:<person>:<day>:<class>`                        | AF-05, RC-02                                                        |
| Tasks                                 | Projects `pm.tasks`; CRM and WMS create them through pm-bridge                                                                          | Projects (DOM-03)                                                                                                               | `pm.tasks.id` (uuid)                                              | None                                                                |
| CRM project boards                    | CRM board rows of kind `projects`                                                                                                       | Projects; CRM boards link to a project                                                                                          | `crm.items.id` (uuid)                                             | P-10                                                                |
| Payment terms                         | `ledger.terms`; `pulse.clients.payment_terms_days`; CRM account text column                                                             | Ledger terms list; others read it                                                                                               | None                                                              | P-11                                                                |
| Wages and labor rates                 | Crew `person_wages` and class `wage_cents`; Pulse `labor_rates`                                                                         | Crew owns pay; Pulse owns loaded cost rates (SPEC 8.2 hand-off)                                                                 | `crew.labor_classes.pulse_labor_class_id`                         | P-7                                                                 |
| Carriers                              | `core.vendors` kind `carrier`; WMS `carrier_connections` per tenant                                                                     | Core vendor; WMS connection as extension                                                                                        | None                                                              | P-4                                                                 |
| Subscriptions and entitlements        | `core.entitlements` and the billing tables in `core`                                                                                    | Core platform service (RC-04)                                                                                                   | `(org_id, module)`                                                | AF-14                                                               |
| Record links                          | `core.record_links` plus four app link tables                                                                                           | One link mechanism in Core                                                                                                      | Text ids, no FK                                                   | AF-12, AF-13                                                        |

**DB-02 (one canonical identifier per entity)** is covered by the cross-app key column above and the "Id and
cross-app key" line of each record below. It is not met today: one uuid owned by one table serves as the key for
organizations and users, vendors (WMS vendors excepted), projects, tasks, jobs, deals and invoices; customers carry a
core uuid, an equal WMS text id and a code used as a key; products a core uuid and a WMS text id; people a Crew uuid,
`core.user.id` and a WMS text id; facilities three ids joined by text; contacts, addresses, units, services,
departments and documents have no cross-app key; work orders, WMS orders and record links use text ids (AF-13). The
compliance matrix keeps DB-02 INCONSISTENT. The target is the core id per master entity, ids kept, in the RC-03 order
(section 4), built in T-10.

### 2.2 Entity records

#### Organizations, users and members (ME-01)

- **Owner today:** Core: `core.organization` (`packages/db/src/schema/core/auth.ts:100`), `core.user` (`auth.ts:16`), `core.member` (`auth.ts:149`); each warehouse org's schema is registered in `core.wms_tenants` (`packages/db/src/schema/core/wms-tenants.ts:14`)
- **Target owner:** Core identity and tenancy (CORE-01, CORE-02)
- **Permitted writers:** Today: Better Auth through `createAuth` in every app; Portal sign-up creates orgs with `auth.api.createOrganization` (`apps/portal/src/server/signup-actions.ts:170`); CRM onboarding inserts `core.organization` and `core.member` directly (`apps/crm/src/server/services/onboarding.ts:178-212`); WMS inserts the platform org (`apps/wms/src/server/auth/credentials.ts:113`), `core.user` and `core.member` (`credentials.ts:276-358`) and copies name and email edits (`credentials.ts:398-411`). Target: Better Auth and one Core identity service only
- **Consumers:** Every app, direct, through the shared session. App roles live in app tables: `pulse.member_roles` (`apps/pulse/src/server/db/schema/setup.ts:73`), `crew.member_roles` (`apps/crew/src/server/db/schema/setup.ts:30`), `ledger.member_roles` (`apps/ledger/src/server/db/schema/setup.ts:61`), `pm.project_members` (`apps/projects/src/server/db/schema/projects.ts:106`)
- **Id and cross-app key:** uuid (`auth.ts:101-103`, `auth.ts:152-154`). App schemas reference `core.organization` with `ON DELETE CASCADE` (for example `apps/crew/drizzle/0000_crew_init.sql:22`). WMS also keeps `wms.users` with text uuid ids (`apps/wms/src/server/db/schema/identity.ts:17`)
- **Validation:** Org slug unique (`auth.ts:105`). The org metadata guard runs only on Better Auth's create and update paths (`packages/auth/src/org-metadata-guard.ts:27`), so the CRM and WMS direct inserts skip it
- **Lifecycle:** Create through the three paths above. Deleting an org cascades into app tables. Member rows cascade with the user or org (`auth.ts:155-160`). No archive of an org (unverified)
- **History and audit:** No org or membership history in Core. Sign-in auditing only through WMS (AF-09); token events in `core.api_token_events` (`packages/db/src/schema/core/api-tokens.ts:72`)
- **Gaps:** Three org creation paths (P-5); multi-role read four ways (AF-11); sign-in audit only in WMS (AF-09)

#### Customers (ME-02)

- **Owner today:** Contested. The table is `core.customers` (`packages/db/src/schema/core/customers.ts:9`), but two apps write it as if they owned it: WMS by write-through from `wms.clients` (`apps/wms/src/server/repositories/core-sync.ts:45-76`) and Ledger directly (`apps/ledger/src/server/domain/customers.ts:245`, `:292`). WMS reads and edits only its own `wms.clients` (`core-sync.ts:6-13`; `apps/wms/src/server/db/schema/org.ts:51`)
- **Target owner:** Core (ME-02, B 2, B 3), with one write service that holds the validation. App fields live in extensions keyed by the core id: `ledger.customer_profiles` already is one (`apps/ledger/src/server/db/schema/setup.ts:148-170`); `wms.clients` operational columns, the CRM account and `pulse.clients` become extensions
- **Permitted writers:** Today: WMS `createClient`, `updateClient`, `updateClientSettings`, `setClientStatus`, `deleteClients` (`apps/wms/src/server/repositories/clients.ts:424-633`) through `syncClientToCore` and `removeClientFromCore` (`core-sync.ts:45-81`); Ledger `insertCustomer` and `saveCustomer` (`customers.ts:236-317`), reached from the customer form, "Add from CRM" (`apps/ledger/src/server/domain/crm-accounts.ts:216-235`) and the QuickBooks sync (`apps/ledger/src/server/domain/sync-remote.ts:533`). Target: the Core customer service only; WMS, Ledger, CRM and Portal call it for identity fields and write only their own extension
- **Consumers:** Ledger, direct (`customers.ts:90-93`) and through `@kitstak/ledger-bridge` (`packages/ledger-bridge/src/reads.ts:93`); CRM, direct join through `crm.customer_links` (`apps/crm/src/server/services/wms-link.ts:109-114`); Projects, pointer `pm.projects.crm_customer_id` (`apps/projects/src/server/db/schema/projects.ts:69`, FK `ON DELETE SET NULL` in `apps/projects/drizzle/0000_pm_init.sql:82`) and `@kitstak/pm-bridge` (`packages/pm-bridge/src/programs.ts:263`); Pulse, copy `pulse.clients` with pointer `core_customer_id` (`apps/pulse/src/server/db/schema/setup.ts:94-110`, FK `SET NULL` in `apps/pulse/drizzle/0000_pulse_init.sql:110`), matched three ways (`apps/pulse/src/server/domain/catalog.ts:332-345`); Portal search, direct (`apps/portal/src/server/search/sources/ledger.ts:34-42`)
- **Id and cross-app key:** uuid (`customers.ts:12`). A WMS client's text id is the same value as its core id (`core-sync.ts:15-17`). The code is also used as a key: "other apps key on it" (`customers.ts:263-264`). Ledger tables reference it with no delete action, so a referenced row cannot be deleted (`apps/ledger/drizzle/0000_ledger_init.sql:159`, `:216`)
- **Validation:** Core: code and name required, unique `(org_id, code)` and case sensitive (`customers.ts:15-16`, `:38`). Ledger: code and name required (`customers.ts:161-162`), code or name may not match a live core row in any case (`customers.ts:187-206`), code never changes (`customers.ts:283-288`). WMS: code unique in any case but checked against `wms.clients` only (`clients.ts:364-375`), code never changes (`clients.ts:463-466`), contact name, email and phone required in WMS (`org.ts:57-59`) but saved as empty text when absent (`clients.ts:406-408`) and sent to core as null (`core-sync.ts:30-34`). Three writers, three rule sets
- **Lifecycle:** Create: WMS, Ledger, Ledger from CRM, Ledger from QuickBooks. Status Active or Inactive (`customers.ts:26`; WMS `setClientStatus`, `clients.ts:522-554`). Delete: WMS hard-deletes the core row (`core-sync.ts:79-80`), which cascades to `core.items` and `crm.customer_links` (`packages/db/drizzle/0000_core_init.sql:60-61`, `:107-108`) and nulls Projects and Pulse pointers; it fails with a raw FK error when Ledger has a profile for the customer, because `clientDeleteBlocker` does not check Ledger (`clients.ts:577-602`; `apps/ledger/drizzle/0000_ledger_init.sql:159`; P-9). F-106 changes this to an archive in core. Ledger has no archive or delete (`customers.ts:124-336`, P-6). Restore: none (ADR-009 moves it to T-10)
- **History and audit:** Core row: `created_by`, `updated_by`, `version`, `deleted_at` (`packages/db/src/schema/_shared.ts:48-55`), no change history. WMS writes its change log on create, update and delete (`clients.ts:442`, `:477`, `:632`); Ledger writes activity with before and after (`customers.ts:252-258`, `:297-316`). Ledger copies the name and available billing details at issue (V-032).
- **Gaps:** Two writers, last writer wins (AF-02); hard delete cascade (AF-03); CRM link without a unique index (AF-12); text link ids (AF-13); historical invoice address reconstruction (V-032); Projects link without org check (AF-33); a customer made outside WMS never appears in WMS, and typing it again fails (P-1); WMS delete fails on Ledger customers (P-9); no Ledger archive (P-6); WMS-only fields `billing_plan` and `settings` sit on the master row (`customers.ts:23-30`)

#### Companies and accounts (CRM)

- **Owner today:** CRM: rows of `crm.items` (`apps/crm/src/server/db/schema/boards.ts:145`) on a board of kind `accounts` (`apps/crm/src/server/db/schema/_shared.ts:61-69`). Leads are a separate board kind
- **Target owner:** CRM owns relationships (DOM-02) as an extension of a core customer. Every account gets a core customer id; whether a prospect gets one at creation or when won is decided in T-10
- **Permitted writers:** CRM only for the board row. The link table `crm.customer_links` (`packages/db/src/schema/core/links.ts:12-25`) is written by CRM (`wms-link.ts:136-161`), WMS (`apps/wms/src/server/crm/accounts.ts:210-213`) and Ledger (`crm-accounts.ts:239-241`, run as system because the crm schema has no Ledger policy, `crm-accounts.ts:12-13`)
- **Consumers:** WMS, Ledger, Projects, Pulse, Crew and Portal read `crm.items` directly (for example `apps/wms/src/server/crm/accounts.ts:124-140`, `apps/pulse/src/features/clients/server/sibling-links.ts`, `apps/portal/src/server/search/sources/crm.ts`); deal facts through the shared reader `packages/db/src/crm-deal-facts.ts:1-10`. Ledger and Pulse also keep a pointer `crm_account_item_id` (`apps/ledger/src/server/db/schema/setup.ts:162`; `apps/pulse/src/server/db/schema/setup.ts:108`)
- **Id and cross-app key:** uuid `crm.items.id`; mapped to a customer by `crm.customer_links (core_customer_id, item_id)` with primary key on the pair only (`links.ts:24`)
- **Validation:** CRM cell validation per column type (`apps/crm/src/server/services/cell-validation.ts`, unverified for accounts)
- **Lifecycle:** Archive and soft delete on the row (`boards.ts:163-164`). The link cascades when the core customer is deleted (`0000_core_init.sql:107-108`)
- **History and audit:** `crm.activity_log` (`apps/crm/src/server/db/schema/collaboration.ts:126`), `crm.audit_log` (`apps/crm/src/server/db/schema/platform.ts:84`)
- **Gaps:** One account can link to several customers and the rule is held by three writers (AF-12); other apps read CRM tables directly (AF-17)

#### Contacts (ME-04)

- **Owner today:** CRM board rows of kind `contacts` (`apps/crm/src/server/db/schema/_shared.ts:61-69`). Contact fields are also copied onto `core.customers` (`customers.ts:18-19`), `ledger.customer_profiles` (`setup.ts:153-154`), `pulse.clients` (`apps/pulse/src/server/db/schema/setup.ts:99-101`) and `wms.clients` (`org.ts:57-59`). WMS `customers` are a client's end consumers, not platform customers (`org.ts:99-114`)
- **Target owner:** Core contacts linked to customers and vendors (ME-04); CRM extends them with interactions
- **Permitted writers:** Today: CRM for contact rows; each app for its copied fields. Target: Core contact service; CRM, Ledger (billing contacts) and WMS call it
- **Consumers:** Ledger reads CRM contact emails directly for billing (`crm-accounts.ts:3-5`); Portal search (`apps/portal/src/server/search/sources/crm.ts`)
- **Id and cross-app key:** `crm.items.id` (uuid); no cross-app key
- **Validation:** Checked on `origin/main` (`51ca1c85`). A contact is a generic CRM board row with no contact-specific rule: the name is required (`apps/crm/src/server/services/contracts/item-inputs.ts:9`); each value is checked by its column type, for example an email value must be an email address (`apps/crm/src/server/db/schema/cell-values.ts:113-115`; `apps/crm/src/server/services/cell-validation.ts:39-118`), and people, files and connected items must belong to the org (`cell-validation.ts:195`, called from `apps/crm/src/server/services/items.ts:182`, `:258`). No field is required besides the name and nothing is unique: duplicates are found afterwards by a scan on the same email, or the same name with the same account or email domain (`apps/crm/src/server/services/crm-model.ts:527-560`), and merged by a person (`apps/crm/src/server/services/crm-duplicates.ts:227`). None shared with the contact fields copied into other apps
- **Lifecycle:** CRM archive and soft delete (`boards.ts:163-164`)
- **History and audit:** `crm.activity_log` (`collaboration.ts:126`)
- **Gaps:** No core contact; four copies with no link. Naming hazard: `wms.customers` are not customers in the ME-02 sense

#### Vendors (ME-03)

- **Owner today:** Core: `core.vendors` (`packages/db/src/schema/core/vendors.ts:31`). Extensions: `ledger.vendor_profiles` (`apps/ledger/src/server/db/schema/setup.ts:172-192`), Crew agency links (`apps/crew/src/server/db/schema/people.ts:83`). WMS keeps its own per-client vendors with no link (`org.ts:116-130`), used by purchase orders (`apps/wms/src/server/db/schema/inbound.ts:21`, `:30`)
- **Target owner:** Core, one write service (ME-03)
- **Permitted writers:** Today: Crew (`apps/crew/src/server/domain/vendors.ts:29-90`, `apps/crew/src/server/domain/agencies.ts:352-432`) and Ledger (`apps/ledger/src/server/domain/vendors.ts:207`, `:276`; QuickBooks refs at `apps/ledger/src/server/domain/sync-core.ts:327`). Target: the Core vendor service; each app adds its own kind and writes its own profile; WMS links its vendors
- **Consumers:** Crew and Ledger, direct with FKs (`apps/crew/drizzle/0000_crew_init.sql:160`, `ON DELETE RESTRICT`; `apps/ledger/drizzle/0000_ledger_init.sql:180`)
- **Id and cross-app key:** uuid; `external_refs` for outside systems (`vendors.ts:47`)
- **Validation:** One live vendor per name in any case (`vendors.ts:55-57`); kinds from a fixed list (`vendors.ts:11-19`). Crew merges into a live vendor of the same name and adds its kind (`apps/crew/src/server/domain/vendors.ts:1-5`, `:37-70`). Ledger keeps the kinds it added and asks `confirmRemoveKinds` before dropping a kind another app added (`apps/ledger/src/server/domain/vendors.ts:253-273`)
- **Lifecycle:** Archive (`vendors.ts:51`; Ledger `setVendorArchivedAction`, `apps/ledger/src/server/actions/parties.ts:40`), soft delete. Ledger restores an archived vendor when no live vendor took its name (`apps/ledger/src/server/domain/vendors.ts:365`). Ledger asks `confirmCrew` before archiving a temp agency (`vendors.ts:345`); Crew's agency archive refuses unless Crew is the vendor's only user (kinds `{temp_agency}`) and nobody active is from the agency (`agencies.ts:411-428`), but it archives the shared row without a version bump (`agencies.ts:429-432`)
- **History and audit:** Core stamps; Crew activity `vendor.created` and `vendor.kind_added` (`apps/crew/src/server/domain/vendors.ts:62-68`, `:83-88`); Ledger activity `vendor.updated`, `vendor.archived`, `vendor.restored` (`apps/ledger/src/server/domain/vendors.ts:282`, `:383`)
- **Gaps:** Two write paths with different code and different archive rules (P-4); WMS vendors and carrier connections unlinked (ME-03 PARTIALLY IMPLEMENTED)

#### Products and items (ME-06)

- **Owner today:** WMS: `products` in each tenant schema (`apps/wms/src/server/db/schema/catalog.ts:42`), mirrored as identity only to `core.items` (`core-sync.ts:89-138`; `packages/db/src/schema/core/items.ts:11-38`). Separate catalogs: `pulse.items` (`apps/pulse/src/server/db/schema/setup.ts:158-170`) and `ledger.items` (`apps/ledger/src/server/db/schema/setup.ts:98-111`)
- **Target owner:** Core product master at org level (ME-06); WMS keeps its roughly 60 operational columns as an extension; Ledger items stay Ledger's sales items mapped to a product or service
- **Permitted writers:** Today: only WMS writes `core.items` (`core-sync.ts:116-143`). Target: the Core product service; WMS writes the warehouse extension
- **Consumers:** Projects program variants cache the kit link (`apps/projects/src/server/db/schema/programs.ts:197-199`); `uses_kit` edges in `core.record_links` (`packages/db/src/schema/core/record-links.ts:54`, `:69`); CRM `core_item_links` (`links.ts:28-38`); Crew skills pointer (`apps/crew/src/server/db/schema/skills.ts:40`); Pulse pointers `core_item_id`, `wms_product_id` (`setup.ts:167-168`)
- **Id and cross-app key:** `core.items.id` uuid; `wms.products.core_item_id` (`catalog.ts:51`); WMS product id is text
- **Validation:** WMS unique `(client_id, sku)` (`catalog.ts:117`); core unique `(org_id, customer_id, sku)` (`items.ts:37`); `customer_id` required (`items.ts:16-18`)
- **Lifecycle:** Status Active or Inactive (`items.ts:24`). Deleting a WMS product deletes the core row (`core-sync.ts:141-144`), cascading CRM item links (`0000_core_init.sql:116-117`); deleting the customer cascades all its items (`items.ts:18`)
- **History and audit:** WMS change log (`apps/wms/src/server/db/schema/platform.ts:68`); core stamps only
- **Gaps:** A product can exist in core only under a WMS client (P-2); cascades (AF-03); text pointers (AF-13); three unlinked catalogs

#### Employees, people and members (ME-05)

- **Owner today:** Crew: `crew.people` (`apps/crew/src/server/db/schema/people.ts:5-38`) is the workforce record, with pointers to `core.user` (`people.ts:22`) and a text WMS user id (`people.ts:23`). Sign-in identity is `core.user`. WMS keeps `wms.users` per tenant (`identity.ts:17`) and `wms.user_profiles` (`packages/db/src/schema/core/wms-profiles.ts:12`). Pulse punches copy a code and name (`apps/pulse/src/server/db/schema/streams.ts:80-81`)
- **Target owner:** Core person record (ME-05); Crew owns workforce data (pay, schedule, attendance) as its extension (DOM-05); WMS keeps a basic directory only as the standalone fallback (B 9, `BRIEF.md:358`)
- **Permitted writers:** Today: only Crew writes `crew.people`; WMS and Better Auth write `core.user` (P-5). Target: Core person service; Crew writes its extension
- **Consumers:** WMS, through `@kitstak/crew-bridge` `getPeopleForWmsUsers` (`packages/crew-bridge/src/people.ts:50`); Pulse, through `listApprovedHours` (`packages/crew-bridge/src/hours.ts:68`) into copied punches; Projects, user ids in `pm.project_members` (`projects.ts:112`)
- **Id and cross-app key:** Crew person uuid; `core.user.id`; WMS user id as text. Pulse matches by the Crew number in `employee_code` (`apps/pulse/src/server/domain/sync-crew.ts:7`)
- **Validation:** Checked on `origin/main` (`51ca1c85`), Crew only, in `cleanPerson` (`apps/crew/src/server/domain/people.ts:571-707`): first and last name required; kind, status and language from fixed lists; dates must be real and the end date not before the start; an ended person needs an end date; only temps come from an agency; the email is lowered and its shape checked (`:578-602`). The home site, the usual area (at that site), labor class, lead (not the person, not ended) and agency (a `temp_agency` vendor) must be open rows of the same org, and a linked login must be a member of the org (`:604-684`). The number is unique per org in any case among live people (`apps/crew/drizzle/0000_crew_init.sql:493`) and made from the temp prefix when not typed (`people.ts:517-538`). A new active person must fit the people the plan pays for (`people.ts:1005-1006`). None shared with `wms.users` or `core.user`
- **Lifecycle:** Status, end date and soft delete (`people.ts:12`, `:21`, `:36`); a deleted user nulls `crew.people.user_id` (`apps/crew/drizzle/0000_crew_init.sql:164`)
- **History and audit:** `crew.activity` (`apps/crew/src/server/db/schema/control.ts:22`)
- **Gaps:** No core person (ME-05 MISSING); three people models joined by text pointers

#### Facilities, warehouses and sites (ME-07)

- **Owner today:** None shared. WMS `warehouses` per tenant (`org.ts:15-49`); `crew.sites` (`apps/crew/src/server/db/schema/setup.ts:48-67`) with pointers `pulse_site_id` and `wms_warehouse_id` (`setup.ts:60-61`); `pulse.sites` (`apps/pulse/src/server/db/schema/setup.ts:82-92`) with `wms_warehouse_id` (`setup.ts:88`)
- **Target owner:** Core facilities (ME-07, RC-03); WMS, Crew and Pulse keep their settings as extensions
- **Permitted writers:** Today: each app writes its own table. Target: Core facility service; apps write extensions
- **Consumers:** Pulse maps Crew sites by the Crew pointer, else by the same code (`sync-crew.ts:16-17`)
- **Id and cross-app key:** WMS text uuid; Crew and Pulse uuid; text pointers with no FK
- **Validation:** WMS warehouse code unique per tenant (`org.ts:48`); others (unverified)
- **Lifecycle:** WMS `is_active` (`org.ts:45`); Crew and Pulse archive and soft delete (`apps/crew/src/server/db/schema/setup.ts:64-66`; `apps/pulse/src/server/db/schema/setup.ts:90-91`)
- **History and audit:** Per app
- **Gaps:** No core facility; pointers by code or text id (P-8)

#### Addresses (ME-08)

- **Owner today:** None shared. WMS `addresses` for clients, end customers, vendors, retailers and warehouses (`org.ts:72-97`; owner types `apps/wms/src/lib/enums.ts:295`) plus warehouse columns (`org.ts:21-28`) and inline ship-to on each order (`apps/wms/src/server/db/schema/outbound.ts:37-40`); jsonb on `core.vendors` (`vendors.ts:44`), `crew.sites` (`setup.ts:54`), `ledger.customer_profiles.billing_address` (`setup.ts:155`) and `ledger.vendor_profiles.remit_address` (`setup.ts:183`). CRM stores an address as a `location` cell value, one free-text string with optional coordinates (`apps/crm/src/server/db/schema/cell-values.ts:140-146`; column type `apps/crm/src/server/db/schema/column-types.ts:438-446`); the default accounts board has no location column (`apps/crm/src/server/services/templates/crm.ts:166-230`)
- **Target owner:** Core addresses linked to customers, vendors, contacts and facilities (ME-08). Issued documents keep their own snapshot (DB-09, `BRIEF.md:336`)
- **Permitted writers:** Today: each app. Target: Core address service; documents copy at issue
- **Consumers:** Ledger reads its own copy for invoices (AF-32)
- **Id and cross-app key:** None
- **Validation:** WMS requires line 1, city, postal code, country (`org.ts:83-88`); Ledger trims parts (`customers.ts:177-185`); none shared
- **Lifecycle:** Per owner row
- **History and audit:** Per app
- **Gaps:** No core address; missing historical addresses cannot be reconstructed (V-032)

#### Units of measure (ME-09)

- **Owner today:** None. Free text: `core.items.uom` default `Each` (`items.ts:22`), WMS `products.uom` default `Each` (`catalog.ts:55`), `pulse.items.uom` default `each` (`apps/pulse/src/server/db/schema/setup.ts:162`), `ledger.items.unit_label` (`apps/ledger/src/server/db/schema/setup.ts:103`), `pulse.jobs.unit_label` (`apps/pulse/src/server/db/schema/jobs.ts:20`). WMS pack types per product (`catalog.ts:120`)
- **Target owner:** Core list of units; apps store the unit's id or code
- **Permitted writers:** Target: Core configuration
- **Consumers:** All catalogs
- **Id and cross-app key:** Text, and the case differs (`Each` against `each`)
- **Validation:** None shared
- **Lifecycle:** Not applicable today
- **History and audit:** None
- **Gaps:** P-7

#### Services (ME-10)

- **Owner today:** Core: the catalog entry of kind `service` in `core.catalog_entries` (Core 0031). Price, cost and billing setup stay in the app that sets them: `pulse.vas_services`, WMS `vas_operations`, Ledger `items`
- **Target owner:** Core (ADR-028, accepted by the owner on December 14, 2026, which replaces the earlier "stay where they are" of OR-94 for this entity)
- **Permitted writers:** The entry: only `writeCatalog` (`packages/db/src/catalog.ts`), for an owner or admin of the organization, from the Portal catalog page. The binding: only `setNativeCode` (`packages/db/src/native-catalog.ts`), called by Pulse inside its own authorized service save (`apps/pulse/src/server/domain/catalog.ts`). `master-writers.test.ts` fails on any other writer of the three catalog tables
- **Consumers:** Pulse reads and sets the service code of a `vas_services` row. Ledger maps WMS operations and Pulse services to its items through `ledger.source_mappings` text keys, and the CRM and Projects have no service field, so the three consumers `TARGET.md` names do not read the code yet
- **Id and cross-app key:** `core.catalog_entries.id` (uuid) and the code, unique per organization and kind. `core.catalog_bindings` (organization, kind, native id) points a Pulse service at a code
- **Validation:** Central, in `writeCatalog`: the code is trimmed and upper cased and must match `^[A-Z0-9][A-Z0-9_.-]{0,63}$`, the name is 1 to 160 characters, and the pair (organization, kind, code) is unique. A binding must name a code of the same organization and kind, and a trigger refuses a new binding to an archived code (Core 0033)
- **Lifecycle:** Archive and restore only; `writeCatalog` never deletes. An archived code stays reserved, restores under the same id, and keeps the bindings it had. Every save carries the version it read, and a stale version is refused (`Catalog version conflict`)
- **History and audit:** `core.catalog_history` gets one row per save with the version, the actor, the name and the archived flag. The binding row holds who set it and when. Pulse writes a `service.updated` activity line on the save, which does not name the old and new code
- **Gaps:** CRM, Projects and Ledger do not bind. Pulse services with no code need a person's choice (OR-106; the read only audit is `deploy/data-fixes/2026-12-23-t10-catalog-coverage-audit.sql`)

#### Departments (ME-11)

- **Owner today:** Core: the catalog entry of kind `department`. Crew keeps the workforce record and binds a person to a department code. Labor classes stay twice, in Crew and Pulse (P-7)
- **Target owner:** Core (ADR-028, accepted by the owner on December 14, 2026, which replaces the earlier "stay where they are" of OR-94 for this entity)
- **Permitted writers:** The entry: only `writeCatalog`, as for services. The binding: only `setNativeCode`, called by Crew inside its person save under `person:manage` (`apps/crew/src/server/domain/people.ts`)
- **Consumers:** Crew reads and sets a person's department code. Projects, Pulse and Ledger, which `TARGET.md` also names, do not read it yet
- **Id and cross-app key:** `core.catalog_entries.id` (uuid) and the code. `core.catalog_bindings` points a Crew person at a code. Labor classes still link by `crew.labor_classes.pulse_labor_class_id`, else the same code
- **Validation:** Central, in `writeCatalog`: the code is trimmed and upper cased and must match `^[A-Z0-9][A-Z0-9_.-]{0,63}$`, the name is 1 to 160 characters, and the pair (organization, kind, code) is unique. A binding must name a code of the same organization and kind, and a trigger refuses a new binding to an archived code (Core 0033)
- **Lifecycle:** Archive and restore only; `writeCatalog` never deletes. An archived code stays reserved, restores under the same id, and keeps the bindings it had. Every save carries the version it read, and a stale version is refused (`Catalog version conflict`)
- **History and audit:** `core.catalog_history` gets one row per save with the version, the actor, the name and the archived flag. The binding row holds who set it and when. Crew logs each department change of a person with the old and new code (F-150)
- **Gaps:** Projects, Pulse and Ledger do not bind. Crew people with no department code need a person's choice (OR-106). P-7

#### Documents (ME-12)

- **Owner today:** Core for the document reference: the catalog entry of kind `document`. The file and its content stay in the app that stored it: `crm.files`, WMS `files` and `attachments`, `pm.attachments`, `crew.attachments`, `ledger.attachments`. Pulse stores no files. ADR-028 keeps document content in the source app
- **Target owner:** Core (ADR-028, accepted by the owner on December 14, 2026, which replaces the earlier "stay where they are" of OR-94 for this entity)
- **Permitted writers:** The entry: only `writeCatalog`, as for services. The binding: only `setNativeCode`, called by Projects in `linkDocument` (`apps/projects/src/server/domain/attachments.ts`), which refuses a guest
- **Consumers:** Projects reads and sets the document code of an attachment. The CRM, the WMS, Crew and Ledger keep their files with no document code
- **Id and cross-app key:** `core.catalog_entries.id` (uuid) and the code. `core.catalog_bindings` points a Projects attachment at a code
- **Validation:** Central, in `writeCatalog`: the code is trimmed and upper cased and must match `^[A-Z0-9][A-Z0-9_.-]{0,63}$`, the name is 1 to 160 characters, and the pair (organization, kind, code) is unique. A binding must name a code of the same organization and kind, and a trigger refuses a new binding to an archived code (Core 0033)
- **Lifecycle:** Archive and restore only; `writeCatalog` never deletes. An archived code stays reserved, restores under the same id, and keeps the bindings it had. Every save carries the version it read, and a stale version is refused (`Catalog version conflict`)
- **History and audit:** `core.catalog_history` gets one row per save with the version, the actor, the name and the archived flag. Projects writes one activity row when an attachment's document code changes
- **Gaps:** Only Projects binds. Attachments with no code need a person's choice (OR-106). The shared file store `core.document_files` (`@kitstak/documents`, Core 0067) is CORE-16 and holds no file until an app moves to it; whether ME-12 also waits for that is OR-134. This record takes the ADR-028 reading: ME-12 is the document reference

#### Projects and programs

- **Owner today:** Projects: `pm.projects` (`apps/projects/src/server/db/schema/projects.ts:45-104`); a program is a project of kind `program` (`projects.ts:53-54`)
- **Target owner:** Projects (DOM-03)
- **Permitted writers:** Projects; CRM and WMS create tasks and links through `@kitstak/pm-bridge` (`packages/pm-bridge/src/write.ts:143`, `:291`, `:332`). Target: the same, as commands of the owner's package
- **Consumers:** CRM and WMS, bridge (`packages/pm-bridge/src/index.ts:1-12`); Crew, planned builds through pm-bridge (`index.ts:7`); Ledger, `program_billing` (`apps/ledger/src/server/db/schema/setup.ts:194-197`) and the event `pm_program_changed` (`books.ts:228`); Pulse, `bills_to` links one program to one job (`record-links.ts:50`, `:60-67`)
- **Id and cross-app key:** uuid; customer pointer `crm_customer_id`, CRM pointer `crm_item_id`, WMS reference as jsonb (`projects.ts:69-72`)
- **Validation:** Key unique per org among live projects (`projects.ts:51-52`, `:92-93`). `updateProject` sets the customer with no org or archive check (AF-33, F-107 in review)
- **Lifecycle:** Status, archive, soft delete (`projects.ts:58`, `:84`, `:88`)
- **History and audit:** `pm.activity` (`apps/projects/src/server/db/schema/collaboration.ts:74`)
- **Gaps:** AF-33; event loss on crash (AF-04, F-115 in review); text link ids (AF-13)

#### Jobs (Pulse)

- **Owner today:** Pulse: `pulse.jobs` (`apps/pulse/src/server/db/schema/jobs.ts:10-49`), with client and site from Pulse's own copies (`jobs.ts:14`, `:16`)
- **Target owner:** Pulse, as the job performance and costing record (OR-90, decided 2026-12-11). WMS owns production execution; with both apps on the job links to the WMS work order that executes it, keeping the job id that Ledger lines and Crew punches point at. Posted accounting stays in Ledger (OR-96)
- **Permitted writers:** Pulse; the program sync keeps `program_job` (`jobs.ts:42-43`)
- **Consumers:** Ledger invoice lines (`apps/ledger/src/server/db/schema/receivables.ts:56`); Crew punches carry a job id (`apps/crew/src/server/db/schema/clock.ts:40`); CRM, WMS, Projects and Portal through `@kitstak/pulse-bridge` (`packages/pulse-bridge/src/index.ts:1-17`); `pulse.job_links` to other records (`jobs.ts:101-113`)
- **Id and cross-app key:** uuid; job number per org (`jobs.ts:12`)
- **Validation:** Checked on `origin/main` (`51ca1c85`), Pulse only (`apps/pulse/src/server/domain/jobs.ts`): name required (`:939`); the client is found by id or found or made by name, and the job type and site resolve in the org (`:941-945`); the due date may not be before the start date, on create and update (`:950-953`, `:1214-1216`); the owner must be a member of the org (`:918-930`). The number is unique per org in any case among live jobs (`apps/pulse/drizzle/0000_pulse_init.sql:1080`), the next free one when not typed (`jobs.ts:735-753`), and a restore is refused when another job took it (`:1601`). Status moves follow a fixed table (`:1306-1312`, `:1330`); completing or reopening a fixed price job is refused in a closed month (`:1335-1344`); an active job cannot be archived (`:1523-1524`); a job that a Projects program or build bills to refuses a pricing model other than per unit, price edits and delete (`:1252-1254`, `:1553-1554`, `:1669`)
- **Lifecycle:** Status, archive (`jobs.ts:18`, `:47`), soft delete (`apps/pulse/src/server/db/schema/_shared.ts:70`)
- **History and audit:** `pulse.activity` (`apps/pulse/src/server/db/schema/control.ts:145`); `version` (`_shared.ts:62`)
- **Gaps:** Crew hours reach Pulse with no job (AF-05, ADR-010); naming hazard: WMS `jobs` are warehouse work jobs (`apps/wms/src/server/db/schema/work.ts:59`)

#### Work orders and kit components

- **Owner today:** WMS: `work_orders` (`apps/wms/src/server/db/schema/kitting.ts:9`) and `kit_components` (`catalog.ts:163-177`) in each tenant schema. Projects plans builds (`apps/projects/src/server/db/schema/programs.ts:432`)
- **Target owner:** WMS owns the kitting work order and the kit recipe it builds; Projects owns production planning and asks WMS for work orders (RC-01, decided in ADR-025)
- **Permitted writers:** WMS. Target: WMS, on its own screens and on a Projects command
- **Consumers:** Projects, direct reads of the tenant schema (`apps/projects/src/server/integrations/wms.ts:1-6`, `:38`); Pulse, direct and through links (`apps/wms/src/server/pulse/bridge.ts:154`, `:269`); links in `pm.integration_links` (`apps/projects/src/lib/constants.ts:60-70`), `pulse.job_links` and `core.record_links` (`packages/db/src/record-links.ts:30-45`)
- **Id and cross-app key:** Text uuid; work order code
- **Validation:** WMS enums and FKs to warehouse, client and kit product (`kitting.ts:14-30`)
- **Lifecycle:** Status with planned, actual and cancelled times (`kitting.ts:33-40`)
- **History and audit:** WMS change log
- **Gaps:** RC-01; five overlapping link mechanisms (CURRENT_STATE section 4); text ids with no FK (AF-13)

#### Quotes and estimates

- **Owner today:** Ledger: `estimates` with lines and public links (`receivables.ts:263-321`), statuses draft, sent, accepted, declined, invoiced (`receivables.ts:266-269`). Pulse: `quote_scenarios`, pricing models with a CRM deal pointer (`apps/pulse/src/server/db/schema/control.ts:171-184`, `:180`). CRM: no quote board kind (`apps/crm/src/server/db/schema/_shared.ts:61-69`)
- **Target owner:** CRM owns a thin quote record (deal, status, approval); the Ledger estimate is its priced extension when Ledger is on; Pulse scenarios are pricing models (RC-06, decided in ADR-025, OR-95)
- **Permitted writers:** Ledger for estimates; Pulse for scenarios. Target: CRM for the quote record; Ledger for the priced estimate, made on a CRM request through a Ledger bridge command
- **Consumers:** None outside the owner today (unverified for Portal search)
- **Id and cross-app key:** uuid; estimate links to its invoice (`receivables.ts:287`)
- **Validation:** Ledger domain
- **Lifecycle:** As above; soft delete (`receivables.ts:289`)
- **History and audit:** `ledger.activity` (`books.ts:136`)
- **Gaps:** RC-06; the quote gap in the end-to-end flow (AF-22, B-05); an estimate needs a core customer (`customer_id` not null, `receivables.ts:270`), so a prospect cannot get one today

#### Opportunities (deals)

- **Owner today:** CRM board rows of kind `deals` (`_shared.ts:61-69`)
- **Target owner:** CRM (DOM-02)
- **Permitted writers:** CRM
- **Consumers:** Shared reader `packages/db/src/crm-deal-facts.ts:1-10` used by CRM, Projects and pm-bridge; pm-bridge deal won check (`packages/pm-bridge/src/index.ts:6`); Pulse scenario pointer (`control.ts:180`)
- **Id and cross-app key:** `crm.items.id` (uuid)
- **Validation:** Won rule shared through the programs engine (`crm-deal-facts.ts:4-7`)
- **Lifecycle:** CRM archive and soft delete
- **History and audit:** `crm.activity_log`
- **Gaps:** README says a won deal becomes the WMS order; it does not (AF-22); direct reads (AF-17)

#### Orders (shipment, purchase and return)

- **Owner today:** WMS per tenant: `shipment_orders` (`outbound.ts:23`), `purchase_orders` (`inbound.ts:10`), receipts (`inbound.ts:77`), `return_orders` (`apps/wms/src/server/db/schema/returns.ts:8`)
- **Target owner:** WMS (DOM-01)
- **Permitted writers:** WMS
- **Consumers:** Direct reads of tenant tables by Projects (`apps/projects/src/server/integrations/wms.ts`), Pulse (`apps/pulse/src/server/integrations/wms.ts`), Ledger (`apps/ledger/src/server/domain/wms-purchase-orders.ts:1-12`), Crew (`apps/crew/src/server/integrations/readers.ts`), CRM (`apps/crm/src/server/services/wms-activity.ts`) and Portal (`apps/portal/src/server/search/sources/wms.ts`)
- **Id and cross-app key:** Text uuid; order code. Ship-to name and address copied on each order (`outbound.ts:37-40`), which is the right snapshot
- **Validation:** WMS
- **Lifecycle:** WMS statuses
- **History and audit:** WMS change log and audit log (`platform.ts:68`; `identity.ts:259`)
- **Gaps:** No WMS read contract (P-3); no deal to order flow (AF-22)

#### Invoices

- **Owner today:** Ledger: `invoices` in whole cents (`receivables.ts:6-43`). WMS bills (`billing.ts:95-121`) are warehouse charges in float dollars (`billing.ts:110`) that Ledger drafts into invoices (`apps/ledger/src/server/domain/wms-bills.ts:1-17`). KitStak's own SaaS invoices are `core.billing_invoices` (`packages/db/src/schema/core/billing-tables.ts:180`), a separate thing
- **Target owner:** Ledger (DOM-06); WMS owns the bill as its source document
- **Permitted writers:** Ledger. WMS and others signal through `ledger.bridge_events` (`books.ts:220-240`)
- **Consumers:** CRM, Projects, Pulse and Portal through `@kitstak/ledger-bridge` (`packages/ledger-bridge/src/index.ts:1-14`)
- **Id and cross-app key:** uuid; `source_ref` per line and source (`receivables.ts:66`, `:69-77`), such as `wms:bill:<id>` (`wms-bills.ts:11-12`)
- **Validation:** Ledger domain; closed-month locks and posting (`receivables.ts:39`)
- **Lifecycle:** Draft, sent, void (`receivables.ts:10`, `:32-34`), soft delete (`:40`)
- **History and audit:** `ledger.activity`; immutable journal (`books.ts:18-34`)
- **Gaps:** Float money from WMS (AF-16); historical backfill uses current customer details (V-032)

#### Time punches and hours

- **Owner today:** Crew: `punches`, append only by trigger (`apps/crew/src/server/db/schema/clock.ts:29-57`), `week_approvals`, append only (`clock.ts:127-146`). Pulse: `time_punches` (`apps/pulse/src/server/db/schema/streams.ts:76-89`) from the Crew sync (`sync-crew.ts:1-21`, insert at `:198-199`), file import and manual entry (`apps/pulse/src/server/domain/punches.ts:613`), plus `paid_hours` (`streams.ts:66-74`). Projects: task timers in `pm.time_entries` (`apps/projects/src/server/db/schema/collaboration.ts:105-136`)
- **Target owner:** Crew is the single writer of worked time when Crew is on; Pulse keeps derived and imported rows; Projects timers are task effort, not payroll time (RC-02, decided in ADR-025, OR-92)
- **Permitted writers:** Today: Crew; Pulse (three paths); Projects. Target: Crew when on, Pulse's punch entry as the fallback while Crew is off (ADR-025, OR-92)
- **Consumers:** Pulse through `listApprovedHours` (`packages/crew-bridge/src/hours.ts:68`); Ledger through the event `crew_hours_approved` (`books.ts:226`)
- **Id and cross-app key:** uuid; Pulse `source_ref` `crew:<person_id>:<work_date>:<labor_class_id>` (`sync-crew.ts:6`)
- **Validation:** Crew trigger refuses changes (`clock.ts:29`); Pulse sync compares every field (`sync-crew.ts:15`); Pulse refuses edit, delete and restore of rows with source `crew` (`apps/pulse/src/server/domain/punches.ts:61-62`, `:644`, `:799`) and a typed or file punch never overwrites one (`punches.ts:686`)
- **Lifecycle:** A reopened Crew week soft-deletes its Pulse rows; closed Pulse months are never changed (`sync-crew.ts:12-14`)
- **History and audit:** Crew punch edits, append only (`clock.ts:58-59`); `crew.activity`; `pulse.activity`
- **Gaps:** No job on synced hours (AF-05, ADR-010); manual and file entry stay open while Crew is on; the Pulse kiosk captures labor as headcount times hours each per job (`apps/pulse/src/app/api/v1/kiosk/production/route.ts:14-15`) outside Crew; Projects timers unrelated to Crew

#### Record links

- **Owner today:** Core: `core.record_links` (`packages/db/src/schema/core/record-links.ts:15-72`), written through `@kitstak/db/record-links` (`packages/db/src/record-links.ts:324`, `:375`). Also `pm.integration_links` (`apps/projects/src/server/db/schema/integrations.ts:14-48`), `pulse.job_links` (`jobs.ts:101-113`), `crm.customer_links` and `crm.core_item_links` (`links.ts:12-38`), and single pointers such as `crm_account_item_id`
- **Target owner:** Core, one link mechanism with integrity (T-10)
- **Permitted writers:** Projects, Pulse and CRM through the helper; each app for its own link table
- **Consumers:** Projects, Pulse, CRM
- **Id and cross-app key:** Text ids (`record-links.ts:23`, `:25`), so no FK to the linked rows
- **Validation:** Fixed type and relation lists (`packages/db/src/record-links.ts:30-46`); edge direction rules (`packages/db/src/record-links.ts:156-170`); one-to-one rules as partial unique indexes (`packages/db/src/schema/core/record-links.ts:60-71`, copy at `packages/db/src/record-links.ts:83-90`)
- **Lifecycle:** Link rows cascade with the org (`record-links.ts:21`); nothing removes links to deleted records
- **History and audit:** `created_by` (`record-links.ts:36`)
- **Gaps:** AF-12, AF-13

#### Tasks

- **Owner today:** Projects: `pm.tasks`. CRM and WMS create tasks, watchers, links and notifications through `@kitstak/pm-bridge` (`packages/pm-bridge/src/write.ts:216`, `:227`, `:101`, `:261`), called from `apps/crm/src/server/services/projects-bridge.ts` and `apps/wms/src/server/projects/bridge.ts`
- **Target owner:** Projects (DOM-03)
- **Permitted writers:** Projects; CRM and WMS only through pm-bridge. Target: the same, with the bridge as the owner's command package
- **Consumers:** CRM and WMS show linked tasks through the bridge
- **Id and cross-app key:** uuid; task number per project; the source record in `pm.integration_links` (`write.ts:101`)
- **Validation:** Projects rules re-applied inside the bridge (unverified in detail)
- **Lifecycle:** Projects statuses
- **History and audit:** `pm.activity` written by the bridge (`write.ts:133`)
- **Gaps:** None new; the bridge writes `pm` tables directly, so it must track Projects' rules

#### CRM project boards

- **Owner today:** CRM: boards of kind `projects` (`apps/crm/src/server/db/schema/_shared.ts:67`), made from templates such as "Customer onboarding" (`apps/crm/src/server/services/templates/crm.ts:460-470`)
- **Target owner:** Projects owns projects (DOM-03). A CRM board of kind `projects` stays a lightweight tracker inside CRM and links to a `pm.projects` row when Projects is on
- **Permitted writers:** CRM
- **Consumers:** CRM only
- **Id and cross-app key:** `crm.items.id` (uuid); no link to `pm.projects`
- **Validation:** CRM column validation
- **Lifecycle:** CRM archive and soft delete
- **History and audit:** `crm.activity_log`
- **Gaps:** Two project records with no link (P-10)

#### Payment terms

- **Owner today:** Three places: `ledger.terms`, a list with kind, days and day of month (`apps/ledger/src/server/db/schema/setup.ts:122-130`); `pulse.clients.payment_terms_days` (`apps/pulse/src/server/db/schema/setup.ts:103`); a CRM account `payment_terms` text column, else a won deal's, which Ledger parses when it reads the account (`apps/ledger/src/server/domain/crm-accounts.ts:3-5`)
- **Target owner:** Ledger owns the terms list (DOM-06); the customer's default terms are part of the Ledger customer extension; CRM and Pulse read them
- **Permitted writers:** Today: each app. Target: Ledger
- **Consumers:** Ledger invoices; Pulse cash forecasts (unverified)
- **Id and cross-app key:** None; CRM text is parsed ("Net 30", "Due on receipt")
- **Validation:** Ledger list; free text in CRM; integer days in Pulse
- **Lifecycle:** Ledger `active` flag (`setup.ts:129`)
- **History and audit:** Per app
- **Gaps:** P-11

#### Wages and labor rates

- **Owner today:** Crew: `crew.person_wages`, dated hourly wages per person (`apps/crew/src/server/db/schema/people.ts:70-81`), and `crew.labor_classes.wage_cents`, a typed class wage for plan cost when Pulse is absent (`apps/crew/src/server/db/schema/setup.ts:117-118`). Pulse: `pulse.labor_rates`, dated loaded cost and bill rates per labor class and site (`apps/pulse/src/server/db/schema/setup.ts:140-156`)
- **Target owner:** Crew owns pay (DOM-05); Pulse owns loaded cost and bill rates as its costing model (DOM-04). The hand-off is designed: when Pulse is added it builds one rate per class from the last 8 weeks of Crew wages, stamps `person_wages.sent_to_pulse_at`, and Crew stops using its wages (`packages/crew-bridge/src/wages.ts:1-9`; `apps/pulse/src/server/integrations/crew.ts:66-69`)
- **Permitted writers:** Crew for wages; Pulse for rates; the one Crew write Pulse makes is the stamp, through the bridge
- **Consumers:** Pulse reads loaded rates through `getLoadedRate` only for people allowed to see wages (`packages/pulse-bridge/src/crew.ts:7`, `:77`)
- **Id and cross-app key:** Labor class pointer `crew.labor_classes.pulse_labor_class_id` (`setup.ts:116`)
- **Validation:** Pay rights checked in the bridge (`wages.ts:7-9`)
- **Lifecycle:** Dated rows (`effective_from`)
- **History and audit:** Dated rows; `crew.activity`; `pulse.activity`
- **Gaps:** Labor classes duplicated (P-7)

#### Carriers

- **Owner today:** `core.vendors` has a kind `carrier` (`packages/db/src/schema/core/vendors.ts:13`). WMS keeps `carrier_connections` per tenant: provider, account, warehouse, encrypted credentials and settings (`apps/wms/src/server/db/schema/integrations.ts:134-153`)
- **Target owner:** The carrier as a company is a Core vendor; the WMS connection is its warehouse extension
- **Permitted writers:** Today: Ledger may tag a vendor `carrier`; WMS writes connections. Target: the Core vendor service; WMS writes the connection
- **Consumers:** WMS shipping; Ledger bills (unverified)
- **Id and cross-app key:** None between the two
- **Validation:** WMS provider list (`integrations.ts:138`)
- **Lifecycle:** WMS `is_active` (`integrations.ts:147`)
- **History and audit:** WMS change log
- **Gaps:** Part of P-4

#### Subscriptions and entitlements

- **Owner today:** Core: `core.entitlements`, one row per org and module (`packages/db/src/schema/core/billing.ts:30-54`, unique at `:46`), next to the billing tables (`billing-tables.ts:41-396`)
- **Target owner:** Core as a platform service (RC-04)
- **Permitted writers:** `@kitstak/billing` through the full-row writer `setEntitlement` (`packages/entitlements/src/write.ts:31`), and manual grants (`packages/entitlements/src/grant.ts:31`, `:41`)
- **Consumers:** Every app, through the cached reads in `@kitstak/entitlements`
- **Id and cross-app key:** `(org_id, module)`
- **Validation:** Module, status and source checks (`billing.ts:47-52`); five runners redefine the module check (AF-14)
- **Lifecycle:** Status active, trialing, past due, canceled
- **History and audit:** `core.billing_events` for webhooks
- **Gaps:** AF-14

## 3. Data ownership matrix

**O** owns, **W** writes, **R** reads, **·** none. `A → B` means today A, target B. A write in the target column is
through the owner's service, never its tables. "ext" means the app writes its own extension of the record.

| Entity                       | Core                 | Portal | CRM                    | WMS                     | Projects                             | Pulse                             | Crew         | Ledger                      |
| ---------------------------- | -------------------- | ------ | ---------------------- | ----------------------- | ------------------------------------ | --------------------------------- | ------------ | --------------------------- |
| Organizations, users         | O                    | W      | W                      | W → R, W ext            | R                                    | R                                 | R            | R                           |
| Customers                    | O (table only) → O   | R      | R, W links → W ext     | W → W ext               | R                                    | R (copy) → R, W ext               | ·            | W → W ext                   |
| CRM accounts                 | ·                    | R      | O                      | R, W links → R          | R                                    | R                                 | R            | R, W links → R              |
| Contacts                     | · → O                | R      | O → W ext              | W (copy) → R            | · → R                                | W (copy) → R                      | ·            | R, W (copy) → W ext         |
| Vendors                      | O                    | ·      | ·                      | W (own list) → W ext    | ·                                    | ·                                 | W → W ext    | W → W ext                   |
| Products, items              | R (mirror) → O       | R      | R                      | O → W ext               | R                                    | W (own list) → R, W ext           | R            | W (own list) → R, W ext     |
| Employees, people            | O (users) → O        | R      | ·                      | W (users) → R, W ext    | R                                    | R (copy) → R                      | O → W ext    | ·                           |
| Facilities, sites            | · → O                | ·      | ·                      | O → W ext               | ·                                    | O → W ext                         | O → W ext    | ·                           |
| Addresses                    | W (vendor jsonb) → O | ·      | W (location cells) → R | O → W ext, snapshots    | ·                                    | ·                                 | O → R        | O → R, snapshots            |
| Units, services, departments | · → O                | ·      | ·                      | O → R                   | ·                                    | O → R, W ext                      | O → R, W ext | O → R, W ext                |
| Documents                    | · → O                | ·      | O → W ext              | O → W ext               | O → W ext                            | · → R                             | O → W ext    | O → W ext                   |
| Projects, programs           | ·                    | R      | W (bridge)             | W (bridge)              | O                                    | R, W links                        | R            | R                           |
| Jobs                         | ·                    | R      | R                      | R                       | W links                              | O                                 | R            | R                           |
| Work orders, kits            | ·                    | R      | ·                      | O                       | R (direct) → R (bridge), W (command) | R (direct) → R (bridge)           | ·            | ·                           |
| Quotes, estimates            | ·                    | ·      | · → O (quote record)   | ·                       | · → R                                | O (scenarios)                     | ·            | O → W ext (priced estimate) |
| Opportunities (deals)        | ·                    | R      | O                      | R                       | R                                    | R                                 | R            | R                           |
| Orders (WMS)                 | ·                    | R      | R                      | O                       | R                                    | R                                 | R            | R                           |
| Invoices                     | ·                    | R      | R                      | O (bills)               | R                                    | R                                 | ·            | O                           |
| Time punches, hours          | ·                    | ·      | ·                      | ·                       | O (task timers)                      | W (copy, import) → R, W (no Crew) | O            | R                           |
| Record links                 | O                    | ·      | W                      | W (CRM links) → ·       | W                                    | W                                 | ·            | W (CRM links) → ·           |
| Tasks                        | ·                    | ·      | W (bridge)             | W (bridge)              | O                                    | ·                                 | ·            | ·                           |
| CRM project boards           | ·                    | ·      | O                      | ·                       | · → R (link)                         | ·                                 | ·            | ·                           |
| Payment terms                | ·                    | ·      | W (text) → R           | ·                       | ·                                    | W (days) → R                      | ·            | O                           |
| Wages, labor rates           | ·                    | ·      | ·                      | ·                       | ·                                    | O (rates)                         | O (wages)    | ·                           |
| Carriers                     | O (vendor kind)      | ·      | ·                      | O (connections) → W ext | ·                                    | ·                                 | ·            | W (vendor kind)             |
| Subscriptions, entitlements  | O                    | R      | R                      | R                       | R                                    | R                                 | R            | R                           |

Notes:

- "R" for CRM, Projects, Pulse, Ledger and Portal on WMS and CRM data is a direct read today (AF-17, P-3). In the target
  it is a read through a bridge owned by the source app.
- Portal reads through its search sources, which re-implement each app's rules (AF-10).

## 4. Reconciliation decisions (RC-01 to RC-06)

Rules applied to every choice: serve the brief's goals (one record, one owner, progressive enrichment, standalone
apps), with the least risk to working software and data; prefer incremental migration over a rewrite; never move
money, inventory or time history in one step. The decisions were recorded together as ADR-011 (replaced by ADR-025, the owner's decision) in [`DECISIONS.md`](DECISIONS.md) and one
by one as OR-08 to OR-13 in [`OWNER_REVIEW.md`](OWNER_REVIEW.md).

**Owner decision, 2026-12-11 (ADR-025, replaces ADR-011).** RC-01 and RC-03 to RC-06 are decided as chosen below, with
the owner's split of quotes and estimates in RC-06 (OR-95) and the entities the owner named in RC-03 (OR-93, OR-94).
RC-02 is decided: Crew is the authoritative writer of worked time when on, Pulse's timekeeping the standalone fallback
(OR-92), and Pulse owns job performance and costing records while WMS owns production execution jobs, linked when both
are on (OR-90). Kit recipes stay with WMS and Projects owns material planning requirements (OR-91).

### RC-01: work orders, BOMs and production requirements

- **Brief:** Projects owns projects, work orders, BOMs and production requirements (DOM-03, `BRIEF.md:86`).
- **Built:** WMS owns kitting work orders (`apps/wms/src/server/db/schema/kitting.ts:9`) and kit components
  (`catalog.ts:163`) in each tenant schema. Projects owns programs, build schedules and builds
  (`apps/projects/src/server/db/schema/programs.ts:364`, `:432`) and links variants to WMS kits with `uses_kit`
  (`record-links.ts:54`). A link can already be stored: `pm.integration_links` accepts `wms_work_order`
  (`apps/projects/src/lib/constants.ts:65`), and `core.record_links` has the types `pm_build` and `wms_work_order` and
  the relation `created_from` (`packages/db/src/record-links.ts:30-46`; Projects link form,
  `apps/projects/src/server/operations/program-links.ts:27`). What is missing is the flow: nothing creates a WMS work
  order from a build, and no work order status flows back to Projects (AF-22, B-05).

| Option | What                                                                                                                                                                                                                                                                                                                                                                                           | Cost                                                                                         | Risk                                                                                                             |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1      | Move work orders and kit components into `pm`; WMS executes from Projects records                                                                                                                                                                                                                                                                                                              | Large: new tables, a data move in every `wms_<org>` schema, WMS kitting and RF flows rewired | High: a WMS-only org loses kitting unless it buys Projects (MOD-02, MOD-04); inventory postings touched          |
| 2      | Keep both in WMS and record the exception only                                                                                                                                                                                                                                                                                                                                                 | None                                                                                         | Low now, but the planning to execution gap stays                                                                 |
| 3      | Split by role: WMS owns the kitting work order (execution) and the kit recipe it builds; Projects owns production planning (programs, builds, schedules, requirements) and asks WMS for a work order through a command in a WMS bridge, which writes the existing `created_from` edge from `pm_build` to `wms_work_order`; events `work_order.released.v1` and `production.completed.v1` (B 7) | Medium: bridge command, link, two events                                                     | Low: additive, no data moves; each app keeps its standalone behavior (B 9: manual material planning without WMS) |
| 4      | Move kit components (the BOM) to a core product structure; keep work orders in WMS                                                                                                                                                                                                                                                                                                             | Medium to large                                                                              | Medium: the BOM is read on every kitting pick; a per-tenant to core move                                         |

**Recommended: option 3.** It gives the brief's flow (Projects plans, WMS builds, both see the result) without moving
any inventory record. A WMS-only org keeps its kitting exactly as today, which the brief requires of every app. The
brief's own scope note says its ownership split is a recommendation to reconcile with the code (TARGET.md, Sources).
This is a deviation from DOM-03, which gives work orders and BOMs to Projects: it would read DOM-03 as "Projects owns
production planning and requirements; WMS owns kitting execution", and only the owner can accept that reading. Option 4
can follow later if the product master (RC-03) grows a structure.

Proposed 2026-12-10 under autonomous execution. Provisional until the owner confirms `OR-08`, because it deviates from
DOM-03.

### RC-02: jobs, job costing and time punches in Pulse

- **Brief:** Pulse owns metrics, analytical models, dashboards and insights (DOM-04); Crew owns timekeeping (DOM-05)
  (`BRIEF.md:87-88`).
- **Built:** Pulse owns `jobs` (`apps/pulse/src/server/db/schema/jobs.ts:10`), job pricing and plans, `time_punches`
  (`streams.ts:76`) and a kiosk that logs production units and crew hours per job
  (`apps/pulse/src/app/api/v1/kiosk/production/route.ts:6-22`); the kiosk records labor as a headcount times hours
  each per job (`route.ts:14-15`), not per person. Pulse punches come from the Crew sync, file import and manual entry
  (`sync-crew.ts:198-199`; `apps/pulse/src/server/domain/punches.ts:613`). Pulse already treats Crew rows as owned by
  Crew: it refuses edit, delete and restore of a row with source `crew` (`punches.ts:61-62`, `:644`, `:799`), and a
  typed or file punch never takes over one (`punches.ts:686`). Ledger lines and Crew punches point at Pulse jobs
  (`receivables.ts:56`; `clock.ts:40`).

| Option | What                                                                                                                                                                                                                                                                                                                                                                    | Cost  | Risk                                                                                     |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------- |
| 1      | Brief literally: jobs to Projects, punches to Crew, Pulse only reads                                                                                                                                                                                                                                                                                                    | Large | High: Pulse alone loses job costing; Ledger and Crew job pointers re-keyed               |
| 2      | Keep as built and record the exception                                                                                                                                                                                                                                                                                                                                  | None  | Medium: two time records that can disagree                                               |
| 3      | Pulse keeps jobs, job costing and production capture as its analytical model. Crew is the single writer of worked time when Crew is on. While Crew is active, Pulse disables the timekeeping kiosk, manual punches and file punch imports. Standalone time entry remains available with Crew off. `time_entry.approved.v1` (T-17, T-23) later replaces the polling sync | Small | Low. Existing jobs and labor history stay intact.                                        |
| 4      | Jobs to Projects, punches stay in Pulse                                                                                                                                                                                                                                                                                                                                 | Large | High: programs and jobs are bound one to one (`record-links.ts:60-67`); both apps change |

**Recommended: option 3.** Job cost is an analytical model built from labor, material and revenue streams, which is
what DOM-04 gives Pulse. Time capture is what DOM-05 gives Crew, and option 3 makes Crew the only writer of that data
whenever both are on, while a Pulse-only customer can still enter hours (MOD-02; the standalone rule for every
dependency, `BRIEF.md:343`, and Crew removal returning labor entry to the app, `BRIEF.md:370`). It keeps every
existing job id that Ledger and Crew point at. ADR-010 already treats Crew hours as flowing into Pulse jobs, which this
keeps.

Proposed 2026-12-10 under autonomous execution (`OR-09`). Decided by the owner on 2026-12-11 (ADR-025, OR-90 and
OR-92): option 3, with Pulse's jobs read as job performance and costing records and WMS owning production execution.

The owner clarified OR-92 on December 16, 2026. Crew owns worked hours while active. Pulse retains production reporting, job performance and costing. The kiosk cannot add estimated hours alongside Crew time.

### RC-03: customers, employees, products and facilities as Core master data

- **Brief:** each master entity lives in Core with one id, central validation and app extensions (ME, B 2, B 3).
- **Built:** `core.customers` written by WMS and Ledger (section 2.2); employees are `crew.people`; products are WMS
  `products` mirrored to `core.items`, which needs a WMS client (P-2); no core facilities, contacts or addresses.

| Option | What                                                                                                                                  | Cost            | Risk                                                                                        |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------- |
| 1      | One release: core tables for every master entity, all apps switched at once                                                           | Large           | High: every app and the WMS tenant schemas change together; hard to roll back               |
| 2      | App-owned masters: WMS owns products and facilities, Crew owns employees, Core owns customers; others read through bridges            | Small to medium | Medium: the entity is missing when the owning app is not bought (breaks ME, DOM-08, MOD-02) |
| 3      | Incremental to Core, one entity at a time, each behind one Core write service (validation in one place) and a backfill that keeps ids | Medium per step | Low to medium per step, reversible per entity                                               |
| 4      | Keep app tables and add core views that union them                                                                                    | Small           | Medium: no single writer, no shared validation, ids still differ                            |

**Recommended: option 3**, in this order, each a separate PR set under T-10:

1. **Customers.** Finish F-106 (archive, no same-code delete). Add the Core customer service; Ledger, CRM, Portal and
   WMS call it. WMS keeps reading `wms.clients` on its hot paths (`core-sync.ts:6-13`), but the WMS extension row is
   created, with the same id (`core-sync.ts:15-17`), whenever a core customer appears, so customers made in Ledger or
   CRM show in WMS and a WMS save never deletes a core row (P-1, P-9). Move `billing_plan` and `settings` out of the
   master row. Add restore (ADR-009).
2. **Vendors.** One Core vendor service for Crew and Ledger; WMS vendors get a core id.
3. **Products.** `core.items` becomes the org product master: the owning customer becomes optional, the cascade from
   the customer becomes a restrict. WMS products, `pulse.items` and Ledger items point at it.
4. **Facilities.** New `core.facilities`; WMS warehouses, Crew and Pulse sites get its id.
5. **People.** New core person record seeded from `crew.people` (ids kept); Crew keeps workforce data as the extension;
   WMS users and Pulse punch codes point at it.
6. **Contacts, addresses, units, services, departments, documents** last, as the brief's universal entity panel
   (T-25) needs them.

Reasons: this is the only option that meets ME and DOM-08 for every app combination, and each step is small enough
to verify and undo. Ids are kept wherever they already match, so no app needs new ids (B 3: "No new customer IDs",
`BRIEF.md:113`).

Proposed 2026-12-10 under autonomous execution, provisional pending owner review (`OR-10`).

### RC-04: a `platform` schema

- **Brief:** a conceptual tree with `platform` holding subscriptions, entitlements, permissions, flags, workflows,
  outbox and audit (`BRIEF.md:289`, "could look like").
- **Built:** billing, entitlements, API tokens, record links and rate limits live in `core`
  (`packages/db/src/schema/core/billing.ts:30`, `billing-tables.ts:41-396`, `api-tokens.ts:29`), next to the master
  data. Five migration runners redefine `core.entitlements_module_check` (AF-14).

| Option | What                                                                                                                                                                                                                     | Cost                                                                                         | Risk                                                                              |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1      | Create `platform` and move the platform tables into it                                                                                                                                                                   | Medium to large: every query in eight apps and the packages, RLS policies, migration runners | High: billing and entitlement reads on every request                              |
| 2      | Keep `core` for both; this registry and T-16 list which core tables are platform services and which are master data; new platform tables (outbox, audit log, permissions, capabilities) go in `core` with a clear prefix | Small                                                                                        | Low                                                                               |
| 3      | New platform tables in a new `platform` schema; old ones stay                                                                                                                                                            | Small to medium                                                                              | Medium: two homes for the same kind of table; every runner must create the schema |

**Recommended: option 2.** The brief presents the tree as a concept, and its goal is a clear boundary, which a
documented table list and the package boundary (T-22) give without touching billing. Moving live billing tables risks
money and access for no user-visible gain. The choice can be revisited once T-07 has a single owner for the module
list.

Proposed 2026-12-10 under autonomous execution, provisional pending owner review (`OR-11`).

### RC-05: repository layout

- **Brief:** "work toward" a tree with `packages/platform`, `master-data`, `domains`, `integrations`, `contracts`
  (`BRIEF.md:402`).
- **Built:** packages per concern (`auth`, `billing`, `config`, `db`, `entitlements`, `mail`, `ui`,
  `programs-engine`, four bridges); apps hold most domain logic (CURRENT_STATE section 1).

| Option | What                                                                                                                                                                                                                                                                                           | Cost                     | Risk                                                       |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------- |
| 1      | Restructure into the brief's tree now                                                                                                                                                                                                                                                          | Large churn              | Medium to high: every import path; conflicts with open PRs |
| 2      | Grow toward it: new shared code goes in under the brief's names (`packages/master-data` for T-10, `packages/contracts` for event contracts in T-17 and T-23, a WMS and a CRM bridge); existing packages move only when a task touches them; T-22 enforces the dependency direction in lint now | Small, spread over tasks | Low                                                        |
| 3      | Keep the layout, document the mapping only                                                                                                                                                                                                                                                     | None                     | Low, but boundaries stay unenforced (MAINT-09)             |

**Recommended: option 2.** The brief itself says "work toward". Enforcement (T-22) gives most of the value; moving
working packages for their own sake does not.

Proposed 2026-12-10 under autonomous execution, provisional pending owner review (`OR-12`).

### RC-06: CRM quotes

- **Brief:** CRM owns quotes (DOM-02, `BRIEF.md:85`). CRM publishes "Quote approved" for Projects, Ledger and Pulse
  (`BRIEF.md:267`). Quote-to-project conversion is a CRM plus Projects workflow (`BRIEF.md:159`), and standalone CRM
  must be able to export an approved quote (`BRIEF.md:353`).
- **Built:** no CRM quote (`apps/crm/src/server/db/schema/_shared.ts:61-69`). Ledger estimates have the full priced
  lifecycle: lines, tax, numbering, sending, a public accept link, accepted, declined and invoiced
  (`receivables.ts:263-321`), and need a core customer (`customer_id` not null, `receivables.ts:270`). Pulse quote
  scenarios are pricing calculators that can point at a CRM deal (`control.ts:171-184`). A won deal already starts a
  program (`apps/projects/src/server/integrations/record-triggers.ts:562`).

| Option | What                                                                                                                                                                                                             | Cost            | Risk                                                                                                                                                                                                                                                 |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1      | Build a full CRM quote with lines and pricing; retire Ledger estimates or copy them                                                                                                                              | Large           | High: Ledger-only orgs lose estimates, or two priced quote records exist                                                                                                                                                                             |
| 2      | The Ledger estimate is the one quote record; CRM starts and shows it through a Ledger bridge command                                                                                                             | Small to medium | Medium: quoting depends on Ledger, so a CRM-only org cannot quote or export an approved quote (against `BRIEF.md:353`); every prospect needs a core customer id at quote time (`receivables.ts:270`), which pulls the T-10 prospect decision forward |
| 3      | A thin CRM quote record (deal, status, approval, the "Quote approved" event, export of an approved quote) with the Ledger estimate as its priced extension when Ledger is on; Pulse scenarios can fill the price | Medium          | Low to medium: one new CRM record and a link; no money record moves; Ledger estimates keep working alone                                                                                                                                             |
| 4      | Leave as built                                                                                                                                                                                                   | None            | The quote gap in the end-to-end flow stays (B-05, T-11)                                                                                                                                                                                              |

**Recommended: option 3.** The brief gives quotes to CRM and pairs quote-to-project with CRM and Projects, not Ledger
(`BRIEF.md:159`), and standalone CRM must still quote (`BRIEF.md:353`). A thin CRM record meets both without a second
pricing engine: CRM owns the quote's place in the deal (status, approval, the event), and Ledger keeps the priced
document, numbering, tax and acceptance link it already has. When Ledger is off, the CRM quote carries a total and can
be exported; when Ledger is on, approving it can make or update the estimate. The existing deal-won to program trigger
(`record-triggers.ts:562`) can move to "Quote approved" later. A prospect needs a core customer id only when a priced
Ledger estimate is made, not when the CRM quote is.

Proposed 2026-12-10 under autonomous execution, provisional pending owner review (`OR-13`).

## 5. Consequences for later tasks

### T-10: canonical entities

- Build one Core write service per master entity, in the RC-03 order. Every writer listed in section 2.2 moves to it;
  direct `insert`, `update` and `delete` on `core.customers`, `core.items` and `core.vendors` from apps end
  (`core-sync.ts:45-144`; `apps/ledger/src/server/domain/customers.ts:245`, `:292`; the vendor writers in P-4).
- One rule set per entity: the validations in section 2.2 differ by writer and must become one (for example code
  uniqueness in any case, checked in Core, enforced by a unique index on the lowered code).
- WMS keeps its reads on `wms.clients` but gets an extension row for every core customer, and its create and delete
  check Core and Ledger first (P-1, P-9); `core.items` drops the required customer and the cascades (P-2, AF-03).
- Payment terms: one Ledger terms list that CRM and Pulse read (P-11). CRM project boards link to `pm.projects` (P-10).
- One link mechanism with real ids: replace text link ids (AF-13), add the unique CRM account index (AF-12), and stop
  WMS and Ledger writing `crm.customer_links` directly; they call a CRM bridge.
- Add a WMS bridge and a CRM bridge so no app reads another's tables (AF-17, P-3).
- Restore an archived customer under its own code (ADR-009); give Ledger an archive (P-6).
- Only after the owner confirms OR-08, OR-09 and OR-13: amend the DOM-03, DOM-04 and DOM-05 wording in `TARGET.md`
  and, under DOM-02, note the Ledger estimate as the priced extension of the CRM quote. Until then those rows stand
  as the brief writes them, and the T-10 work that depends on RC-01 or RC-02 waits.

### T-16: dependency graph, manifests and capability registry

- Each app manifest lists the entities it owns, extends and reads, taken from section 3, and its standalone fallback
  for each read (WMS without Crew keeps a basic people list; Pulse without Crew keeps manual punch entry; CRM without
  Ledger quotes with a total and exports the approved quote).
- Capabilities to name from these decisions, for example `projects.workorders.request` (needs Projects and WMS),
  `crm.quotes.priced` (needs CRM and Ledger), `pulse.labor.from_crew` (needs Pulse and Crew).
- The manifest records which `core` tables are platform services and which are master data (RC-04).

### T-17: integration matrix and event catalogue

- Events implied here, each with its owner as publisher: `quote.approved.v1` (CRM, RC-06),
  `work_order.released.v1` and `production.completed.v1` (Projects and WMS, RC-01), `time_entry.approved.v1` (Crew,
  RC-02), `invoice.paid.v1` (Ledger), and master data change events (`customer.updated.v1` and the rest) so consumers
  stop polling and copying.
- Map today's mechanisms to them: the three inboxes (`pm.integration_events`, `pulse.bridge_events`,
  `ledger.bridge_events`), the Crew polling sync (`sync-crew.ts`) and the direct reads in sections 2.2 and 3.
- Contracts live in `packages/contracts` (RC-05).

### T-21: debt register, migration and reconciliation, readiness

- One migration and reconciliation plan per RC-03 step: backfill, the duplicate and conflict report to run first (for
  example same code or name across WMS and Ledger customers, the kind of check F-106's data fix does), dual read
  period, and the rollback.
- Reconcile copies before each switch: `pulse.clients` to `core.customers`, `pulse.items` and `ledger.items` to
  `core.items`, Crew and Pulse sites to WMS warehouses, Crew and Pulse labor classes.
- Debt items from this file: P-1 to P-11, the float money from WMS (AF-16), the `wms.customers` naming hazard and the
  WMS `jobs` naming hazard.
- Production data changes go through dated files in `deploy/data-fixes/` run by a person (root `CLAUDE.md`).

## 6. Gaps found here (AF-36 to AF-45)

Recorded in [`CURRENT_STATE.md`](CURRENT_STATE.md) as AF-36 to AF-45; P-1 and P-9 also extend AF-02 and AF-03.

| Id                         | Sev    | Gap                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Where                                                                                                                                                                                                                                                                                                                                                     | Req              |
| -------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| P-1 (AF-36; extends AF-02) | high   | Customers are shared one way. WMS lists and edits only `wms.clients`, so a customer made in Ledger, by Ledger's QuickBooks sync or by "Add from CRM" never appears in WMS. When someone types it again in WMS, the create checks the code only against `wms.clients`; `syncClientToCore` then deletes the core row with that code; every Ledger customer has a `ledger.customer_profiles` row whose FK has no delete action, so the WMS save fails with a raw FK error (AF-02) | `apps/wms/src/server/repositories/clients.ts:364-375`; `core-sync.ts:49-53`; `apps/ledger/drizzle/0000_ledger_init.sql:159`; `apps/ledger/src/server/domain/customers.ts:236-260`; `sync-remote.ts:533`; `crm-accounts.ts:216-235`                                                                                                                        | ME-02, DOM-08    |
| P-2 (AF-37)                | high   | `core.items` needs a WMS client: `customer_id` is required, cascades on delete and is part of the unique key, and only WMS writes it. An org without WMS has no product master; Pulse and Ledger keep their own catalogs                                                                                                                                                                                                                                                       | `packages/db/src/schema/core/items.ts:16-18`, `:37`; `core-sync.ts:89-144`; Pulse `setup.ts:158-170`; Ledger `setup.ts:98-111`                                                                                                                                                                                                                            | ME-06, DOM-08    |
| P-3 (AF-38)                | medium | No read contract for WMS. Projects, Pulse, Ledger, Crew, CRM and Portal read WMS tenant tables directly through `wmsTable`. AF-17 covers only CRM tables                                                                                                                                                                                                                                                                                                                       | `apps/projects/src/server/integrations/wms.ts`; `apps/pulse/src/server/integrations/wms.ts`; `apps/ledger/src/server/domain/wms-bills.ts`; `apps/crew/src/server/integrations/readers.ts`; `apps/crm/src/server/services/wms-activity.ts`; `apps/portal/src/server/search/sources/wms.ts`                                                                 | MAINT-01, DOM-07 |
| P-4 (AF-39)                | medium | `core.vendors` has two write paths with separate code and different rules. Ledger asks `confirmCrew` before archiving a temp agency and bumps the version; Crew's agency archive refuses a vendor used outside Crew or with active people (`agencies.ts:411-428`) but archives without a version bump (`agencies.ts:429-432`), so a stale write elsewhere is not refused. WMS vendors and WMS carrier connections are further unlinked lists                                   | `apps/crew/src/server/domain/vendors.ts:29-90`; `apps/crew/src/server/domain/agencies.ts:352-432` (archive `:429-432`); `apps/ledger/src/server/domain/vendors.ts:207`, `:276`, `:345`; `sync-core.ts:327`; WMS `org.ts:116-130`; `integrations.ts:134`                                                                                                   | ME-03, DOM-07    |
| P-5 (AF-40)                | medium | Organizations and users are written outside Better Auth. CRM onboarding inserts `core.organization` and `core.member`, and it is reachable: the public `/signup` page posts to `/api/v1/onboarding`. WMS inserts the platform org, `core.user`, `core.account` and member roles, and copies name and email edits. The org metadata guard covers only the Better Auth path; the CRM metadata uses fixed keys, so skipping the guard does not expose the `kitstak` key           | `apps/crm/src/proxy.ts:19`; `apps/crm/src/app/(auth)/signup/signup-form.tsx:105`; `apps/crm/src/app/api/v1/onboarding/route.ts:7-8`; `apps/crm/src/server/services/onboarding.ts:178-212`, `:195-200`; `apps/wms/src/server/auth/credentials.ts:113`, `:276-366` (account `:331`, roles `:366`), `:398-411`; `packages/auth/src/org-metadata-guard.ts:27` | ME-01, DOM-07    |
| P-6 (AF-41)                | low    | Ledger cannot archive or retire a customer: its customer domain has list, get, insert, save, create and update only                                                                                                                                                                                                                                                                                                                                                            | `apps/ledger/src/server/domain/customers.ts:124-336`                                                                                                                                                                                                                                                                                                      | DB-07            |
| P-7 (AF-42)                | low    | Reference lists duplicated or free text: labor classes in Crew and Pulse joined by pointer or code; units as text with different case (`Each`, `each`)                                                                                                                                                                                                                                                                                                                         | Crew `setup.ts:110-121`; Pulse `setup.ts:112-121`, `:162`; `items.ts:22`; `catalog.ts:55`                                                                                                                                                                                                                                                                 | ME-09, ME-11     |
| P-8 (AF-43)                | medium | No facility master: Crew and Pulse sites point at WMS warehouses by text id with no FK, across per-org schemas, and Pulse falls back to matching Crew sites by code                                                                                                                                                                                                                                                                                                            | Crew `setup.ts:60-61`; Pulse `setup.ts:88`; `sync-crew.ts:16-17`                                                                                                                                                                                                                                                                                          | ME-07, DB-03     |
| P-9 (extends AF-03)        | medium | Deleting a WMS client that Ledger uses fails with a raw FK error: `clientDeleteBlocker` counts only WMS records, then `removeClientFromCore` deletes the core customer that `ledger.customer_profiles` points at with no delete action                                                                                                                                                                                                                                         | `apps/wms/src/server/repositories/clients.ts:577-602`, `:631`; `core-sync.ts:79-80`; `apps/ledger/drizzle/0000_ledger_init.sql:159`                                                                                                                                                                                                                       | DB-07, DOM-07    |
| P-10 (AF-44)               | low    | Two project records: CRM boards of kind `projects` and `pm.projects`, with no link between them                                                                                                                                                                                                                                                                                                                                                                                | `apps/crm/src/server/db/schema/_shared.ts:67`; `apps/crm/src/server/services/templates/crm.ts:462`; `apps/projects/src/server/db/schema/projects.ts:45`                                                                                                                                                                                                   | DOM-03           |
| P-11 (AF-45)               | low    | Payment terms in three shapes: the Ledger terms list, Pulse whole days per client, and a CRM free-text column that Ledger parses                                                                                                                                                                                                                                                                                                                                               | `apps/ledger/src/server/db/schema/setup.ts:122`; `apps/pulse/src/server/db/schema/setup.ts:103`; `apps/ledger/src/server/domain/crm-accounts.ts:3-5`                                                                                                                                                                                                      | ME-02, DOM-06    |

## 7. Unverified

- Validation rules for pm-bridge tasks: the bridge checks that the assignee is a member of the org and that the status
  belongs to the project (`packages/pm-bridge/src/write.ts:180-199`), but it was not compared rule by rule with the
  Projects app's own task rules, so whether the two match is not known. The Crew people, Pulse jobs and CRM contacts
  rules are now filled in from `origin/main` (section 2.2).
- Whether Pulse cash forecasts read `pulse.clients.payment_terms_days`, and whether Ledger bills use the `carrier`
  vendor kind.
- Whether a Crew wage changed after the stamp `person_wages.sent_to_pulse_at` reaches Pulse (the design says Crew stops
  using its wages, `packages/crew-bridge/src/wages.ts:5`; the later edit path was not traced).

## December 13 implementation update

Ledger imports and WMS client links now use the same transaction helper in the db package.
It locks the account, rechecks organization and board membership and refuses archived records.
Ledger cannot replace an existing link. WMS can replace one after its normal authorization checks.
This is a first step. Historical duplicates, database uniqueness and other master entities
remain separate work.

CRM now uses the same writer for account links. Its remove operation locks the same account before
clearing a link. Five CRM service tests passed against local PostgreSQL, including two concurrent
replacements that left one link. The demo seed writer is separate. No production data was reconciled.

## T-10 customer reconciliation

The December 13 read-only audit counted 170 production and 10 Preview customers. Neither database
had normalized code collisions, duplicate active names, competing CRM links or invalid customer links.
Three production email groups were shared. Email alone is insufficient evidence to merge customers.
No customer was deleted, renamed or reassigned. Run the [aggregate audit](../../deploy/data-fixes/2026-12-13-t10-customer-audit.sql)
before Core 0024. Stop on code collisions, multiple links per account or invalid links and reconcile
the UUIDs with the owner. Core 0024 rejects conflicting codes including archived ones and enforces
one customer per account and a same-organization customer reference. The account writer validates
the CRM board and item. An existing customer may serve several CRM accounts.

## Source IDs in Core

Core 0026 adds facilities, employee identities and a source ID map for facilities, people,
products and vendors. The database requires exactly one canonical target of the correct type,
in the same organization. An extension has at most one target. The source key is scoped by
organization and application table. The source writer must validate the local record and its
authorization before resolving the ID. This is an identity map. Business relationships such
as a project referring to a work order remain in record_links.

Only name and time zone belong in the initial facility row. The employee table excludes pay,
badges, authentication data and schedules. RLS is enabled without client policies. Core 0026
does not migrate tenant schemas or change app role grants. Core 0025 must precede it.
Existing contacts and addresses stay under their current owners per ADR-025 and OR-94.
