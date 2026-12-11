-- F-124 audit: apps that staff turned off by hand before the fix, which a billing sync may turn back on.
--
-- READ ONLY. Changes nothing: it runs in a read only transaction and ends with ROLLBACK. A person
-- reads the notices and, for each row that was a staff revoke (abuse or a customer request), revokes
-- it again with the grant tool so it holds:
--   pnpm --filter @kitstak/entitlements grant revoke <org-slug> <app>
--
-- Before F-124 a staff revoke set core.entitlements to status canceled, source manual, and the next
-- Stripe sync for a subscription that still billed the app set it back to active. F-124 adds
-- core.entitlements.revoked_at, set only by a new revoke, so rows revoked before the migration are not
-- held. This lists every manual canceled row without revoked_at: staff decide which were revokes.
-- A revoke that a sync already turned back on reads as an ordinary Stripe row and cannot be found
-- here; staff check their own records of revokes for those.
--
-- Run after migration 0020_core_entitlement_revokes. Idempotent: run it as often as you like.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-11-f124-manual-revoke-audit.sql'
\set ON_ERROR_STOP on
begin;
set transaction read only;

do $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select e.org_id, o.slug, o.name, e.module, e.updated_at
    from core.entitlements e
    left join core.organization o on o.id = e.org_id
    where e.source = 'manual'
      and e.status = 'canceled'
      and e.revoked_at is null
    order by e.updated_at desc
  loop
    n := n + 1;
    raise notice 'manual canceled: org % (%) app % since %', coalesce(r.slug, r.org_id::text), coalesce(r.name, '?'), r.module, r.updated_at;
  end loop;
  raise notice 'F-124 audit: % manual canceled row(s) without revoked_at', n;
end $$;

rollback;
