-- T-10 (ME-10): link Pulse services to the shared catalog service that has exactly the same code.
--
-- A Pulse service (pulse.vas_services) is linked to a shared catalog service (core.catalog_entries,
-- kind 'service') through core.catalog_bindings. Some services have no link (the accepted limitation
-- under directive 6.6: 22 on Preview on Dec 14, 2026). The rule then was "do not infer a code from a
-- name", and this file keeps it. It links a service only when all of these hold:
--   - the service is live (not deleted) and has no link yet;
--   - a catalog service of the same organization, not archived, has exactly the Pulse code
--     (trimmed, upper case, as the app itself stores a code: setNativeCode in native-catalog.ts);
--   - Pulse codes are unique per organization without case, so there is at most one such service
--     and one such catalog code.
-- Names are never compared. A code that differs in any character is left alone.
--
-- The link records who made it (actor_id is required). This file uses the person who last saved the
-- catalog code in that organization (core.catalog_history), so the link is attributed to someone of
-- the organization who chose that code. A catalog code with no history row is skipped and reported.
--
-- On Dec 14, 2026 no Pulse code matched a catalog code on Preview or production, so today this
-- prints "nothing to do". It becomes useful once an owner has made catalog services with the Pulse
-- codes (Portal, Settings, Organization, Directory, Catalog). Run
-- 2026-12-23-t10-catalog-coverage-audit.sql first to see what it would link.
--
-- Departments (ME-11) and documents (ME-12) have no rule like this one: a Crew person has no
-- department field and an attachment has no document type, so each needs a person to pick a code.
--
-- Expect one NOTICE per link and a total. Idempotent: a linked service is skipped, so a second run
-- prints "nothing to do". Wrapped in a transaction: review the notices, then COMMIT (or ROLLBACK) at
-- the prompt.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-23-t10-service-code-bindings.sql'
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';

do $$
declare
  r record;
  linked int := 0;
  skipped int := 0;
begin
  if to_regclass('core.catalog_bindings') is null or to_regclass('pulse.vas_services') is null then
    raise exception 'core.catalog_bindings or pulse.vas_services is missing; nothing changed';
  end if;

  for r in
    select n.org_id, n.id, n.code as pulse_code, c.code,
           (select h.actor_id from core.catalog_history h
             where h.org_id = c.org_id and h.entry_id = c.id
             order by h.version desc limit 1) as actor_id
      from pulse.vas_services n
      join core.catalog_entries c
        on c.org_id = n.org_id and c.kind = 'service' and not c.archived and c.code = upper(btrim(n.code))
     where n.deleted_at is null
       and not exists (select from core.catalog_bindings b
                        where b.org_id = n.org_id and b.kind = 'service' and b.native_id = n.id)
     order by n.org_id, n.code, n.id
     for update of n
  loop
    if r.actor_id is null then
      skipped := skipped + 1;
      raise notice 'org % service % code "%": skipped, the catalog code has no saved history to name who chose it',
        r.org_id, r.id, r.pulse_code;
      continue;
    end if;
    insert into core.catalog_bindings (org_id, kind, native_id, code, actor_id)
    values (r.org_id, 'service', r.id, r.code, r.actor_id)
    on conflict (org_id, kind, native_id) do nothing;
    linked := linked + 1;
    raise notice 'org % service % code "%": linked to catalog service %', r.org_id, r.id, r.pulse_code, r.code;
  end loop;

  if linked = 0 and skipped = 0 then
    raise notice 'nothing to do: no unlinked Pulse service has the exact code of a catalog service';
  else
    raise notice 'linked %, skipped %', linked, skipped;
  end if;
end $$;

\prompt 'Type COMMIT to keep these links, anything else to roll back: ' answer
select (:'answer' = 'COMMIT') as keep \gset
\if :keep
  commit;
\else
  rollback;
\endif
