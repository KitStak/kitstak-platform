-- F-144 audit: the accounts made by the demo seeds in this database and what they hold.
--
-- READ ONLY. It makes temporary tables, then reads in a read only transaction and ends with
-- ROLLBACK. Run it before and after 2026-12-23-f144-seeded-accounts-block.sql to see the effect.
--
-- Which accounts are listed, and why, is in 2026-12-23-f144-seeded-accounts-list.sql. This prints
-- one notice per account:
--   - whether it is switched off (a row in core.sign_in_blocks) and what the fix would do with it,
--   - how many password rows it has (the fix deletes those of its targets), its live sessions and when the newest one was made,
--   - its live API tokens: platform tokens (core.api_tokens) and CRM tokens (crm.api_tokens),
--   - the enabled CRM webhooks it made (crm.webhooks). The fix does not change them: check them by hand,
--   - every organization it is a member of, with its role. A membership outside the demo
--     organizations is marked, because that account can read a real organization.
-- After the fix the totals read: every target blocked, 0 live sessions, 0 live tokens and
-- 0 password rows. Then it lists the other members of the demo organizations ("left alone"), and the totals.
-- Read every "left alone" and "MISMATCH" line: an address you do not know in a demo
-- organization needs a check by hand.
--
-- Pass the same -v keep=... and -v driftwood=1 as the fix to see what the fix would do with them.
--
-- Idempotent: run it as often as you like.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-23-f144-seeded-accounts-audit.sql'
\set ON_ERROR_STOP on
begin;
-- The list file makes temporary tables. Postgres allows that before, not after, this switch.
\ir 2026-12-23-f144-seeded-accounts-list.sql
set transaction read only;

do $$
declare
  t record;
  r record;
  has_crm_tokens boolean := to_regclass('crm.api_tokens') is not null;
  crm_live integer;
  has_crm_webhooks boolean := to_regclass('crm.webhooks') is not null;
  webhooks integer;
  webhook_total integer := 0;
  total integer := 0;
  acting integer := 0;
  blocked_total integer := 0;
  session_total integer := 0;
  password_total integer := 0;
  core_token_total integer := 0;
  crm_token_total integer := 0;
  outside_total integer := 0;
begin
  for t in
    select x.user_id, x.email, x.status, x.kept, x.acts,
           exists (select 1 from core.sign_in_blocks b where b.user_id = x.user_id) as blocked,
           (select count(*) from core.account a
             where a.user_id = x.user_id and a.provider_id = 'credential') as passwords,
           (select count(*) from core.session s
             where s.user_id = x.user_id and s.expires_at > now()) as sessions,
           (select max(s.created_at) from core.session s where s.user_id = x.user_id) as newest_session,
           (select count(*) from core.api_tokens k
             where k.user_id = x.user_id and k.revoked_at is null and k.expires_at > now()) as core_tokens,
           (select coalesce(string_agg(o.slug || ' (' || m.role || ')'
                      || case when o.slug in (select slug from pg_temp.f144_demo_orgs) then ''
                              else ' OUTSIDE THE DEMO ORGANIZATIONS' end, ', ' order by o.slug), 'none')
              from core.member m join core.organization o on o.id = m.organization_id
             where m.user_id = x.user_id) as memberships,
           (select count(*) from core.member m join core.organization o on o.id = m.organization_id
             where m.user_id = x.user_id
               and o.slug not in (select slug from pg_temp.f144_demo_orgs)) as outside
      from pg_temp.f144_accounts x
     order by x.status desc, x.email
  loop
    crm_live := 0;
    if has_crm_tokens then
      execute 'select count(*) from crm.api_tokens k
                where k.user_id = $1 and k.revoked_at is null
                  and (k.expires_at is null or k.expires_at > now())'
        into crm_live using t.user_id;
    end if;
    webhooks := 0;
    if has_crm_webhooks then
      execute 'select count(*) from crm.webhooks w where w.created_by = $1 and w.enabled'
        into webhooks using t.user_id;
    end if;
    raise notice '% · % · % · password rows % · live sessions % · live tokens: platform %, CRM % · CRM webhooks % · member of: %',
      t.email,
      case when t.blocked then 'blocked' else 'CAN SIGN IN' end,
      case when t.acts then 'target of the fix'
           when t.kept then 'left out by keep'
           when t.status = 'driftwood' then 'Driftwood, left alone unless driftwood=1'
           else 'MISMATCH with the seed, left alone: check it by hand' end,
      t.passwords,
      t.sessions::text || case when t.newest_session is null then ''
        else ' (newest ' || to_char(t.newest_session at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC)' end,
      t.core_tokens, crm_live, webhooks, t.memberships;
    total := total + 1;
    webhook_total := webhook_total + webhooks;
    if t.acts then
      acting := acting + 1;
      blocked_total := blocked_total + t.blocked::int;
      session_total := session_total + t.sessions;
      password_total := password_total + t.passwords;
      core_token_total := core_token_total + t.core_tokens;
      crm_token_total := crm_token_total + crm_live;
      outside_total := outside_total + (t.outside > 0)::int;
    end if;
  end loop;

  for r in
    select lower(u.email) as email, o.slug, m.role
      from core.member m
      join core.organization o on o.id = m.organization_id
      join core."user" u on u.id = m.user_id
     where o.slug in (select slug from pg_temp.f144_demo_orgs)
       and not exists (select 1 from pg_temp.f144_accounts x where x.user_id = u.id)
     order by o.slug, lower(u.email)
  loop
    raise notice 'left alone · % · % (%) is not a seeded account', r.email, r.slug, r.role;
  end loop;

  raise notice 'F-144 audit: % account(s) listed, % the fix acts on. Of those: % blocked, % can sign in · % live session(s) · live tokens: % platform, % CRM · % password row(s) · % with a membership outside the demo organizations · % enabled CRM webhook(s) made by a listed account',
    total, acting, blocked_total, acting - blocked_total, session_total,
    core_token_total, crm_token_total, password_total, outside_total, webhook_total;
end $$;

rollback;
