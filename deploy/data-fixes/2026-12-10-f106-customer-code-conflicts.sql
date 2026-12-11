-- F-106: read-only check before the shared customer fix deploys. Changes nothing.
--
-- Lists WMS clients whose own core.customers row is gone while another customer of the same org
-- holds the exact same code. Until F-106 a save of such a client deleted that other customer (with
-- its invoices' customer link); after F-106 the save is refused with "Ask KitStak support to link
-- the two". Each client listed needs that link before or soon after the deploy.
--
-- Checks the platform `wms` schema and every org's warehouse schema in core.wms_tenants. Prints
-- one NOTICE per client and a total. Read only and rolled back, so there is nothing to confirm.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-10-f106-customer-code-conflicts.sql'
\set ON_ERROR_STOP on
begin read only;

do $$
declare
  t record;
  r record;
  hits int := 0;
begin
  for t in select schema_name, org_id from core.wms_tenants order by schema_name loop
    for r in execute format(
      'select c.id::text as client_id, c.code, h.id as holder_id, h.name as holder_name,
              h.deleted_at is not null as archived
         from %I.clients c
         join core.customers h on h.org_id = $1 and h.code = c.code and h.id::text <> c.id::text
        where not exists (select 1 from core.customers own where own.id::text = c.id::text)
        order by c.code', t.schema_name)
      using t.org_id
    loop
      hits := hits + 1;
      raise notice 'schema % client % (%) conflicts with core customer % (%), archived %',
        t.schema_name, r.client_id, r.code, r.holder_id, r.holder_name, r.archived;
    end loop;
  end loop;
  raise notice 'conflicting clients: %', hits;
end $$;

rollback;
