-- F-144: which accounts the seeded account fix acts on. Shared by the two files next to it; do not
-- run it alone.
--
--   2026-12-23-f144-seeded-accounts-audit.sql   read only: lists the accounts and what they hold
--   2026-12-23-f144-seeded-accounts-block.sql   the fix: ends their sessions and switches them off
--
-- Both include this file with \ir inside their own transaction. It builds temporary tables that are
-- dropped when that transaction ends, and changes nothing else.
--
-- pg_temp.f144_seeded: every sign in the demo seeds create, with its name and the demo organization
-- the seed puts it in. The rows between the two markers are kept equal to the seeds by a test in
-- each app (seeded-accounts.pinned.test.ts in the WMS, CRM, Crew, Ledger and Pulse), so a seed that
-- gains or loses a login fails CI until this list follows.
--
-- pg_temp.f144_accounts: the accounts in THIS database, by exact address, each with a status:
--   seed       a listed address. An address ending in ".example" matches by address alone: that top
--              level domain is reserved (RFC 2606), so no real mailbox has it. Any other address is
--              on a real domain, so it counts only when the row also matches the seed: the same
--              name, and a member of one of the organizations the seeds make.
--   mismatch   a listed address on a real domain whose row does not match the seed. It may be a
--              real person. Printed, never changed: check it by hand.
--   driftwood  a ".example" member of driftwood-provisions-co. No seed in the repository creates
--              these, so they are printed and changed only with -v driftwood=1.
--
-- psql variables, both optional:
--   keep=<address>   leave this one account out. It must be one the run would switch off, or the
--                    run stops before it changes anything.
--   driftwood=1      act on the Driftwood accounts too.
\if :{?keep} \else \set keep '' \endif
\if :{?driftwood} \else \set driftwood 0 \endif

select set_config('f144.keep', lower(btrim(:'keep')), true) as keep,
       set_config('f144.driftwood', btrim(:'driftwood'), true) as driftwood \gset f144_

create temp table f144_seeded (
  email    text primary key,
  name     text not null,
  org_slug text not null,
  source   text not null
) on commit drop;
insert into f144_seeded (email, name, org_slug, source) values
-- f144:seeded:start
  ('admin@kitstak.io', 'Mike Lunsford', 'kitstak', 'wms'),
  ('ops.manager@kitstak.io', 'Renata Alvarez', 'kitstak', 'wms'),
  ('j.okafor@kitstak.io', 'Jonah Okafor', 'kitstak', 'wms'),
  ('t.nguyen@kitstak.io', 'Thao Nguyen', 'kitstak', 'wms'),
  ('d.castillo@kitstak.io', 'Diego Castillo', 'kitstak', 'wms'),
  ('finance@kitstak.io', 'Grace Whitmore', 'kitstak', 'wms'),
  ('cs.team@kitstak.io', 'Evan Brooks', 'kitstak', 'wms'),
  ('dana@apexthreads.com', 'Dana Whitfield', 'kitstak', 'wms'),
  ('marcus@novaforge.io', 'Marcus Oyelaran', 'kitstak', 'wms'),
  ('integrations@kitstak.io', 'Integration Service', 'kitstak', 'wms'),
  ('maya@northwind-robotics.example', 'Maya Chen', 'northwind-robotics', 'crm'),
  ('daniel@northwind-robotics.example', 'Daniel Okafor', 'northwind-robotics', 'crm'),
  ('sofia@northwind-robotics.example', 'Sofia Ramirez', 'northwind-robotics', 'crm'),
  ('liam@northwind-robotics.example', 'Liam Patel', 'northwind-robotics', 'crm'),
  ('hannah@northwind-robotics.example', 'Hannah Müller', 'northwind-robotics', 'crm'),
  ('ethan@northwind-robotics.example', 'Ethan Brooks', 'northwind-robotics', 'crm'),
  ('aisha@northwind-robotics.example', 'Aisha Rahman', 'northwind-robotics', 'crm'),
  ('lucas@northwind-robotics.example', 'Lucas Silva', 'northwind-robotics', 'crm'),
  ('owner@crew-only.example', 'Dana Whitfield', 'crew-only', 'crew'),
  ('floor@crew-only.example', 'Marisol Reyes', 'crew-only', 'crew'),
  ('owner@ledger-only.example', 'Rosa Patel', 'ledger-only', 'ledger'),
  ('books@ledger-only.example', 'Sam Ortiz', 'ledger-only', 'ledger')
-- f144:seeded:end
;

create temp table f144_demo_orgs on commit drop as
select distinct org_slug as slug from f144_seeded
union
select 'driftwood-provisions-co';

create temp table f144_accounts on commit drop as
select c.*,
       c.email = current_setting('f144.keep') as kept,
       c.email <> current_setting('f144.keep')
         and (c.status = 'seed'
              or (c.status = 'driftwood' and current_setting('f144.driftwood') = '1')) as acts
  from (
    select u.id as user_id,
           lower(u.email) as email,
           case
             when s.email is null then 'driftwood'
             when s.email like '%.example' then 'seed'
             when lower(btrim(u.name)) = lower(s.name)
              and exists (select 1
                            from core.member m
                            join core.organization o on o.id = m.organization_id
                           where m.user_id = u.id
                             and o.slug in (select org_slug from f144_seeded)) then 'seed'
             else 'mismatch'
           end as status
      from core."user" u
      left join f144_seeded s on s.email = lower(u.email)
     where s.email is not null
        or (lower(u.email) like '%.example'
            and exists (select 1
                          from core.member m
                          join core.organization o on o.id = m.organization_id
                         where m.user_id = u.id and o.slug = 'driftwood-provisions-co'))
  ) c;

do $$
declare
  keep text := current_setting('f144.keep');
  r record;
begin
  if current_setting('f144.driftwood') not in ('0', '1') then
    raise exception 'driftwood must be 1 or left out. Nothing was changed.';
  end if;
  if keep <> '' and not exists (
       select 1 from pg_temp.f144_accounts a
        where a.kept
          and (a.status = 'seed' or (a.status = 'driftwood' and current_setting('f144.driftwood') = '1'))) then
    raise exception 'keep=% is not an account this run would switch off. Nothing was changed.', keep;
  end if;

  -- An organization whose every owner and admin is switched off cannot switch anyone back on.
  for r in
    select o.slug
      from core.organization o
     where exists (select 1 from core.member m join pg_temp.f144_accounts a on a.user_id = m.user_id
                    where m.organization_id = o.id and a.acts)
       and not exists (
             select 1 from core.member m
              where m.organization_id = o.id
                and m.role ~ '(^|,)\s*(owner|admin)\s*(,|$)'
                and not exists (select 1 from core.sign_in_blocks b where b.user_id = m.user_id)
                and not exists (select 1 from pg_temp.f144_accounts a where a.user_id = m.user_id and a.acts))
     order by o.slug
  loop
    raise notice 'NO ADMINISTRATOR LEFT · % has no owner or admin who can sign in once the fix has run: add one first, or use keep', r.slug;
  end loop;
end $$;
