-- Each business edge has one writer, including concurrent writes through
-- different adapters. Native rows keep their private metadata. Only the
-- existing Pulse execution trigger writes the projected work order edge.
CREATE TABLE core.link_owners (
 org_id uuid NOT NULL,
 from_type text NOT NULL, from_id uuid NOT NULL,
 to_type text NOT NULL, to_id uuid NOT NULL,
 relation text NOT NULL, source text NOT NULL, source_id uuid NOT NULL,
 CONSTRAINT link_owners_edge PRIMARY KEY(org_id,from_type,from_id,to_type,to_id,relation)
);
--> statement-breakpoint
ALTER TABLE core.link_owners ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE INDEX link_owners_source ON core.link_owners(org_id,source,source_id);
--> statement-breakpoint
CREATE INDEX link_owners_reverse ON core.link_owners(org_id,to_type,to_id);
--> statement-breakpoint
-- The key construction is shared by bootstrap and live writes. No identifiers
-- are inferred from business fields. Preserve direction for semantic relations.
CREATE FUNCTION core.link_owner(src text, r jsonb) RETURNS core.link_owners
LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE k core.link_owners; a text; b text;
BEGIN
 k.org_id := r->>'org_id';
 k.source := src;
 k.source_id := coalesce(r->>'id',r->>'item_id');
 k.relation := 'related';
 CASE src
  WHEN 'core.record_links' THEN
   k.from_type:=r->>'from_type'; a:=r->>'from_id'; k.to_type:=r->>'to_type'; b:=r->>'to_id';
   k.relation:=r->>'relation';
  WHEN 'pulse.job_links' THEN
   -- Work orders have a Core projection. Program and build mirrors are
   -- cached from Core bills_to and must never claim a second related edge.
   IF r->>'target_type' IN ('wms_work_order','pm_program','pm_build') THEN RETURN NULL; END IF;
   k.from_type:='pulse_job'; a:=r->>'job_id'; k.to_type:=r->>'target_type'; b:=r->>'target_id';
  WHEN 'pm.integration_links' THEN
   k.from_type:=CASE WHEN r->>'project_id' IS NULL THEN 'pm_task' ELSE 'pm_project' END;
   a:=coalesce(r->>'project_id',r->>'task_id');
   k.to_type:=CASE WHEN r->>'target_type'='wms_order' THEN 'wms_shipment_order' ELSE r->>'target_type' END;
   b:=r->>'target_id';
  WHEN 'crm.customer_links' THEN
   k.from_type:='crm_account'; a:=r->>'item_id'; k.to_type:='core_customer'; b:=r->>'core_customer_id';
   k.relation:='belongs_to';
  WHEN 'crm.core_item_links' THEN
   k.from_type:='crm_item'; a:=r->>'item_id'; k.to_type:='core_item'; b:=r->>'core_item_id';
  ELSE RAISE EXCEPTION 'Unsupported record link source';
 END CASE;
 k.from_id:=core.record_uuid(k.org_id,k.from_type,a);
 k.to_id:=core.record_uuid(k.org_id,k.to_type,b);
 IF k.relation IN ('related','belongs_to') AND
   (left(k.from_type,3)<>'pm_',k.from_type,k.from_id) >
   (left(k.to_type,3)<>'pm_',k.to_type,k.to_id) THEN
  SELECT k.to_type,k.to_id,k.from_type,k.from_id INTO k.from_type,k.from_id,k.to_type,k.to_id;
 END IF;
 RETURN k;
END $$;
--> statement-breakpoint
-- Trigger-only privilege to keep the index in sync even for RLS clients.
-- The source row itself is still written under the caller's ordinary policy.
CREATE FUNCTION core.maintain_link_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE src text:=TG_TABLE_SCHEMA||'.'||TG_TABLE_NAME; prev core.link_owners; nxt core.link_owners;
BEGIN
 IF TG_OP='TRUNCATE' THEN
  DELETE FROM core.link_owners WHERE source=src;
  RETURN NULL;
 END IF;
 IF TG_OP<>'INSERT' THEN prev:=core.link_owner(src,to_jsonb(OLD)); END IF;
 IF TG_OP<>'DELETE' THEN nxt:=core.link_owner(src,to_jsonb(NEW)); END IF;
 IF prev IS NOT DISTINCT FROM nxt THEN RETURN NULL; END IF;
 IF prev IS NOT NULL THEN
  DELETE FROM core.link_owners k WHERE k.org_id=prev.org_id AND k.from_type=prev.from_type
   AND k.from_id=prev.from_id AND k.to_type=prev.to_type AND k.to_id=prev.to_id
   AND k.relation=prev.relation AND k.source=src AND k.source_id=prev.source_id;
 END IF;
 IF nxt IS NOT NULL THEN INSERT INTO core.link_owners SELECT nxt.*; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.maintain_link_owner() FROM PUBLIC;
--> statement-breakpoint
-- Core precedes Projects and Pulse on a new installation. Their migrations
-- call this same installer. Missing tables are not an instruction to purge.
CREATE FUNCTION core.install_link_owners() RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE src text; tab regclass;
BEGIN
 FOREACH src IN ARRAY ARRAY['core.record_links','crm.customer_links','crm.core_item_links',
                             'pm.integration_links','pulse.job_links'] LOOP
  tab:=to_regclass(src);
  IF tab IS NULL OR EXISTS(SELECT FROM pg_trigger WHERE tgrelid=tab AND tgname='maintain_link_owner') THEN CONTINUE; END IF;
  EXECUTE format('LOCK TABLE %s IN SHARE ROW EXCLUSIVE MODE',tab);
  EXECUTE format('INSERT INTO core.link_owners SELECT k.* FROM %s r CROSS JOIN LATERAL core.link_owner($1,to_jsonb(r)) k WHERE k IS NOT NULL',tab) USING src;
  EXECUTE format('CREATE TRIGGER maintain_link_owner AFTER INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION core.maintain_link_owner()',tab);
  EXECUTE format('CREATE TRIGGER truncate_link_owner AFTER TRUNCATE ON %s FOR EACH STATEMENT EXECUTE FUNCTION core.maintain_link_owner()',tab);
 END LOOP;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.install_link_owners() FROM PUBLIC;
--> statement-breakpoint
SELECT core.install_link_owners();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION core.link_graph(tenant uuid)
RETURNS TABLE(from_type text, from_id uuid, to_type text, to_id uuid, relation text)
LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT k.from_type,k.from_id,k.to_type,k.to_id,k.relation
 FROM core.link_owners k WHERE k.org_id=tenant
$$;
