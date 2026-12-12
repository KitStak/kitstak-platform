# OR-88 local walk of #241 at e7f2b10c (contains #236 and main)

Local only: WMS, Ledger and Portal dev servers on 127.0.0.1, a database built with
`deploy/ci/db-setup.sh` plus the Ledger seed, signed in as the seeded owner of the `kitstak` org.
WMS was set to view only by changing that org's local `core.entitlements` row (trial ended), and back.

1. Full access: bill 2611010000000001 approved, Send to Ledger, one Ledger draft at $1,020.41, sent as INV-1063 (01 to 05).
2. View only: Connected apps still shows KitStak WMS (View only); From WMS offers nothing; the send of the
   draft from bill 2611010000000005 is refused with the plan message (06 to 08). A draft by hand from a page
   loaded before the switch is deferred and makes no invoice (10, 11).
3. Full again: the same draft sends as INV-1064 at $904.98 (09).

Database check after the walk: INV-1063 = 102041 cents = bill 2611010000000001; INV-1064 = 90498 cents =
bill 2611010000000005; no invoice for bill 2611010000000002.
