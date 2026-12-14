-- Only a typed identity reference. No payroll, pricing, filename or storage key.
CREATE TABLE core.catalog_bindings (
 org_id uuid NOT NULL,
 kind text NOT NULL,
 native_id uuid NOT NULL,
 code text NOT NULL,
 actor_id uuid NOT NULL,
 linked_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,kind,native_id),
 FOREIGN KEY(org_id,kind,code) REFERENCES core.catalog_entries(org_id,kind,code) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE core.catalog_bindings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE FUNCTION core.guard_catalog_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM core.catalog_entries c WHERE c.org_id=NEW.org_id AND c.kind=NEW.kind AND c.code=NEW.code AND NOT c.archived FOR SHARE)
 THEN RAISE EXCEPTION 'Unavailable catalog code' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.guard_catalog_binding() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER check_catalog_binding BEFORE INSERT OR UPDATE ON core.catalog_bindings
 FOR EACH ROW EXECUTE FUNCTION core.guard_catalog_binding();
