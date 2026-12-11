-- F-114: before deploying, list the WMS users who lose warehouse access.
--
-- After F-114 a WMS user who is not an admin and has no warehouse links (user_warehouses) sees
-- no warehouses. Before, such a user saw every warehouse. The app requires at least one
-- warehouse for every user it creates, so this should find nobody; it checks the platform `wms`
-- schema and each org's warehouse schema for active users who would be affected.
--
-- Read only: it changes nothing. Prints one NOTICE per affected user and a total. Give anyone
-- it lists a warehouse in WMS Settings > Users before or right after the deploy.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-10-f114-users-without-warehouses.sql'
\set ON_ERROR_STOP on
begin read only;

do $$
declare
  s record;
  u record;
  total integer := 0;
begin
  for s in
    select table_schema from information_schema.tables
    where table_name = 'user_warehouses' and (table_schema = 'wms' or table_schema like 'wms\_%')
    order by table_schema
  loop
    for u in execute format(
      'select u.id, u.email, u.role
         from %1$I.users u
        where u.is_active
          and u.role <> ''admin''
          and not exists (select 1 from %1$I.user_warehouses uw where uw.user_id = u.id)
        order by u.email',
      s.table_schema)
    loop
      raise notice '% · % (%) has no warehouse', s.table_schema, u.email, u.role;
      total := total + 1;
    end loop;
  end loop;
  raise notice 'F-114 check: % active non-admin user(s) without a warehouse', total;
end $$;

rollback;
