# KitStak Enterprise Architecture Brief

**Status: Approved.** The governing architectural specification named by [`DIRECTIVE.md`](DIRECTIVE.md). Converted from
the owner's `KitStak_Enterprise_Architecture_Brief_Updated.docx` (received 2026-12-10). The text is verbatim; tables and
code were rebuilt from the Word layout, and each figure is transcribed in a short note marked _Figure_. Requirement
ids drawn from this brief are in [`TARGET.md`](TARGET.md).

---

What you are describing is fundamentally different from building six standalone SaaS applications. You are building a
modular enterprise operating system with independently licensed applications operating on a shared platform.

The distinction is extremely important for KitStak's architecture, particularly if you want all 63 purchasing
configurations to feel like intentionally designed products rather than loosely connected applications.

I would architect KitStak around three principles:

- **Independent functionality:** Every application must deliver standalone value without requiring the purchase of
  another application.
- **Shared intelligence:** Applications should reuse organizational data, identities, entities and business
  relationships wherever appropriate.
- **Progressive integration:** Purchasing an additional application should unlock deeper functionality without
  requiring data migration, duplicate setup or redundant data entry.

A customer purchasing KitStak WMS today and adding KitStak Projects six months later should feel like they unlocked
another part of their existing system, not like they purchased another piece of software that needs to be integrated.

## 1. KitStak platform architecture

I would establish an underlying platform layer called KitStak Core. This would not be a seventh purchasable
application. It would be the foundation included with every subscription.

_Figure 1: four layers, top to bottom. **KitStak**: Portal · Accounts · Application Launcher. **Applications**: WMS
(warehouse management), CRM (customer relationships), Projects (project operations), Pulse (operational
intelligence), Crew (workforce management), Ledger (financial management). **KitStak Core**: Identity & access ·
Organizations · Master data · Entitlements · Event infrastructure · Workflow engine · Documents · Notifications · Audit
history · Integrations · Global search · Configuration. **Unified data platform**: Canonical entities · Domain-owned
records · Transactional integrity._

This is the general architectural philosophy behind mature enterprise software ecosystems: shared platform
capabilities, independent business domains and configurable product entitlements.

You should not have 63 versions of KitStak. You should have one platform that dynamically resolves 63 application
configurations.

## 2. Separate data ownership from application ownership

This is probably the most important architectural decision you will make across the entire KitStak ecosystem.

A customer record should not belong exclusively to CRM. An employee record should not belong exclusively to Crew. A
product record should not belong exclusively to WMS.

Otherwise, customers who purchase individual applications will constantly encounter missing dependencies.

Instead, establish two categories of data.

### Shared master data

These entities exist at the platform level regardless of which applications are purchased.

| Master entity    | Potential consumers                |
| ---------------- | ---------------------------------- |
| Organizations    | All applications                   |
| Customers        | All applications                   |
| Vendors          | WMS, CRM, Projects, Ledger         |
| Contacts         | CRM, Projects, WMS, Ledger         |
| Employees        | Crew, Projects, WMS, Pulse, Ledger |
| Products / SKUs  | WMS, Projects, CRM, Ledger         |
| Facilities       | WMS, Projects, Crew, Pulse         |
| Addresses        | All applications                   |
| Units of measure | WMS, Projects, Ledger              |
| Services         | CRM, Projects, Ledger              |
| Departments      | Crew, Projects, Pulse, Ledger      |
| Documents        | All applications                   |

These should have canonical identifiers, consistent relationships and centralized validation.

### Application-owned transactional data

Each application remains authoritative over its own business domain.

| Application | Primary domain ownership                                     |
| ----------- | ------------------------------------------------------------ |
| WMS         | Inventory, receipts, allocations, movements, shipments       |
| CRM         | Opportunities, customer interactions, quotes, relationships  |
| Projects    | Projects, work orders, BOMs, production requirements         |
| Pulse       | Metrics, analytical models, dashboards, operational insights |
| Crew        | Timekeeping, scheduling, attendance, workforce records       |
| Ledger      | Invoices, financial transactions, accounts, journal entries  |

Applications can consume information from other domains, but they should not directly manipulate records that another
domain owns.

This is the architectural principle of single-writer ownership.

## 3. Eliminate redundant data entry through progressive enrichment

Consider a customer named Acme Products.

A company purchasing only WMS needs the ability to create customers for inventory ownership, receiving and
fulfillment. However, that does not mean WMS needs an entire CRM engine.

The same customer record should progressively expand based on the applications purchased.

_Figure 2: "One customer. Multiple application perspectives." A core record (Customer ID CUST-000142, company name,
status, primary contact, customer since) with application-specific extensions: WMS (inventory ownership, shipping
rules, receiving requirements), CRM (opportunities, communication history, sales pipeline), Projects (active projects,
work orders, service requirements), Pulse (customer KPIs, operational trends, performance), Crew (labor assignments,
customer-specific staffing), Ledger (payment terms, billing profiles, invoices, receivables)._

If a WMS customer purchases CRM later, their existing customers are immediately available in CRM.

No importing. No exporting. No synchronization between duplicate customer tables. No new customer IDs.

The new application simply adds its domain-specific capabilities to existing platform entities.

The same principle should apply to employees, products, facilities, vendors and contacts.

## 4. Build an entitlement and capability engine

Rather than hardcoding every possible application combination, establish a centralized entitlement engine.

There should be four distinct layers of authorization.

| Layer       | Question answered                                       |
| ----------- | ------------------------------------------------------- |
| Entitlement | Has the organization purchased this application?        |
| Capability  | Is this particular feature available?                   |
| Permission  | Is this user authorized to perform the action?          |
| Data scope  | Is this user authorized to access this specific record? |

For example, an organization may own WMS and Ledger, but a warehouse employee should not automatically gain access to
financial records.

Your entitlement engine should resolve these conditions centrally.

```ts
canAccess({
  tenantId,
  userId,
  capability: 'ledger.invoices.create',
  resourceId,
});
```

The server should enforce these checks. Hiding a button in the frontend is not authorization.

The four layers above are expanded into a six-layer effective-access model in Section 18.

### Interactive KitStak configuration simulator

Below is an illustrative example of how your platform could dynamically respond to all 64 possible configurations,
including portal-only accounts.

_Figure 3: subscription configuration "4 of 6 apps" (CRM, Projects, Crew, Ledger purchased; WMS and Pulse not). The
portal shows a workspace search, tiles for the four purchased apps, and organization settings, account center and
support. Active applications 4, unlocked integrations 5. Dynamically enabled master data interfaces: organizations,
users, documents, customers, products / SKUs, employees, vendors, facilities, services. Available cross-application
workflows: quote-to-project conversion (CRM + Projects), quote-to-invoice workflow (CRM + Ledger), project labor and
staffing (Projects + Crew), project costing and billing (Projects + Ledger), labor cost integration (Crew + Ledger)._

Notice that purchasing additional applications does more than add another icon to the portal. It unlocks new
relationships, workflows, data perspectives and automation capabilities.

## 5. Use a capability registry instead of hardcoded dependencies

You should maintain a central registry defining what each application provides and what combinations unlock
additional functionality.

For example:

```ts
const capabilities = {
  'inventory.manage': { requires: ['wms'] },
  'projects.manage': { requires: ['projects'] },
  'projects.inventory.allocate': { requires: ['projects', 'wms'] },
  'projects.labor.track': { requires: ['projects', 'crew'] },
  'projects.billing.generate': { requires: ['projects', 'ledger'] },
  'projects.profitability.full': {
    requires: ['projects', 'wms', 'crew', 'ledger'],
  },
};
```

This registry should influence navigation, page sections, form fields, dashboards, quick actions, automation,
onboarding and server-side authorization.

Capability resolution must also account for user application access, role grants, resource scope, organization
configuration and contextual business rules. See Section 18.

Instead of developers repeatedly writing conditions such as:

```ts
if (hasWMS && hasLedger && hasProjects)
```

They would reference a named capability:

```ts
if (can("projects.profitability.full"))
```

This makes your system significantly easier to maintain, debug and extend.

## 6. Make every application progressively enhanced

The most polished version of KitStak would have application screens that become more intelligent as customers
purchase additional products.

Take the Projects application as an example.

_Figure 4: illustrative Projects record PRJ-2026-0142 "Retail Display Assembly" for Acme Products, 5,000 displays, in
progress, with tabs Overview · Work orders · Materials · Labor · Financials · Activity, KPIs (units completed, material
availability, labor hours, gross margin), production progress, and "Connected operations": WMS materials allocated,
Crew employees assigned, Ledger billable amount, CRM approved quote linked, Pulse performance tracking active. Caption:
toggle between standalone and integrated configurations._

The underlying project is the same record in both configurations. Its ID, history, documents and operational
information remain unchanged.

What changes is the available functionality and depth of information.

| Projects standalone     | Additional app purchased                     |
| ----------------------- | -------------------------------------------- |
| Material requirements   | WMS enables actual inventory allocation      |
| Manual labor estimates  | Crew enables actual labor tracking           |
| Estimated project costs | Ledger enables financial reconciliation      |
| Customer association    | CRM enables quote and opportunity history    |
| Basic project reporting | Pulse enables advanced operational analytics |

This is progressive enhancement at the application level.

You should also avoid constantly displaying disabled features or upsell messages throughout operational screens. A
standalone application should feel complete within its intended scope.

## 7. Create an event-driven integration layer

Applications should not need to know the internal implementation of every other application.

For example, when CRM approves a quote, it should publish a business event:

```json
{
  "type": "quote.approved.v1",
  "tenantId": "tenant_001",
  "entityId": "quote_0142",
  "eventId": "evt_93821",
  "occurredAt": "2026-12-10T16:00:00Z",
  "payload": {
    "customerId": "cust_0142",
    "approvedAmount": 12500,
    "currency": "USD"
  }
}
```

_Figure 5: CRM "Quote approved" publishes `quote.approved.v1` to the KitStak Event Bus; subscribers: Projects (offer
project creation), Ledger (prepare billing workflow), Pulse (update sales metrics). Caption: subscribers execute only
when entitlement, configuration and business conditions are satisfied._

Other applications can respond to that event if they are entitled, configured and authorized to do so.

Potential platform events could include:

| Publishing application | Business event       | Potential consumers     |
| ---------------------- | -------------------- | ----------------------- |
| CRM                    | Quote approved       | Projects, Ledger, Pulse |
| Projects               | Work order released  | WMS, Crew, Pulse        |
| WMS                    | Inventory received   | Projects, Ledger, Pulse |
| WMS                    | Shipment confirmed   | CRM, Ledger, Pulse      |
| Crew                   | Time entry approved  | Projects, Ledger, Pulse |
| Projects               | Production completed | WMS, Ledger, Pulse      |
| Ledger                 | Invoice paid         | CRM, Projects, Pulse    |

For reliability, use transactional outbox patterns, versioned event contracts, idempotent consumers, retries and
failed-event recovery.

Not every action needs to be asynchronous. Critical operations that require immediate consistency should use
appropriate synchronous commands and database transactions.

## 8. Establish a unified database architecture

For your current stage of development, I would favor a modular monolith with a shared PostgreSQL database and explicit
domain boundaries, assuming your current infrastructure supports it.

I would not immediately separate all six applications into independently deployed microservices with six disconnected
databases. That would introduce substantial synchronization, deployment and data-consistency complexity.

A conceptual schema structure could look like this:

```text
KitStak Database
├── core
│   ├── tenants, users, memberships
│   ├── customers, vendors, contacts
│   └── employees, products, facilities, addresses
├── platform
│   ├── subscriptions, entitlements, permissions
│   └── feature_flags, workflow_definitions, event_outbox, audit_log
├── wms
│   └── inventory, inventory_transactions, receipts, allocations, shipments
├── crm
│   └── customer_profiles, opportunities, quotes, interactions
├── projects
│   └── projects, work_orders, bill_of_materials, production_records
├── pulse
│   └── metric_definitions, metric_snapshots, dashboards
├── crew
│   └── employee_profiles, schedules, attendance, time_entries
└── ledger
    └── accounts, billing_profiles, invoices, journal_entries
```

A WMS shipment, CRM opportunity and Ledger invoice can all reference the same `core.customers.id`.

This allows you to preserve referential integrity while maintaining application-specific business logic.

### Rules I would enforce across the database

| Rule                     | Implementation principle                               |
| ------------------------ | ------------------------------------------------------ |
| Tenant isolation         | Tenant-scoped queries, policies and foreign keys       |
| Unique identity          | One canonical identifier per entity                    |
| Referential integrity    | Database-enforced relationships                        |
| Duplicate prevention     | Unique constraints and controlled entity matching      |
| Transaction integrity    | Atomic operations for critical changes                 |
| Auditability             | Actor, timestamp, source and change history            |
| Deletion protection      | Archival and restricted deletion of referenced records |
| Concurrent modifications | Locking or optimistic concurrency controls             |
| Historical accuracy      | Immutable transactional snapshots where necessary      |
| Financial integrity      | Balanced entries and controlled posting/reversals      |

One important nuance: shared master data does not mean every historical transaction should dynamically reflect changes
to master data.

If a customer changes its billing address, a previously issued invoice should preserve the billing address used when
that invoice was issued.

## 9. Design standalone fallbacks for every integration

This is where your 63 configurations become particularly important.

Every cross-application dependency should have an intentional standalone behavior.

| Capability                | Without connected app           | With connected app                   |
| ------------------------- | ------------------------------- | ------------------------------------ |
| Project material planning | Manual material requirements    | WMS inventory reservations           |
| Project labor             | Manual hours or external import | Crew-approved time entries           |
| Customer onboarding       | Core customer creation          | CRM relationship management          |
| WMS billing               | Charge export                   | Ledger invoice workflow              |
| Employee assignment       | Basic employee directory        | Crew workforce management            |
| Financial reporting       | Basic domain reports            | Pulse cross-domain analytics         |
| Quote conversion          | Export approved quote           | Projects creation workflow           |
| Order fulfillment         | Manual/API order intake         | Connected project/customer workflows |

The standalone fallback should not recreate the entire missing application.

For example, WMS should provide a basic employee directory for assigning warehouse tasks. It should not recreate Crew's
attendance, scheduling and workforce management engine.

This prevents your six applications from gradually turning into six competing versions of the same ERP.

## 10. Make subscription upgrades and downgrades seamless

You should treat application activation as a platform lifecycle operation.

_Figure 6: example customer subscription lifecycle. Initial purchase WMS: customers, products and facilities
established. Adds Projects (WMS · Projects): existing customers and SKUs become available in Projects. Adds Crew and
Ledger (WMS · Projects · Crew · Ledger): actual labor costing and billing workflows become available. Later removes
Crew (WMS · Projects · Ledger): historical labor costs are preserved; future labor entry returns to an approved
standalone workflow._

Purchasing an application should trigger entitlement activation, default configuration, navigation updates,
capability resolution, onboarding and optional historical-data processing.

Removing an application should disable new operations in that domain, preserve necessary historical relationships,
provide appropriate data export and apply your contractual retention policy.

**Never automatically delete operational data simply because an application subscription was canceled.**

## 11. Create a universal entity experience

I would also establish a shared component system for how entities are presented across KitStak.

For example, wherever a customer name appears, clicking it could open a universal customer detail panel.

_Figure 7: a universal customer panel for Acme Products (CUST-000142 · Customer · Active) with sections Overview ·
Warehouse · Relationship · Projects · Financials, showing primary contact, customer id, account owner and active
since, labeled "Unified customer record · KitStak Core". Caption: concept with fictional data and a fully entitled
account._

This same universal entity panel could be accessed from WMS, CRM, Projects or Ledger, with sections dynamically
resolved by application entitlement and user permissions.

You should standardize this experience for customers, products, employees, facilities, vendors, projects and other
commonly referenced entities.

That will make the applications feel substantially more cohesive.

## 12. Structure the monorepo around platform and domain boundaries

I would work toward a repository structure resembling the following.

```text
kitstak-platform/
├── apps/
│   ├── portal/
│   ├── wms/
│   ├── crm/
│   ├── projects/
│   ├── pulse/
│   ├── crew/
│   └── ledger/
├── packages/
│   ├── platform/
│   │   ├── identity/
│   │   ├── tenancy/
│   │   ├── entitlements/
│   │   ├── permissions/
│   │   ├── capabilities/
│   │   ├── configuration/
│   │   ├── events/
│   │   └── audit/
│   ├── master-data/
│   │   ├── customers/
│   │   ├── products/
│   │   ├── employees/
│   │   ├── vendors/
│   │   └── facilities/
│   ├── domains/
│   │   ├── wms/
│   │   ├── crm/
│   │   ├── projects/
│   │   ├── pulse/
│   │   ├── crew/
│   │   └── ledger/
│   ├── integrations/
│   ├── contracts/
│   ├── database/
│   ├── design-system/
│   ├── entity-components/
│   ├── navigation/
│   ├── observability/
│   └── testing/
└── docs/
    ├── platform/
    ├── architecture/
    ├── domain-specifications/
    ├── reference-intelligence/
    ├── integration-contracts/
    └── modernization/
```

The apps directory primarily contains application experiences and composition.

The domains directory contains business logic.

The platform directory contains cross-cutting infrastructure.

The master-data directory contains shared canonical entity services.

The integrations directory coordinates interactions between domains without allowing unrestricted cross-domain
dependencies.

You should enforce these boundaries with automated dependency rules rather than relying on developers and AI agents to
remember them.

## 13. Test every configuration automatically

Since there are only six applications, you can programmatically generate every purchasing configuration.

```ts
const applications = ['wms', 'crm', 'projects', 'pulse', 'crew', 'ledger'];

const configurations = Array.from({ length: 2 ** applications.length }, (_, mask) =>
  applications.filter((_, index) => mask & (1 << index)),
);
```

This generates all 64 configurations.

_Figure 8: subscription configuration test coverage, one square per configuration: 0 apps 1, 1 app 6, 2 apps 15,
3 apps 20, 4 apps 15, 5 apps 6, 6 apps 1. Total configurations 64._

Every configuration should have automated baseline tests verifying:

| Test                     | Expected outcome                                 |
| ------------------------ | ------------------------------------------------ |
| Portal navigation        | Only entitled and authorized applications appear |
| Direct URL access        | Unauthorized application routes are blocked      |
| API authorization        | Unlicensed operations are rejected               |
| Master data              | Required shared entities remain accessible       |
| Standalone functionality | No missing application dependencies              |
| Cross-app workflows      | Only eligible capabilities activate              |
| Global search            | Results respect entitlement and permissions      |
| Subscription changes     | Data integrity survives activation and removal   |
| Tenant isolation         | No cross-customer data leakage                   |

Run lightweight configuration tests across all 64 combinations. Reserve more expensive end-to-end workflow tests for
standalone applications, important integration combinations and the complete suite.

Extend configuration tests with permission contract tests, representative roles, resource scopes, field-level access,
revocation and negative authorization cases. See Section 18.

This should become a permanent CI/CD quality gate.

## 14. Use REA across the entire KitStak ecosystem

I would expand your reverse-engineering initiative beyond Logiwa and establish reference intelligence for each domain.

| KitStak application | Potential reference benchmarks | Primary focus                                         |
| ------------------- | ------------------------------ | ----------------------------------------------------- |
| WMS                 | Logiwa iO, Manhattan           | Inventory and warehouse execution                     |
| CRM                 | HubSpot, Salesforce            | Customer lifecycle and commercial workflows           |
| Projects            | Procore, Monday.com            | Project organization and operational execution        |
| Pulse               | Power BI, Datadog              | Metrics, monitoring and actionable intelligence       |
| Crew                | Deputy, UKG                    | Workforce scheduling and timekeeping                  |
| Ledger              | QuickBooks, NetSuite           | Accounting integrity and financial workflows          |
| Portal & Core       | Microsoft 365, Odoo, Zoho One  | Entitlements, shared data and application integration |

These are suggested behavioral benchmarks, not assertions that their internal architectures should be copied.

The reference intelligence for each application should ultimately feed into a larger KitStak Enterprise Architecture
Specification.

Your REA agent discovers mature operational behavior. Your architecture agent determines how that behavior fits into
the KitStak ecosystem. Your implementation agents build against approved specifications.

## 15. Establish an ecosystem-wide modernization strategy

I would not start by refactoring each application independently. You risk making each application better in isolation
while making the overall ecosystem worse.

Instead, modernize the shared foundation first.

_Figure 9: modernization order. 01 Platform discovery: audit all six applications, shared packages, schemas and
dependencies. 02 Canonical entity architecture: identify duplicate customer, employee, product and facility models.
03 Core platform consolidation: centralize identity, tenancy, entitlements, permissions and master data. 04 Domain
isolation: establish authoritative business logic and single-writer ownership. 05 Capability-driven experiences: make
navigation, forms, dashboards and workflows configuration-aware. 06 Cross-application orchestration: implement events,
commands and optional integration workflows. 07 Application modernization: apply REA-derived specifications to each
individual application. 08 Commercial readiness: validate all configurations, upgrades, downgrades and operational
workflows._

## 16. Master architecture audit prompt

This is the prompt I would give your primary coding agent before initiating any ecosystem-wide refactoring.

### KitStak Enterprise Platform — Architecture Consolidation and Modernization Directive

**Objective**

Transform KitStak into a unified, modular, commercially deployable enterprise software ecosystem consisting of six
independently licensed applications:

- KitStak WMS
- KitStak CRM
- KitStak Projects
- KitStak Pulse
- KitStak Crew
- KitStak Ledger

All subscriptions include the KitStak Portal and shared platform infrastructure.

The architecture must support all 63 non-empty application combinations and a potential portal-only configuration
without maintaining separate application implementations for each configuration.

**Architectural principles**

1. Every application must provide standalone operational value.
2. Shared master data must have one canonical source of truth.
3. Application-specific transactional data must have explicit domain ownership.
4. Application subscriptions must dynamically resolve available capabilities.
5. Purchasing additional applications must progressively enhance existing workflows.
6. Cross-application integrations must be optional and configuration-aware.
7. Applications must not duplicate business logic owned by another domain.
8. Historical data integrity must survive subscription changes.
9. Tenant isolation, authorization and entitlements must be enforced server-side.
10. The platform must preserve a consistent design system and entity experience.
11. Every application must dynamically resolve the user experience from organization configuration, application
    access, roles, granular permissions, resource scope and operational state.

**Phase 1 — Read-only ecosystem audit**

Inspect the complete KitStak-platform monorepo, including all applications, packages, database schemas, migrations,
API endpoints, authentication services, permission systems and shared components.

Identify:

- Duplicate master data entities.
- Conflicting database schemas.
- Redundant business logic.
- Circular application dependencies.
- Hardcoded application availability.
- Missing entitlement enforcement.
- Cross-domain database writes.
- Inconsistent authorization.
- Inconsistent entity identifiers.
- Redundant data entry.
- Inconsistent navigation and design patterns.
- Missing standalone workflows.
- Missing cross-application integration contracts.
- Technical debt and production-readiness risks.

Document actual implementation evidence, including repository paths, symbols, dependencies and relevant tests.

Do not assume the proposed architecture reflects the current implementation.

**Phase 2 — Canonical architecture**

Produce a proposed KitStak Core architecture defining:

- Tenant and organization management.
- Identity and membership.
- Subscription entitlements.
- Capability resolution.
- Role-based and resource-scoped authorization.
- Canonical master data.
- Domain ownership.
- Event infrastructure.
- Workflow orchestration.
- Audit history.
- Shared configuration.
- Global search.
- Universal entity components.
- Shared design system.

For every shared entity, identify its canonical owner, permitted writers, consumers, validation rules, lifecycle and
historical-data requirements.

- Centralized deny-by-default authorization, custom roles, field-level access, segregation of duties and permission
  revocation.

**Phase 3 — Configuration intelligence**

Define an application manifest and capability registry for all six applications.

For every application and capability, document:

- Required application entitlements.
- Required user permissions.
- Data dependencies.
- Standalone behavior.
- Integrated behavior.
- Navigation and presentation requirements.
- Activation and deactivation behavior.
- Historical-data preservation requirements.
- Effective user access, role combinations, field-level visibility, resource scope and contextual business rules.

Programmatically generate and validate all 64 possible subscription configurations.

Validate representative role combinations, negative authorization cases, permission changes and cross-tenant access
across the subscription matrix.

**Phase 4 — Reference intelligence**

Incorporate authorized REA findings from mature reference applications into independently designed KitStak domain
specifications.

Distinguish observed behavior, verified requirements, inferred behavior and unresolved assumptions.

Do not allow reference applications to override KitStak's approved platform architecture.

**Phase 5 — Modernization plan**

Produce a dependency-ordered refactoring plan that prioritizes shared platform infrastructure before individual
application modernization.

Avoid destructive rewrites and unnecessary framework migrations.

Establish characterization tests before modifying existing behavior.

Every proposed change must identify affected domains, migration requirements, regression risks and measurable
acceptance criteria.

**Required deliverables**

- Current-state ecosystem architecture map.
- Target-state ecosystem architecture map.
- Canonical entity registry.
- Data ownership matrix.
- Application dependency graph.
- Application manifest registry.
- Capability registry.
- Cross-application integration matrix.
- Subscription lifecycle specification.
- Standalone workflow matrix.
- Configuration test matrix.
- Technical debt register.
- Dependency-ordered modernization backlog.
- Data migration and reconciliation strategy.
- Production-readiness assessment.
- Permission registry, role templates, authorization policy matrix and role-based regression tests.

**Execution restrictions**

Begin in read-only discovery and architecture assessment mode.

Do not modify production code, database schemas or migrations until the initial audit and proposed modernization plan
have been reviewed and approved.

Do not introduce new abstractions without demonstrating the problem they solve.

The final architecture must make KitStak feel like one cohesive platform regardless of which combination of
applications a customer purchases.

## 17. The ultimate KitStak experience

Consider how a fully subscribed customer could operate across all six applications without repeatedly entering the
same information.

_Figure 10: one connected operational record. CRM: customer opportunity and quote created (customer, scope, pricing
and service requirements). Projects: approved quote converted into project (existing customer, scope, BOM and
commercial terms). WMS: inventory allocated to work orders (existing SKUs, material requirements and quantities).
Crew: employees assigned and labor captured (existing project, work order and employee IDs). WMS: finished goods
received and shipped (production output, inventory movements and shipment records). Ledger: billable activities
converted into invoices (approved pricing, quantities, labor and fulfillment charges). Pulse: performance and
profitability analyzed (revenue, costs, labor, throughput and operational KPIs)._

This is especially valuable for a business like Team 1, where quoting, co-packing, production, warehousing, labor and
fulfillment are not independent activities. They are different stages of the same commercial transaction.

### My recommended architectural direction

| Architectural decision  | Recommendation                                    |
| ----------------------- | ------------------------------------------------- |
| Product model           | Modular enterprise SaaS                           |
| Platform foundation     | KitStak Core                                      |
| Portal                  | Universal, entitlement-driven front door          |
| Database                | Shared relational platform with domain boundaries |
| Master data             | Canonical, centrally governed entities            |
| Business logic          | Domain-owned services                             |
| Application integration | Events and explicit service contracts             |
| Subscription model      | Entitlement and capability registry               |
| UI architecture         | Progressive enhancement                           |
| Deployment architecture | Modular monolith initially                        |
| Quality assurance       | Automated configuration and domain testing        |
| Refactoring strategy    | Platform-first, domain-by-domain                  |

I would make Enter Once, Use Everywhere a formal KitStak architectural principle.

Every time an employee creates a customer, enters a SKU, records labor, approves a quote or confirms a shipment, the
platform should evaluate how that information can be reused across the ecosystem without compromising domain
ownership, authorization or historical accuracy.

The commercial advantage is that the more KitStak applications a customer purchases, the more valuable their existing
data becomes. You are not just selling additional software; you are unlocking additional capabilities within their
existing operational environment.

**Scope qualification:** I have not audited your latest monorepo for this assessment. KitStak Core, the proposed
schema boundaries, application ownership, integration capabilities and repository structure are architectural
recommendations. They should be reconciled against your existing implementation before initiating migrations or major
refactoring. The first actual engineering task should be a comprehensive ecosystem-wide data ownership and dependency
audit.

## 18. Dynamic Role-Based Application Architecture

The entire platform must be dynamic based on who is using it, what responsibilities they have and what data they are
authorized to access. The organization owns the same applications regardless of who logs in; the individual experience
is dynamically composed based on effective access.

### 18.1 Multidimensional application configuration

| Layer                           | Question / example                                                                           |
| ------------------------------- | -------------------------------------------------------------------------------------------- |
| 01 — Organization entitlements  | Which applications has the company purchased? WMS, Projects, Crew, Ledger.                   |
| 02 — Organization configuration | Which features and workflows are enabled? Lot tracking, approval workflows, labor tracking.  |
| 03 — User application access    | Which purchased applications can this user access? WMS and Projects.                         |
| 04 — Roles and permissions      | What actions can this user perform? Receive, pick, view work orders.                         |
| 05 — Resource and data scope    | Which records can this user access? Facility A, assigned customers, assigned projects.       |
| 06 — Contextual business rules  | What actions are valid in the current operational state? Cannot modify a completed shipment. |

All six layers resolve into a personalized KitStak experience: applications, navigation, dashboards, data, actions and
workflows.

### 18.2 Dynamic application experiences

| Role               | Accessible applications (illustrative)  | Experience                                                        |
| ------------------ | --------------------------------------- | ----------------------------------------------------------------- |
| Owner / Executive  | WMS, CRM, Projects, Pulse, Crew, Ledger | Executive overview, revenue, profitability, operations, workforce |
| Warehouse Manager  | WMS, Projects, Pulse, Crew              | Inventory, receiving, outbound, tasks                             |
| Warehouse Employee | WMS                                     | My tasks, receiving, picking, packing                             |
| Project Manager    | CRM, Projects, WMS, Crew, Pulse         | My projects, work orders, materials, labor, schedule              |
| Accounting Manager | Ledger, CRM, Pulse                      | Invoices, receivables, payables, reports                          |
| Customer User      | WMS, Projects                           | My inventory, my projects, my shipments                           |

Illustrative role simulator — Owner / Executive (synthetic data)

| Monthly revenue | Gross margin | Active projects | Employees |
| --------------- | ------------ | --------------- | --------- |
| $428,500        | 28.4%        | 24              | 86        |

Quick actions: View financials • Review performance • Manage organization.

### 18.3 Centralized permission architecture

| Model                     | Purpose                             | Example                           |
| ------------------------- | ----------------------------------- | --------------------------------- |
| RBAC                      | Role-based access control           | Warehouse Manager                 |
| ABAC                      | Attribute-based access control      | Assigned facility only            |
| ReBAC                     | Relationship-based access control   | Assigned project or customer      |
| Entitlement-based access  | Commercial subscription enforcement | Organization owns WMS             |
| State-based authorization | Operational restrictions            | Only draft invoices can be edited |

These models should work together through a centralized authorization service within KitStak Core. A user should be
able to hold multiple roles simultaneously, including different roles across different applications. Do not force
customers to select one global role.

| Application | Assigned role   |
| ----------- | --------------- |
| WMS         | Administrator   |
| CRM         | Read-only       |
| Projects    | Project Manager |
| Pulse       | Analyst         |
| Crew        | Supervisor      |
| Ledger      | No access       |

### 18.4 Granular permission structure

Permissions should be defined at the capability level rather than exclusively at the page level.

```text
wms.inventory.read
wms.inventory.adjust
wms.receiving.create
wms.receiving.confirm
wms.shipments.create
wms.shipments.confirm
wms.shipments.reverse
projects.work_orders.read
projects.work_orders.create
projects.work_orders.approve
crew.time_entries.read
crew.time_entries.approve
crew.pay_rates.read
ledger.invoices.read
ledger.invoices.create
ledger.invoices.approve
ledger.invoices.void
```

A warehouse supervisor may confirm shipments but not reverse them. An accounting employee may create invoices but not
approve or void them.

### 18.5 Custom role management

Provide predefined role templates for each application while allowing organization administrators to create custom
roles. Sensitive permissions, such as financial posting, payroll access and inventory adjustments, should have
additional controls.

Role configuration — Warehouse Supervisor (illustrative static permission editor)

| Resource                 | View | Create | Edit | Approve |
| ------------------------ | ---- | ------ | ---- | ------- |
| WMS / Inventory          | Yes  | —      | Yes  | —       |
| WMS / Receiving          | Yes  | Yes    | Yes  | —       |
| WMS / Shipping           | Yes  | Yes    | —    | —       |
| WMS / Adjustments        | —    | —      | —    | —       |
| CRM / Customers          | —    | —      | —    | —       |
| CRM / Opportunities      | —    | —      | —    | —       |
| CRM / Quotes             | —    | —      | —    | —       |
| Projects / Projects      | Yes  | —      | —    | —       |
| Projects / Work orders   | Yes  | —      | —    | —       |
| Projects / Production    | —    | —      | —    | —       |
| Pulse / Dashboards       | —    | —      | —    | —       |
| Pulse / Reports          | —    | —      | —    | —       |
| Crew / Employees         | Yes  | —      | —    | —       |
| Crew / Time entries      | —    | —      | —    | —       |
| Crew / Pay rates         | —    | —      | —    | —       |
| Ledger / Invoices        | —    | —      | —    | —       |
| Ledger / Payments        | —    | —      | —    | —       |
| Ledger / Journal entries | —    | —      | —    | —       |

10 permissions enabled. This example is a static, editable Word table, not an operational permission editor.

### 18.6 Dynamic behavior across the entire platform

| Platform component | Dynamic behavior                        |
| ------------------ | --------------------------------------- |
| Portal             | Accessible applications only            |
| Sidebar            | Relevant navigation items               |
| Dashboard          | Role-specific KPIs                      |
| Global search      | Authorized records only                 |
| Create menu        | Permitted creation actions              |
| Data tables        | Authorized records and columns          |
| Detail pages       | Permission-aware sections               |
| Forms              | Editable, read-only or hidden fields    |
| Notifications      | Relevant operational alerts             |
| Reports            | Authorized metrics and data             |
| Automations        | Authorized triggers and actions         |
| Mobile scanner     | Assigned operational workflows          |
| API                | Server-side permission enforcement      |
| Exports            | Authorized fields and records           |
| Audit history      | Appropriate visibility and traceability |

A warehouse employee should be able to see a customer's name and shipping instructions without seeing their payment
terms, negotiated rates or profitability. That is field-level authorization, not just application-level authorization.

### 18.7 Testing implications

64 subscription configurations × N organization configurations × N custom role configurations × N resource and data
scopes × N operational states = dynamic application experience resolved at runtime.

Use automated permission contract tests, policy tests, property-based testing, representative role scenarios and
negative authorization tests. Default to deny unless explicitly authorized. Verify server-side enforcement, permission
revocation, segregation of duties, cross-tenant isolation and field-level restrictions, including exports and search.

### 18.8 KitStak Enterprise Architecture Principles

| Principle                         | Meaning                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Enter Once, Use Everywhere        | Canonical data is shared across authorized applications without redundant entry.                                               |
| Purchase What You Need            | Every application operates independently while progressively integrating with the broader ecosystem.                           |
| See What You Need                 | Every user experience is dynamically composed based on entitlements, roles, permissions and resource scope.                    |
| Act Within Your Authority         | Every operational action is validated against centralized authorization and business rules.                                    |
| One Platform, One Source of Truth | All applications operate against governed, authoritative data and domain-owned business logic.                                 |
| Preserve Operational Integrity    | Subscription changes, role changes and configuration changes must never compromise historical data or transactional integrity. |

Modular: What the organization purchases. Configurable: How the organization operates. Personalized: What each
individual user can see and do. All three should be governed by KitStak Core.

**Scope qualification:** Role templates, permission names and authorization models are proposed architectural
specifications, not verified descriptions of the existing implementation.
