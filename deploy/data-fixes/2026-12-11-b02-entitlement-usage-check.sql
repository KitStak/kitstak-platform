-- B-02 (ADR-026): before production entitlement enforcement, list every app an organization uses
-- without an entitlement row for it.
--
-- With enforcement on, an organization without a row for an app is locked out of it. "Used" means
-- the organization has rows in that app's schema (any base table with an org_id column in crm, pm,
-- pulse, crew or ledger) or a warehouse in core.wms_tenants. A settings row an app makes on first
-- visit counts as use, so the check errs toward granting. Revoked rows still count as a row: a
-- revoke is a decision, not a gap.
--
-- Read only: it changes nothing. Prints one NOTICE per gap and a total. Each gap gets a manual
-- grant from a person with the owner's approval, for example
--   node deploy/with-prod-db.mjs pnpm --filter @kitstak/entitlements grant grant <org-slug> <app>
-- See docs/architecture/ENTITLEMENT_ACTIVATION.md section 4. Run it again right before activation.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-11-b02-entitlement-usage-check.sql'
\set ON_ERROR_STOP on
begin read only;

do $$
declare
  t record;
  gap record;
  part text[];
  used text[] := '{}';
  total integer := 0;
begin
  for t in
    select c.table_schema, c.table_name
      from information_schema.columns c
      join information_schema.tables tt
        on tt.table_schema = c.table_schema and tt.table_name = c.table_name and tt.table_type = 'BASE TABLE'
     where c.column_name = 'org_id' and c.table_schema in ('crm', 'pm', 'pulse', 'crew', 'ledger')
     order by 1, 2
  loop
    execute format(
      'select coalesce(array_agg(distinct org_id::text || %L), ''{}'') from %I.%I where org_id is not null',
      ':' || case t.table_schema when 'pm' then 'projects' else t.table_schema end,
      t.table_schema, t.table_name)
      into part;
    used := used || part;
  end loop;
  used := used || coalesce((select array_agg(distinct org_id::text || ':wms') from core.wms_tenants), '{}');

  for gap in
    select distinct coalesce(o.slug, split_part(u.k, ':', 1)) as org, split_part(u.k, ':', 2) as module
      from unnest(used) as u(k)
      left join core.organization o on o.id::text = split_part(u.k, ':', 1)
     where not exists (
       select 1 from core.entitlements e
        where e.org_id::text = split_part(u.k, ':', 1) and e.module = split_part(u.k, ':', 2))
     order by 1, 2
  loop
    raise notice '% uses % with no entitlement row', gap.org, gap.module;
    total := total + 1;
  end loop;
  raise notice 'B-02 check: % app(s) used without an entitlement row', total;
end $$;

rollback;
