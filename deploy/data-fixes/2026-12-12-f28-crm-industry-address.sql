-- F-28: move the street address out of the CRM Industry field.
--
-- On the Glow Co. trial account (CRM Accounts board) a street address was saved as an Industry
-- label, so the account card shows "E 6th Street, Suite 200, Austin, TX 78702" as its industry. The
-- code that made it was not found (fix list F-28); this fixes the data by hand.
--
-- The fix touches one label only, named by its org, board, column and label id, and checks the
-- label's text before it changes anything. It never guesses which other labels are addresses: an
-- earlier pattern match also caught real industries such as "5G Broadband".
--   1. the label is taken off each account that carries it (their other industries stay);
--   2. the address goes into that account's HQ (location) column, unless HQ already holds an address
--      that is not a part of it: "Austin, TX" is replaced by the full address, any other address is
--      kept and the label's text is only reported. A replaced HQ drops its old coordinates;
--   3. the label is removed from the Industry column's options.
-- It stops with an error, changing nothing, if a saved view, automation or saved filter on the
-- board, or a dashboard widget in the org, refers to the label.
--
-- Read on production on Dec 12, 2026 (read only): the label `l_338fog` on column 2554d941 of board
-- 1c3f4c64 (org bad3cc44) is on one account, "BG-TEST Glow Co.", whose HQ reads "Austin, TX". No
-- view, automation, saved filter or dashboard widget refers to it. Expect three notices: label taken off, HQ replaced,
-- option removed.
--
-- Idempotent: once the label is gone it prints "nothing to do". Wrapped in a transaction: review the
-- notices, then COMMIT (or ROLLBACK) at the prompt.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-12-f28-crm-industry-address.sql'
\set ON_ERROR_STOP on
begin;

do $$
declare
  target_org constant uuid := 'bad3cc44-5e44-4b11-8d1b-024c6ac8363a';
  target_board constant uuid := '1c3f4c64-dccb-4c3a-8d30-b4cb669c67de';
  target_column constant uuid := '2554d941-bf6a-4fb7-9854-7901845158dd';
  target_label constant text := 'l_338fog';
  expected_name constant text := 'E 6th Street, Suite 200, Austin, TX 78702';
  label_name text;
  refs int;
  it record;
  hq_col text;
  current_hq text;
begin
  select btrim(l->>'name') into label_name
    from crm.columns c
   cross join lateral jsonb_array_elements(coalesce(c.settings->'labels', '[]'::jsonb)) l
   where c.id = target_column
     and c.org_id = target_org
     and c.board_id = target_board
     and c.key = 'industry'
     and c.deleted_at is null
     and l->>'id' = target_label;

  if label_name is null then
    raise notice 'F-28: label % is not on column %; nothing to do', target_label, target_column;
    return;
  end if;
  if label_name <> expected_name then
    raise exception 'F-28: label % reads "%", expected "%"; nothing changed', target_label, label_name, expected_name;
  end if;

  select (select count(*) from crm.views v
           where v.board_id = target_board and v.deleted_at is null and v.config::text like '%' || target_label || '%')
       + (select count(*) from crm.automations a
           where a.board_id = target_board and a.deleted_at is null
             and (a.trigger::text || a.conditions::text || a.actions::text) like '%' || target_label || '%')
       + (select count(*) from crm.saved_filters f
           where f.board_id = target_board and f.filter::text like '%' || target_label || '%')
       + (select count(*) from crm.dashboard_widgets w
           where w.org_id = target_org and w.config::text like '%' || target_label || '%')
    into refs;
  if refs > 0 then
    raise exception 'F-28: % saved view, automation, filter or dashboard widget refers to label %; nothing changed', refs, target_label;
  end if;

  select c.key into hq_col
    from crm.columns c
   where c.board_id = target_board and c.type = 'location' and c.deleted_at is null
   order by (c.key = 'hq') desc, c.position
   limit 1;

  for it in
    select i.id, i.name, i.values
      from crm.items i
     where i.board_id = target_board
       and i.org_id = target_org
       and i.values->'industry'->'labelIds' ? target_label
  loop
    update crm.items
       set values = jsonb_set(
             values,
             '{industry,labelIds}',
             coalesce(
               (select jsonb_agg(x) from jsonb_array_elements(values->'industry'->'labelIds') x
                 where x <> to_jsonb(target_label)),
               '[]'::jsonb)),
           updated_at = now()
     where id = it.id;
    raise notice 'account % | Industry label "%" taken off', it.name, label_name;

    if hq_col is null then
      raise notice 'account % | no location column; address not moved: %', it.name, label_name;
      continue;
    end if;

    current_hq := nullif(btrim(it.values->hq_col->>'address'), '');
    if current_hq is null or position(lower(current_hq) in lower(label_name)) > 0 then
      update crm.items
         set values = jsonb_set(
               values,
               array[hq_col],
               (coalesce(values->hq_col, '{}'::jsonb) - 'lat' - 'lng')
                 || jsonb_build_object('address', label_name)),
             updated_at = now()
       where id = it.id;
      raise notice 'account % | % "%" -> "%"', it.name, hq_col, coalesce(current_hq, ''), label_name;
    else
      raise notice 'account % | % kept as "%"; label text was "%"', it.name, hq_col, current_hq, label_name;
    end if;
  end loop;

  update crm.columns
     set settings = jsonb_set(
           settings,
           '{labels}',
           coalesce(
             (select jsonb_agg(x) from jsonb_array_elements(settings->'labels') x
               where x->>'id' <> target_label),
             '[]'::jsonb)),
         updated_at = now()
   where id = target_column;
  raise notice 'Industry option "%" removed', label_name;
end $$;

\prompt 'Type COMMIT to keep these changes, anything else to roll back: ' answer
select (:'answer' = 'COMMIT') as keep \gset
\if :keep
  commit;
\else
  rollback;
\endif
