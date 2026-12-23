# Reference intelligence

**Status: Live.** What mature products do in each domain, what KitStak decided for itself, and where the platform rule wins (PROC-05, [`BRIEF.md`](BRIEF.md) section 14). The spec of an app is the decision. This page never overrides a spec or [`TARGET.md`](TARGET.md).

## How to read it

Each finding carries one evidence level, so an observation is never mistaken for a guess:

- **Observed**: seen in the running product, with a dated capture in this repository.
- **Documented**: stated by the vendor's own help or product pages. Only the Datadog page was opened (2026-12-23). The others were read through search results that quote or sum up the page, because the work environment could not reach those sites. Open the page before building on a detail.
- **Reported**: stated by a customer of the vendor about its own setup, read the same way. It may not hold elsewhere.
- **Inferred**: a reasoned guess. Verify it before it becomes a requirement.

Rules:

- A reference is a benchmark for behavior. Its internal design, wording and look are not copied.
- A finding becomes a requirement only when a KitStak spec says so.
- A new app, or a new domain in an app, gets a row in the index and at least one finding before its spec is approved.

## Index

| Domain          | References                              | Reference material                                                                                                                                                                                                                                 | KitStak spec                                                                       |
| --------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| WMS             | Logiwa iO, Manhattan                    | [`LOGIWA_REFERENCE.md`](../../apps/wms/references/LOGIWA_REFERENCE.md), [`01-orders.md`](../../apps/wms/references/logiwa-spec/01-orders.md) and its siblings, [`outbound.md`](../../apps/wms/references/logiwa-live/outbound.md) and its siblings | [`BUILD_PLAN.md`](../../apps/wms/docs/BUILD_PLAN.md)                               |
| CRM             | monday.com CRM, HubSpot, Salesforce     | [`00-PARITY-CHECKLIST.md`](../../apps/crm/docs/reference/00-PARITY-CHECKLIST.md) and its siblings                                                                                                                                                  | [`ARCHITECTURE.md`](../../apps/crm/docs/ARCHITECTURE.md)                           |
| Projects        | Procore, monday.com                     | This page                                                                                                                                                                                                                                          | [`SPEC.md`](../projects/SPEC.md), [Programs `SPEC.md`](../programs/SPEC.md)        |
| Pulse           | Easy Metrics, Nulogy, Power BI, Datadog | [`competitors.md`](../pulse/research/competitors.md)                                                                                                                                                                                               | [`SPEC.md`](../pulse/SPEC.md)                                                      |
| Crew            | Deputy, UKG                             | This page, with the product scope in [`REFERENCE.md`](../crew/REFERENCE.md)                                                                                                                                                                        | [`SPEC.md`](../crew/SPEC.md)                                                       |
| Ledger          | QuickBooks Online, NetSuite             | This page, with the product scope in [`REFERENCE.md`](../ledger/REFERENCE.md)                                                                                                                                                                      | [`SPEC.md`](../ledger/SPEC.md)                                                     |
| Portal and Core | Microsoft 365, Odoo, Zoho One           | This page, with signup and billing in [`COMPETITORS.md`](../billing/research/COMPETITORS.md)                                                                                                                                                       | [`SUBSCRIPTION_LIFECYCLE.md`](SUBSCRIPTION_LIFECYCLE.md), [`TARGET.md`](TARGET.md) |

## Findings

### WMS

| Finding                                                                                                                                                                                                                     | Level      | KitStak decision                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------- |
| Logiwa iO screens, fields, statuses and flows for orders, fulfillment, inbound, inventory and settings, captured in a sandbox on 2026-11-05 and 2026-11-09                                                                  | Observed   | The build plan sets what is matched and what is improved, module by module                        |
| Manhattan runs wave and waveless work side by side: large blocks as a wave, single orders at once ([Order Streaming](https://www.manh.com/solutions/supply-chain-management-software/warehouse-management/order-streaming)) | Documented | KitStak has wave rules. Releasing single orders with no wave is not in the build plan and is open |

Platform rule that wins: each organization has its own warehouse schema, and the customer record is owned by Core, not by the WMS.

### CRM

| Finding                                                                                                                                                                                                                              | Level      | KitStak decision                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Converting a lead makes an account, a contact and optionally an opportunity, and the lead becomes read only ([Salesforce](https://help.salesforce.com/s/articleView?language=en_US&id=sales.faq_leads_what_happens_when.htm&type=5)) | Documented | Same shape: a lead is matched to or creates an account and a contact, with an optional deal (`crm-convert.ts`). The lead stays on its board, marked qualified |
| Record access can be all, the team's or the person's own records ([HubSpot](https://knowledge.hubspot.com/user-management/manage-user-permissions))                                                                                  | Documented | Access follows the board and its privacy, not record ownership                                                                                                |
| Shell, board, views and settings of monday.com                                                                                                                                                                                       | Inferred   | The checklist marks what no live pass confirmed. Its colors and sizes come from a published style package                                                     |

Platform rule that wins: a won customer becomes a Core customer that every app shares. The CRM owns quotes and Ledger owns estimates (RC-06).

### Projects

| Finding                                                                                                                                                                                                                                                             | Level      | KitStak decision                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------- |
| An approved commitment change order moves its amount into committed costs in the budget, and a pending one shows apart ([Procore](https://support.procore.com/products/online/user-guide/project-level/commitments/tutorials/create-a-commitment-change-order-cco)) | Documented | Projects keeps no cost budget. Quote, budget and actual are in Pulse (Pulse spec 4.10) |
| Private boards show only to the people invited ([monday.com](https://support.monday.com/hc/en-us/articles/360019222479-Permissions-on-monday-com))                                                                                                                  | Documented | Same rule: a private project is missing, not forbidden, for a person who is not on it  |
| Dependencies are a paid tier feature on monday.com ([plans](https://support.monday.com/hc/en-us/articles/115005320209-Available-plan-types-on-monday-AI-work-platform))                                                                                             | Documented | Dependencies are part of the app, with no tier inside it                               |

Platform rule that wins: Projects plans the work, the WMS executes it and Pulse reports its cost (ADR-025).

### Pulse

| Finding                                                                                                                                                                                          | Level      | KitStak decision                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Power BI subscription mails an image made with the data rights of its owner, not of each reader ([Microsoft](https://learn.microsoft.com/en-us/power-bi/collaborate-share/end-user-subscribe)) | Documented | Improved on: a report with money goes only to people who may see money, and that is checked again when it is built (Pulse spec 5, `report_schedules`) |
| A Datadog monitor has alert and warning levels, recovers by itself and can report missing data ([Datadog](https://docs.datadoghq.com/monitors/configuration/))                                   | Documented | Same idea: a condition makes one alert, updates it while it lasts and resolves it when it clears. Days with no entry have their own setting           |
| Profit and cost to serve products in the 3PL market                                                                                                                                              | Inferred   | Pulse spec 12 says how Pulse differs. The research file tags each claim                                                                               |

Platform rule that wins: Pulse reads the records of other apps through bridges and never edits them.

### Crew

| Finding                                                                                                                                                                                      | Level      | KitStak decision                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------- |
| The Deputy kiosk keeps up to 24 hours of punches with no network, by PIN and not by face ([Deputy](https://help.deputy.com/hc/en-au/articles/4754315620751-Using-Deputy-in-offline-mode))    | Documented | Offline punches by number or badge with a sealed PIN. A punch over 72 hours old is kept and flagged, not lost (Crew spec 6.2) |
| Bulk approval takes submitted timesheets only ([Deputy](https://help.deputy.com/hc/en-au/articles/4689553875471-Approving-timesheets))                                                       | Documented | A week is approved per site, and an open problem blocks it (Crew spec 4.6)                                                    |
| An approved timecard is locked for the employee until the approval is removed ([University of Rochester on UKG](https://www.rochester.edu/human-resources/2024/12/27/myurhr-news-roundup-4)) | Reported   | Stronger: the database refuses any change to an approved week, and reopening needs a right and a reason                       |

Platform rule that wins: Crew is the only writer of worked time. Pulse tablets turn off while Crew is active (RC-02, OR-92).

### Ledger

| Finding                                                                                                                                                                                                                                            | Level      | KitStak decision                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| QuickBooks Online closes books by a date. A change after it can be allowed with a warning or a password ([Intuit](https://quickbooks.intuit.com/learn-support/en-us/help-article/close-books/close-books-quickbooks-online/L59LelyPM_US_en_US))    | Documented | Stricter: a closed month refuses changes in the code and in the database, and only the latest closed month reopens, with a reason (Ledger spec 4.11) |
| NetSuite closes with a checklist: lock receivables, payables and payroll, review, then close. Quick Close can mark steps done without running them ([Oracle](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N1455781.html)) | Documented | A checklist too, but a blocking step cannot be ticked away. It is checked again inside the close                                                     |

Platform rule that wins: customers and vendors are Core records, and Ledger closes the Pulse month in the same step.

### Portal and Core

| Finding                                                                                                                                                                                                                               | Level      | KitStak decision                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------- |
| A lapsed Microsoft subscription is expired, then disabled, then deleted. Most stay 30 days, then 90 ([Microsoft, for Windows 365](https://learn.microsoft.com/en-us/windows-365/subscription-ends))                                   | Documented | View only first, then a 90 day recovery period. Nothing is deleted by itself (ADR-022) |
| Removing an Odoo app deletes its records and can remove the apps that depend on it ([Odoo](https://www.odoo.com/documentation/19.0/applications/general/apps_modules.html))                                                           | Documented | The opposite: removing an app keeps its data, and no app needs another one to run      |
| Zoho One gives apps to people by hand or by rules on department, location or title ([Zoho](https://help.zoho.com/portal/en/kb/one/admin-guide/applications/configuring-conditional-assignment/articles/assign-apps-using-conditions)) | Documented | People get apps through roles. Assignment by rule is not planned and is open           |

Platform rule that wins: one organization, one set of roles and one owner per shared record, whichever apps are bought.

## Gaps

- Fifteen of the sixteen vendor links still need a person to open them and confirm the finding.
- Only Logiwa was observed in a running product. The rest is documentation, so screens and speed were not compared.
- The CRM checklist still has values to confirm in a signed in monday.com session.
- The two open items above (work with no wave, app assignment by rule) are for the owner to take up or leave.
