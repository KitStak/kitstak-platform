-- F-125 audit: WMS bills that may have been invoiced twice before the fix.
--
-- READ ONLY. Changes nothing: it runs in a read only transaction and ends with ROLLBACK. A person
-- reads the notices and settles each bill by hand: a Ledger draft is deleted in Ledger; a sent Ledger
-- invoice is credited in Ledger, or the bill is taken out of the outside accounting system, so the
-- customer pays once.
--
-- Before F-125 (owner review OR-75: a WMS bill is invoiced in one place only) WMS "Export to
-- accounting" only stamped `exported_to_integration`, and Ledger never read it, so one approved bill
-- could be exported to an outside accounting system and also drafted or sent as a Ledger invoice. The
-- fix stops new cases (WMS refuses to export a bill Ledger holds; Ledger does not draft an exported
-- bill, removes an unsent draft and flags a sent invoice when it hears of a later export). Bills that
-- were already in both places are only acted on after their next change, so this lists them.
--
-- For every warehouse schema in core.wms_tenants it prints one line per bill with
-- exported_to_integration set that is on a live Ledger invoice (not deleted, not void, draft or sent),
-- whatever the bill's status now: a bill exported while approved and later moved back to Draft or
-- canceled in WMS can still be on a sent Ledger invoice. Each line has the org, the bill number, its
-- status in WMS, the customer, the bill amount, and the Ledger invoice number (none for a draft) and
-- status. A bill deleted in WMS is gone with its export stamp, so it cannot be listed here.
--
-- Schema names come only from core.wms_tenants, are checked against the WMS name pattern, and are
-- quoted with format('%I'). Run it as the database owner (Ledger tables have row level security).
-- Idempotent: run it as often as you like.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-11-f125-exported-and-invoiced-audit.sql'
\set ON_ERROR_STOP on
begin;
set transaction read only;

do $$
declare
  t record;
  b record;
  bills_found integer := 0;
begin
  if to_regclass('ledger.invoices') is null then
    raise notice 'ledger.invoices not found: Ledger is not installed, nothing can be invoiced twice';
    return;
  end if;

  for t in
    select w.org_id, w.schema_name, o.slug
      from core.wms_tenants w
      join core.organization o on o.id = w.org_id
     order by o.slug
  loop
    if t.schema_name !~ '^wms(_[0-9a-f]{32})?$' or to_regclass(format('%I.billing_reports', t.schema_name)) is null then
      raise notice '% | org % | skipped: no billing_reports table in this warehouse schema', t.schema_name, t.slug;
      continue;
    end if;

    for b in execute format(
      'select r.id::text as bill_id, r.bill_number, r.bill_status, coalesce(c.name, ''client '' || r.client_id) as customer,
              r.total_price::numeric(14, 2)::text as amount, r.currency,
              i.number as invoice_number, i.status as invoice_status, i.id::text as invoice_id
         from %I.billing_reports r
         join ledger.invoices i
           on i.org_id = $1 and i.source = ''wms'' and i.source_ref = ''wms:bill:'' || r.id::text
          and i.deleted_at is null and i.status <> ''void''
         left join core.customers c on c.org_id = $1 and c.id::text = r.client_id::text
        where r.exported_to_integration
        order by r.period_end, r.bill_number', t.schema_name)
      using t.org_id
    loop
      bills_found := bills_found + 1;
      raise notice '% | org % | bill % (%) | WMS status % | customer % | amount % % | Ledger invoice % (%) | status %',
        t.schema_name, t.slug, b.bill_number, b.bill_id, b.bill_status, b.customer, b.amount, b.currency,
        coalesce(b.invoice_number, 'none, a draft'), b.invoice_id, b.invoice_status;
    end loop;
  end loop;

  raise notice 'F-125 audit done: % bill(s) exported to accounting and on a Ledger invoice', bills_found;
end $$;

rollback;
