-- Normalize new events in the source transaction. The original activity streams keep
-- their payloads and history. Only identifiers and a closed vocabulary enter Core.
CREATE FUNCTION core.audit_reference(workspace uuid, origin text, reference text) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT CASE WHEN reference ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN reference::uuid
   ELSE md5(workspace::text || ':' || origin || ':' || reference)::uuid END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.audit_reference(uuid,text,text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION core.capture_audit_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 workspace uuid; origin text; operation text; kind text; subject text; actor text; entry text;
BEGIN
 IF TG_TABLE_SCHEMA IN ('pm','crew','pulse','ledger') AND TG_TABLE_NAME='activity' THEN
   workspace:=NEW.org_id;
   origin:=CASE WHEN TG_TABLE_SCHEMA='pm' THEN 'projects' ELSE TG_TABLE_SCHEMA END;
   actor:=NEW.actor_id::text; operation:=NEW.verb; kind:=NEW.entity_type; subject:=NEW.entity_id::text;
 ELSIF TG_TABLE_SCHEMA='crm' AND TG_TABLE_NAME='activity_log' THEN
   workspace:=NEW.org_id; origin:='crm'; actor:=NEW.actor_id::text; operation:=NEW.action;
   kind:=CASE WHEN NEW.item_id IS NOT NULL THEN 'item' ELSE 'activity' END;
   subject:=coalesce(NEW.item_id,NEW.board_id,NEW.id)::text;
 ELSIF TG_TABLE_SCHEMA='crm' AND TG_TABLE_NAME='api_tokens' THEN
   workspace:=NEW.org_id; origin:='crm'; kind:='api_token'; subject:=NEW.id::text;
   IF TG_OP='INSERT' THEN
     actor:=NEW.user_id::text; entry:='api_token.created';
   ELSIF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
     actor:=coalesce(nullif(current_setting('kitstak.crm_revoker',true),''),current_setting('core.actor_id',true));
     entry:='api_token.revoked';
   ELSIF NEW.revoked_at IS NULL AND NEW.last_used_at IS DISTINCT FROM OLD.last_used_at THEN
     -- The guarded timestamp update coalesces concurrent requests. The log trigger projects once.
     INSERT INTO crm.audit_log(org_id,actor_id,action,target_type,target_id)
       VALUES(workspace,NEW.user_id,'api_token.authenticated','api_token',NEW.id::text);
     RETURN NULL;
   ELSE RETURN NULL; END IF;
 ELSIF TG_TABLE_SCHEMA='crm' AND TG_TABLE_NAME='audit_log' THEN
   workspace:=NEW.org_id; origin:='crm'; actor:=NEW.actor_id::text;
   operation:=NEW.action; kind:=NEW.target_type; subject:=NEW.target_id;
   -- Request-level refusals are written by the shared denial hook.
   IF operation IN ('auth.forbidden','api_token.created','api_token.revoked') THEN RETURN NULL; END IF;
   IF operation='api_token.authenticated' THEN
     entry:=operation; kind:='api_token';
   END IF;
 ELSIF TG_TABLE_SCHEMA='core' AND TG_TABLE_NAME='billing_audit_log' THEN
   workspace:=NEW.org_id; origin:='core'; actor:=NEW.actor_user_id::text;
   entry:='billing.recorded'; kind:='billing';
 ELSIF TG_TABLE_NAME IN ('audit_log','change_log') THEN
   SELECT org_id INTO workspace FROM core.wms_tenants
    WHERE schema_name=TG_TABLE_SCHEMA AND status='active'
    AND (schema_name='wms' OR schema_name='wms_'||replace(org_id::text,'-',''));
   IF workspace IS NULL THEN RETURN NULL; END IF;
   origin:='wms'; actor:=NEW.user_id;
   IF TG_TABLE_NAME='audit_log' THEN
     -- Session auditing already has the verified Core actor and active workspace.
     IF NEW.action IN ('auth.login','security.permission_denied','security.csrf_rejected') THEN RETURN NULL; END IF;
     entry:='security.recorded'; kind:='security';
   ELSE
     operation:=NEW.type; kind:=NEW.entity_type; subject:=NEW.entity_id;
   END IF;
 ELSE RAISE EXCEPTION 'Unexpected audit source';
 END IF;
 IF workspace IS NULL THEN RETURN NULL; END IF;
 IF entry IS NULL THEN
   entry:=CASE regexp_replace(lower(operation),'^.*\.','')
     WHEN 'created' THEN 'activity.created' WHEN 'create' THEN 'activity.created'
     WHEN 'added' THEN 'activity.created' WHEN 'updated' THEN 'activity.updated'
     WHEN 'renamed' THEN 'activity.updated' WHEN 'value_changed' THEN 'activity.updated'
     WHEN 'update' THEN 'activity.updated' WHEN 'changed' THEN 'activity.updated'
     WHEN 'saved' THEN 'activity.updated' WHEN 'delete' THEN 'activity.deleted'
     WHEN 'deleted' THEN 'activity.deleted' WHEN 'removed' THEN 'activity.deleted'
     WHEN 'archived' THEN 'activity.archived' WHEN 'restored' THEN 'activity.restored'
     WHEN 'approved' THEN 'activity.approved' WHEN 'rejected' THEN 'activity.rejected'
     WHEN 'sent' THEN 'activity.sent' WHEN 'linked' THEN 'activity.linked'
     WHEN 'unlinked' THEN 'activity.unlinked' ELSE 'activity.recorded' END;
   kind:=CASE WHEN lower(kind) IN ('customer','project','invoice','task','order','employee','job',
       'account','item','vendor','product','contact','warehouse') THEN lower(kind) ELSE 'activity' END;
 END IF;
 INSERT INTO core.audit_events(org_id,actor_id,source,action,entity_type,entity_id)
 VALUES (workspace,core.audit_reference(workspace,origin,nullif(actor,'')),origin,entry,kind,
   core.audit_reference(workspace,origin,coalesce(nullif(subject,''),NEW.id::text)));
 RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.capture_audit_source() FROM PUBLIC;
--> statement-breakpoint
-- The migration owner installs each trigger once. Existing deployments already have
-- all schemas. Fresh installs add each activity table after the Core migration.
CREATE FUNCTION core.install_audit_sources(warehouse text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE target record; relation regclass;
BEGIN
 FOR target IN
   SELECT * FROM (VALUES ('core','billing_audit_log'),('crm','audit_log'),('crm','activity_log'),('crm','api_tokens'),('pm','activity'),
     ('crew','activity'),('ledger','activity'),('pulse','activity')) app(ns,tbl) WHERE warehouse IS NULL
   UNION ALL
   SELECT schema_name,tbl FROM core.wms_tenants CROSS JOIN (VALUES ('audit_log'),('change_log')) w(tbl)
     WHERE status='active' AND (warehouse IS NULL OR warehouse=schema_name)
       AND (schema_name='wms' OR schema_name='wms_'||replace(org_id::text,'-',''))
 LOOP
   relation:=to_regclass(format('%I.%I',target.ns,target.tbl));
   IF relation IS NOT NULL AND NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid=relation
     AND tgname='core_audit_source' AND tgfoid='core.capture_audit_source()'::regprocedure) THEN
     EXECUTE format('CREATE TRIGGER core_audit_source AFTER INSERT%s ON %I.%I FOR EACH ROW EXECUTE FUNCTION core.capture_audit_source()',
       CASE WHEN target.tbl='api_tokens' THEN ' OR UPDATE OF revoked_at,last_used_at' ELSE '' END,target.ns,target.tbl);
   END IF;
 END LOOP;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.install_audit_sources(text) FROM PUBLIC;
--> statement-breakpoint
SELECT core.install_audit_sources();
--> statement-breakpoint
CREATE FUNCTION core.install_warehouse_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_RELID<>'core.wms_tenants'::regclass THEN RAISE EXCEPTION 'Unexpected audit registration'; END IF;
 IF NEW.status='active' THEN PERFORM core.install_audit_sources(NEW.schema_name); END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.install_warehouse_audit() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER warehouse_audit AFTER INSERT OR UPDATE OF status,schema_name ON core.wms_tenants
 FOR EACH ROW EXECUTE FUNCTION core.install_warehouse_audit();
