-- Apply after all migrations and stage.sql in the same owner transaction.
-- PostgreSQL 16+ for membership-specific INHERIT. No passwords or default privileges.
DO $runtime$
DECLARE
  services constant text[] := ARRAY['portal','crm','wms','projects','pulse','crew','ledger'];
  app text;
  service text;
  guard text;
  home text;
  rule text;
  policy text;
  siblings text;
  tbl record;
  -- Only SQLSTATE survives the protected runner's log redaction.
  role_no integer := 0;
  table_no integer := 0;
  isolated oid;
  signature text;
  observed text;
  blocked_roles oid[];
  blocked_names text;
  expected record;
  org constant text := 'nullif(current_setting(''core.org_id'',true),'''')::uuid';
  marker constant text := 'KitStak restricted service v1';
  auth_tables constant text[] := string_to_array(
    'account session user verification password_change_required password_policy_state rate_limit sign_in_blocks',' ');
  registry constant jsonb := $tables$
{
    "core": "account addresses api_token_events api_tokens ask_log audit_events billing_accounts billing_audit_log billing_cancel_feedback billing_emails billing_events billing_invoices billing_locks billing_managers billing_stamps billing_subscriptions billing_test_objects billing_trial_uses capability_settings catalog_bindings catalog_entries catalog_history contact_channels contact_owners contacts customers directory_history document_files entitlements entity_sources event_deliveries event_outbox event_recoveries facilities identity_sync_runs invitation items link_owners member member_roles notification_items onboarding_progress order_requests organization organization_defaults password_change_required password_policy_state people rate_limit record_links retention_policies role_bootstrap role_change_log role_cutover role_permissions roles search_log search_pick search_shortcut session sign_in_blocks signup_intents stripe_customers tax_thresholds team team_member user user_last_org vendors verification wms_tenants workflow_definitions workflow_runs",
    "crew": "activity agency_links agency_submissions areas attachments attendance_events break_rules certification_types dismissals import_batches import_presets import_rows kiosk_devices labor_classes member_roles notifications outbox_email payroll_exports people person_availability person_certifications person_pay person_private person_skills person_wages plan_days plan_inputs plan_paces plan_signals plan_snapshots published_assignments published_shifts punch_edits punches requirements schedule_weeks settings shift_assignments shift_requests shift_templates shifts site_rules sites skills sync_runs sync_state time_days time_off_ledger time_off_requests time_off_types time_segments user_prefs week_approvals",
    "crm": "activity_log api_tokens assets audit_log automation_runs automations board_members boards columns commercial_quotes core_item_links customer_links dashboard_widgets dashboards favorites files folders groups item_links items notifications recent_visits saved_filters update_reactions update_reads updates views webhooks workspace_members workspaces",
    "ledger": "account_month_totals accounts accruals activity attachments bank_accounts bank_imports bank_lines bank_matches bank_rules bill_lines bill_payment_applications bill_payments bills bridge_events close_task_templates close_tasks customer_profiles deposits disputes emails estimate_lines estimate_links estimates expense_lines expenses import_batches import_presets import_rows invoice_lines invoice_sources invoices items journal_entries journal_lines member_roles notifications number_sequences payment_applications payments periods program_billing promises public_links reconciliations recurring_bill_lines recurring_bills recurring_invoice_lines recurring_invoices reimbursement_payments reminder_rules reminder_sends remote_changes settings source_mappings sync_connections sync_objects sync_parity sync_queue sync_remote_events sync_runs tax_rates terms transfers user_prefs vendor_profiles write_offs",
    "pm": "activity attachments automation_runs automations build_output build_schedule_lines build_schedules builds comments custom_fields cycle_tasks cycles dashboards favorites form_submissions forms goal_key_results goal_projects goals integration_events integration_links labels material_requirements milestones notifications org_calendar plan_days plan_revisions price_card_lines price_card_rules price_card_versions production_lines program_attributes program_closes program_ledger program_one_time_charges program_settings program_variants project_members projects recents record_trigger_runs record_triggers saved_views sections spaces statuses task_dependencies task_labels tasks templates time_entries triage_items user_prefs watchers wizard_drafts",
    "pulse": "activity alert_rules alerts bridge_events clients company_days cost_entries day_reviews device_links dismissals fact_days import_batches import_presets import_rows indirect_entries invoice_collections items job_links job_plan_lines job_plans job_prices job_stats job_types jobs labor_classes labor_rates material_usage member_roles notifications paid_hours periods production_entries quote_scenarios recurring_costs report_runs report_schedules revenue_entries saved_views settings sites standards sync_runs sync_state targets time_punches user_prefs vas_entries vas_services"
}
  $tables$;
BEGIN
  IF current_setting('server_version_num')::int < 160000 THEN
    RAISE EXCEPTION 'PostgreSQL 16 or later required for authentication role separation';
  END IF;
  FOREACH app IN ARRAY ARRAY['auth','scoped'] || services LOOP
    role_no := role_no + 1;
    service := 'kitstak_' || app;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=service) THEN
      EXECUTE format('CREATE ROLE %I %s INHERIT NOCREATEDB NOCREATEROLE', service,
                     CASE WHEN app IN ('auth','scoped') THEN 'NOLOGIN' ELSE 'LOGIN' END);
      EXECUTE format('COMMENT ON ROLE %I IS %L',service,marker);
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles r WHERE r.rolname=service AND NOT r.rolsuper
        AND NOT r.rolbypassrls AND NOT r.rolreplication AND NOT r.rolcreatedb AND NOT r.rolcreaterole
        AND r.rolinherit AND r.rolcanlogin=(app=ANY(services))
        AND shobj_description(r.oid,'pg_authid')=marker) THEN
      RAISE EXCEPTION 'Unexpected service role %', service USING ERRCODE = 'K1' || lpad(role_no::text,3,'0');
    END IF;
    IF app=ANY(services) THEN
      EXECUTE format('GRANT kitstak_scoped TO %I WITH INHERIT TRUE, SET FALSE',service);
      EXECUTE format('GRANT kitstak_auth TO %I WITH INHERIT FALSE, SET TRUE',service);
      home := CASE WHEN app='projects' THEN 'pm' ELSE app END;
      guard := CASE WHEN home IN ('pm','crm','crew','ledger','pulse') THEN home||'_app' END;
      IF guard IS NOT NULL THEN
        IF NOT EXISTS (SELECT FROM pg_roles r WHERE rolname=guard AND NOT rolcanlogin AND NOT rolsuper
          AND NOT rolbypassrls AND NOT rolreplication AND NOT rolcreatedb AND NOT rolcreaterole
          AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)) THEN
          RAISE EXCEPTION 'Missing or unexpected guard %',guard USING ERRCODE = 'K2' || lpad(role_no::text,3,'0');
        END IF;
        EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET TRUE',guard,service);
      END IF;
    ELSE
      guard := NULL;
    END IF;
    IF EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles r ON m.roleid=r.oid
        WHERE m.member=service::regrole AND (m.admin_option OR app IN ('auth','scoped')
        OR r.rolname NOT IN ('kitstak_scoped','kitstak_auth',coalesce(guard,''))))
        OR EXISTS (SELECT FROM pg_class WHERE relowner=service::regrole)
        OR EXISTS (SELECT FROM pg_namespace WHERE nspowner=service::regrole) THEN
      RAISE EXCEPTION 'Unexpected membership or ownership for %', service USING ERRCODE = 'K3' || lpad(role_no::text,3,'0');
    END IF;
  END LOOP;
  GRANT USAGE ON SCHEMA core TO kitstak_auth, kitstak_scoped;
  -- Core 0063 removes the implicit function grant. The seven service logins
  -- inherit this group only for scoped work, including WMS and billing.
  IF EXISTS (
    SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
    WHERE m.roleid='kitstak_scoped'::regrole
      AND NOT (m.admin_option AND NOT m.inherit_option AND NOT m.set_option
               AND m.grantor=10 AND m.member=current_user::regrole)
      AND (r.rolname NOT IN (SELECT 'kitstak_'||s FROM unnest(services) s)
           OR m.admin_option OR m.set_option OR NOT m.inherit_option)
  ) OR EXISTS (
    SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid
    WHERE r.rolname IN (SELECT 'kitstak_'||s FROM unnest(services) s)
      AND NOT (m.admin_option AND NOT m.inherit_option AND NOT m.set_option
               AND m.grantor=10 AND m.member=current_user::regrole)
  ) OR has_function_privilege('public','core.role_enabled(uuid,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected service membership or missing Core 0063';
  END IF;
  DECLARE
    fn constant oid:='core.role_enabled(uuid,text)'::regprocedure;
    owner_id constant oid:=(SELECT proowner FROM pg_proc WHERE oid=fn);
    -- Runtime runs after all app migrations. The service loop above requires all three guards.
    expected oid[]:=ARRAY[owner_id,'crew_app'::regrole::oid,'ledger_app'::regrole::oid,
                          'pulse_app'::regrole::oid,'kitstak_scoped'::regrole::oid];
    stamp text;
  BEGIN
    SELECT encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex') INTO stamp
      FROM pg_proc WHERE oid=fn AND prosecdef AND proconfig=ARRAY['search_path=pg_catalog']
        AND provolatile='s' AND prorettype='boolean'::regtype AND NOT proisstrict AND NOT proleakproof
        AND prolang=(SELECT oid FROM pg_language WHERE lanname='sql');
    IF stamp IS DISTINCT FROM '15b91c372be33c48c9c1c6f6e219a96113a030d0c1c2b3f0bfd87ef5d11a3eb9' THEN
      RAISE EXCEPTION 'Unexpected Core 0063 implementation';
    END IF;
    IF obj_description(fn,'pg_proc') IS DISTINCT FROM 'KitStak 0063 '||stamp THEN
      RAISE EXCEPTION 'Missing Core 0063 implementation stamp';
    END IF;
    GRANT EXECUTE ON FUNCTION core.role_enabled(uuid,text) TO kitstak_scoped;
    IF EXISTS (SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
               WHERE p.oid=fn AND (a.grantee<>ALL(expected) OR a.is_grantable OR a.grantor<>owner_id))
       OR EXISTS (SELECT FROM unnest(expected) e WHERE NOT EXISTS (
            SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
             WHERE p.oid=fn AND a.grantee=e AND a.privilege_type='EXECUTE')) THEN
      RAISE EXCEPTION 'Unexpected direct function ACL';
    END IF;
  END;
  FOR tbl IN
    SELECT n.nspname AS ns,c.relname AS t,c.oid AS id,c.relrowsecurity AS secured,
      EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='org_id'
        AND NOT a.attisdropped AND a.atttypid='uuid'::regtype) AS direct
    FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
    WHERE c.relkind IN ('r','p') AND registry ? n.nspname
    ORDER BY n.nspname::text COLLATE "C",c.relname::text COLLATE "C"
  LOOP
    table_no := table_no + 1;
    IF NOT tbl.secured THEN
      RAISE EXCEPTION 'RLS disabled on %.%',tbl.ns,tbl.t USING ERRCODE = 'K7' || lpad(table_no::text,3,'0');
    END IF;
    IF NOT tbl.t=ANY(string_to_array(registry->>tbl.ns,' ')) THEN
      -- The protected Preview received these migrations before the branches diverged.
      -- Only seal known historical relations. Never give them normal application grants.
      signature := CASE format('%I.%I',tbl.ns,tbl.t)
        WHEN 'crm.workflow_activity' THEN
          'org_id:uuid kind:text entity_id:text customer_id:uuid version:int8 event_id:uuid occurred_at:timestamptz'
        WHEN 'pm.workflow_updates' THEN
          'org_id:uuid kind:text entity_id:text event_id:uuid occurred_at:timestamptz summary:jsonb'
        WHEN 'ledger.workflow_reviews' THEN
          'org_id:uuid event_id:uuid kind:text reference:text summary:text occurred_at:timestamptz'
        WHEN 'ledger.retired_bridge_events' THEN
          'id:uuid org_id:uuid kind:text target_id:text payload:jsonb claimed_at:timestamptz claimed_until:timestamptz attempts:int4 last_error:text parked_at:timestamptz processed_at:timestamptz created_at:timestamptz updated_at:timestamptz'
      END;
      IF current_setting('kitstak.preview_quarantine',true) IS DISTINCT FROM 'crm-149'
        OR signature IS NULL THEN
        RAISE EXCEPTION 'Unclassified table %.%',tbl.ns,tbl.t USING ERRCODE = 'K4' || lpad(table_no::text,3,'0');
      END IF;
      isolated := tbl.id;
      EXECUTE format('LOCK TABLE ONLY %I.%I IN ACCESS EXCLUSIVE MODE',tbl.ns,tbl.t);
      SELECT string_agg(a.attname||':'||t.typname,' ' ORDER BY a.attnum) INTO observed
        FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid
        WHERE a.attrelid=isolated AND a.attnum>0 AND NOT a.attisdropped
          AND t.typnamespace='pg_catalog'::regnamespace;
      IF observed IS DISTINCT FROM signature OR
         (SELECT count(*) FROM pg_attribute WHERE attrelid=isolated AND attnum>0 AND NOT attisdropped)
         <> cardinality(string_to_array(signature,' ')) THEN
        RAISE EXCEPTION 'Unexpected historical shape' USING ERRCODE = 'KA' || lpad(table_no::text,3,'0');
      END IF;
      SELECT array_agg(oid ORDER BY oid),string_agg(quote_ident(rolname),',' ORDER BY oid)
        INTO blocked_roles,blocked_names FROM pg_roles
        WHERE rolname IN ('kitstak_auth','kitstak_scoped','crew_app','ledger_app','pulse_app','crm_app','pm_app')
           OR rolname IN (SELECT 'kitstak_'||v FROM unnest(services) v);
      IF cardinality(blocked_roles) IS DISTINCT FROM 14
        OR (SELECT count(*) FROM pg_constraint WHERE contype='f' AND isolated IN (conrelid,confrelid)) <> 1
        OR NOT EXISTS (
          SELECT FROM pg_constraint fk
          JOIN pg_attribute child ON child.attrelid=fk.conrelid AND child.attname='org_id'
          JOIN pg_attribute parent ON parent.attrelid=fk.confrelid AND parent.attname='id'
          WHERE fk.conrelid=isolated AND fk.contype='f' AND fk.confrelid='core.organization'::regclass
            AND child.attnotnull AND fk.conkey=ARRAY[child.attnum] AND fk.confkey=ARRAY[parent.attnum]
            AND fk.convalidated AND NOT fk.condeferrable AND fk.confdeltype='c'
            AND fk.confupdtype='a' AND fk.confmatchtype='s')
        OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid=isolated AND NOT tgisinternal)
        OR NOT EXISTS (SELECT FROM pg_class WHERE oid=isolated AND relkind='r' AND relrowsecurity
                     AND relowner=current_user::regrole AND relnamespace=tbl.ns::regnamespace AND relname=tbl.t)
        OR EXISTS (SELECT FROM pg_inherits WHERE isolated IN (inhparent,inhrelid))
        OR EXISTS (SELECT FROM pg_depend WHERE refclassid='pg_class'::regclass AND refobjid=isolated
                   AND classid='pg_rewrite'::regclass)
      THEN
        RAISE EXCEPTION 'Unexpected historical dependency' USING ERRCODE = 'K8' || lpad(table_no::text,3,'0');
      END IF;
      -- Ledger grants CRUD on new tables by default. Remove only the known grant,
      -- inside this transaction, leaving rows, RLS and organization cleanup intact.
      IF tbl.ns='ledger' AND tbl.t='workflow_reviews' THEN
        REVOKE SELECT, INSERT, UPDATE, DELETE ON ledger.workflow_reviews FROM ledger_app RESTRICT;
      END IF;
      IF EXISTS (SELECT FROM unnest(blocked_roles) r
                   WHERE has_table_privilege(r,isolated,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                      OR has_any_column_privilege(r,isolated,'SELECT,INSERT,UPDATE,REFERENCES'))
        OR EXISTS (SELECT FROM pg_policy WHERE polrelid=isolated AND polname='runtime_quarantine'
                   AND (polpermissive OR polcmd<>'*' OR NOT (polroles @> blocked_roles AND polroles <@ blocked_roles)
                   OR pg_get_expr(polqual,polrelid) IS DISTINCT FROM 'false'
                   OR pg_get_expr(polwithcheck,polrelid) IS DISTINCT FROM 'false')) THEN
        RAISE EXCEPTION 'Unsafe isolated relation' USING ERRCODE = 'K8' || lpad(table_no::text,3,'0');
      END IF;
      IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid=isolated AND polname='runtime_quarantine') THEN
        EXECUTE format('CREATE POLICY runtime_quarantine ON %I.%I AS RESTRICTIVE FOR ALL TO %s USING(false) WITH CHECK(false)',
                       tbl.ns,tbl.t,blocked_names);
      END IF;
      CONTINUE;
    END IF;
    -- The table lock comes before any GRANT or REVOKE (F-227). A grant changes the table's pg_class
    -- row without locking the table. An autovacuum that already holds the table then waits for that
    -- row while CREATE POLICY waits for the table, and PostgreSQL ends this run as a deadlock.
    EXECUTE format('LOCK TABLE ONLY %I.%I IN ACCESS EXCLUSIVE MODE',tbl.ns,tbl.t);
    IF tbl.ns='core' THEN
      IF tbl.t IN ('workflow_definitions','workflow_runs') THEN
        -- No shared grant or policy: an app's rules and their run log are reached only by that app,
        -- through the policy its own migration gives its guard role (CORE-15). A grant left by a
        -- rehearsal goes, so the result is the same on every database.
        EXECUTE format('REVOKE ALL ON core.%I FROM kitstak_auth, kitstak_scoped, kitstak_portal', tbl.t);
        CONTINUE;
      END IF;
      IF tbl.t='document_files' THEN
        -- No shared grant or policy: file bytes are reached only by the app that owns them, through
        -- the policy its own migration gives its guard role (CORE-16). A grant left by a rehearsal
        -- goes, so the result is the same on every database.
        REVOKE ALL ON core.document_files FROM kitstak_auth, kitstak_scoped, kitstak_portal;
        -- pm_app and crm_app are made by stage.sql, after the app migrations, so their grants and
        -- policies are made here too. The same as apps/projects/drizzle/0020_core_documents.sql and
        -- apps/crm/drizzle/0013_core_documents.sql.
        GRANT SELECT, INSERT, UPDATE, DELETE ON core.document_files TO pm_app;
        DROP POLICY IF EXISTS projects_documents ON core.document_files;
        CREATE POLICY projects_documents ON core.document_files FOR ALL TO pm_app
          USING (app='projects' AND org_id=nullif(current_setting('pm.org_id',true),'')::uuid)
          WITH CHECK (app='projects' AND org_id=nullif(current_setting('pm.org_id',true),'')::uuid);
        GRANT SELECT, INSERT, UPDATE, DELETE ON core.document_files TO crm_app;
        DROP POLICY IF EXISTS crm_documents ON core.document_files;
        CREATE POLICY crm_documents ON core.document_files FOR ALL TO crm_app
          USING (app='crm' AND org_id=nullif(current_setting('crm.org_id',true),'')::uuid)
          WITH CHECK (app='crm' AND org_id=nullif(current_setting('crm.org_id',true),'')::uuid);
        CONTINUE;
      END IF;
      IF tbl.t='notification_items' THEN
        -- No shared grant or policy: each app reaches only its own rows, through the policy its
        -- own migration gives its guard role (CORE-17). A grant left by a rehearsal goes, so the
        -- result is the same on every database.
        REVOKE ALL ON core.notification_items FROM kitstak_auth, kitstak_scoped, kitstak_portal;
        -- pm_app and crm_app are made by stage.sql, after the app migrations, so their grants and
        -- policies are made here too. The same as apps/projects/drizzle/0021_core_notifications.sql and
        -- apps/crm/drizzle/0014_core_notifications.sql.
        GRANT SELECT, INSERT, UPDATE, DELETE ON core.notification_items TO pm_app;
        DROP POLICY IF EXISTS projects_notifications ON core.notification_items;
        CREATE POLICY projects_notifications ON core.notification_items FOR ALL TO pm_app
          USING (app='projects' AND org_id=nullif(current_setting('pm.org_id',true),'')::uuid)
          WITH CHECK (app='projects' AND org_id=nullif(current_setting('pm.org_id',true),'')::uuid);
        GRANT SELECT, INSERT, UPDATE, DELETE ON core.notification_items TO crm_app;
        DROP POLICY IF EXISTS crm_notifications ON core.notification_items;
        CREATE POLICY crm_notifications ON core.notification_items FOR ALL TO crm_app
          USING (app='crm' AND org_id=nullif(current_setting('crm.org_id',true),'')::uuid)
          WITH CHECK (app='crm' AND org_id=nullif(current_setting('crm.org_id',true),'')::uuid);
        CONTINUE;
      END IF;
      IF tbl.t IN ('member','organization','team','team_member','invitation','user_last_org') THEN
        -- Rehearsals may already have granted global identity bootstrap permissions.
        EXECUTE format('REVOKE ALL ON core.%I FROM kitstak_auth',tbl.t);
        EXECUTE format('DROP POLICY IF EXISTS runtime_auth ON core.%I',tbl.t);
      END IF;
      IF tbl.t=ANY(auth_tables) THEN
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON core.%I TO kitstak_auth',tbl.t);
        EXECUTE format('DROP POLICY IF EXISTS runtime_auth ON core.%I',tbl.t);
        EXECUTE format('CREATE POLICY runtime_auth ON core.%I TO kitstak_auth USING(true) WITH CHECK(true)',tbl.t);
      END IF;
      rule := CASE
        -- The platform default row has no organization. Read only for every runtime (below).
        WHEN tbl.t='retention_policies' THEN '(org_id IS NULL OR org_id='||org||')'
        WHEN tbl.direct THEN 'org_id='||org
        WHEN tbl.t='organization' THEN 'id='||org
        WHEN tbl.t IN ('member','invitation','team') THEN 'organization_id='||org
        WHEN tbl.t='team_member' THEN 'team_id IN (SELECT id FROM core.team WHERE organization_id='||org||')'
        WHEN tbl.t='role_permissions' THEN 'role_id IN (SELECT id FROM core.roles WHERE org_id='||org||')'
        WHEN tbl.t='user' THEN 'id IN (SELECT user_id FROM core.member WHERE organization_id='||org||')'
        WHEN tbl.t IN ('tax_thresholds','role_bootstrap') THEN 'true'
      END;
      IF rule IS NULL THEN
        IF NOT tbl.t=ANY(auth_tables) THEN RAISE EXCEPTION 'Missing core policy %',tbl.t USING ERRCODE = 'K5' || lpad(table_no::text,3,'0'); END IF;
        CONTINUE;
      END IF;
      service := 'kitstak_scoped';
      IF tbl.t NOT LIKE 'billing_%' AND tbl.t NOT IN
        ('api_tokens','api_token_events','signup_intents','stripe_customers','search_log','search_pick',
         'search_shortcut','ask_log','role_change_log','audit_events','user_last_org','wms_tenants') THEN
        EXECUTE format('GRANT SELECT ON core.%I TO kitstak_scoped',tbl.t);
      END IF;
      IF tbl.t NOT IN ('role_bootstrap','tax_thresholds','user','role_cutover','role_change_log','audit_events',
                       'retention_policies') THEN
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON core.%I TO kitstak_portal',tbl.t);
      END IF;
      IF tbl.t='organization' THEN
        -- LIFE-06, SL-6: deleting an organization cascades through every app. No runtime may do it;
        -- closing one is a reviewed data fix on the owner connection (docs/DEPLOYMENT.md).
        REVOKE DELETE, TRUNCATE ON core.organization FROM kitstak_portal, kitstak_scoped, kitstak_auth;
      END IF;
    ELSE
      IF NOT tbl.direct THEN RAISE EXCEPTION 'Missing UUID scope %.%',tbl.ns,tbl.t USING ERRCODE = 'K6' || lpad(table_no::text,3,'0'); END IF;
      service := 'kitstak_'||CASE WHEN tbl.ns='pm' THEN 'projects' ELSE tbl.ns END;
      rule := format('org_id=nullif(current_setting(%L,true),'''')::uuid',tbl.ns||'.org_id');
      EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I, kitstak_scoped',tbl.ns,tbl.ns||'_app');
      IF tbl.ns IN ('crm','pm') THEN
        -- Older Preview readers inherit the guard for RLS. Keep their narrower grants.
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.%I TO %I',tbl.ns,tbl.t,service);
      END IF;
      -- A sibling login cannot inherit the home guard. It must supply the shared scope.
      EXECUTE format('DROP POLICY IF EXISTS runtime_bridge ON %I.%I',tbl.ns,tbl.t);
      EXECUTE format('CREATE POLICY runtime_bridge ON %I.%I TO kitstak_scoped USING(org_id=%s) WITH CHECK(org_id=%s)',
                     tbl.ns,tbl.t,org,org);
      SELECT string_agg(quote_ident('kitstak_'||v),',') INTO siblings
        FROM unnest(services) v WHERE 'kitstak_'||v<>service;
      EXECUTE format('DROP POLICY IF EXISTS runtime_bridge_limit ON %I.%I',tbl.ns,tbl.t);
      EXECUTE format('CREATE POLICY runtime_bridge_limit ON %I.%I AS RESTRICTIVE TO %s USING(org_id=%s) WITH CHECK(org_id=%s)',
                     tbl.ns,tbl.t,siblings,org,org);
    END IF;
    FOREACH policy IN ARRAY ARRAY['runtime_allow','runtime_limit'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I',policy,tbl.ns,tbl.t);
      EXECUTE format('CREATE POLICY %I ON %I.%I AS %s TO %I USING (%s) WITH CHECK (%s)',
        policy,tbl.ns,tbl.t,CASE WHEN policy='runtime_allow' THEN 'PERMISSIVE' ELSE 'RESTRICTIVE' END,service,rule,rule);
    END LOOP;
  END LOOP;
  FOR expected IN
    SELECT key AS ns,unnest(string_to_array(value,' ')) AS t FROM jsonb_each_text(registry)
  LOOP
    IF NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
                   WHERE n.nspname=expected.ns AND c.relname=expected.t AND c.relkind IN ('r','p')) THEN
      RAISE EXCEPTION 'Missing registered table %.%',expected.ns,expected.t USING ERRCODE='K9001';
    END IF;
  END LOOP;
  -- No service login may delete or truncate an organization, directly or through a group.
  FOREACH app IN ARRAY services LOOP
    IF has_table_privilege('kitstak_'||app,'core.organization','DELETE')
       OR has_table_privilege('kitstak_'||app,'core.organization','TRUNCATE') THEN
      RAISE EXCEPTION 'Service % may delete organizations','kitstak_'||app USING ERRCODE='K9002';
    END IF;
  END LOOP;
END
$runtime$;

-- A verified user can discover only their own memberships before workspace selection.
-- An unset actor produces an empty result. Organization writes require a scoped service role.
GRANT SELECT ON core.member, core.organization TO kitstak_auth;
CREATE POLICY runtime_auth ON core.member FOR SELECT TO kitstak_auth
  USING (user_id=nullif(current_setting('core.actor_id',true),'')::uuid);
CREATE POLICY runtime_auth ON core.organization FOR SELECT TO kitstak_auth
  USING (id IN (SELECT organization_id FROM core.member
                WHERE user_id=nullif(current_setting('core.actor_id',true),'')::uuid
                  AND role !~* '(^|,)[[:space:]]*deactivated:'));
GRANT SELECT,INSERT,UPDATE ON core.user_last_org TO kitstak_auth;
CREATE POLICY runtime_auth ON core.user_last_org TO kitstak_auth
  USING (user_id=nullif(current_setting('core.actor_id',true),'')::uuid)
  WITH CHECK (user_id=nullif(current_setting('core.actor_id',true),'')::uuid
              AND org_id IN (SELECT id FROM core.organization));
GRANT SELECT,INSERT,UPDATE ON core.user_last_org TO kitstak_scoped;

-- Scoped plan checks, tenant routing, token audit and transactional outbox.
GRANT SELECT ON core.billing_accounts, core.billing_stamps, core.billing_managers,
  core.billing_subscriptions, core.wms_tenants TO kitstak_scoped;
GRANT INSERT ON core.event_outbox, core.event_deliveries TO kitstak_scoped;
GRANT UPDATE ON core.event_deliveries TO kitstak_scoped;
GRANT USAGE ON SEQUENCE core.event_outbox_sequence_no_seq TO kitstak_scoped;
GRANT SELECT ON core.role_change_log, core.audit_events TO kitstak_portal;
-- Only the Portal reads the tenant's history. Application logins can append a
-- denial for their current request, never assign another source or event time.
GRANT INSERT(org_id,actor_id,source,action,entity_type,entity_id,changes)
  ON core.audit_events TO kitstak_scoped;
DROP POLICY IF EXISTS audit_denials ON core.audit_events;
CREATE POLICY audit_denials ON core.audit_events AS RESTRICTIVE FOR INSERT TO kitstak_scoped
  WITH CHECK (session_user='kitstak_'||source AND action='auth.forbidden'
    AND entity_type='organization' AND entity_id=org_id AND cardinality(changes)=0
    AND actor_id IS NOT DISTINCT FROM nullif(current_setting('core.actor_id',true),'')::uuid);

-- Shared directory and record graph writers. The same scope constrains both sides of an update.
GRANT INSERT, UPDATE, DELETE ON core.record_links, core.link_owners, core.catalog_bindings,
  core.order_requests, core.onboarding_progress TO kitstak_scoped;
GRANT INSERT, UPDATE ON core.customers, core.items, core.facilities, core.people, core.vendors,
  core.entity_sources TO kitstak_crm, kitstak_projects, kitstak_wms, kitstak_crew, kitstak_ledger;
GRANT INSERT, UPDATE, DELETE ON core.addresses, core.contacts, core.contact_channels,
  core.contact_owners, core.directory_history TO kitstak_crm, kitstak_wms;

-- Bridge and search projections. No reads on sibling credentials, bank files or kiosk devices.
GRANT SELECT ON crew.agency_links, crew.areas, crew.certification_types, crew.labor_classes,
  crew.member_roles, crew.people, crew.person_certifications, crew.person_skills, crew.punches,
  crew.schedule_weeks, crew.settings, crew.sites, crew.skills, crew.time_days, crew.time_off_requests,
  crew.time_segments, crew.week_approvals TO kitstak_scoped;
GRANT SELECT ON crm.board_members, crm.boards, crm.columns, crm.core_item_links, crm.customer_links,
  crm.groups, crm.item_links, crm.items, crm.updates, crm.workspace_members, crm.workspaces TO kitstak_scoped;
GRANT SELECT ON ledger.accounts, ledger.activity, ledger.bill_lines, ledger.bills, ledger.bridge_events,
  ledger.customer_profiles, ledger.disputes, ledger.estimates, ledger.expense_lines, ledger.expenses,
  ledger.invoice_lines, ledger.invoice_sources, ledger.invoices, ledger.items, ledger.journal_entries,
  ledger.journal_lines, ledger.member_roles, ledger.payments, ledger.promises, ledger.settings,
  ledger.write_offs TO kitstak_scoped;
GRANT SELECT ON pm.activity, pm.attachments, pm.build_output, pm.builds, pm.integration_events,
  pm.integration_links, pm.notifications, pm.org_calendar, pm.price_card_lines, pm.price_card_rules,
  pm.price_card_versions, pm.program_closes, pm.program_ledger, pm.program_one_time_charges,
  pm.program_settings, pm.program_variants, pm.project_members, pm.projects, pm.recents,
  pm.record_triggers, pm.spaces, pm.statuses, pm.tasks, pm.time_entries, pm.user_prefs,
  pm.watchers TO kitstak_scoped;
GRANT SELECT ON pulse.alerts, pulse.bridge_events, pulse.clients, pulse.cost_entries, pulse.fact_days,
  pulse.indirect_entries, pulse.items, pulse.job_links, pulse.job_plans, pulse.job_prices,
  pulse.job_stats, pulse.jobs, pulse.labor_classes, pulse.labor_rates, pulse.member_roles,
  pulse.paid_hours, pulse.periods, pulse.production_entries, pulse.revenue_entries, pulse.settings,
  pulse.sites, pulse.time_punches, pulse.vas_services TO kitstak_scoped;
GRANT SELECT, UPDATE(sent_to_pulse_at,updated_at) ON crew.person_wages TO kitstak_pulse;
GRANT INSERT, UPDATE ON pulse.bridge_events, ledger.bridge_events TO kitstak_scoped;
GRANT INSERT ON pm.notifications, pm.integration_events, pm.watchers, pm.tasks, pm.activity TO kitstak_scoped;
-- Portal can only reset the retry metadata of a scoped Projects inbox row, or close it (Dismiss, F-155).
GRANT UPDATE(attempts,claimed_until,error,processed_at) ON pm.integration_events TO kitstak_portal;
GRANT INSERT, UPDATE, DELETE ON pm.integration_links TO kitstak_scoped;
GRANT UPDATE(task_seq,updated_at,crm_customer_id,crm_item_id) ON pm.projects TO kitstak_scoped;

-- Existing CRM administration and warehouse provisioning. runtime_limit still
-- checks both sides of writes, including the parent team of a team membership.
GRANT UPDATE(name,slug,logo,metadata) ON core.organization TO kitstak_crm;
GRANT UPDATE(role) ON core.member TO kitstak_crm,kitstak_wms;
GRANT DELETE ON core.member TO kitstak_crm;
GRANT INSERT ON core.member TO kitstak_wms;
GRANT INSERT,UPDATE(status) ON core.invitation TO kitstak_crm,kitstak_wms;
GRANT INSERT,UPDATE(name,member_count,updated_at),DELETE ON core.team TO kitstak_crm;
GRANT INSERT,DELETE ON core.team_member TO kitstak_crm;

-- The membership cleanup triggers run as invoker. Allow their effects only
-- inside triggers and only within the same organization as the parent write.
GRANT DELETE ON core.member_roles,core.billing_managers TO kitstak_crm;
GRANT INSERT ON core.billing_audit_log TO kitstak_crm;
GRANT SELECT(org_id,user_id,revoked_at),UPDATE(revoked_at) ON core.api_tokens TO kitstak_crm;
DROP POLICY IF EXISTS membership_cleanup ON core.member_roles;
CREATE POLICY membership_cleanup ON core.member_roles AS RESTRICTIVE FOR DELETE TO kitstak_crm
  USING (pg_trigger_depth()>0);
DROP POLICY IF EXISTS membership_cleanup ON core.billing_managers;
CREATE POLICY membership_cleanup ON core.billing_managers AS RESTRICTIVE FOR DELETE TO kitstak_crm
  USING (pg_trigger_depth()>0);
DROP POLICY IF EXISTS membership_cleanup ON core.billing_audit_log;
CREATE POLICY membership_cleanup ON core.billing_audit_log AS RESTRICTIVE FOR INSERT TO kitstak_crm
  WITH CHECK (pg_trigger_depth()>0);
DROP POLICY IF EXISTS membership_cleanup ON core.api_tokens;
CREATE POLICY membership_cleanup ON core.api_tokens AS RESTRICTIVE TO kitstak_crm
  USING (pg_trigger_depth()>0);

-- The three invitation writers share the same billing checks. Never expose
-- unrelated sign-in counters, mailbox codes, or password reset records.
GRANT SELECT(key,count,last_request),INSERT(key,count,last_request),UPDATE(count,last_request)
  ON core.rate_limit TO kitstak_portal,kitstak_crm,kitstak_wms;
DROP POLICY IF EXISTS invite_counter ON core.rate_limit;
CREATE POLICY invite_counter ON core.rate_limit TO kitstak_portal,kitstak_crm,kitstak_wms
  USING (key='billing:invite-day:'||nullif(current_setting('core.org_id',true),''));
GRANT INSERT(identifier,value,expires_at) ON core.verification TO kitstak_portal,kitstak_crm,kitstak_wms;
DROP POLICY IF EXISTS invite_proof ON core.verification;
CREATE POLICY invite_proof ON core.verification FOR INSERT TO kitstak_portal,kitstak_crm,kitstak_wms
  WITH CHECK (identifier ~ '^invite-grant:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    AND value::jsonb->>0=nullif(current_setting('core.org_id',true),'')
    AND EXISTS (SELECT FROM core.member m WHERE m.user_id::text=value::jsonb->>1
      AND m.organization_id=nullif(current_setting('core.org_id',true),'')::uuid
      AND m.role !~* '(^|,)[[:space:]]*deactivated:'));
GRANT SELECT(identifier,value,expires_at) ON core.verification TO kitstak_portal;
DROP POLICY IF EXISTS invite_accept ON core.verification;
CREATE POLICY invite_accept ON core.verification FOR SELECT TO kitstak_portal
  USING (EXISTS (SELECT FROM core.invitation i WHERE identifier='invite-grant:'||i.id::text
    AND i.organization_id=nullif(current_setting('core.org_id',true),'')::uuid
    AND value=jsonb_build_array(i.organization_id,i.inviter_id,lower(i.email),coalesce(i.role,'member'),i.team_id)::text));
GRANT SELECT,INSERT,UPDATE ON core.billing_emails TO kitstak_crm,kitstak_wms;
DROP POLICY IF EXISTS invite_delivery ON core.billing_emails;
CREATE POLICY invite_delivery ON core.billing_emails AS RESTRICTIVE TO kitstak_crm,kitstak_wms
  USING (template='invitation' AND EXISTS (SELECT FROM core.invitation i
    WHERE dedupe_key='invite:'||i.id::text AND i.organization_id=billing_emails.org_id
      AND lower(i.email)=lower(to_email)));

-- CRM membership cleanup can remove a billing manager. Its nested stamp
-- trigger must invalidate the cached plan without exposing a direct writer.
GRANT INSERT(org_id,version,updated_at),UPDATE(version,updated_at) ON core.billing_stamps TO kitstak_crm;
DROP POLICY IF EXISTS manager_stamp_insert ON core.billing_stamps;
CREATE POLICY manager_stamp_insert ON core.billing_stamps AS RESTRICTIVE FOR INSERT TO kitstak_crm
  WITH CHECK (pg_trigger_depth()>1);
DROP POLICY IF EXISTS manager_stamp_update ON core.billing_stamps;
CREATE POLICY manager_stamp_update ON core.billing_stamps AS RESTRICTIVE FOR UPDATE TO kitstak_crm
  USING (pg_trigger_depth()>1);

-- A global sign-in block must permanently revoke that identity's tokens in
-- every workspace. The auth login itself cannot read or update API tokens.
CREATE OR REPLACE FUNCTION core.api_tokens_revoke_for_block() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
BEGIN
  IF TG_RELID<>'core.sign_in_blocks'::regclass OR TG_OP<>'INSERT'
     OR TG_WHEN<>'AFTER' OR TG_LEVEL<>'ROW' THEN
    RAISE EXCEPTION 'Expected an inserted sign-in block' USING ERRCODE='42501';
  END IF;
  UPDATE core.api_tokens SET revoked_at=now()
    WHERE user_id=NEW.user_id AND revoked_at IS NULL;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION core.api_tokens_revoke_for_block() FROM PUBLIC;

-- A handoff locks the source revision until the receiving transaction commits.
-- PostgreSQL requires an UPDATE column privilege for SELECT FOR SHARE. The
-- tenant policies scope the rows and the restrictive checks forbid all changes.
GRANT UPDATE(id) ON core.member TO kitstak_projects;
DROP POLICY IF EXISTS handoff_lock ON core.member;
CREATE POLICY handoff_lock ON core.member AS RESTRICTIVE FOR UPDATE TO kitstak_projects
  USING (true) WITH CHECK (false);

GRANT UPDATE(id) ON pm.tasks,pm.statuses TO kitstak_wms;
GRANT UPDATE(task_id) ON pm.builds TO kitstak_wms;
DROP POLICY IF EXISTS handoff_lock ON pm.tasks;
CREATE POLICY handoff_lock ON pm.tasks AS RESTRICTIVE FOR UPDATE TO kitstak_wms
  USING (true) WITH CHECK (false);
DROP POLICY IF EXISTS handoff_lock ON pm.statuses;
CREATE POLICY handoff_lock ON pm.statuses AS RESTRICTIVE FOR UPDATE TO kitstak_wms
  USING (true) WITH CHECK (false);
DROP POLICY IF EXISTS handoff_lock ON pm.builds;
CREATE POLICY handoff_lock ON pm.builds AS RESTRICTIVE FOR UPDATE TO kitstak_wms
  USING (true) WITH CHECK (false);

GRANT UPDATE(id) ON crm.items TO kitstak_wms,kitstak_projects;
GRANT UPDATE(item_id) ON crm.customer_links TO kitstak_wms,kitstak_projects;
DROP POLICY IF EXISTS handoff_lock ON crm.items;
CREATE POLICY handoff_lock ON crm.items AS RESTRICTIVE FOR UPDATE TO kitstak_wms,kitstak_projects
  USING (true) WITH CHECK (false);
DROP POLICY IF EXISTS handoff_lock ON crm.customer_links;
CREATE POLICY handoff_lock ON crm.customer_links AS RESTRICTIVE FOR UPDATE TO kitstak_wms,kitstak_projects
  USING (true) WITH CHECK (false);

-- The Projects quote preview excludes prices and financial identifiers.
GRANT SELECT(id,org_id,deal_id,customer_id,customer_name,title,approved_by,approved_at) ON crm.commercial_quotes TO kitstak_projects;
GRANT UPDATE(id) ON ledger.estimates TO kitstak_crm;
-- An approved quote keeps the lines of its accepted estimate (CRM 0015).
GRANT SELECT(org_id,estimate_id,position,id,description,quantity,unit_price,amount_cents,tax_cents)
  ON ledger.estimate_lines TO kitstak_crm;
DROP POLICY IF EXISTS handoff_lock ON ledger.estimates;
CREATE POLICY handoff_lock ON ledger.estimates AS RESTRICTIVE FOR UPDATE TO kitstak_crm
  USING (true) WITH CHECK (false);
GRANT UPDATE(id) ON crm.commercial_quotes TO kitstak_projects;
DROP POLICY IF EXISTS handoff_lock ON crm.commercial_quotes;
CREATE POLICY handoff_lock ON crm.commercial_quotes AS RESTRICTIVE FOR UPDATE TO kitstak_projects
  USING (true) WITH CHECK (false);
GRANT UPDATE(id) ON pm.program_variants TO kitstak_wms;
DROP POLICY IF EXISTS handoff_lock ON pm.program_variants;
CREATE POLICY handoff_lock ON pm.program_variants AS RESTRICTIVE FOR UPDATE TO kitstak_wms
  USING (true) WITH CHECK (false);
GRANT UPDATE(id) ON crm.boards TO kitstak_projects,kitstak_wms;
DROP POLICY IF EXISTS handoff_lock ON crm.boards;
CREATE POLICY handoff_lock ON crm.boards AS RESTRICTIVE FOR UPDATE TO kitstak_projects,kitstak_wms
  USING (true) WITH CHECK (false);
GRANT EXECUTE ON FUNCTION core.audit_sign_in_failure(uuid) TO kitstak_auth;
