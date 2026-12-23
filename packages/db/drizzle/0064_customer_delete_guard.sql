-- 2026-12-23. T-03 (DB-07, MOD-06). A customer another app still points at is archived, never
-- deleted. App code already archives (master-data.ts archiveCustomer). This closes the path under it:
-- a direct DELETE used to cascade through crm.customer_links and blank the customer on Projects
-- projects and Pulse clients. Ledger and core.items already refuse through their foreign keys.
-- Removing the whole organization still removes its customers.
CREATE FUNCTION core.keep_referenced_customer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  holder text;
  used boolean;
BEGIN
  -- The organization row is already gone when its own delete cascades here.
  IF NOT EXISTS (SELECT FROM core.organization o WHERE o.id = OLD.org_id) THEN RETURN OLD; END IF;
  IF EXISTS (SELECT FROM crm.customer_links l WHERE l.org_id = OLD.org_id AND l.core_customer_id = OLD.id) THEN
    holder := 'a CRM account';
  END IF;
  IF holder IS NULL AND to_regclass('pm.projects') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT FROM pm.projects p WHERE p.crm_customer_id = $1)' INTO used USING OLD.id;
    IF used THEN holder := 'a project'; END IF;
  END IF;
  IF holder IS NULL AND to_regclass('pulse.clients') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT FROM pulse.clients c WHERE c.core_customer_id = $1)' INTO used USING OLD.id;
    IF used THEN holder := 'a Pulse client'; END IF;
  END IF;
  IF holder IS NOT NULL THEN
    RAISE EXCEPTION 'Customer % is still used by %. Archive it instead of deleting it.', OLD.code, holder
      USING ERRCODE = '23503', CONSTRAINT = 'customer_still_referenced';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.keep_referenced_customer() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER keep_referenced_customer
BEFORE DELETE ON core.customers
FOR EACH ROW EXECUTE FUNCTION core.keep_referenced_customer();
