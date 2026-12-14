# Projects recipe execution

December 14. Replaced the unconditional owner role on CRM and WMS recipes with
the creator's current membership and project creation check. Disabled automations,
a disabled deal recipe capability, missing creators and demotion hold the run before
claiming a record. The CRM and WMS sweeps exclude prior claims before taking their first
50 results. CRM skips archived boards. Thirteen local tests passed across recipe actors
and event access, including a live PostgreSQL membership downgrade. Before rollout,
inspect enabled recipes for pending records behind previously claimed deals. This
change does not activate a new recipe or replace polling with deal.won.v1.

The PostgreSQL sweep test held a recipe after demotion, then created only Sale 51
behind 50 existing claims after access was restored. Repeating the sweep created
nothing. In protected Projects Preview on 7234b6dd, the owner selected the Sales
deal handoff template with no historical lookback. A synthetic won deal was seeded,
two manual checks showed one QSH project, and the recipe was disabled again.
This checks the scanner, not the CRM transition or the scheduled wake.
