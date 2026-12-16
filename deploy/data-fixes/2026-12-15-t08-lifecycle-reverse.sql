-- T-08. Run with psql -v ON_ERROR_STOP=1 -f deploy/data-fixes/2026-12-15-t08-lifecycle-reverse.sql
-- after disabling Core readers and reversing PR-4 for every org. Preserve the
-- append-only audit history. Reapplying 0047 reuses it.
BEGIN;
DO $$
BEGIN
  IF to_regclass('core.role_bootstrap') IS NOT NULL THEN
    LOCK TABLE core.role_bootstrap IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT FROM core.role_bootstrap) THEN
      RAISE EXCEPTION 'Disable role bootstrap before removing the lifecycle triggers';
    END IF;
  END IF;
  IF to_regclass('core.role_cutover') IS NOT NULL THEN
    LOCK TABLE core.role_cutover IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT FROM core.role_cutover) THEN
      RAISE EXCEPTION 'Reverse active role backfills before removing the lifecycle triggers';
    END IF;
    DROP TRIGGER IF EXISTS note_suspended_members ON core.role_cutover;
  END IF;
  RAISE NOTICE 'Removing role lifecycle and audit triggers. Existing audit records will be retained.';
END $$;
DROP TRIGGER IF EXISTS keep_dormant_wms_admin_assignment ON core.member_roles;
DROP TRIGGER IF EXISTS keep_active_wms_admin_assignment ON core.member_roles;
DROP TRIGGER IF EXISTS keep_active_wms_admin_membership ON core.member;
DROP FUNCTION IF EXISTS core.keep_active_wms_admin();
DROP FUNCTION IF EXISTS core.has_other_wms_admin(uuid,uuid);
DROP FUNCTION IF EXISTS core.active_wms_admin_scope(uuid,uuid,jsonb);
DROP TRIGGER IF EXISTS keep_dormant_product_owner_assignment ON core.member_roles;
DROP TRIGGER IF EXISTS keep_active_product_owner_assignment ON core.member_roles;
DROP TRIGGER IF EXISTS keep_active_product_owner_membership ON core.member;
DROP FUNCTION IF EXISTS core.keep_active_product_owner();
DROP FUNCTION IF EXISTS core.active_product_owner_scope(uuid,uuid,text,jsonb);
DROP TRIGGER IF EXISTS keep_active_owner_membership ON core.member;
DROP TRIGGER IF EXISTS keep_active_owner_assignment ON core.member_roles;
DROP FUNCTION IF EXISTS core.keep_active_owner();
DROP TRIGGER IF EXISTS audit_role_change ON core.role_permissions;
DROP TRIGGER IF EXISTS audit_role_change ON core.member_roles;
DROP TRIGGER IF EXISTS audit_role_change ON core.roles;
DROP FUNCTION IF EXISTS core.audit_role_change();
DROP TRIGGER IF EXISTS sync_billing_template ON core.billing_managers;
DROP TRIGGER IF EXISTS sync_member_templates ON core.member;
DROP FUNCTION IF EXISTS core.sync_billing_template();
DROP FUNCTION IF EXISTS core.sync_member_templates();
DROP FUNCTION IF EXISTS core.inherited_templates(text,text[],text);
DROP TRIGGER IF EXISTS bootstrap_new_roles ON core.organization;
DROP FUNCTION IF EXISTS core.bootstrap_new_roles();
DROP FUNCTION IF EXISTS core.note_suspended_members();
DROP FUNCTION IF EXISTS core.role_editor_admin(uuid,uuid);
DROP FUNCTION IF EXISTS core.role_enabled(uuid,text);
DROP TABLE IF EXISTS core.pending_role_bootstrap;
DROP TABLE IF EXISTS core.role_bootstrap;
DROP TABLE IF EXISTS core.role_cutover;
DELETE FROM drizzle.__kitstak_db_migrations WHERE tag IN ('0046_role_lifecycle','0047_role_audit','0048_role_bootstrap','0050_role_guard','0052_last_core_owner','0053_last_product_owner');
COMMIT;
