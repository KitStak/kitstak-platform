-- 2026-12-23. T-03 (DB-07, DATA-01). The two shared masters whose delete still cascaded into another
-- app's references. A direct DELETE of a Core item removed its CRM links, and a DELETE of a catalog
-- entry removed the codes assigned to Pulse services, Crew people and Projects documents.
-- Same rule as 0064: a master that is still used is archived, never deleted. Every other foreign key
-- into a Core master already refuses the delete. Removing the whole organization still removes both.
CREATE FUNCTION core.keep_referenced_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  -- The organization row is already gone when its own delete cascades here.
  IF NOT EXISTS (SELECT FROM core.organization o WHERE o.id = OLD.org_id) THEN RETURN OLD; END IF;
  IF EXISTS (SELECT FROM crm.core_item_links l WHERE l.core_item_id = OLD.id) THEN
    RAISE EXCEPTION 'Item % is still used by a CRM record. Archive it instead of deleting it.', OLD.sku
      USING ERRCODE = '23503', CONSTRAINT = 'item_still_referenced';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.keep_referenced_item() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER keep_referenced_item
BEFORE DELETE ON core.items
FOR EACH ROW EXECUTE FUNCTION core.keep_referenced_item();
--> statement-breakpoint
CREATE FUNCTION core.keep_referenced_catalog_entry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM core.organization o WHERE o.id = OLD.org_id) THEN RETURN OLD; END IF;
  IF EXISTS (SELECT FROM core.catalog_bindings b WHERE b.org_id = OLD.org_id AND b.kind = OLD.kind AND b.code = OLD.code) THEN
    RAISE EXCEPTION 'Code % is still used by a % record. Archive it instead of deleting it.', OLD.code, OLD.kind
      USING ERRCODE = '23503', CONSTRAINT = 'catalog_entry_still_referenced';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.keep_referenced_catalog_entry() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER keep_referenced_catalog_entry
BEFORE DELETE ON core.catalog_entries
FOR EACH ROW EXECUTE FUNCTION core.keep_referenced_catalog_entry();
