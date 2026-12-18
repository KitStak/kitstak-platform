-- Application roles may append denials but must never read the audit trail.
-- Drop competing attempts for the same actor/workspace/source across app instances.
-- Real writes and all other audit actions remain unaffected.
CREATE FUNCTION core.bound_audit_denials() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  -- A skipped row does not reach RLS. Always send malformed or out-of-scope
  -- requests to the ordinary constraints and policies without reading history.
  IF NEW.entity_type IS DISTINCT FROM 'organization' OR NEW.entity_id IS DISTINCT FROM NEW.org_id
    OR cardinality(NEW.changes) IS DISTINCT FROM 0 OR NEW.actor_id IS NULL
    OR (NOT pg_has_role(session_user,current_user,'USAGE') AND (
      session_user IS DISTINCT FROM 'kitstak_'||NEW.source
      OR NEW.org_id IS DISTINCT FROM nullif(current_setting('core.org_id',true),'')::uuid
      OR NEW.actor_id IS DISTINCT FROM nullif(current_setting('core.actor_id',true),'')::uuid
    )) THEN RETURN NEW; END IF;
  -- A 403 must not queue behind another request holding this bucket.
  IF NOT pg_try_advisory_xact_lock(hashtextextended(
    'core.audit.denial:'||NEW.org_id::text||':'||NEW.actor_id::text||':'||NEW.source,0)) THEN RETURN NULL; END IF;
  -- At the services' READ COMMITTED isolation this query sees the previous
  -- holder's commit. The audit_source_time index confines it to one minute.
  IF EXISTS (
    SELECT FROM core.audit_events e
    WHERE e.org_id=NEW.org_id AND e.source=NEW.source AND e.actor_id=NEW.actor_id
      AND e.action='auth.forbidden' AND e.occurred_at>statement_timestamp()-interval '1 minute'
    OFFSET 5
  ) THEN RETURN NULL; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.bound_audit_denials() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER bound_audit_denials BEFORE INSERT ON core.audit_events
  FOR EACH ROW WHEN (NEW.action='auth.forbidden') EXECUTE FUNCTION core.bound_audit_denials();
