# T-10 identity reconciliation

## Order of operations

1. Run [the aggregate audit](../../deploy/data-fixes/2026-12-13-t10-customer-audit.sql) and verify the Core journal.
   Stop for conflicting codes, inconsistent account links or mismatched item owners. Shared contact information
   is a review signal only. Apply Core 0024 before 0025. Remove the WMS seed sweep (#321) before 0025.
2. Apply Core 0026. Confirm RLS on all three new tables. Deploy WMS product retention (#324) before
   inserting product aliases. Snapshot the database before changing a live environment.
3. Run [the backfill](../../deploy/data-fixes/2026-12-13-t10-identity-backfill.sql) as one transaction
   with an administrative PostgreSQL connection. It rolls back by default. Review the counts in Preview first.
   Stop if a source is inconsistent. After review, change only the final ROLLBACK to COMMIT in the running copy.
   After commit, a dry run against unchanged data must return zero new mappings.
4. Check unlinked records per org. Only an authorized reviewer can resolve ambiguous supplier names or missing
   customer mappings. For established vendors use an approved wms_vendor_id in external_refs. Ledger catalog
   records need an explicit core_item_id in external_refs. A service line does not imply a stock item.
   New business relationships remain in record_links. Check each app permission before resolving a source ID.

## What the job copies

- Facility identity uses the WMS warehouse UUID first, then Crew and Pulse site UUIDs. Linked sites use explicit
  pointers only. Missing required pointers, conflicting targets and conflicting site names abort the transaction.
- Crew person UUIDs and names are preserved. No payroll, badge, login or timekeeping details move. WMS users
  require a verified Crew link in the same organization.
- WMS product pointers retain their Core IDs. A new Pulse SKU retains its UUID and requires either an existing
  Core customer reference or no customer. A conflicting SKU stays unresolved.
- Only unambiguous, active, new WMS suppliers create Core vendor identities, visible to the organization's
  authorized vendor readers. Only the name, supplier classification and WMS ID move. No customer address or
  contact information is copied. Existing company names never cause an automatic merge.

## Recovery and limits

The backfill is additive. It leaves the application tables intact. Before commit, roll back on any error.
After commit, suspend further imports and compare the database snapshot with the new records. Retain IDs
already referenced in business records. Never truncate the registry or delete customers to undo the import.
The backfill is a snapshot. It does not switch every application writer or enroll new rows continuously.
Reviewed identity corrections, continuous updates and the remaining app adapters need separate deployment.

## Recurring reconciliation

Apply 0027 before the Portal identity job and 0029 before its extension step. Core 0028 is the
separate opt-in shared directory. The protected Portal job visits up to 100 organizations per
ten-minute tick in order of last attempt. It runs enrollment and extension links in one transaction
per organization. A failed step rolls back both so no consumer sees half a change. Other organizations
continue. Check for a missing success time or an attempt later than the last success in
`core.identity_sync_runs`. A long gap between attempts across all tenants also warrants checking
Vercel Cron delivery and the Portal cron secret configuration.

An organization can have only one warehouse schema because `core.wms_tenants.org_id` is the primary key.
WMS generates supplier IDs with `crypto.randomUUID()`. The audit found zero non-UUID vendor IDs in five
production and three Preview schemas. A malformed eligible ID deliberately fails the transaction with
SQLSTATE 22P02. Review the legacy record and its references before retrying. Never assign a random
replacement ID. Equal supplier names for distinct verified clients keep separate identities. Same-client
ambiguities and unrelated Core companies still need a reviewed link. Pulse item links require the same
customer and, when supplied, the same warehouse product. Existing pointers are never overwritten.
