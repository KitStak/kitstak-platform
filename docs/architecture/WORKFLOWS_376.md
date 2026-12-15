# Cross-application receipt coverage for PR 376

The registry in `packages/contracts/src/events/registry.ts` defines 19 destinations for seven workflow events. The first twelve rows are the new destinations. The last seven were previously routed. This inventory describes code paths. A configured, authenticated run with the relevant business record is required to verify a complete hosted flow.

| Version 1 event      | From     | To       | Effect                                                                                                                                     |
| -------------------- | -------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| work_order.released  | WMS      | Crew     | Expire the WMS plan input and refresh current quantities through the existing site mapping. Coalesce up to ten releases per pass.          |
| work_order.released  | WMS      | Projects | Update the release summary, invalidate the linked work order and open scheduled builds.                                                    |
| production.completed | Projects | Ledger   | Review program output for the billing period before preparing an invoice.                                                                  |
| inventory.received   | WMS      | Ledger   | Check bills against current PO line IDs.                                                                                                   |
| inventory.received   | WMS      | Projects | Refresh the purchase order link and show damaged or mismatched lines alongside the discrepancy recipe.                                     |
| shipment.confirmed   | WMS      | CRM      | Show the confirmation date only for a current shipped or delivered order on the linked account.                                            |
| shipment.confirmed   | WMS      | Ledger   | Review warehouse invoices for the shipment customer and verify the shipment reference.                                                     |
| time_entry.approved  | Crew     | Ledger   | Check agency bills in the approved week.                                                                                                   |
| time_entry.approved  | Crew     | Projects | Summarize approved labor by job in hundredths of an hour and flag unassigned time.                                                         |
| invoice.paid         | Ledger   | CRM      | Show a current paid invoice to authorized readers and record an opt-in owner review on explicitly linked accounts.                         |
| invoice.paid         | Ledger   | Projects | Record the payment observation and invalidate the linked invoice for a current billing check.                                              |
| deal.won             | CRM      | WMS      | Claim the notification inside the explicit validated order request and link the receipt. Reject stale or conflicting claims with HTTP 409. |
| deal.won             | CRM      | Projects | Wake the existing deal recipe, including for an otherwise idle organization.                                                               |
| work_order.released  | WMS      | Pulse    | Invalidate the source freshness marker so the next sync rereads native data.                                                               |
| production.completed | Projects | Pulse    | Invalidate the source freshness marker so the next sync rereads native data.                                                               |
| inventory.received   | WMS      | Pulse    | Invalidate the source freshness marker so the next sync rereads native data.                                                               |
| shipment.confirmed   | WMS      | Pulse    | Invalidate the source freshness marker so the next sync rereads native data.                                                               |
| time_entry.approved  | Crew     | Pulse    | Invalidate the source freshness marker so the next sync rereads native data.                                                               |
| invoice.paid         | Ledger   | Pulse    | Invalidate the source freshness marker so the next sync rereads native data.                                                               |

## Operating limits

The organization must match both sender and receiver configuration in Preview. Receiver settings are `KITSTAK_{CREW,CRM,PROJECTS,LEDGER,PULSE}_EVENTS_PREVIEW_ORG` and `KITSTAK_DEAL_WON_PREVIEW_ORG` for deal claims. These are opt-ins. No production enablement is included. Schedulers also run unrelated jobs such as email delivery. Use isolated fixtures and the scoped consumer functions for tests.

Projects observations are visible to eligible owners in Connected apps. Ledger reviews open filtered work for a human to reconcile. An agency week or customer can match several documents. Reviewing the actual source is still required before charging, posting or paying. CRM payment review is a dedicated recipe restricted to a single review action. Generic actions cannot be scheduled from it. Crew refreshes do not assign a department.

## Verification

- The relevant database suites are `workflow-updates.db.test.ts`, `deal-inbox.db.test.ts`, `workflow-reviews.db.test.ts`, `workflow-inbox.db.test.ts`, `work-order-release.db.test.ts`, `account-activity.test.ts`, `ledger-bridge.integration.test.ts` and `wms-activity.test.ts`. WMS also exercises the request repository, shared CRM deal facts and platform events tests.
- The [24 Projects methods](PROJECTS_AUTHORIZATION_376.md) and [35 other methods](AUTHORIZATION_376.md) have separate authorization evidence. Test counts may overlap across suites.
- Preview database checks on December 15, 2026 verified the four migration hashes and RLS on all three new tables. A synthetic rollback test verified Crew receipt isolation, a separate Pulse delivery, Ledger review isolation, CRM and Projects inserts, and removal of both test organizations.
