# Warehouse bill delivery pilot

T-23 starts with the explicit WMS send command. The existing bill change notifications
and invoice source key stay in place. No external mail, payment or posting is part of delivery.

1. Apply Core 0030 and then Ledger 0021. Keep the old sender until the receiver is running.
2. Set `KITSTAK_BILL_OUTBOX=1` on Ledger first. Verify the Ledger role can read only
   its own deliveries. Then enable the same switch on WMS. An unset switch keeps the old path.
3. In an isolated workspace send one approved bill, drain twice and check for one invoice draft
   under the existing WMS source key. A processed delivery means Ledger accepted the inbox
   note. Drafting still checks the current bill and the Ledger accounting rules.
4. To revert, stop new publication by clearing the WMS switch. Drain pending deliveries before
   clearing the Ledger switch. Leave both tables in place.

## Failure handling

The sender writes the event and receipt in one statement under the request transaction.
The receiver holds a row lock while it writes the local inbox. Disconnect rolls back both.
A failed handler rolls back its savepoint. Retries wait 30, 60, 120 and 240 seconds before
the fifth failure parks the delivery. Invalid contracts park immediately. No error bodies
or credentials are stored.

For a workspace with access, inspect counts without retrieving bill payloads.

```sql
select reason,count(*) from core.event_deliveries
where org_id = $1 and consumer = 'ledger' and parked_at is not null group by reason;
```

After correcting a handler failure, an active owner or admin opens Portal at
`/settings/organization/deliveries` and retries that failure once. The recovery
transaction verifies membership, tenant, failure time and reason, then records the
actor and previous attempt count. Invalid contracts need separate review. A processed
receipt cannot be replayed. The transport switch is off by default.

## December 14 delivery rehearsal

On disposable loopback PostgreSQL with the October KitStak seed, run
`REQUIRE_BILL_SEED=1 pnpm --filter kitstak-ledger exec vitest run src/server/domain/wms-bills.db.test.ts src/server/domain/bill-delivery.db.test.ts`.
The flag makes a missing fixture fail the run. The seed generates IDs, so the test locates the
approved $904.98 bill by number, copies its lines to a separate January period and publishes
a versioned event. Five tests passed with no skips. The first drain made one draft for 90,498
cents, the second made zero and a new event for the same bill left exactly one live draft.
This exercises the publisher and restricted Ledger consumer locally. The hosted sender and
receiver remain off pending a separate Preview activation check.

## T-23 ordered changes and operations

Apply Core 0032 and Ledger 0022 before enabling the new reader. Keep Ledger's
`KITSTAK_BILL_OUTBOX=1` and enable WMS `KITSTAK_BILL_CHANGES_OUTBOX=1` only after
the reader is ready. WMS emits approved, moved_to_draft, recalculated, renumbered,
canceled, deleted and exported as distinct warehouse_bill v1 events. The legacy
change writer remains the default. Roll back the writer first and drain before
disabling the reader. The Ledger handler always reconciles the current bill.

A failed receipt blocks subsequent changes to that bill. Other bills can proceed.
Organization owners and admins use Portal → Organization → Bill deliveries. Correct
the failing handler before retrying. A retry records actor, receipt, attempt count
and failure reason. An invalid payload requires a reviewed repair before recovery.
No invoice is posted by the operator page.

Portal identity ticks with `KITSTAK_BILL_RETENTION=1` remove at most 100 completed
bill envelopes per organization per tick after all receipts have been processed
for 90 days. Unsettled deliveries never expire. Recovery audit entries have a
separate 365 day lifetime and batch limit of 100. Keep disabled until approved
for the environment. Accounting documents are unaffected.
