-- F-28: move the street address out of the CRM Industry field.
--
-- On the Glow Co. trial account (CRM Accounts board) a street address was saved as an Industry
-- label, so the account card shows "E 6th Street, Suite 200, Austin, TX 78702" as its industry. The
-- code that made it was not found (fix list F-28); this fixes the data by hand.
--
-- For every Industry label in any org whose name looks like a street address (it ends in a state
-- and ZIP code such as ", TX 78702", or starts with a street number and a street word), on every
-- account that carries it:
--   1. the label is taken off the account's Industry (its other industries stay);
--   2. the address goes into the account's HQ (location) column, unless HQ already holds an address
--      that is not a part of it: "Austin, TX" is replaced by the full address, any other address is
--      kept and the label's text is only reported. A replaced HQ drops its old coordinates, which
--      belonged to the shorter address.
-- Then the label is removed from the Industry column's options.
--
-- Read on production on Dec 12, 2026 (read only): one label (`l_338fog`, org bad3cc44) on one
-- account, "BG-TEST Glow Co.", whose HQ reads "Austin, TX".
--
-- Idempotent: once the label is gone nothing matches. Prints one NOTICE per change. Wrapped in a
-- transaction: review the notices, then COMMIT (or ROLLBACK) at the prompt.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-12-f28-crm-industry-address.sql'
\set ON_ERROR_STOP on
begin;

do $$
declare
  lbl record;
  it record;
  hq_col text;
  current_hq text;
begin
  for lbl in
    select c.id as column_id, c.org_id, c.board_id, l->>'id' as label_id, l->>'name' as label_name
      from crm.columns c
     cross join lateral jsonb_array_elements(coalesce(c.settings->'labels', '[]'::jsonb)) l
     where c.key = 'industry'
       and c.type = 'dropdown'
       and c.deleted_at is null
       and (
             (l->>'name') ~ ', [A-Z]{2} [0-9]{5}(-[0-9]{4})?$'
          or (l->>'name') ~* '^[0-9]+[a-z]? +[a-z0-9 .]+(street|\mst\M|avenue|\mave\M|road|\mrd\M|boulevard|\mblvd\M)'
           )
  loop
    select c.key into hq_col
      from crm.columns c
     where c.board_id = lbl.board_id and c.type = 'location' and c.deleted_at is null
     order by (c.key = 'hq') desc, c.position
     limit 1;

    for it in
      select i.id, i.name, i.values
        from crm.items i
       where i.board_id = lbl.board_id
         and i.org_id = lbl.org_id
         and i.values->'industry'->'labelIds' ? lbl.label_id
    loop
      update crm.items
         set values = jsonb_set(
               values,
               '{industry,labelIds}',
               coalesce(
                 (select jsonb_agg(x) from jsonb_array_elements(values->'industry'->'labelIds') x
                   where x <> to_jsonb(lbl.label_id)),
                 '[]'::jsonb)),
             updated_at = now()
       where id = it.id;
      raise notice 'org % | account % | Industry label "%" taken off', lbl.org_id, it.name, lbl.label_name;

      if hq_col is null then
        raise notice 'org % | account % | no location column; address not moved: %', lbl.org_id, it.name, lbl.label_name;
        continue;
      end if;

      current_hq := nullif(btrim(it.values->hq_col->>'address'), '');
      if current_hq is null or position(lower(current_hq) in lower(lbl.label_name)) > 0 then
        update crm.items
           set values = jsonb_set(
                 values,
                 array[hq_col],
                 (coalesce(values->hq_col, '{}'::jsonb) - 'lat' - 'lng')
                   || jsonb_build_object('address', lbl.label_name)),
               updated_at = now()
         where id = it.id;
        raise notice 'org % | account % | % "%" -> "%"', lbl.org_id, it.name, hq_col, coalesce(current_hq, ''), lbl.label_name;
      else
        raise notice 'org % | account % | % kept as "%"; label text was "%"', lbl.org_id, it.name, hq_col, current_hq, lbl.label_name;
      end if;
    end loop;

    update crm.columns
       set settings = jsonb_set(
             settings,
             '{labels}',
             coalesce(
               (select jsonb_agg(x) from jsonb_array_elements(settings->'labels') x
                 where x->>'id' <> lbl.label_id),
               '[]'::jsonb)),
           updated_at = now()
     where id = lbl.column_id;
    raise notice 'org % | Industry option "%" removed', lbl.org_id, lbl.label_name;
  end loop;
end $$;

\prompt 'Type COMMIT to keep these changes, anything else to roll back: ' answer
select (:'answer' = 'COMMIT') as keep \gset
\if :keep
  commit;
\else
  rollback;
\endif
