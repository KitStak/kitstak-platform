-- Run with psql -X -v ON_ERROR_STOP=1 -f deploy/data-fixes/2026-12-13-t10-scoped-identities.sql
-- Defaults to rollback. For the reviewed Preview run only, set the local Preview switch below.
-- After reviewing counts change the final ROLLBACK to COMMIT in the running copy.
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='45s';
SET LOCAL kitstak.preview_fix='off';
SELECT pg_advisory_xact_lock(7202611503);
CREATE TEMP TABLE scoped_suppliers(org_id uuid, id uuid, label text, PRIMARY KEY(org_id,id)) ON COMMIT DROP;
DO $collect$
DECLARE t record;
BEGIN
 FOR t IN SELECT org_id,schema_name FROM core.wms_tenants WHERE status='active' LOOP
  IF t.schema_name !~ '^wms(_[0-9a-f]{32})?$' THEN RAISE EXCEPTION 'Unexpected tenant'; END IF;
  EXECUTE format($sql$
   INSERT INTO pg_temp.scoped_suppliers
   WITH eligible AS (
    SELECT id,client_id,btrim(vendor_name) label,lower(btrim(vendor_name)) k
    FROM %I.vendors WHERE is_active AND btrim(vendor_name)<>''
   ), repeated AS (
    SELECT k FROM eligible GROUP BY k HAVING count(*)>1 AND count(*)=count(distinct client_id)
   )
   SELECT $1,v.id::uuid,v.label||' (WMS '||left(v.id,8)||')'
   FROM eligible v JOIN repeated USING(k)
   JOIN core.customers c ON c.org_id=$1 AND c.id::text=v.client_id AND c.deleted_at IS NULL
   WHERE NOT EXISTS(SELECT FROM core.entity_sources e WHERE e.org_id=$1 AND e.source='wms.vendors' AND e.source_id=v.id)
    AND NOT EXISTS(SELECT FROM core.vendors a WHERE a.org_id=$1 AND
      (lower(btrim(a.name))=v.k OR a.external_refs->>'wms_vendor_id'=v.id))
  $sql$,t.schema_name) USING t.org_id;
 END LOOP;
END $collect$;
INSERT INTO core.vendors(org_id,id,name,kinds,external_refs)
 SELECT org_id,id,label,ARRAY['supplier'],jsonb_build_object('wms_vendor_id',id) FROM scoped_suppliers;
INSERT INTO core.entity_sources(org_id,source,source_id,vendor_id)
 SELECT org_id,'wms.vendors',id::text,id FROM scoped_suppliers;
CREATE TEMP TABLE scoped_products ON COMMIT DROP AS
 SELECT p.org_id,p.id,p.client_id,p.sku,p.name,p.uom,c.code,c.name client_name
 FROM pulse.items p JOIN pulse.clients c ON c.org_id=p.org_id AND c.id=p.client_id
 WHERE current_setting('kitstak.preview_fix')='on' AND p.deleted_at IS NULL AND c.deleted_at IS NULL
 AND c.core_customer_id IS NULL AND c.crm_account_item_id IS NULL AND p.core_item_id IS NULL AND p.wms_product_id IS NULL
 AND c.code ~ '^[A-Za-z0-9_-]{2,20}$' AND btrim(c.name)<>'' AND btrim(p.sku)<>''
 AND NOT EXISTS(SELECT FROM core.entity_sources e WHERE e.org_id=p.org_id AND e.source='pulse.items' AND e.source_id=p.id::text)
 AND NOT EXISTS(SELECT FROM core.customers k WHERE k.org_id=c.org_id AND
  (lower(trim(k.code))=lower(trim(c.code)) OR lower(trim(k.name))=lower(trim(c.name))))
 AND NOT EXISTS(SELECT FROM core.items i WHERE i.org_id=p.org_id AND lower(trim(i.sku))=lower(trim(p.sku)));
DO $guard$
BEGIN
 RAISE NOTICE 'Scoped suppliers %, Preview products %',(SELECT count(*) FROM scoped_suppliers),(SELECT count(*) FROM scoped_products);
 IF (SELECT md5(string_agg(org_id::text||id::text||label,',' ORDER BY id)) FROM scoped_suppliers)
    NOT IN ('99694d6d2d33c5100f7fc5fa4ffec1db','8ff9a45aa1ec6c6125873afed55be3a7') OR
    (SELECT md5(string_agg(org_id::text||id::text||client_id::text||code||client_name||sku,',' ORDER BY id)) FROM scoped_products)
    <> '3bc6229756f8d5b85bc2b594c915b865' THEN RAISE EXCEPTION 'Source identifiers changed'; END IF;
 IF (SELECT count(*) FROM scoped_suppliers) NOT IN (0,18) OR
 (SELECT count(*) FROM scoped_products) NOT IN (0,4) OR
 (SELECT count(DISTINCT client_id) FROM scoped_products) NOT IN (0,2) THEN
 RAISE EXCEPTION 'Unexpected cohort, review first'; END IF;
END $guard$;
INSERT INTO core.customers(org_id,id,code,name)
 SELECT DISTINCT org_id,client_id,code,client_name FROM scoped_products;
UPDATE pulse.clients c SET core_customer_id=c.id,version=c.version+1,updated_at=now()
 WHERE EXISTS(SELECT FROM scoped_products s WHERE s.org_id=c.org_id AND s.client_id=c.id);
INSERT INTO core.items(org_id,id,customer_id,sku,name,uom)
 SELECT org_id,id,client_id,sku,name,uom FROM scoped_products;
INSERT INTO core.entity_sources(org_id,source,source_id,item_id)
 SELECT org_id,'pulse.items',id::text,id FROM scoped_products;
UPDATE pulse.items p SET core_item_id=p.id,version=p.version+1,updated_at=now()
 WHERE EXISTS(SELECT FROM scoped_products s WHERE s.org_id=p.org_id AND s.id=p.id);
SELECT (SELECT count(*) FROM scoped_suppliers) suppliers,(SELECT count(*) FROM scoped_products) products,
 (SELECT count(DISTINCT client_id) FROM scoped_products) customers;
ROLLBACK;
