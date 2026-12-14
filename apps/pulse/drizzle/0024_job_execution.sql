-- Pulse owns costing and the source edge. Core projects that edge using the
-- original link UUID. The work order stays in its warehouse with its native id.
-- Serialize the backfill with imports, manual linking and their undo paths.
LOCK TABLE pulse.job_links IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
CREATE UNIQUE INDEX record_links_job_execution ON core.record_links(org_id,to_id)
 WHERE from_type='pulse_job' AND to_type='wms_work_order' AND relation='related';
--> statement-breakpoint
CREATE FUNCTION pulse.project_job_execution() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.target_type='wms_work_order' THEN
    DELETE FROM core.record_links
     WHERE org_id=OLD.org_id AND id=OLD.id AND from_type='pulse_job'
       AND from_id=OLD.job_id::text AND to_type='wms_work_order'
       AND to_id=OLD.target_id AND relation='related';
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.target_type='wms_work_order' THEN
    INSERT INTO core.record_links
      (id,org_id,from_type,from_id,to_type,to_id,relation,cached_title,cached_status,
       cached_url,cached_at,created_at,updated_at)
    VALUES (NEW.id,NEW.org_id,'pulse_job',NEW.job_id::text,'wms_work_order',NEW.target_id,
      'related',NEW.cached_title,NEW.cached_status,NEW.cached_url,NEW.cached_at,NEW.created_at,NEW.updated_at);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER project_job_execution AFTER INSERT OR UPDATE OR DELETE ON pulse.job_links
 FOR EACH ROW EXECUTE FUNCTION pulse.project_job_execution();
--> statement-breakpoint
INSERT INTO core.record_links
 (id,org_id,from_type,from_id,to_type,to_id,relation,cached_title,cached_status,cached_url,cached_at,created_at,updated_at)
SELECT id,org_id,'pulse_job',job_id::text,'wms_work_order',target_id,'related',cached_title,cached_status,
 cached_url,cached_at,created_at,updated_at FROM pulse.job_links WHERE target_type='wms_work_order';
