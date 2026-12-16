-- Roll back only Core 0040-0045, 0049 and 0051 after restoring pre-T10 application code.
-- Pause writers and the identity scheduler. Take and verify a backup first.
-- This removes derived keys only. Use the snapshot to recover already-pruned
-- orphan metadata. Project/Pulse installers can remain journaled because Core
-- reinstalls their triggers on the forward pass. Stop on any dependency error.
BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE core.record_links DROP CONSTRAINT IF EXISTS execution_link_direction;
DO $$
DECLARE src text; tab regclass;
BEGIN
 FOREACH src IN ARRAY ARRAY['core.record_links','crm.customer_links','crm.core_item_links',
                             'pm.integration_links','pulse.job_links'] LOOP
  tab:=to_regclass(src);
  IF tab IS NULL THEN CONTINUE; END IF;
  IF src IN ('core.record_links','pulse.job_links') THEN
   EXECUTE format('DROP TRIGGER IF EXISTS preserve_link_pairs ON %s',tab);
  END IF;
  EXECUTE format('DROP TRIGGER IF EXISTS check_execution_link ON %s',tab);
  EXECUTE format('DROP TRIGGER IF EXISTS maintain_link_owner ON %s',tab);
  EXECUTE format('DROP TRIGGER IF EXISTS truncate_link_owner ON %s',tab);
 END LOOP;
END $$;
DROP TRIGGER IF EXISTS preserve_link_pairs ON core.link_owners;
DROP FUNCTION IF EXISTS core.reject_link_truncate();
DROP FUNCTION core.install_execution_check(),core.check_execution_link();
DROP FUNCTION core.install_link_owners(),core.maintain_link_owner(),core.link_owner(text,jsonb);
DROP FUNCTION core.link_graph(uuid),core.prune_dead_links(uuid),core.link_sources(uuid);
DROP TABLE core.link_owners;
DROP INDEX core.record_links_symmetric_unique,core.record_links_job_execution_uuid,
 core.record_links_one_job_per_program,core.record_links_one_job_per_build,
 core.record_links_one_program_per_job,core.record_links_one_kit_per_variant;
CREATE UNIQUE INDEX IF NOT EXISTS "record_links_one_job_per_program" ON "core"."record_links" ("org_id","from_id") WHERE "from_type" = 'pm_program' AND "relation" = 'bills_to';
CREATE UNIQUE INDEX IF NOT EXISTS "record_links_one_job_per_build" ON "core"."record_links" ("org_id","from_id") WHERE "from_type" = 'pm_build' AND "relation" = 'bills_to';
CREATE UNIQUE INDEX IF NOT EXISTS "record_links_one_program_per_job" ON "core"."record_links" ("org_id","to_id") WHERE "from_type" = 'pm_program' AND "relation" = 'bills_to';
CREATE UNIQUE INDEX IF NOT EXISTS "record_links_one_kit_per_variant" ON "core"."record_links" ("org_id","from_id","to_type") WHERE "relation" = 'uses_kit';
ALTER TABLE core.record_links DROP COLUMN from_uuid,DROP COLUMN to_uuid;
DROP FUNCTION core.record_uuid(uuid,text,text);
-- Exact previous reconciliation function from Core 0036.
CREATE OR REPLACE FUNCTION core.reconcile_identities(tenant uuid) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER STRICT SET search_path=pg_catalog,pg_temp AS $sync$
DECLARE t record; added integer;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('identity:'||tenant::text,0)) THEN
  RAISE EXCEPTION 'Identity reconciliation already running' USING ERRCODE='55P03';
 END IF;
CREATE TEMP TABLE t10_sites(
 org_id uuid, source text, source_id text, target uuid, name text, timezone text,
 PRIMARY KEY(org_id,source,source_id)
) ON COMMIT DROP;
CREATE TEMP TABLE t10_alias(
 org_id uuid, source text, source_id text, target uuid NOT NULL,
 PRIMARY KEY(org_id,source,source_id)
) ON COMMIT DROP;
CREATE TEMP TABLE t10_suppliers(
 org_id uuid, source_id text, name text NOT NULL,
 PRIMARY KEY(org_id,source_id)
) ON COMMIT DROP;
-- WMS tenant schemas are not modified. Use only validated registered identifiers.
 FOR t IN SELECT org_id,schema_name FROM core.wms_tenants WHERE org_id=tenant AND status='active' LOOP
  IF t.schema_name !~ '^wms(_[0-9a-f]{32})?$' THEN RAISE EXCEPTION 'Unexpected warehouse schema'; END IF;
  EXECUTE format('INSERT INTO pg_temp.t10_sites
    SELECT $1,''wms.warehouses'',id,id::uuid,name,timezone FROM %I.warehouses WHERE is_active',t.schema_name) USING t.org_id;
  EXECUTE format('INSERT INTO pg_temp.t10_alias
    SELECT $1,''wms.products'',p.id,i.id FROM %I.products p JOIN core.items i
      ON i.id=p.core_item_id::uuid AND i.org_id=$1 AND i.customer_id=p.client_id::uuid
      WHERE i.deleted_at IS NULL',t.schema_name) USING t.org_id;
  EXECUTE format('INSERT INTO pg_temp.t10_suppliers
    SELECT $1,id,btrim(vendor_name) FROM %I.vendors WHERE is_active',t.schema_name) USING t.org_id;
  -- Never infer a vendor from its name, email, customer or address.
  EXECUTE format('INSERT INTO pg_temp.t10_alias
    SELECT $1,''wms.vendors'',v.id,c.id FROM %I.vendors v JOIN core.vendors c
    ON c.org_id=$1 AND c.external_refs->>''wms_vendor_id''=v.id
    WHERE c.archived_at IS NULL AND c.deleted_at IS NULL AND v.is_active',t.schema_name) USING t.org_id;
  EXECUTE format('INSERT INTO pg_temp.t10_alias
    SELECT $1,''wms.users'',u.id,p.id FROM %I.users u JOIN crew.people p
      ON p.org_id=$1 AND p.wms_user_id=u.id WHERE p.deleted_at IS NULL',t.schema_name) USING t.org_id;
 END LOOP;
-- Prefer explicit warehouse IDs, then the Crew site, then the Pulse site.
-- A missing or contradictory explicit parent must never yield a guessed identity.
INSERT INTO t10_sites
 SELECT s.org_id,'crew.sites',s.id::text,
 CASE WHEN coalesce(s.wms_warehouse_id,p.wms_warehouse_id) IS NULL THEN coalesce(native.facility_id,s.id) ELSE w.target END,
 s.name,s.timezone
 FROM crew.sites s
 LEFT JOIN pulse.sites p ON p.org_id=s.org_id AND p.id=s.pulse_site_id
 LEFT JOIN core.entity_sources native ON native.org_id=s.org_id AND native.source='pulse.sites'
 AND native.source_id=p.id::text AND native.facility_id=p.id
 -- An inactive Pulse site may retain its exact verified Crew alias, never enroll a new one.
 AND ((p.deleted_at IS NULL AND p.archived_at IS NULL) OR EXISTS (
   SELECT FROM core.entity_sources bound WHERE bound.org_id=s.org_id AND bound.source='crew.sites'
   AND bound.source_id=s.id::text AND bound.facility_id=native.facility_id))
 AND EXISTS(SELECT FROM core.facilities f WHERE f.org_id=s.org_id AND f.id=p.id AND f.deleted_at IS NULL)
 LEFT JOIN t10_sites w ON w.org_id=s.org_id AND w.source='wms.warehouses'
 AND w.source_id=coalesce(s.wms_warehouse_id,p.wms_warehouse_id)
 WHERE s.org_id=tenant AND s.deleted_at IS NULL AND s.archived_at IS NULL;
INSERT INTO t10_sites
 SELECT p.org_id,'pulse.sites',p.id::text,
 CASE WHEN p.wms_warehouse_id IS NULL THEN coalesce(c.target,prior.facility_id,p.id)
      WHEN c.target IS NULL OR c.target=w.target THEN w.target END,
 p.name,p.timezone
 FROM pulse.sites p
 LEFT JOIN core.entity_sources prior ON prior.org_id=p.org_id AND prior.source='pulse.sites' AND prior.source_id=p.id::text
 LEFT JOIN crew.sites s ON s.org_id=p.org_id AND s.pulse_site_id=p.id AND s.deleted_at IS NULL AND s.archived_at IS NULL
 LEFT JOIN t10_sites c ON c.org_id=p.org_id AND c.source='crew.sites' AND c.source_id=s.id::text
 LEFT JOIN t10_sites w ON w.org_id=p.org_id AND w.source='wms.warehouses' AND w.source_id=p.wms_warehouse_id
 WHERE p.org_id=tenant AND p.deleted_at IS NULL AND p.archived_at IS NULL;
 IF EXISTS (SELECT 1 FROM t10_sites WHERE target IS NULL) THEN
   RAISE EXCEPTION 'Site references a missing, inactive or conflicting warehouse. Review explicit site links before import.';
 END IF;
INSERT INTO t10_alias SELECT org_id,source,source_id,target FROM t10_sites;
INSERT INTO t10_alias SELECT org_id,'crew.people',id::text,id FROM crew.people WHERE org_id=tenant AND deleted_at IS NULL;
INSERT INTO t10_alias
 SELECT p.org_id,'pulse.items',p.id::text,i.id
 FROM pulse.items p LEFT JOIN t10_alias w ON w.org_id=p.org_id AND w.source='wms.products' AND w.source_id=p.wms_product_id
 JOIN core.items i ON i.org_id=p.org_id AND i.id=coalesce(p.core_item_id,w.target)
 LEFT JOIN pulse.clients pc ON pc.org_id=p.org_id AND pc.id=p.client_id AND pc.deleted_at IS NULL
 WHERE p.org_id=tenant AND p.deleted_at IS NULL AND i.deleted_at IS NULL
 AND ((p.client_id IS NULL AND i.customer_id IS NULL) OR (p.client_id IS NOT NULL AND pc.core_customer_id=i.customer_id))
 AND (p.wms_product_id IS NULL OR w.target=i.id);
-- Import only previously unrepresented supplier names. Never combine company
-- records, copy contacts, or attach to an existing company based on its name.
WITH ranked AS (
 SELECT v.*,count(*) OVER(PARTITION BY org_id,lower(name)) n FROM t10_suppliers v
), made AS (
 INSERT INTO core.vendors(org_id,id,name,kinds,external_refs)
 SELECT r.org_id,r.source_id::uuid,r.name,ARRAY['supplier'],jsonb_build_object('wms_vendor_id',r.source_id)
 FROM ranked r
 WHERE r.n=1 AND r.name<>'' AND NOT EXISTS(
  SELECT 1 FROM core.vendors c WHERE c.org_id=r.org_id
  AND (lower(btrim(c.name))=lower(r.name) OR c.external_refs->>'wms_vendor_id'=r.source_id))
 AND NOT EXISTS (SELECT 1 FROM core.entity_sources e WHERE e.org_id=r.org_id AND e.source='wms.vendors' AND e.source_id=r.source_id)
 RETURNING org_id,id
)
INSERT INTO t10_alias SELECT org_id,'wms.vendors',id::text,id FROM made;
-- Only a customer with an existing verified Core pointer can own a Pulse SKU.
-- Keep Ledger service and financial lines out of the inventory master.
WITH candidates AS (
 SELECT p.*,c.id owner_id,count(*) OVER(PARTITION BY p.org_id,lower(btrim(p.sku))) n
 FROM pulse.items p
 LEFT JOIN pulse.clients pc ON pc.org_id=p.org_id AND pc.id=p.client_id AND pc.deleted_at IS NULL
 LEFT JOIN core.customers c ON c.org_id=p.org_id AND c.id=pc.core_customer_id AND c.deleted_at IS NULL
 WHERE p.org_id=tenant AND p.deleted_at IS NULL AND p.core_item_id IS NULL AND p.wms_product_id IS NULL
 AND (p.client_id IS NULL OR c.id IS NOT NULL)
), made AS (
 INSERT INTO core.items(org_id,id,customer_id,sku,name,uom)
 SELECT r.org_id,r.id,r.owner_id,r.sku,r.name,r.uom FROM candidates r
 WHERE r.n=1 AND btrim(r.sku)<>'' AND NOT EXISTS(
   SELECT 1 FROM core.items i WHERE i.org_id=r.org_id AND lower(btrim(i.sku))=lower(btrim(r.sku)))
 AND NOT EXISTS (SELECT 1 FROM core.entity_sources e WHERE e.org_id=r.org_id AND e.source='pulse.items' AND e.source_id=r.id::text)
 RETURNING org_id,id
)
INSERT INTO t10_alias SELECT org_id,'pulse.items',id::text,id FROM made;
-- A Ledger item only joins an existing master via a supplied Core ID.
INSERT INTO t10_alias
 SELECT l.org_id,'ledger.items',l.id::text,i.id FROM ledger.items l JOIN core.items i
 ON i.org_id=l.org_id AND i.id::text=l.external_refs->>'core_item_id'
 WHERE l.org_id=tenant AND i.deleted_at IS NULL AND l.archived_at IS NULL;
-- A changed association or unexplained primary key collision needs review.
 IF EXISTS(SELECT 1 FROM crew.sites c LEFT JOIN pulse.sites p
     ON p.id=c.pulse_site_id AND p.org_id=c.org_id
     WHERE c.org_id=tenant AND c.pulse_site_id IS NOT NULL AND c.deleted_at IS NULL AND c.archived_at IS NULL AND p.id IS NULL) THEN
   RAISE EXCEPTION 'Missing Pulse site for active Crew site';
 END IF;
 IF EXISTS(SELECT 1 FROM t10_alias a JOIN core.entity_sources e USING(org_id,source,source_id)
   WHERE a.target<>coalesce(e.facility_id,e.person_id,e.item_id,e.vendor_id)) THEN
   RAISE EXCEPTION 'Different canonical ID already assigned';
 END IF;
 IF EXISTS(SELECT 1 FROM t10_sites GROUP BY org_id,lower(btrim(name)) HAVING count(DISTINCT target)>1) THEN
   RAISE EXCEPTION 'Potential duplicate facility name requires review';
 END IF;
 IF EXISTS(SELECT 1 FROM t10_sites s WHERE NOT EXISTS(SELECT FROM pg_timezone_names z WHERE z.name=s.timezone))
   OR EXISTS(SELECT 1 FROM crew.people WHERE org_id=tenant AND deleted_at IS NULL AND btrim(first_name||last_name)='') THEN
   RAISE EXCEPTION 'Invalid site time zone or blank employee identity';
 END IF;
-- Only the native record whose own UUID is the target can create a master.
INSERT INTO core.facilities(id,org_id,name,timezone)
 SELECT s.target,s.org_id,s.name,s.timezone FROM t10_sites s
 WHERE s.source_id=s.target::text AND NOT EXISTS(
   SELECT 1 FROM core.entity_sources e WHERE e.org_id=s.org_id AND e.source=s.source AND e.source_id=s.source_id);
INSERT INTO core.people(id,org_id,first_name,last_name)
 SELECT p.id,p.org_id,p.first_name,p.last_name FROM crew.people p
 WHERE p.org_id=tenant AND p.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM core.entity_sources e
 WHERE e.org_id=p.org_id AND e.source='crew.people' AND e.source_id=p.id::text);
WITH inserted AS (
 INSERT INTO core.entity_sources(org_id,source,source_id,facility_id,person_id,item_id,vendor_id)
 SELECT a.org_id,a.source,a.source_id,
 CASE WHEN a.source IN ('crew.sites','pulse.sites','wms.warehouses') THEN a.target END,
 CASE WHEN a.source IN ('crew.people','wms.users') THEN a.target END,
 CASE WHEN a.source IN ('pulse.items','wms.products','ledger.items') THEN a.target END,
 CASE WHEN a.source='wms.vendors' THEN a.target END
 FROM t10_alias a WHERE a.org_id=tenant AND NOT EXISTS (SELECT 1 FROM core.entity_sources e
 WHERE e.org_id=a.org_id AND e.source=a.source AND e.source_id=a.source_id)
 RETURNING source
)

SELECT count(*) INTO added FROM inserted;
-- Only refresh native identities. A shared pointer never gives a secondary
-- source permission to overwrite a master belonging to another writer.
UPDATE core.people m SET first_name=p.first_name,last_name=p.last_name,updated_at=now(),version=m.version+1
 FROM crew.people p JOIN core.entity_sources e ON e.org_id=p.org_id AND e.source='crew.people' AND e.source_id=p.id::text
 WHERE m.org_id=tenant AND p.org_id=tenant AND m.id=p.id AND e.person_id=m.id AND p.deleted_at IS NULL
 AND m.deleted_at IS NULL AND (m.first_name,m.last_name) IS DISTINCT FROM (p.first_name,p.last_name);
UPDATE core.facilities m SET name=s.name,timezone=s.timezone,updated_at=now(),version=m.version+1
 FROM t10_sites s WHERE m.org_id=tenant AND s.org_id=tenant AND m.id=s.target AND s.source_id=m.id::text
 AND m.deleted_at IS NULL AND (m.name,m.timezone) IS DISTINCT FROM (s.name,s.timezone);
UPDATE core.items m SET name=p.name,sku=p.sku,uom=p.uom,updated_at=now(),version=m.version+1
 FROM pulse.items p JOIN core.entity_sources e ON e.org_id=p.org_id AND e.source='pulse.items' AND e.source_id=p.id::text
 LEFT JOIN pulse.clients c ON c.org_id=p.org_id AND c.id=p.client_id AND c.deleted_at IS NULL
 WHERE m.org_id=tenant AND p.org_id=tenant AND m.id=p.id AND e.item_id=m.id AND p.deleted_at IS NULL
 AND p.wms_product_id IS NULL AND (p.core_item_id IS NULL OR p.core_item_id=m.id)
 AND ((p.client_id IS NULL AND m.customer_id IS NULL) OR c.core_customer_id=m.customer_id)
 AND m.deleted_at IS NULL AND (m.name,m.sku,m.uom) IS DISTINCT FROM (p.name,p.sku,p.uom)
 AND NOT EXISTS(SELECT FROM core.items x WHERE x.org_id=tenant AND x.id<>m.id AND lower(trim(x.sku))=lower(trim(p.sku)));
DROP TABLE pg_temp.t10_alias,pg_temp.t10_sites,pg_temp.t10_suppliers;
RETURN added;
END $sync$;
DELETE FROM drizzle.__kitstak_db_migrations WHERE tag IN
 ('0040_record_uuid','0041_link_graph','0042_link_cardinality',
  '0043_symmetric_links','0044_link_ownership','0045_execution_integrity','0049_preserve_link_pairs','0051_execution_direction');
COMMIT;
