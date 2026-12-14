-- Run after identity enrollment, in the same transaction. Never replace a nonempty pointer.
CREATE FUNCTION core.complete_extension_links(tenant uuid) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER STRICT SET search_path=pg_catalog,pg_temp AS $links$
DECLARE tenant_schema text; supplier_count integer:=0; item_count integer:=0;
BEGIN
 -- Only a verified owner or an independently owned SKU can receive the pointer.
 UPDATE pulse.items p SET core_item_id=i.id,version=p.version+1,updated_at=now()
 FROM core.entity_sources e JOIN core.items i ON i.org_id=e.org_id AND i.id=e.item_id
 WHERE e.org_id=tenant AND e.source='pulse.items' AND p.org_id=tenant AND p.id::text=e.source_id
 AND p.deleted_at IS NULL AND i.deleted_at IS NULL AND p.core_item_id IS NULL
 AND ((p.client_id IS NULL AND i.customer_id IS NULL) OR EXISTS(
  SELECT FROM pulse.clients c JOIN core.customers k ON k.org_id=c.org_id AND k.id=c.core_customer_id
  WHERE c.org_id=tenant AND c.id=p.client_id AND c.deleted_at IS NULL AND k.deleted_at IS NULL AND k.id=i.customer_id))
 AND (p.wms_product_id IS NULL OR EXISTS(
  SELECT FROM core.entity_sources w WHERE w.org_id=tenant AND w.source='wms.products'
   AND w.source_id=p.wms_product_id AND w.item_id=i.id));
 GET DIAGNOSTICS item_count=ROW_COUNT;

 -- Separate suppliers with the same trading name across verified WMS clients.
 -- Leave same-client duplicates and independent Core matches for review.
 FOR tenant_schema IN SELECT schema_name FROM core.wms_tenants WHERE org_id=tenant AND status='active' LOOP
  IF tenant_schema !~ '^wms(_[0-9a-f]{32})?$' THEN RAISE EXCEPTION 'Invalid warehouse'; END IF;
  EXECUTE format($sql$
   WITH eligible AS (
    SELECT v.id,v.client_id,btrim(v.vendor_name) label,lower(btrim(v.vendor_name)) k
    FROM %I.vendors v JOIN core.customers c ON c.org_id=$1 AND c.id::text=v.client_id
    WHERE v.is_active AND btrim(v.vendor_name)<>'' AND c.deleted_at IS NULL
   ), repeated AS (
    SELECT k FROM eligible GROUP BY k HAVING count(*)>1 AND count(*)=count(distinct client_id)
   ), made AS (
    INSERT INTO core.vendors(org_id,id,name,kinds,external_refs)
    SELECT $1,v.id::uuid,v.label||' (WMS '||left(v.id,8)||')',ARRAY['supplier'],jsonb_build_object('wms_vendor_id',v.id)
    FROM eligible v JOIN repeated USING(k)
    WHERE NOT EXISTS(SELECT FROM core.entity_sources e WHERE e.org_id=$1 AND e.source='wms.vendors' AND e.source_id=v.id)
    AND NOT EXISTS(SELECT FROM core.vendors a WHERE a.org_id=$1 AND (a.external_refs->>'wms_vendor_id'=v.id OR
     (lower(btrim(a.name))=v.k AND NOT EXISTS(
      SELECT FROM eligible old JOIN core.entity_sources link ON link.org_id=$1 AND link.source='wms.vendors'
      AND link.source_id=old.id AND link.vendor_id=a.id WHERE old.k=v.k AND old.client_id<>v.client_id))))
    ON CONFLICT DO NOTHING RETURNING org_id,id
   )
   INSERT INTO core.entity_sources(org_id,source,source_id,vendor_id)
    SELECT org_id,'wms.vendors',id::text,id FROM made
  $sql$,tenant_schema) USING tenant;
  GET DIAGNOSTICS supplier_count=ROW_COUNT;
 END LOOP;
 RETURN supplier_count+item_count;
END $links$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION core.complete_extension_links(uuid) FROM PUBLIC;
--> statement-breakpoint
DO $roles$
DECLARE r text;
BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
 EXECUTE format('REVOKE EXECUTE ON FUNCTION core.complete_extension_links(uuid) FROM %I',r);
 END LOOP;
END $roles$;
