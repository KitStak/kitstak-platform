-- F-130 audit: months where a repeating company cost counts twice in Pulse, once from Pulse's own
-- repeating cost and once from a KitStak Ledger bill, and Ledger recurring bills for a month Pulse
-- already counted that have not reached Pulse yet (drafts, and approved bills not synced yet).
--
-- READ ONLY. Changes nothing: it runs in a read only transaction and ends with ROLLBACK. A person
-- reads the notices and decides each month by hand:
--   - the Ledger bill is the real one (it is in the books): delete Pulse's repeating cost row for that
--     month in Pulse, Overhead (the month's company costs), so the month counts once;
--   - a Ledger draft listed in part 2 that Pulse's row already covers: open it in Ledger, Bills, and
--     either delete the draft or approve it and delete Pulse's row. Its page says the same since F-130;
--   - an approved, scheduled or paid bill listed in part 2 will count in Pulse at the next Ledger sync:
--     delete Pulse's repeating cost row for that month, or void the bill if it should not be there.
-- A row in a month closed in Pulse cannot be deleted there: reopen the month first, or leave it and
-- note it in the month's close.
--
-- Before F-130, when Ledger went view only Pulse made every month of a repeating cost back to its
-- first month (up to 12 a tick), months Ledger's recurring bills had already covered; and when Ledger
-- came back to full access it made back dated drafts for every run it missed, and the months Pulse
-- made meanwhile counted twice once those drafts were approved. Both apps are fixed, but rows made
-- before the fix stay. This lists them.
--
-- Part 1: for each org, month and company category, a line when a live Pulse repeating cost row
--   (`pulse.cost_entries`, source `system`, source_ref `repeat:%`) and a live Ledger cost row
--   (`pulse.cost_entries`, source `ledger`) both count. It prints both amounts and the Ledger refs.
--   A pair is a prompt to look, not proof: a Ledger bill in the same category can be a different
--   cost (a second site's rent).
-- Part 2: for each Ledger recurring bill (`ledger.bills`, source `recurring`) with a line on a company
--   category account, a line when Pulse's own repeating cost counted that category in the bill's month
--   and the bill is either a draft, or approved, scheduled or paid with a line Pulse has not synced yet
--   (no live `source = 'ledger'` row with `source_ref = ledger:line:<id>`): the next Ledger sync brings
--   that line in and the month counts twice. Run Part 2 again after a Ledger sync if in doubt.
-- Each line names the org slug, the month, the category and the amounts in dollars.
--
-- No identifier is built from data: every table name is fixed in this file. Idempotent: run it as
-- often as you like.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-12-f130-repeat-twice-audit.sql'
\set ON_ERROR_STOP on
begin;
set transaction read only;

do $$
declare
  r record;
  doubled integer := 0;
  drafts integer := 0;
begin
  if to_regclass('pulse.cost_entries') is null then
    raise notice 'pulse.cost_entries not found: nothing to check';
    return;
  end if;

  raise notice 'Part 1: months counted twice in Pulse (a Pulse repeating cost and a Ledger cost)';
  for r in
    with repeats as (
      select c.org_id, date_trunc('month', c.cost_date)::date as month, c.category,
             count(*) as n, sum(c.amount_cents) as cents
        from pulse.cost_entries c
       where c.source = 'system' and c.source_ref like 'repeat:%' and c.deleted_at is null and c.scope = 'company'
       group by 1, 2, 3
    ), ledger as (
      select c.org_id, date_trunc('month', c.cost_date)::date as month, c.category,
             count(*) as n, sum(c.amount_cents) as cents,
             string_agg(c.source_ref, ', ' order by c.source_ref) as refs
        from pulse.cost_entries c
       where c.source = 'ledger' and c.deleted_at is null and c.scope = 'company'
       group by 1, 2, 3
    )
    select org.slug, to_char(p.month, 'YYYY-MM') as month, p.category,
           p.n as pulse_rows, p.cents as pulse_cents, l.n as ledger_rows, l.cents as ledger_cents, l.refs,
           exists (select 1 from pulse.periods pp where pp.org_id = p.org_id and pp.period_month = p.month and pp.status = 'closed') as closed
      from repeats p
      join ledger l on l.org_id = p.org_id and l.month = p.month and l.category = p.category
      join core.organization org on org.id = p.org_id
     order by org.slug, p.month, p.category
  loop
    doubled := doubled + 1;
    raise notice 'org % | % | % | Pulse repeating cost % row(s) $% | Ledger % row(s) $% (%)%',
      r.slug, r.month, r.category, r.pulse_rows, to_char(r.pulse_cents / 100.0, 'FM999999999990.00'),
      r.ledger_rows, to_char(r.ledger_cents / 100.0, 'FM999999999990.00'), r.refs,
      case when r.closed then ' | month closed in Pulse' else '' end;
  end loop;
  raise notice 'Part 1: % month(s) counted twice', doubled;

  if to_regclass('ledger.bills') is null or to_regclass('ledger.bill_lines') is null or to_regclass('ledger.accounts') is null then
    raise notice 'Part 2: Ledger is not installed: nothing more to check';
    return;
  end if;

  raise notice 'Part 2: Ledger recurring bills, drafts or not yet synced, for a month Pulse already counted';
  for r in
    select org.slug, b.number, b.bill_date, b.status, a.pulse_cost_category as category, sum(bl.amount_cents) as bill_cents,
           (select sum(c.amount_cents) from pulse.cost_entries c
             where c.org_id = b.org_id and c.source = 'system' and c.source_ref like 'repeat:%' and c.deleted_at is null
               and c.scope = 'company' and c.category = a.pulse_cost_category
               and c.cost_date >= date_trunc('month', b.bill_date)::date
               and c.cost_date < (date_trunc('month', b.bill_date) + interval '1 month')::date) as pulse_cents
      from ledger.bills b
      join ledger.bill_lines bl on bl.org_id = b.org_id and bl.bill_id = b.id
      join ledger.accounts a on a.org_id = bl.org_id and a.id = bl.account_id
      join core.organization org on org.id = b.org_id
     where b.source = 'recurring' and b.kind = 'bill' and b.deleted_at is null and not b.is_sample
       and a.pulse_cost_category in ('rent', 'utilities', 'equipment', 'salaried_staff', 'insurance', 'other')
       and (b.status = 'draft'
            or (b.status in ('approved', 'scheduled', 'paid')
                and not exists (select 1 from pulse.cost_entries s
                                 where s.org_id = bl.org_id and s.source = 'ledger' and s.deleted_at is null
                                   and s.source_ref = 'ledger:line:' || bl.id::text)))
     group by org.slug, b.org_id, b.number, b.bill_date, b.status, a.pulse_cost_category
    having (select count(*) from pulse.cost_entries c
             where c.org_id = b.org_id and c.source = 'system' and c.source_ref like 'repeat:%' and c.deleted_at is null
               and c.scope = 'company' and c.category = a.pulse_cost_category
               and c.cost_date >= date_trunc('month', b.bill_date)::date
               and c.cost_date < (date_trunc('month', b.bill_date) + interval '1 month')::date) > 0
     order by org.slug, b.bill_date, b.number
  loop
    drafts := drafts + 1;
    raise notice 'org % | bill % (%) dated % | % | Ledger $% | Pulse repeating cost $%',
      r.slug, coalesce(r.number, '(no number)'),
      case when r.status = 'draft' then 'draft' else r.status || ', not synced to Pulse yet' end, r.bill_date, r.category,
      to_char(r.bill_cents / 100.0, 'FM999999999990.00'), to_char(r.pulse_cents / 100.0, 'FM999999999990.00');
  end loop;
  raise notice 'Part 2: % bill line(s) for a month Pulse already counted', drafts;
end $$;

rollback;
