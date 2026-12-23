-- F-168: put CRM files and updates on the board of their item.
--
-- A file (crm.files) and an update (crm.updates) carry the board of their item. Before F-168 a move to
-- another board did not carry all of them along. This sets `board_id` to the item's board on every
-- row that differs, for files and updates of items and subitems, also those in the trash. It changes
-- nothing else: no content, no dates, no item. A row whose item belongs to another organization is
-- never touched.
--
-- Run it after the release with the F-168 change is live, or a move made in between can leave new rows
-- behind (then run it again). Run 2026-12-23-f168-item-board-audit.sql first to see the counts.
--
-- Do it before an old board is removed from the trash for good: that also removes every file still
-- marked with that board.
--
-- Expect one NOTICE per organization with rows to change, and a total. Idempotent: a second run prints
-- "nothing to do". Wrapped in a transaction: review the notices, then COMMIT (or ROLLBACK) at the
-- prompt.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-23-f168-item-board-links.sql'
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';

do $$
declare
  o record;
  n_files bigint;
  n_updates bigint;
  total_files bigint := 0;
  total_updates bigint := 0;
begin
  for o in select id, slug from core.organization order by slug, id loop
    -- Items first, locked the way a move locks them, so none can change board in between.
    perform 1 from crm.items i
      where i.org_id = o.id
        and (exists (select from crm.files f
                      where f.item_id = i.id and f.org_id = i.org_id and f.board_id is distinct from i.board_id)
          or exists (select from crm.updates u
                      where u.item_id = i.id and u.org_id = i.org_id and u.board_id is distinct from i.board_id))
      order by i.id
      for no key update;

    update crm.files f set board_id = i.board_id
      from crm.items i
     where i.id = f.item_id and i.org_id = f.org_id and f.org_id = o.id
       and f.board_id is distinct from i.board_id;
    get diagnostics n_files = row_count;

    update crm.updates u set board_id = i.board_id
      from crm.items i
     where i.id = u.item_id and i.org_id = u.org_id and u.org_id = o.id
       and u.board_id is distinct from i.board_id;
    get diagnostics n_updates = row_count;

    continue when n_files = 0 and n_updates = 0;
    raise notice 'organization % (%): % files and % updates put on the board of their item',
      o.slug, o.id, n_files, n_updates;
    total_files := total_files + n_files;
    total_updates := total_updates + n_updates;
  end loop;

  if total_files = 0 and total_updates = 0 then
    raise notice 'nothing to do: every file and update is on the board of its item';
  else
    raise notice 'total: % files and % updates', total_files, total_updates;
  end if;
end $$;

\prompt 'Type COMMIT to keep these changes, anything else to roll back: ' answer
select (:'answer' = 'COMMIT') as keep \gset
\if :keep
  commit;
\else
  rollback;
\endif
