-- F-144 fix: switch off the accounts made by the demo seeds.
--
-- Which accounts this acts on (exact addresses, kept equal to the seeds by tests) is in
-- 2026-12-23-f144-seeded-accounts-list.sql. Nobody else is touched.
--
-- For every account it acts on, in ONE transaction:
--   1. deletes its rows in core.session, so every open session ends in every app,
--   2. deletes its password row (core.account, provider "credential"), so its seeded password is
--      gone for good, also if the person is ever switched back on,
--   3. adds its row in core.sign_in_blocks. Every door of every app reads that table: no sign in,
--      no reset code, no emailed code, no Google or Microsoft sign in,
--   4. revokes its live API tokens: platform tokens (core.api_tokens) and CRM tokens (crm.api_tokens).
-- This is what the app does when an administrator switches a person off (`switchOffSignIn` in the
-- WMS), plus the CRM tokens. It prints a notice per account it changed, then the totals. No user,
-- organization, membership or business row is changed or deleted, and no password is set.
--
-- Options, after psql:
--   -v keep=admin@kitstak.io   leaves that ONE account out, untouched. Right away, change its
--                              password in the app, sign out its other sessions and revoke its
--                              platform and CRM tokens: a password change alone leaves tokens live.
--   -v keep_passwords=1        does not delete the password rows. The seeded password then works
--                              again as soon as the block is gone, through an undo or a save in the
--                              WMS (step 7). Do not use it on production.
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
-- It needs Core migrations 0011 (core.sign_in_blocks) and 0012 (core.api_tokens). Without one of
-- them it stops and changes nothing. It does not need the code of the same pull request.
--
-- Steps, in this order:
--   1. Check that ALLOW_DEMO_SEED is not set for the CRM project in Vercel, team variables included.
--   2. Take a Supabase backup.
--   3. Run the audit file. Read every MISMATCH, "left alone" and NO ADMINISTRATOR LEFT line.
--   4. Run this file.
--   5. Run the audit again, with the same options. If it still lists a live session or token for a
--      target, run this file again.
--   6. By hand: check what a listed account set up and this file does not change. Pending
--      invitations, CRM webhooks (the audit counts them), Pulse device links and kiosk PINs, Crew
--      kiosk devices and agency links, and the Ledger's QuickBooks connection.
--   7. After the next deploy of the WMS, run this file once more WITH THE SAME OPTIONS as in step 4:
--      without keep, the kept account is switched off too. Before that deploy, saving an active person
--      in the WMS removes their block (the password row stays deleted, unless keep_passwords=1 was
--      used). This puts it back.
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
  crm_tokens integer;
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
    crm_tokens := 0;
    if has_crm_tokens then
      execute 'update crm.api_tokens k set revoked_at = now()
                where k.user_id = $1 and k.revoked_at is null'
        using t.user_id;
      get diagnostics crm_tokens = row_count;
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

    if ended + passwords + newly_blocked + tokens + crm_tokens > 0 then
      raise notice '% · % · % session(s) ended · % password row(s) deleted · % platform and % CRM token(s) revoked',
        t.email,
        case when newly_blocked = 1 then 'switched off' else 'was already switched off' end,
        ended, passwords, tokens, crm_tokens;
    end if;

    total := total + 1;
    ended_total := ended_total + ended;
    password_total := password_total + passwords;
    blocked_total := blocked_total + newly_blocked;
    token_total := token_total + tokens;
    crm_token_total := crm_token_total + crm_tokens;
  end loop;

  for t in select x.email from pg_temp.f144_accounts x where x.kept
  loop
    raise notice 'KEPT · % · not changed · change its password, sign out its other sessions and revoke its tokens now', t.email;
  end loop;
  for t in select x.email from pg_temp.f144_accounts x where x.status = 'mismatch' order by x.email
  loop
    raise notice 'MISMATCH · % · not changed: its name or organization is not the seed''s, check it by hand', t.email;
  end loop;

  raise notice 'F-144 fix: % account(s) · % switched off now · % session(s) ended · % password row(s) deleted · % platform and % CRM token(s) revoked',
    total, blocked_total, ended_total, password_total, token_total, crm_token_total;
end $$;

commit;
