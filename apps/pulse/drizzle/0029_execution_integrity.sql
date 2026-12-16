DO $$
BEGIN
 IF to_regprocedure('core.install_execution_check()') IS NOT NULL THEN
  PERFORM core.install_execution_check();
 END IF;
END $$;
