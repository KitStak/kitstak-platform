-- Emergency reversal of Crew 0015–0017, Ledger 0024–0027 and Pulse 0026/0028/0031.
-- Quiesce writes, reconcile any post-cutover grants and switch these readers to the
-- verified legacy snapshot first. Preserve all Core data, audit and migration hashes.
-- Reapply the named SQL files in order before re-enabling the corresponding readers.
DO $$
DECLARE
  product text;
  guard text;
BEGIN
  FOREACH product IN ARRAY ARRAY['crew','ledger','pulse'] LOOP
    guard := product || '_app';
    EXECUTE format('DROP POLICY IF EXISTS %I ON core.member_roles', product || '_template_add');
    EXECUTE format('DROP POLICY IF EXISTS %I ON core.member_roles', product || '_template_revoke');
    EXECUTE format('DROP POLICY IF EXISTS %I ON core.member_roles', product || '_member_role_read');
    EXECUTE format('DROP POLICY IF EXISTS %I ON core.role_permissions', product || '_role_permission_read');
    EXECUTE format('DROP POLICY IF EXISTS %I ON core.roles', product || '_role_read');
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = guard) THEN
      IF to_regprocedure('core.role_editor_admin(uuid,uuid)') IS NOT NULL THEN
        EXECUTE format('REVOKE EXECUTE ON FUNCTION core.role_editor_admin(uuid,uuid), core.role_enabled(uuid,text) FROM %I',guard);
      END IF;
      EXECUTE format('REVOKE INSERT, DELETE ON core.member_roles FROM %I', guard);
      EXECUTE format('REVOKE SELECT ON core.roles, core.member_roles, core.role_permissions FROM %I', guard);
    END IF;
  END LOOP;
END $$;
