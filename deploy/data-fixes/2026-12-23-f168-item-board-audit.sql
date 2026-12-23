-- F-168 audit: CRM files and updates whose board is not the board of their item.
--
-- READ ONLY. Changes nothing: it runs in a read only transaction and ends with ROLLBACK.
--
-- A file (crm.files) and an update (crm.updates) carry the board of their item. Before F-168 a move to
-- another board did not carry all of them along. This counts the rows that are out of step, per
-- organization, and prints a total. 2026-12-23-f168-item-board-links.sql puts them right.
--
-- Counts only: no file name, text or item name is printed. Idempotent: run it as often as you like.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-23-f168-item-board-audit.sql'
\set ON_ERROR_STOP on
begin;
set transaction read only;

do $$
declare
  r record;
  total_files bigint := 0;
  total_updates bigint := 0;
begin
  for r in
    select o.id, o.slug,
           (select count(*) from crm.files f join crm.items i on i.id = f.item_id and i.org_id = f.org_id
             where f.org_id = o.id and f.board_id is distinct from i.board_id) as files,
           (select count(*) from crm.updates u join crm.items i on i.id = u.item_id and i.org_id = u.org_id
             where u.org_id = o.id and u.board_id is distinct from i.board_id) as updates
      from core.organization o
     order by o.slug, o.id
  loop
    continue when r.files = 0 and r.updates = 0;
    raise notice 'organization % (%): % files and % updates are not on the board of their item',
      r.slug, r.id, r.files, r.updates;
    total_files := total_files + r.files;
    total_updates := total_updates + r.updates;
  end loop;
  raise notice 'total: % files and % updates are not on the board of their item', total_files, total_updates;
end $$;

rollback;
