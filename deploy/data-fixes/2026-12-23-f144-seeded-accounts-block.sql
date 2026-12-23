-- F-144 fix: switch off the seeded demo accounts, which sign in with a password from the repository.
--
-- The demo seeds give every demo login a password that is a constant in the repository. On
-- 2026-12-23 production held such accounts and accepted that password. Which accounts this acts on
-- (exact addresses, kept equal to the seeds by tests) is in
-- 2026-12-23-f144-seeded-accounts-list.sql. Nobody else is touched.
--
-- For every account it acts on, in ONE transaction:
--   1. deletes its rows in core.session, so every open session ends in every app,
--   2. deletes its password row (core.account, provider "credential"), so the repository password is
--      gone for good, also if the person is ever switched back on,
--   3. adds its row in core.sign_in_blocks. Every door of every app reads that table: no sign in,
--      no reset code, no emailed code, no Google or Microsoft sign in,
--   4. revokes its platform API tokens (core.api_tokens). Its CRM tokens (crm.api_tokens) are
--      counted in the notice and not changed: the CRM refuses a token of a blocked person.
-- This is what the app does when an administrator switches a person off (`switchOffSignIn` in the
-- WMS). It prints a notice per account it changed, then the totals. No user, organization,
-- membership or business row is changed or deleted, and no password is set.
--
-- Options, after psql:
--   -v keep=admin@kitstak.io   leaves that ONE account out, untouched. It still signs in with the
--                              repository password, so change the password in the app right away.
--   -v keep_passwords=1        does not delete the password rows. The repository password then works
--                              again for a person who is later switched back on.
--   -v driftwood=1             also acts on the ".example" members of driftwood-provisions-co.
-- The default keeps nobody and leaves Driftwood alone.
--
-- With the default run every seeded owner is switched off, admin@kitstak.io included. If the audit
-- prints NO ADMINISTRATOR LEFT for an organization you use, add another owner there first, or use keep.
--
-- Idempotent: a second run changes nothing and prints zeros. To undo one account, delete its row in
-- core.sign_in_blocks, or, for a person who still shows as active in the WMS, deactivate and then
-- activate them there. The person then sets a new password with "Forgot password".
--
-- Before: deploy the F-144 code (an older CRM build with ALLOW_DEMO_SEED=1 makes the Northwind users
-- again, without their block), take a Supabase backup and run the audit file. Run the audit again
-- afterwards.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-23-f144-seeded-accounts-block.sql'
\set ON_ERROR_STOP on
\if :{?keep_passwords} \else \set keep_passwords 0 \endif
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
\ir 2026-12-23-f144-seeded-accounts-list.sql
select set_config('f144.keep_passwords', btrim(:'keep_passwords'), true) as keep_passwords \gset f144_

do $$
declare
  keep_passwords text := current_setting('f144.keep_passwords');
  t record;
  has_crm_tokens boolean := to_regclass('crm.api_tokens') is not null;
  crm_live integer;
  tokens integer;
  ended integer;
  passwords integer;
  newly_blocked integer;
  total integer := 0;
  ended_total integer := 0;
  password_total integer := 0;
  blocked_total integer := 0;
  token_total integer := 0;
  crm_token_total integer := 0;
begin
  if keep_passwords not in ('0', '1') then
    raise exception 'keep_passwords must be 1 or left out. Nothing was changed.';
  end if;

  for t in select x.user_id, x.email from pg_temp.f144_accounts x where x.acts order by x.email
  loop
    crm_live := 0;
    if has_crm_tokens then
      execute 'select count(*) from crm.api_tokens k
                where k.user_id = $1 and k.revoked_at is null
                  and (k.expires_at is null or k.expires_at > now())'
        into crm_live using t.user_id;
    end if;

    -- Tokens first: the trigger on core.sign_in_blocks (Core 0012) would revoke them uncounted.
    update core.api_tokens k set revoked_at = now()
     where k.user_id = t.user_id and k.revoked_at is null;
    get diagnostics tokens = row_count;
    insert into core.sign_in_blocks (user_id, reason, blocked_by)
    values (t.user_id, 'deactivated', null)
    on conflict (user_id) do nothing;
    get diagnostics newly_blocked = row_count;
    delete from core.session s where s.user_id = t.user_id;
    get diagnostics ended = row_count;
    passwords := 0;
    if keep_passwords = '0' then
      delete from core.account a where a.user_id = t.user_id and a.provider_id = 'credential';
      get diagnostics passwords = row_count;
    end if;

    if ended + passwords + newly_blocked + tokens > 0 then
      raise notice '% · % · % session(s) ended · % password row(s) deleted · % platform token(s) revoked · % live CRM token(s), refused while blocked',
        t.email,
        case when newly_blocked = 1 then 'switched off' else 'was already switched off' end,
        ended, passwords, tokens, crm_live;
    end if;

    total := total + 1;
    ended_total := ended_total + ended;
    password_total := password_total + passwords;
    blocked_total := blocked_total + newly_blocked;
    token_total := token_total + tokens;
    crm_token_total := crm_token_total + crm_live;
  end loop;

  for t in select x.email from pg_temp.f144_accounts x where x.kept
  loop
    raise notice 'KEPT · % · not changed · if it still has its seeded password, change it in the app now', t.email;
  end loop;
  for t in select x.email from pg_temp.f144_accounts x where x.status = 'mismatch' order by x.email
  loop
    raise notice 'MISMATCH · % · not changed: its name or organization is not the seed''s, check it by hand', t.email;
  end loop;

  raise notice 'F-144 fix: % account(s) · % switched off now · % session(s) ended · % password row(s) deleted · % platform token(s) revoked · % live CRM token(s) reported',
    total, blocked_total, ended_total, password_total, token_total, crm_token_total;
end $$;

commit;
