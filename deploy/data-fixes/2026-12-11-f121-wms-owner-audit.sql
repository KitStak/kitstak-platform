-- F-121 audit: who may have made themselves (or someone) a warehouse Owner before the fix.
--
-- READ ONLY. Changes nothing: it runs in a read only transaction and ends with ROLLBACK. A person
-- reads the notices and fixes anything wrong by hand in the app (WMS Users, Pulse People and roles).
--
-- Before F-121 anyone with `settings.users.edit` (the built in Supervisor, or a custom role) could set
-- `user_type = 'Owner'` on any WMS user, their own row included. Pulse reads an Owner (or a legacy
-- `role = 'admin'`) row as a Pulse admin, and a Pulse admin may write explicit `pulse.member_roles`
-- rows that outlive the warehouse row. The fix stops new changes; this lists what may already exist.
--
-- For every warehouse schema in core.wms_tenants it prints:
--   1. WMS users with user_type Owner, or legacy role admin, who are NOT an owner of the warehouse's
--      organization in core.member (an org owner may hold the type legitimately).
--   2. The evidence of who set the type and when: `<schema>.change_log` rows for the user
--      (entity_type 'user', field 'userType', and the Create row; user_id and source name the editor)
--      and `<schema>.audit_log` rows (action user.create or user.update; detail does not hold the type).
--      A user seeded as Owner (the demo seed, the tenant bootstrap) has no change_log row for the type.
--   3. Pulse rows those users granted or changed: `pulse.member_roles` where updated_by is the user,
--      and `pulse.activity` rows (verb role.changed or money_access.changed) where actor_id is the user.
-- Legacy admin rows are listed with kind "admin" so they can be told apart from kind "Owner": the
-- Admin role was already limited to administrators, so most of them are expected.
--
-- Then, for every organization with an active warehouse, it prints:
--   4. Everyone whose Pulse role changes when F-121 ships: people with no explicit
--      `pulse.member_roles` row whose active warehouse user row (matched by email) decided their
--      Pulse role. Before the fix that row always counted; after it, the row counts only while the
--      organization's warehouse app is not locked (core.entitlements, module wms, the rule of
--      `moduleAccess` in @kitstak/entitlements) and only for org owners, admins and members. So an
--      org viewer or guest whose warehouse row gave a Pulse role loses it, and anyone in an
--      organization whose warehouse app is locked falls back to their org role (members get the
--      Pulse default member role). Each line says "loses Pulse access" or "changes Pulse role", with
--      the role before and after. Give anyone who should keep their role an explicit role in Pulse,
--      People and roles, before the deploy. Production runs with ENTITLEMENTS_DEV_ALLOW_ALL unset,
--      so this reads the entitlement rows as production does.
--
-- Schema names come only from core.wms_tenants, are checked against the WMS name pattern, and are
-- quoted with format('%I'). Idempotent: run it as often as you like.
--
-- Run: node deploy/with-prod-db.mjs sh -c 'psql "$DATABASE_URL" -f deploy/data-fixes/2026-12-11-f121-wms-owner-audit.sql'
\set ON_ERROR_STOP on
begin;
set transaction read only;

do $$
declare
  t record;
  u record;
  e record;
  p record;
  loses integer := 0;
  changes integer := 0;
  has_change_log boolean;
  has_audit_log boolean;
  has_pulse boolean := to_regclass('pulse.member_roles') is not null and to_regclass('pulse.activity') is not null;
  found integer := 0;
begin
  for t in
    select w.org_id, w.schema_name, w.status, o.slug
      from core.wms_tenants w
      join core.organization o on o.id = w.org_id
     order by o.slug
  loop
    if t.schema_name !~ '^wms(_[0-9a-f]{32})?$' or to_regclass(format('%I.users', t.schema_name)) is null then
      raise notice '% | org % | skipped: no users table in this warehouse schema', t.schema_name, t.slug;
      continue;
    end if;
    has_change_log := to_regclass(format('%I.change_log', t.schema_name)) is not null;
    has_audit_log := to_regclass(format('%I.audit_log', t.schema_name)) is not null;

    for u in execute format(
      'select u.id::text as id, u.email, u.user_type, u.role, u.is_active, u.updated_at::text as updated_at,
              u.updated_by::text as updated_by, m.role as org_role
         from %I.users u
         left join core.member m on m.organization_id = $1 and m.user_id::text = u.id::text
        where (u.user_type = ''Owner'' or u.role = ''admin'')
          and not coalesce(
                m.role is not null
                and m.role not like ''deactivated:%%''
                and ''owner'' = any (string_to_array(replace(m.role, '' '', ''''), '','')),
                false)
        order by u.user_type desc, u.email', t.schema_name)
      using t.org_id
    loop
      found := found + 1;
      raise notice '% | org % | kind % | user % (%) | active % | org role % | row last updated % by %',
        t.schema_name, t.slug, case when u.user_type = 'Owner' then 'Owner' else 'admin' end, u.email, u.id,
        u.is_active, coalesce(u.org_role, 'not a member'), coalesce(u.updated_at, 'unknown'),
        coalesce(u.updated_by, 'unknown');

      if has_change_log then
        for e in execute format(
          'select c.at, c.type, coalesce(c.field, '''') as field, coalesce(c.from_value, '''') as from_value,
                  coalesce(c.to_value, '''') as to_value, coalesce(c.user_id, ''unknown'') as editor, c.source
             from %I.change_log c
            where c.entity_type = ''user'' and c.entity_id = $1
              and (c.field = ''userType'' or c.type = ''Create'')
            order by c.at', t.schema_name)
          using u.id
        loop
          raise notice '    change_log % | % % | from "%" to "%" | by user % (%)',
            e.at, e.type, e.field, e.from_value, e.to_value, e.editor, e.source;
        end loop;
      else
        raise notice '    no change_log table in this schema';
      end if;

      if has_audit_log then
        for e in execute format(
          'select a.at, a.action, coalesce(a.user_id, ''unknown'') as editor, a.outcome
             from %I.audit_log a
            where a.entity = ''user'' and a.entity_id = $1 and a.action in (''user.create'', ''user.update'')
            order by a.at', t.schema_name)
          using u.id
        loop
          raise notice '    audit_log % | % | by user % | %', e.at, e.action, e.editor, e.outcome;
        end loop;
      end if;

      if has_pulse then
        for e in
          select r.user_id::text as target, r.role, r.sees_money, r.created_at::text as created_at,
                 r.updated_at::text as updated_at
            from pulse.member_roles r
           where r.org_id = t.org_id and r.updated_by::text = u.id
           order by r.updated_at
        loop
          raise notice '    pulse.member_roles | user % is % (sees money %) | created % | last set % by this user',
            e.target, e.role, e.sees_money, e.created_at, e.updated_at;
        end loop;
        for e in
          select a.created_at::text as at, a.verb, a.entity_id::text as target, a.before::text as before,
                 a.after::text as after
            from pulse.activity a
           where a.org_id = t.org_id and a.actor_id::text = u.id
             and a.verb in ('role.changed', 'money_access.changed')
           order by a.created_at
        loop
          raise notice '    pulse.activity % | % | user % | % to %', e.at, e.verb, e.target, e.before, e.after;
        end loop;
      end if;
    end loop;
  end loop;

  if not has_pulse then
    raise notice 'pulse tables not found: Pulse rows were not checked';
  end if;
  raise notice 'F-121 audit: % user(s) to review', found;

  -- 4. Pulse roles that change when F-121 ships. The steps below are the bridge's
  -- (`resolvePulseAccess` in packages/pulse-bridge/src/access.ts): parseOrgRole, pulseRoleFromWmsUser,
  -- pulseRoleFromOrgRole, and wmsRoleCounts after the fix.
  if has_pulse and to_regclass('pulse.settings') is not null then
    raise notice 'Pulse roles that change on deploy (people with no explicit Pulse role):';
    for t in
      select w.org_id, w.schema_name, o.slug,
             case
               when en.org_id is null then true
               when en.status in ('active', 'trialing') then false
               when en.status = 'past_due' then en.current_period_end is null
               when en.status = 'canceled' then en.source = 'manual'
               else true
             end as wms_locked
        from core.wms_tenants w
        join core.organization o on o.id = w.org_id
        left join core.entitlements en on en.org_id = w.org_id and en.module = 'wms'
       where w.status = 'active'
       order by o.slug
    loop
      if t.schema_name !~ '^wms(_[0-9a-f]{32})?$' or to_regclass(format('%I.users', t.schema_name)) is null then
        continue;
      end if;
      begin
        for p in execute format($q$
          with people as (
            select cu.email, m.role as raw_role, wu.user_type, wu.role as wms_role, wu.is_api_user,
                   case when m.role like 'deactivated:%%' then null
                        else (select x.r
                                from unnest(array['owner', 'admin', 'member', 'viewer', 'guest'])
                                     with ordinality as x(r, rank)
                               where x.r = any (string_to_array(replace(m.role, ' ', ''), ','))
                               order by x.rank
                               limit 1)
                   end as org_role,
                   case when s.default_member_role in ('owner', 'admin', 'manager', 'supervisor', 'viewer', 'none')
                        then s.default_member_role else 'none' end as default_member_role
              from core.member m
              join core."user" cu on cu.id = m.user_id
              left join pulse.member_roles mr on mr.org_id = m.organization_id and mr.user_id = m.user_id
              left join pulse.settings s on s.org_id = m.organization_id
              cross join lateral (
                select u.user_type, u.role, coalesce(u.is_api_user, false) as is_api_user
                  from %I.users u
                 where lower(u.email) = lower(cu.email) and u.is_active = true
                 limit 1) wu
             where m.organization_id = $1 and mr.user_id is null
          ), mapped as (
            select pe.*,
                   case
                     when pe.is_api_user then 'none'
                     when lower(coalesce(pe.user_type, '')) = 'client' then 'none'
                     when lower(coalesce(pe.user_type, '')) = 'owner' or lower(coalesce(pe.wms_role, '')) = 'admin' then 'admin'
                     when lower(coalesce(pe.wms_role, '')) = 'manager' then 'manager'
                     when lower(coalesce(pe.wms_role, '')) = 'operator' then 'supervisor'
                     when lower(coalesce(pe.wms_role, '')) = 'viewer' and lower(coalesce(pe.user_type, '')) = 'operation' then 'viewer'
                   end as from_wms,
                   case pe.org_role
                     when 'owner' then 'owner'
                     when 'admin' then 'admin'
                     when 'member' then pe.default_member_role
                     else 'none'
                   end as from_org
              from people pe
             where pe.org_role is not null
          )
          select mp.email, mp.raw_role, mp.org_role, coalesce(mp.user_type, '') as user_type,
                 coalesce(mp.wms_role, '') as wms_role, mp.from_wms as before,
                 case when not $2 and mp.org_role in ('owner', 'admin', 'member') then mp.from_wms
                      else mp.from_org end as after
            from mapped mp
           where mp.from_wms is not null
             and mp.from_wms is distinct from
                 (case when not $2 and mp.org_role in ('owner', 'admin', 'member') then mp.from_wms
                       else mp.from_org end)
           order by mp.email$q$, t.schema_name)
          using t.org_id, t.wms_locked
        loop
          if p.after = 'none' then
            loses := loses + 1;
          else
            changes := changes + 1;
          end if;
          raise notice '% | org % | % | user % | org role % | warehouse type "%" role "%" | warehouse app % | Pulse role % to %',
            t.schema_name, t.slug, case when p.after = 'none' then 'loses Pulse access' else 'changes Pulse role' end,
            p.email, p.raw_role, p.user_type, p.wms_role, case when t.wms_locked then 'locked' else 'on' end,
            p.before, p.after;
        end loop;
      exception when others then
        raise notice '% | org % | skipped Pulse roles: %', t.schema_name, t.slug, sqlerrm;
      end;
    end loop;
  else
    raise notice 'pulse tables not found: Pulse role changes were not checked';
  end if;
  raise notice 'F-121 audit done: % user(s) to review, % lose Pulse access, % change Pulse role', found, loses, changes;
end $$;

rollback;
