# Target architecture

**Status: Approved.** The target every architecture task is measured against. Each requirement has an id that
[`COMPLIANCE_MATRIX.md`](COMPLIANCE_MATRIX.md), [`ROADMAP.md`](ROADMAP.md) and [`VERIFICATION.md`](VERIFICATION.md)
refer to. Do not renumber ids; retire one by marking it retired.

## Sources

- [`BRIEF.md`](BRIEF.md): the **KitStak Enterprise Architecture Brief, sections 1 to 18**, the governing
  specification. The groups below cite its sections (for example "B 2" is brief section 2).
- [`DIRECTIVE.md`](DIRECTIVE.md): the Master Architecture Execution Directive (how work is run and accepted). Its
  section 1.3 and section 3 are restated below.
- The brief's own scope note says its schema names, ownership split, repository layout and permission names are
  recommendations to reconcile against the existing code. Where the code differs and the right answer is not obvious,
  the conflict is listed under [Reconciliation](#reconciliation) and decided in [`DECISIONS.md`](DECISIONS.md); until
  then the brief's intent is the target, not its literal names.
- Existing owner decisions stay in force unless a decision record replaces them: `docs/billing/DECISIONS.md` for
  pricing and billing, and the root `CLAUDE.md` rules.

## Scope

| Part     | Code                        | Licensed on its own                        |
| -------- | --------------------------- | ------------------------------------------ |
| Core     | `packages/*`, schema `core` | No. Every org has it                       |
| Portal   | `apps/portal`               | No. Every org has it                       |
| WMS      | `apps/wms`                  | Yes                                        |
| CRM      | `apps/crm`                  | Yes                                        |
| Projects | `apps/projects`             | Yes                                        |
| Pulse    | `apps/pulse`                | Yes                                        |
| Crew     | `apps/crew`                 | Yes                                        |
| Ledger   | `apps/ledger`               | Yes                                        |
| Website  | `apps/web`                  | Out of scope (marketing site, no org data) |

Six licensed apps give 2^6 = 64 configurations: 63 with at least one app, plus portal only.

## Principles

1. **Enter once, use everywhere.** Data is entered once, kept in the domain that owns it and read by every authorized
   app.
2. **Purchase what you need.** Any combination of apps works. No app requires another.
3. **Configure how you operate.** Org configuration, not separate versions or customer codebases.
4. **See what you need.** Each user's experience is composed from entitlements, org configuration, app access, roles,
   permissions, resource scope and context.
5. **Act within your authority.** Every action is checked on the server. Hidden in the UI is never the control.
6. **One platform, one source of truth.** Governed data and domain-owned business logic.
7. **Preserve operational integrity.** Plan, role, permission and configuration changes never damage history, money,
   inventory accuracy or traceability.
8. **Scale without fragmentation.** New apps, capabilities, customers, facilities and roles fit without rebuilding the
   foundation.

## Requirements

### MOD: modular applications

| Id     | Requirement                                                                                |
| ------ | ------------------------------------------------------------------------------------------ |
| MOD-01 | All 64 configurations (63 app combinations and portal only) work                           |
| MOD-02 | Each licensed app works on its own                                                         |
| MOD-03 | Apps integrate progressively as complementary apps are turned on                           |
| MOD-04 | No mandatory dependency between licensed apps                                              |
| MOD-05 | Sensible standalone behavior when a complementary app is not available                     |
| MOD-06 | Turning an app on or off, upgrading and downgrading never breaks features or loses history |

### DATA: canonical data

| Id      | Requirement                                                                  |
| ------- | ---------------------------------------------------------------------------- |
| DATA-01 | Canonical entities, each with one authoritative source                       |
| DATA-02 | No redundant entry, needless copies or duplicated business logic             |
| DATA-03 | Clear domain ownership and relationships                                     |
| DATA-04 | Consistent identifiers across apps                                           |
| DATA-05 | Authorized apps read shared data without recreating the authoritative record |
| DATA-06 | Transactional integrity, history and auditability                            |
| DATA-07 | Reliable cross-app communication and synchronization                         |
| DATA-08 | No orphaned records, inconsistent states or unintended data loss             |

### CORE: centralized platform services

Each of these lives in Core and is not rebuilt inside an app.

| Id      | Service                                     |
| ------- | ------------------------------------------- |
| CORE-01 | Identity                                    |
| CORE-02 | Authentication                              |
| CORE-03 | Authorization                               |
| CORE-04 | Organization management                     |
| CORE-05 | Tenant isolation                            |
| CORE-06 | Subscription entitlements                   |
| CORE-07 | Application access (per user)               |
| CORE-08 | Capability resolution                       |
| CORE-09 | Organization configuration                  |
| CORE-10 | Role and permission management              |
| CORE-11 | Shared master data                          |
| CORE-12 | Audit logging                               |
| CORE-13 | Cross-application communication             |
| CORE-14 | Shared infrastructure and platform services |

### DYN: dynamic experience

Inputs that together decide what a user gets:

| Id     | Input                                                            |
| ------ | ---------------------------------------------------------------- |
| DYN-01 | Org subscription entitlements                                    |
| DYN-02 | Org configuration                                                |
| DYN-03 | The user's access to each app                                    |
| DYN-04 | The user's roles and permissions                                 |
| DYN-05 | Resource and data scope                                          |
| DYN-06 | Business rules and operational state                             |
| DYN-07 | One codebase: no per-customer, per-plan or per-role app versions |

Surfaces those inputs must drive (each must deny on the server, not only hide in the UI):

| Id     | Surface                 | Id     | Surface                    |
| ------ | ----------------------- | ------ | -------------------------- |
| DYN-11 | App availability        | DYN-20 | Available actions          |
| DYN-12 | Portal visibility       | DYN-21 | Operational workflows      |
| DYN-13 | Sidebars and navigation | DYN-22 | Notifications              |
| DYN-14 | Dashboards and KPIs     | DYN-23 | Reports                    |
| DYN-15 | Global search           | DYN-24 | Automations                |
| DYN-16 | Create menus            | DYN-25 | Mobile and scanner screens |
| DYN-17 | Forms and fields        | DYN-26 | API access                 |
| DYN-18 | Data tables             | DYN-27 | Data exports               |
| DYN-19 | Record detail pages     | DYN-28 | Audit history              |

### AZ: authorization and security

| Id    | Requirement                                          |
| ----- | ---------------------------------------------------- |
| AZ-01 | Role-based access control                            |
| AZ-02 | Attribute-based access control                       |
| AZ-03 | Relationship-based access control                    |
| AZ-04 | Entitlement-based access control                     |
| AZ-05 | State-based authorization                            |
| AZ-06 | Predefined role templates                            |
| AZ-07 | Custom org-defined roles                             |
| AZ-08 | Several roles per user at once                       |
| AZ-09 | App-specific roles                                   |
| AZ-10 | Action-level permissions                             |
| AZ-11 | Record-level permissions                             |
| AZ-12 | Field-level permissions                              |
| AZ-13 | Facility-level restrictions                          |
| AZ-14 | Customer-level restrictions                          |
| AZ-15 | Project-level restrictions                           |
| AZ-16 | Separation of duties                                 |
| AZ-17 | Sensitive data restrictions                          |
| AZ-18 | Strict multi-tenant isolation                        |
| AZ-19 | Enforced in the backend, service and database layers |
| AZ-20 | Default deny                                         |

### UX: enterprise user experience

| Id    | Requirement                                                            |
| ----- | ---------------------------------------------------------------------- |
| UX-01 | Consistent patterns across apps                                        |
| UX-02 | Reusable components and shared design standards                        |
| UX-03 | No inconsistent layouts, terms or interactions; no needless complexity |
| UX-04 | Screens reflect available capabilities and effective permissions       |
| UX-05 | Loading, empty, error, restricted and disabled states                  |
| UX-06 | Responsive on desktop, tablet, mobile and scanner where they apply     |
| UX-07 | One KitStak identity across apps                                       |

### MAINT: maintainability

| Id       | Requirement                                                        |
| -------- | ------------------------------------------------------------------ |
| MAINT-01 | No unnecessary coupling                                            |
| MAINT-02 | No circular dependencies                                           |
| MAINT-03 | No duplicated services or business logic                           |
| MAINT-04 | No inappropriate hardcoded configuration                           |
| MAINT-05 | Clear app and package boundaries                                   |
| MAINT-06 | Consistent API contracts                                           |
| MAINT-07 | Consistent error handling and recovery                             |
| MAINT-08 | New apps and capabilities fit without restructuring the foundation |

## Requirements from the brief

Added on 2026-12-10 when the brief arrived (ADR-006). The groups above already cover the brief's sections 4 and 18
(DYN, AZ) and its principles; these cover the rest.

### CORE additions (B 1, figure 1)

| Id      | Service in Core |
| ------- | --------------- |
| CORE-15 | Workflow engine |
| CORE-16 | Documents       |
| CORE-17 | Notifications   |
| CORE-18 | Global search   |

### ME: shared master data (B 2, B 3)

Each entity lives in Core with one canonical id, consistent relationships and central validation, and for each one the
entity registry names its owner, permitted writers, consumers, validation, lifecycle and history rules (B 16 phase 2).
Apps add their own fields as extensions of the core record, never as copies.

| Id    | Entity           | Consumers (B 2)                    |
| ----- | ---------------- | ---------------------------------- |
| ME-01 | Organizations    | All                                |
| ME-02 | Customers        | All                                |
| ME-03 | Vendors          | WMS, CRM, Projects, Ledger         |
| ME-04 | Contacts         | CRM, Projects, WMS, Ledger         |
| ME-05 | Employees        | Crew, Projects, WMS, Pulse, Ledger |
| ME-06 | Products / SKUs  | WMS, Projects, CRM, Ledger         |
| ME-07 | Facilities       | WMS, Projects, Crew, Pulse         |
| ME-08 | Addresses        | All                                |
| ME-09 | Units of measure | WMS, Projects, Ledger              |
| ME-10 | Services         | CRM, Projects, Ledger              |
| ME-11 | Departments      | Crew, Projects, Pulse, Ledger      |
| ME-12 | Documents        | All                                |

### DOM: domain ownership and single writer (B 2, B 15 step 04)

DOM-01 to DOM-06 follow the owner's decision of 2026-12-11 (ADR-025), which replaced the brief's wording; the
brief's version is in [`BRIEF.md`](BRIEF.md). Core owns organizations, customers, vendors, products, facilities, user
identities and shared employee identities (ME).

| Id     | Requirement                                                                                                            |
| ------ | ---------------------------------------------------------------------------------------------------------------------- |
| DOM-01 | WMS owns executable operational work orders, production execution jobs, inventory, receiving, fulfillment and shipping |
| DOM-02 | CRM owns leads, opportunities, commercial quotes and sales activity                                                    |
| DOM-03 | Projects owns projects, programs, planning and operational requirements                                                |
| DOM-04 | Pulse owns performance analytics, operational reporting and derived analytical metrics                                 |
| DOM-05 | Crew owns workforce scheduling, attendance and timekeeping                                                             |
| DOM-06 | Ledger owns financial estimates, accounting transactions, invoices, payments and financial records                     |
| DOM-07 | Single writer: an app never writes records another domain owns; it reads them or asks the owner                        |
| DOM-08 | Progressive enrichment: adding an app needs no import, export, sync of copies or new ids (B 3)                         |

### CAP: capability registry and application manifests (B 4, B 5, B 16 phase 3)

| Id     | Requirement                                                                                                                                                               |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CAP-01 | One central capability registry: each named capability lists the apps it requires                                                                                         |
| CAP-02 | Code asks for a named capability (`can("projects.profitability.full")`), never a hand-written app combination                                                             |
| CAP-03 | The registry drives navigation, page sections, form fields, dashboards, quick actions, automation, onboarding and server checks                                           |
| CAP-04 | One server-side `canAccess(tenant, user, capability, resource)` that resolves all six layers of B 18.1                                                                    |
| CAP-05 | An application manifest per app: entitlements, permissions, data dependencies, standalone and integrated behavior, navigation, activation and deactivation, history rules |

### EVT: event-driven integration (B 7)

| Id     | Requirement                                                                                                                                                         |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EVT-01 | Versioned event contracts (`quote.approved.v1`) with tenant, entity, event id and time                                                                              |
| EVT-02 | Transactional outbox: the event is written in the same transaction as the change                                                                                    |
| EVT-03 | Idempotent consumers                                                                                                                                                |
| EVT-04 | Retries and failed-event recovery                                                                                                                                   |
| EVT-05 | A subscriber acts only when its org is entitled, configured and authorized                                                                                          |
| EVT-06 | The seven events of B 7 exist: quote approved, work order released, inventory received, shipment confirmed, time entry approved, production completed, invoice paid |
| EVT-07 | Operations that need immediate consistency use synchronous commands and transactions                                                                                |

### DB: database rules (B 8)

| Id    | Rule                                                                              |
| ----- | --------------------------------------------------------------------------------- |
| DB-01 | Tenant isolation through tenant-scoped queries, policies and foreign keys         |
| DB-02 | One canonical identifier per entity                                               |
| DB-03 | Relationships enforced by the database                                            |
| DB-04 | Duplicate prevention: unique constraints and controlled entity matching           |
| DB-05 | Atomic operations for critical changes                                            |
| DB-06 | Auditability: actor, timestamp, source and change history                         |
| DB-07 | Deletion protection: archive, and restrict deleting referenced records            |
| DB-08 | Locking or optimistic concurrency                                                 |
| DB-09 | Immutable transaction snapshots (an issued invoice keeps the address it used)     |
| DB-10 | Financial integrity: balanced entries, controlled posting and reversal            |
| DB-11 | Modular monolith: one shared Postgres with domain schemas, not separate databases |

### FB: standalone fallbacks (B 9)

Each cross-app capability has an intentional standalone behavior that does not rebuild the missing app.

| Id    | Capability                                                                                          | Without the other app           | With it                                  |
| ----- | --------------------------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------- |
| FB-01 | Project material planning                                                                           | Manual material requirements    | WMS inventory reservations               |
| FB-02 | Project labor                                                                                       | Manual hours or external import | Crew-approved time entries               |
| FB-03 | Customer onboarding                                                                                 | Core customer creation          | CRM relationship management              |
| FB-04 | WMS billing                                                                                         | Charge export                   | Ledger invoice workflow                  |
| FB-05 | Employee assignment                                                                                 | Basic employee directory        | Crew workforce management                |
| FB-06 | Financial reporting                                                                                 | Basic domain reports            | Pulse cross-domain analytics             |
| FB-07 | Quote conversion                                                                                    | Export approved quote           | Projects creation workflow               |
| FB-08 | Order fulfillment                                                                                   | Manual or API order intake      | Connected project and customer workflows |
| FB-09 | No fallback recreates another app's engine (for example WMS has a directory, not Crew's scheduling) |                                 |                                          |

### LIFE: subscription lifecycle (B 10)

| Id      | Requirement                                                                                                                              |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| LIFE-01 | Activation triggers entitlement, default configuration, navigation, capability resolution, onboarding and optional historical processing |
| LIFE-02 | Removal disables new operations in that domain                                                                                           |
| LIFE-03 | Removal preserves historical relationships                                                                                               |
| LIFE-04 | Removal offers a data export                                                                                                             |
| LIFE-05 | Removal applies the contractual retention policy                                                                                         |
| LIFE-06 | Operational data is never deleted automatically because a subscription ended                                                             |

### UX additions (B 6, B 11)

| Id    | Requirement                                                                                                                                        |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| UX-08 | Operational screens do not fill up with disabled features or upsell messages; a standalone app feels complete                                      |
| UX-09 | A universal entity panel for customers, products, employees, facilities, vendors and projects, its sections resolved by entitlement and permission |

### MAINT additions (B 12)

| Id       | Requirement                                                                                                          |
| -------- | -------------------------------------------------------------------------------------------------------------------- |
| MAINT-09 | Package boundaries enforced by automated dependency rules                                                            |
| MAINT-10 | The repository moves toward platform, master-data, domains, integrations and contracts packages (B 12), step by step |

### AZ additions (B 18.4, B 18.5, B 18.7)

| Id    | Requirement                                                                                    |
| ----- | ---------------------------------------------------------------------------------------------- |
| AZ-21 | Permissions named at the capability level, `app.resource.action`                               |
| AZ-22 | Sensitive permissions (financial posting, payroll, inventory adjustments) carry extra controls |
| AZ-23 | Permission revocation takes effect at once and is tested                                       |

### CFG: configuration tests (B 13, B 18.7)

For each of the 64 configurations, a permanent CI gate checks:

| Id     | Check                    | Expected                                                                       |
| ------ | ------------------------ | ------------------------------------------------------------------------------ |
| CFG-01 | Portal navigation        | Only entitled and authorized apps appear                                       |
| CFG-02 | Direct URL access        | Unauthorized app routes are blocked                                            |
| CFG-03 | API authorization        | Unlicensed operations are rejected                                             |
| CFG-04 | Master data              | Required shared entities stay reachable                                        |
| CFG-05 | Standalone functionality | No missing app dependency                                                      |
| CFG-06 | Cross-app workflows      | Only eligible capabilities activate                                            |
| CFG-07 | Global search            | Results respect entitlement and permissions                                    |
| CFG-08 | Subscription changes     | Data integrity survives activation and removal                                 |
| CFG-09 | Tenant isolation         | No cross-customer leakage                                                      |
| CFG-10 | Permission contracts     | Representative roles, scopes, field access, revocation and negative cases pass |

### PROC: how the work is done (B 14 to B 16)

| Id      | Requirement                                                                                                                      |
| ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| PROC-01 | Read-only audit and a modernization plan, reviewed and approved, before production code, schema or migration changes             |
| PROC-02 | Characterization tests before changing existing behavior                                                                         |
| PROC-03 | No new abstraction without showing the problem it solves                                                                         |
| PROC-04 | Shared foundation before individual apps, in the order of B 15 figure 9                                                          |
| PROC-05 | Reference intelligence (REA) per domain feeds independently designed KitStak specs; it never overrides the platform architecture |
| PROC-06 | The sixteen deliverables of B 16                                                                                                 |

## Reconciliation

Where the brief's recommended ownership differs from what is built. Each needs an owner decision (B-07 in
[`BLOCKERS.md`](BLOCKERS.md)) before the related design task starts. The audit evidence is in
[`CURRENT_STATE.md`](CURRENT_STATE.md).

Owner decision of 2026-12-11 (ADR-025): RC-01 to RC-06 are decided. RC-01 and RC-03 to RC-06 as ADR-011 proposed
them, with the owner's split of quotes (CRM) and estimates (Ledger) in RC-06. RC-02: Crew is the authoritative writer
of worked time when on, Pulse keeps its timekeeping as the standalone fallback, and Pulse owns job performance and
costing records while WMS owns production execution jobs, linked when both are on (OR-90 to OR-95). B-07 is closed.

| Id    | Brief says                                                                               | Built today                                                                                                                                       |
| ----- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| RC-01 | Projects owns work orders, BOMs and production requirements (DOM-03)                     | WMS owns `work_orders` (`apps/wms/src/server/db/schema/kitting.ts:9`) and kit components (`catalog.ts:163`)                                       |
| RC-02 | Pulse owns metrics, models and dashboards (DOM-04); Crew owns timekeeping (DOM-05)       | Pulse owns jobs, job costing and its own time punches and kiosk (`pulse/src/server/db/schema/jobs.ts`, `streams.ts:76`)                           |
| RC-03 | Customers, employees, products, facilities are Core master data (ME)                     | `core.customers` written by WMS and Ledger; employees are Crew `people`; products are WMS `products` mirrored to `core.items`; no core facilities |
| RC-04 | Entitlements, permissions, outbox, audit in a `platform` schema (B 8, "could look like") | Billing and entitlements live in `core`                                                                                                           |
| RC-05 | Repository layout of B 12 ("work toward")                                                | Apps hold most domain logic; packages are per concern                                                                                             |
| RC-06 | CRM owns quotes (DOM-02); quote approval offers project creation (B 7)                   | No CRM quote; Ledger estimates and Pulse quote scenarios exist separately                                                                         |

## Acceptance

The initiative is complete only when every requirement above is VERIFIED COMPLETE with evidence, as the directive's
completion gate (step 9) and final report (section 3.3) define. In particular:

| Id     | Acceptance check                                                                             |
| ------ | -------------------------------------------------------------------------------------------- |
| ACC-01 | Automated validation of all 64 configurations                                                |
| ACC-02 | Real-app screenshots for each of the six apps and the portal                                 |
| ACC-03 | Screenshots of standalone and integrated configurations, and of role-based experiences       |
| ACC-04 | Screenshots of custom roles and permission configurations, never only a super admin          |
| ACC-05 | One complete cross-app workflow (CRM customer to Pulse reporting) with data continuity shown |
| ACC-06 | Automated authorization, tenant isolation and data integrity tests                           |
| ACC-07 | Clean build, lint, typecheck and tests for every app and package                             |
| ACC-08 | Independent review of each task and of the final report                                      |
| ACC-09 | Traceability from requirement to task to verification to evidence                            |
