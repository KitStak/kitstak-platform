-- OA-20 (ADR-026): the two test trials end on their own while billing is off: `test-walker-co`
-- CRM on 2026-12-17 and `veda-test` Projects on 2026-12-18. This check shows, for each of the two
-- organizations, every entitlement row with its status, source and end date, the access each app
-- reads now by the same rule as the code (`moduleAccess` in packages/entitlements/src/read.ts: a
-- trial at or past its end is view only, not locked, not full), the trial dates on the billing
-- account, and the row count of every app table that holds the organization's data.
--
-- Retention: run it once before 2026-12-17 (the baseline) and again after 2026-12-18. The trial
-- row should read view only, nothing else in it should change, and every count should be the same
-- or higher (view only still reads; expiry deletes nothing, SUBSCRIPTION_LIFECYCLE.md TR-4,
-- ADR-015, ADR-022). A later manual grant (OA-19 style, a person with the owner's approval):
--   node deploy/with-prod-db.mjs pnpm --filter @kitstak/entitlements grant grant <org-slug> <app>
-- then this check again: the app reads full and the counts are unchanged.
--
-- Read only: it changes nothing. A read only transaction, rolled back. Prints NOTICE lines only.
-- Other organizations: psql -v orgs=slug-a,slug-b (default the two test organizations).
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-19-oa20-trial-expiry-check.sql'
\set ON_ERROR_STOP on
\if :{?orgs}
\else
\set orgs 'test-walker-co,veda-test'
\endif
begin read only;
set local time zone 'UTC';
select set_config('oa20.orgs', :'orgs', true);

do $$
declare
  org_slug text;
  org record;
  ent record;
  acct record;
  t record;
  tenant record;
  n bigint;
  schema_total bigint;
  last_schema text;
  view_only integer := 0;
begin
  raise notice 'OA-20 check at %', to_char(now(), 'YYYY-MM-DD HH24:MI:SS TZ');
  foreach org_slug in array string_to_array(current_setting('oa20.orgs'), ',')
  loop
    select o.id, o.slug, o.name into org from core.organization o where o.slug = trim(org_slug);
    if org.id is null then
      raise notice '%: no organization with this slug', trim(org_slug);
      continue;
    end if;
    raise notice '== % (%)', org.slug, org.id;

    select a.trial_started_at, a.trial_ends_at into acct from core.billing_accounts a where a.org_id = org.id;
    raise notice '  billing account: trial started %, trial ends %',
      coalesce(acct.trial_started_at::text, 'none'), coalesce(acct.trial_ends_at::text, 'none');
    if exists (select 1 from core.billing_subscriptions s where s.org_id = org.id) then
      raise notice '  billing subscription: present (status %)',
        (select string_agg(s.status, ', ') from core.billing_subscriptions s where s.org_id = org.id);
    else
      raise notice '  billing subscription: none';
    end if;

    -- The access rule of packages/entitlements/src/read.ts (moduleAccess), row by row. An app
    -- with no row is locked.
    for ent in
      select e.module, e.status, e.source, e.current_period_end, e.revoked_at, e.updated_at,
             case
               when e.status = 'active' then 'full'
               when e.status = 'trialing' then
                 case when e.current_period_end is null or now() < e.current_period_end then 'full' else 'view only' end
               when e.status = 'past_due' then
                 case when e.current_period_end is null then 'view only'
                      when now() <= e.current_period_end + interval '7 days' then 'full'
                      else 'view only' end
               when e.status = 'canceled' then
                 case when e.source = 'manual' then 'locked'
                      when e.current_period_end is not null and now() < e.current_period_end then 'full'
                      else 'view only' end
               else 'locked'
             end as access
        from core.entitlements e
       where e.org_id = org.id
       order by e.module
    loop
      raise notice '  entitlement %: status %, source %, ends %, revoked %, updated % -> reads %',
        ent.module, ent.status, ent.source, coalesce(ent.current_period_end::text, 'never'),
        coalesce(ent.revoked_at::text, 'no'), ent.updated_at, ent.access;
      if ent.source = 'trial' and ent.access = 'view only' then
        view_only := view_only + 1;
      end if;
    end loop;
    if not exists (select 1 from core.entitlements e where e.org_id = org.id) then
      raise notice '  entitlement: no rows (every app locked)';
    end if;

    -- App data: every base table with an org_id column in the app schemas, counted for this org.
    schema_total := 0;
    last_schema := null;
    for t in
      select c.table_schema, c.table_name
        from information_schema.columns c
        join information_schema.tables tt
          on tt.table_schema = c.table_schema and tt.table_name = c.table_name and tt.table_type = 'BASE TABLE'
       where c.column_name = 'org_id' and c.table_schema in ('crm', 'pm', 'pulse', 'crew', 'ledger')
       order by 1, 2
    loop
      if last_schema is not null and last_schema <> t.table_schema then
        raise notice '  % total: % row(s)', last_schema, schema_total;
        schema_total := 0;
      end if;
      last_schema := t.table_schema;
      execute format('select count(*) from %I.%I where org_id = $1', t.table_schema, t.table_name)
        into n using org.id;
      schema_total := schema_total + n;
      if n > 0 then
        raise notice '  rows %.%: %', t.table_schema, t.table_name, n;
      end if;
    end loop;
    if last_schema is not null then
      raise notice '  % total: % row(s)', last_schema, schema_total;
    end if;

    for tenant in select w.schema_name, w.status from core.wms_tenants w where w.org_id = org.id loop
      raise notice '  WMS warehouse schema % (status %): % table(s)', tenant.schema_name, tenant.status,
        (select count(*) from information_schema.tables x
          where x.table_schema = tenant.schema_name and x.table_type = 'BASE TABLE');
    end loop;
  end loop;
  raise notice 'OA-20 check: % trial row(s) now read view only', view_only;
end $$;

rollback;
