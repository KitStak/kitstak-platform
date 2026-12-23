-- T-10 (ME-10, ME-11, ME-12): read-only list of records with no shared catalog code. Changes nothing.
--
-- The shared catalog (core.catalog_entries: services, departments, documents) is linked to app
-- records through core.catalog_bindings: a Pulse service (pulse.vas_services) to a service code, a
-- Crew person (crew.people) to a department code, a Projects attachment (pm.attachments) to a
-- document code. The accepted limitation under directive 6.6 is that some records have no link:
-- on Dec 14, 2026 Preview had 22 services, 3 people and 5 attachments, production 28 people and 13
-- attachments. Nobody guessed a code for them, and this file does not either.
--
-- For every organization it prints, per kind, how many live records there are and how many have no
-- code, then one NOTICE per record without a code:
--   service     id, the Pulse code, and whether a live catalog service has exactly that code
--               (those are the ones 2026-12-23-t10-service-code-bindings.sql would link);
--   department  the person id, with the Crew area and labor class codes as a hint. No names;
--   document    the attachment id, the project key and the content type. No file names.
-- The owner of each organization decides the codes: Portal, Settings, Organization, Directory,
-- Catalog to make them, then the service in Pulse, the person in Crew or the file in Projects to
-- assign them.
--
-- Read only and rolled back, so there is nothing to confirm. Safe to run any number of times.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-23-t10-catalog-coverage-audit.sql'
\set ON_ERROR_STOP on
begin read only;

do $$
declare
  o record;
  r record;
  total int;
  missing int;
  all_missing int := 0;
begin
  if to_regclass('core.catalog_bindings') is null then
    raise exception 'core.catalog_bindings is missing: run the Core migrations through 0033 first; nothing changed';
  end if;

  for o in select id, name from core.organization order by name, id loop
    if to_regclass('pulse.vas_services') is not null then
      select count(*), count(*) filter (where b.native_id is null) into total, missing
        from pulse.vas_services n
        left join core.catalog_bindings b on b.org_id = n.org_id and b.kind = 'service' and b.native_id = n.id
       where n.org_id = o.id and n.deleted_at is null;
      if missing > 0 then
        raise notice 'org % (%): services % of % without a code', o.id, o.name, missing, total;
        for r in
          select n.id, n.code, n.active,
                 exists (select from core.catalog_entries c
                          where c.org_id = n.org_id and c.kind = 'service' and not c.archived
                            and c.code = upper(btrim(n.code))) as same_code
            from pulse.vas_services n
            left join core.catalog_bindings b on b.org_id = n.org_id and b.kind = 'service' and b.native_id = n.id
           where n.org_id = o.id and n.deleted_at is null and b.native_id is null
           order by n.code, n.id
        loop
          raise notice '  service % code "%" % · %', r.id, r.code,
            case when r.active then 'active' else 'inactive' end,
            case when r.same_code then 'a catalog service has this exact code' else 'no catalog service with this code' end;
        end loop;
        all_missing := all_missing + missing;
      end if;
    end if;

    if to_regclass('crew.people') is not null then
      select count(*), count(*) filter (where b.native_id is null) into total, missing
        from crew.people n
        left join core.catalog_bindings b on b.org_id = n.org_id and b.kind = 'department' and b.native_id = n.id
       where n.org_id = o.id and n.deleted_at is null;
      if missing > 0 then
        raise notice 'org % (%): people % of % without a department code', o.id, o.name, missing, total;
        for r in
          select n.id, a.code as area_code, l.code as class_code
            from crew.people n
            left join crew.areas a on a.org_id = n.org_id and a.id = n.usual_area_id
            left join crew.labor_classes l on l.org_id = n.org_id and l.id = n.labor_class_id
            left join core.catalog_bindings b on b.org_id = n.org_id and b.kind = 'department' and b.native_id = n.id
           where n.org_id = o.id and n.deleted_at is null and b.native_id is null
           order by n.id
        loop
          raise notice '  person % · usual area % · labor class %', r.id,
            coalesce(r.area_code, 'none'), coalesce(r.class_code, 'none');
        end loop;
        all_missing := all_missing + missing;
      end if;
    end if;

    if to_regclass('pm.attachments') is not null then
      select count(*), count(*) filter (where b.native_id is null) into total, missing
        from pm.attachments n
        left join core.catalog_bindings b on b.org_id = n.org_id and b.kind = 'document' and b.native_id = n.id
       where n.org_id = o.id and n.deleted_at is null;
      if missing > 0 then
        raise notice 'org % (%): attachments % of % without a document code', o.id, o.name, missing, total;
        for r in
          select n.id, n.content_type, p.key as project_key
            from pm.attachments n
            left join pm.projects p on p.org_id = n.org_id and p.id = n.project_id
            left join core.catalog_bindings b on b.org_id = n.org_id and b.kind = 'document' and b.native_id = n.id
           where n.org_id = o.id and n.deleted_at is null and b.native_id is null
           order by n.id
        loop
          raise notice '  attachment % · project % · %', r.id, coalesce(r.project_key, 'none'), r.content_type;
        end loop;
        all_missing := all_missing + missing;
      end if;
    end if;
  end loop;

  raise notice 'total without a catalog code: %', all_missing;
end $$;

rollback;
