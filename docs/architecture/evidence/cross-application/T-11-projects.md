# Projects recipe execution

December 14. Replaced the unconditional owner role on CRM and WMS recipes with
the creator's current membership and project creation check. Disabled automations,
a disabled deal recipe capability, missing creators and demotion hold the run before
claiming a record. The CRM sweep excludes prior claims before taking its first
50 results and skips archived boards. Twelve local tests passed across recipe actors
and event access, including a live PostgreSQL membership downgrade. Before rollout,
inspect enabled recipes for pending records behind previously claimed deals. This
change does not activate a new recipe or replace polling with deal.won.v1.
