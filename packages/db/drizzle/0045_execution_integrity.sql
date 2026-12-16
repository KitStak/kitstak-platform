-- A projected work order has exactly the same ID and endpoints as its
-- Pulse source. Test both sides after the projection trigger has finished.
CREATE FUNCTION core.check_execution_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE edge uuid;
BEGIN
 IF TG_TABLE_SCHEMA='core' THEN
  IF NOT ((TG_OP<>'INSERT' AND OLD.from_type='pulse_job' AND OLD.to_type='wms_work_order' AND OLD.relation='related')
       OR (TG_OP<>'DELETE' AND NEW.from_type='pulse_job' AND NEW.to_type='wms_work_order' AND NEW.relation='related')) THEN RETURN NULL; END IF;
 ELSE
  IF NOT ((TG_OP<>'INSERT' AND OLD.target_type='wms_work_order')
       OR (TG_OP<>'DELETE' AND NEW.target_type='wms_work_order')) THEN RETURN NULL; END IF;
 END IF;
 FOR edge IN SELECT DISTINCT unnest(ARRAY[OLD.id,NEW.id]) LOOP
  IF EXISTS (
   SELECT FROM (SELECT org_id,job_id,target_id FROM pulse.job_links WHERE id=edge AND target_type='wms_work_order') p
   FULL JOIN (SELECT org_id,from_uuid,to_id FROM core.record_links WHERE id=edge AND from_type='pulse_job'
       AND to_type='wms_work_order' AND relation='related') c
   ON p.org_id=c.org_id AND p.job_id=c.from_uuid AND p.target_id=c.to_id
   WHERE p.org_id IS NULL OR c.org_id IS NULL
  ) THEN RAISE EXCEPTION 'Pulse execution edge does not match its owner' USING ERRCODE='23514'; END IF;
 END LOOP;
 RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.check_execution_link() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION core.install_execution_check() RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off AS $$
BEGIN
 IF to_regclass('pulse.job_links') IS NULL OR
   NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid=to_regclass('pulse.job_links') AND tgname='project_job_execution') THEN RETURN; END IF;
 IF EXISTS(SELECT FROM pg_trigger WHERE tgrelid='core.record_links'::regclass AND tgname='check_execution_link') THEN RETURN; END IF;
 LOCK TABLE pulse.job_links, core.record_links IN SHARE ROW EXCLUSIVE MODE;
 IF EXISTS (
   SELECT FROM (SELECT id,org_id,job_id,target_id FROM pulse.job_links WHERE target_type='wms_work_order') p
   FULL JOIN (SELECT id,org_id,from_uuid,to_id FROM core.record_links WHERE from_type='pulse_job'
       AND to_type='wms_work_order' AND relation='related') c
   ON p.org_id=c.org_id AND p.id=c.id AND p.job_id=c.from_uuid AND p.target_id=c.to_id
   WHERE p.org_id IS NULL OR c.org_id IS NULL
 ) THEN RAISE EXCEPTION 'Reconcile projected Pulse execution links before activation' USING ERRCODE='23514'; END IF;
 CREATE CONSTRAINT TRIGGER check_execution_link AFTER INSERT OR UPDATE OR DELETE ON core.record_links
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION core.check_execution_link();
 CREATE CONSTRAINT TRIGGER check_execution_link AFTER INSERT OR UPDATE OR DELETE ON pulse.job_links
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION core.check_execution_link();
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.install_execution_check() FROM PUBLIC;
--> statement-breakpoint
SELECT core.install_execution_check();
