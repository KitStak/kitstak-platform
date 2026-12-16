-- Keep the history independent of the lifetime of each role. Store identifiers,
-- never names, credentials, contact fields, arbitrary JSON or scope lists.
CREATE TABLE IF NOT EXISTS core.role_change_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  org_id uuid NOT NULL,
  actor_id uuid,
  action text NOT NULL,
  app text NOT NULL,
  role_id uuid,
  member_role_id uuid,
  user_id uuid,
  template text,
  permission text,
  effect text
);
--> statement-breakpoint
ALTER TABLE core.role_change_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS role_change_log_org_idx ON core.role_change_log(org_id,occurred_at);
--> statement-breakpoint
CREATE FUNCTION core.audit_role_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid := nullif(current_setting('kitstak.role_actor',true),'')::uuid;
  rec record;
  operation text := TG_TABLE_NAME || '.' || lower(TG_OP);
BEGIN
  IF TG_OP='DELETE' THEN rec:=OLD; ELSE rec:=NEW; END IF;
  IF TG_TABLE_NAME='roles' THEN
    INSERT INTO core.role_change_log(org_id,actor_id,action,app,role_id)
      VALUES(rec.org_id,actor,operation,rec.app,rec.id);
  ELSIF TG_TABLE_NAME='member_roles' THEN
    INSERT INTO core.role_change_log(org_id,actor_id,action,app,role_id,member_role_id,user_id,template)
      VALUES(rec.org_id,actor,operation,rec.app,rec.role_id,rec.id,rec.user_id,rec.template);
  ELSE
    -- Cascaded grants are represented by the parent deletion when the role is gone.
    INSERT INTO core.role_change_log(org_id,actor_id,action,app,role_id,permission,effect)
      SELECT r.org_id,actor,operation,r.app,r.id,rec.permission,rec.effect FROM core.roles r WHERE r.id=rec.role_id;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.audit_role_change() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER audit_role_change AFTER INSERT OR UPDATE OR DELETE ON core.roles
  FOR EACH ROW EXECUTE FUNCTION core.audit_role_change();
--> statement-breakpoint
CREATE TRIGGER audit_role_change AFTER INSERT OR UPDATE OR DELETE ON core.member_roles
  FOR EACH ROW EXECUTE FUNCTION core.audit_role_change();
--> statement-breakpoint
CREATE TRIGGER audit_role_change AFTER INSERT OR UPDATE OR DELETE ON core.role_permissions
  FOR EACH ROW EXECUTE FUNCTION core.audit_role_change();
