-- F-128 audit: Ledger bill lines saved before the fix whose purchase order line (or Pulse job) is not the org's own.
--
-- READ ONLY. Changes nothing: it runs in a read only transaction and ends with ROLLBACK. A person
-- reads the notices and fixes anything wrong by hand in Ledger (open the bill, take the purchase order
-- or the job off the line, or pick the right one, and save). A posted bill cannot be edited: void it
-- and enter it again if its match matters.
--
-- Before F-128, saving a bill line took `wms_po_line_id` and `wms_po_code` from the client with only a
-- uuid shape check, so a line could point at another org's purchase order line, or carry a made up
-- code, and an org with no WMS showed that code with no receipt check. The fix checks every new or
-- changed link; a link a bill already had is kept as stored on an edit, so rows from before the fix
-- stay until someone changes them. This lists them.
--
-- For every `ledger.bill_lines` row with `wms_po_line_id` set it prints a line when:
--   1. the org has no active warehouse in core.wms_tenants ("no warehouse");
--   2. the org's warehouse schema has no purchase order tables ("no purchase order tables");
--   3. the id is not a line in the org's own `<schema>.purchase_order_lines` ("not in the org's warehouse");
--   4. the line is the org's own but the stored code is not the code of its purchase order
--      ("code differs", with both codes).
-- Then, for every `ledger.bill_lines` row with `pulse_job_id` set, a line when the job is not in the
-- org's own `pulse.jobs` (no screen or import sets one today, so none are expected).
-- Each line names the org, the bill number, its status, the line position, the stored id and code.
--
-- Schema names come only from core.wms_tenants, are checked against the WMS name pattern, and are
-- quoted with format('%I'). Values are passed with USING. Idempotent: run it as often as you like.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-12-f128-bill-po-line-audit.sql'
\set ON_ERROR_STOP on
begin;
set transaction read only;

do $$
declare
  o record;
  r record;
  schema_name text;
  has_tables boolean;
  checked integer := 0;
  found integer := 0;
  jobs_found integer := 0;
begin
  if to_regclass('ledger.bill_lines') is null then
    raise notice 'ledger.bill_lines not found: nothing to check';
    return;
  end if;

  for o in
    select distinct bl.org_id, org.slug
      from ledger.bill_lines bl
      join core.organization org on org.id = bl.org_id
     where bl.wms_po_line_id is not null
     order by org.slug
  loop
    schema_name := null;
    if to_regclass('core.wms_tenants') is not null then
      select w.schema_name into schema_name
        from core.wms_tenants w
       where w.org_id = o.org_id and w.status = 'active'
       limit 1;
    end if;
    if schema_name is not null and schema_name !~ '^wms(_[0-9a-f]{32})?$' then
      raise notice 'org % | skipped: warehouse schema name "%" does not match the WMS pattern', o.slug, schema_name;
      continue;
    end if;
    has_tables := schema_name is not null
      and to_regclass(format('%I.purchase_order_lines', schema_name)) is not null
      and to_regclass(format('%I.purchase_orders', schema_name)) is not null;

    for r in
      select b.number, b.status, b.deleted_at is not null as deleted, bl.position,
             bl.wms_po_line_id::text as line_id, coalesce(bl.wms_po_code, '') as code
        from ledger.bill_lines bl
        join ledger.bills b on b.org_id = bl.org_id and b.id = bl.bill_id
       where bl.org_id = o.org_id and bl.wms_po_line_id is not null
       order by b.number, bl.position
    loop
      checked := checked + 1;
      if schema_name is null then
        found := found + 1;
        raise notice 'org % | bill % (%) line % | po line % code "%" | no warehouse',
          o.slug, coalesce(r.number, 'draft'), r.status || case when r.deleted then ', deleted' else '' end,
          r.position, r.line_id, r.code;
      elsif not has_tables then
        found := found + 1;
        raise notice 'org % | bill % (%) line % | po line % code "%" | no purchase order tables in %',
          o.slug, coalesce(r.number, 'draft'), r.status || case when r.deleted then ', deleted' else '' end,
          r.position, r.line_id, r.code, schema_name;
      else
        declare
          po_code text;
          exists_line boolean;
        begin
          execute format(
            'select true, po.code from %I.purchase_order_lines l
               join %I.purchase_orders po on po.id = l.purchase_order_id
              where l.id::text = $1 limit 1', schema_name, schema_name)
            into exists_line, po_code
            using r.line_id;
          if exists_line is null then
            found := found + 1;
            raise notice 'org % | bill % (%) line % | po line % code "%" | not in the org''s warehouse %',
              o.slug, coalesce(r.number, 'draft'), r.status || case when r.deleted then ', deleted' else '' end,
              r.position, r.line_id, r.code, schema_name;
          elsif po_code is distinct from nullif(r.code, '') then
            found := found + 1;
            raise notice 'org % | bill % (%) line % | po line % | code differs: stored "%", warehouse "%"',
              o.slug, coalesce(r.number, 'draft'), r.status || case when r.deleted then ', deleted' else '' end,
              r.position, r.line_id, r.code, coalesce(po_code, '');
          end if;
        end;
      end if;
    end loop;
  end loop;

  if to_regclass('pulse.jobs') is not null then
    for r in
      select org.slug, b.number, b.status, b.deleted_at is not null as deleted, bl.position,
             bl.pulse_job_id::text as job_id
        from ledger.bill_lines bl
        join ledger.bills b on b.org_id = bl.org_id and b.id = bl.bill_id
        join core.organization org on org.id = bl.org_id
       where bl.pulse_job_id is not null
         and not exists (select 1 from pulse.jobs j where j.org_id = bl.org_id and j.id = bl.pulse_job_id)
       order by org.slug, b.number, bl.position
    loop
      jobs_found := jobs_found + 1;
      raise notice 'org % | bill % (%) line % | Pulse job % is not the org''s own',
        r.slug, coalesce(r.number, 'draft'), r.status || case when r.deleted then ', deleted' else '' end,
        r.position, r.job_id;
    end loop;
  else
    raise notice 'pulse.jobs not found: Pulse jobs on bill lines were not checked';
  end if;

  raise notice 'F-128 audit done: % bill line(s) with a purchase order line checked, % to review; % bill line(s) with a job that is not the org''s own',
    checked, found, jobs_found;
end $$;

rollback;
