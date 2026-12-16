-- Core 0050 may run before this application's guard exists on a fresh install.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'pulse_app')
     AND to_regprocedure('core.role_editor_admin(uuid,uuid)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION core.role_editor_admin(uuid,uuid), core.role_enabled(uuid,text) TO pulse_app;
  END IF;
END $$;
