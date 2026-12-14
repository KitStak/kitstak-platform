# F-29 rate follow-up

December 14, 2026. Protected Driftwood Preview, six modules. Additional to the three paired handoffs in V-006.
[PR #350](https://github.com/KitStak/kitstak-platform/pull/350/checks). Pending independent evidence review.

The original jobs kept their deal totals as quotes. A quote without costs led to an incorrect
message saying there was no quote. Pulse now distinguishes missing costs and an absent plan.
A CRM deal total is never converted to a price. The per-unit form can offer an explicit unit
rate from the shared deal reader.

The owner opened the fourth synthetic deal in Pulse 469f4489c2. CRM supplied an explicit USD
unit price of 57.25 and a 572.50 total. The owner entered 10 units. The price box contained
57.2500 without manual price input. Saving opened J-1006. A scoped database read confirmed
one CRM-origin plan, 10 units, 57250 revenue cents, 57.2500 job unit price and the same
Core customer as WMS QAJUN14. The follow-up commit tests currency, permission and missing
rate behavior. The local overview and pricing suites passed 18 tests. No work was logged.

The December 14 ownership audit matched every row in the checked populations across
three active Preview warehouse schemas. Counts were 13 WMS clients, 84 WMS products, 24 active
WMS vendors, four active warehouses, 18 nondeleted Pulse items, five nondeleted Pulse sites,
three nondeleted Crew people and two nondeleted Crew sites. Clients match by organization
and Core ID. Other sources match by organization, source type and native ID. These 153
source mappings can represent fewer distinct business entities.
