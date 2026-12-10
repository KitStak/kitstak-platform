-- F-07: bill Glow Co. storage on the bill day (the 1st), not at period end.
--
-- Switches every Storage fee on a Glow Co. billing contract from "At Period End" to "On Bill Day"
-- in every WMS schema (the platform `wms` schema and each org's warehouse schema). "On Bill Day"
-- counts the storage snapshot taken on the period's first day; set the contract's bill day to the
-- 1st as well (3PL Billing > contract) so the period starts on the 1st.
--
-- Run only AFTER the F-07 change is deployed (the app must know "On Bill Day").
-- Idempotent: fees already on "On Bill Day", or on another calculation type, are left alone.
-- Prints one NOTICE per fee it changes. Wrapped in a transaction: review the notices, then COMMIT
-- (or ROLLBACK) at the prompt.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-08-glow-storage-on-bill-day.sql'
\set ON_ERROR_STOP on
begin;

do $$
declare
  s record;
  f record;
begin
  for s in
    select table_schema from information_schema.tables
    where table_name = 'billing_fees' and (table_schema = 'wms' or table_schema like 'wms\_%')
  loop
    for f in execute format(
      'select f.id, f.name, c.name as contract, cl.name as client
         from %1$I.billing_fees f
         join %1$I.billing_contracts c on c.id = f.contract_id
         join %1$I.clients cl on cl.id = c.client_id
        where f.operation_type = ''Storage''
          and f.calculation_type = ''At Period End''
          and cl.name ilike ''%%Glow Co%%''', s.table_schema)
    loop
      execute format('update %I.billing_fees set calculation_type = ''On Bill Day'' where id = $1', s.table_schema)
        using f.id;
      raise notice '% | client % | contract % | fee % -> On Bill Day', s.table_schema, f.client, f.contract, f.name;
    end loop;
  end loop;
end $$;

\prompt 'Type COMMIT to keep these changes, anything else to roll back: ' answer
select (:'answer' = 'COMMIT') as keep \gset
\if :keep
  commit;
\else
  rollback;
\endif
