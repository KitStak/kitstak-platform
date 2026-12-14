# Approved pricing in Ledger

Ledger 0023 follows Ledger 0022, CRM 0011 and Core 0032. Deploy the Ledger consumer first.
Enable KITSTAK_QUOTE_OUTBOX=1 on Ledger, verify a protected Preview, then enable the same
switch on CRM for that environment. Leave both unset elsewhere until the rollout is approved.

A new CRM approval referencing an accepted Ledger estimate appends quote.approved.v1 and its
Ledger delivery in the same transaction. The CRM approver needs access to the linked deal and
account, organization admin rights, the pricing capability and Ledger money read and invoice
write rights. The estimate must match the customer, currency and integer total and remain current.
Standalone approvals and approvals before activation have no Ledger delivery. Existing receipts
remain historical. Reading or exporting one never republishes it.

Open the matching Ledger estimate with invoice write and money read rights. Select **Record
CRM approval**. Ledger rechecks access and the accepted terms. The timeline should show one
CRM quote approval. No invoice is created. The button disappears after success. Reloading the
estimate only reads the status.

Failures roll back the activity row. Retry delays start at 30 seconds and double. After five
failures, fix the mismatch and use the Portal organization delivery screen to requeue a handler
failure. A malformed contract needs engineering review. Complete the queued delivery on the
estimate page. Disable the CRM switch first to pause new events. Keep Ledger enabled to drain.

The Portal identity job removes up to 100 fully processed quote envelopes per organization
older than 90 days only when both KITSTAK_BILL_RETENTION and KITSTAK_QUOTE_RETENTION are
set to 1. The commercial receipt, estimate and activity stay intact. The shared recovery audit
has its own 365-day window under the original retention gate. Pending and parked deliveries
stay available.
