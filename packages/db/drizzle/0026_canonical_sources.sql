-- Core owns the identity. App records retain their original keys and operational fields.
SET LOCAL lock_timeout='5s';
--> statement-breakpoint
CREATE TABLE core.facilities (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
 name text NOT NULL CHECK (btrim(name)<>''),
 timezone text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 deleted_at timestamptz,
 version integer NOT NULL DEFAULT 1,
 UNIQUE(org_id,id)
);
--> statement-breakpoint
CREATE TABLE core.people (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
 first_name text NOT NULL,
 last_name text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 deleted_at timestamptz,
 version integer NOT NULL DEFAULT 1,
 UNIQUE(org_id,id)
);
--> statement-breakpoint
ALTER TABLE core.vendors ADD CONSTRAINT vendors_org_identity UNIQUE(org_id,id);
--> statement-breakpoint
CREATE TABLE core.entity_sources (
 org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
 source text NOT NULL,
 source_id text NOT NULL CHECK (btrim(source_id)<>''),
 facility_id uuid,
 person_id uuid,
 vendor_id uuid,
 item_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (org_id,source,source_id),
 CHECK (num_nonnulls(facility_id,person_id,vendor_id,item_id)=1),
 CHECK ((source IN ('crew.sites','pulse.sites','wms.warehouses') AND facility_id IS NOT NULL)
     OR (source IN ('crew.people','wms.users') AND person_id IS NOT NULL)
     OR (source='wms.vendors' AND vendor_id IS NOT NULL)
     OR (source IN ('wms.products','pulse.items','ledger.items') AND item_id IS NOT NULL)),
 FOREIGN KEY (org_id,facility_id) REFERENCES core.facilities(org_id,id),
 FOREIGN KEY (org_id,person_id) REFERENCES core.people(org_id,id),
 FOREIGN KEY (org_id,vendor_id) REFERENCES core.vendors(org_id,id),
 FOREIGN KEY (org_id,item_id) REFERENCES core.items(org_id,id)
);
--> statement-breakpoint
CREATE INDEX entity_sources_facility ON core.entity_sources(org_id,facility_id) WHERE facility_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX entity_sources_person ON core.entity_sources(org_id,person_id) WHERE person_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX entity_sources_vendor ON core.entity_sources(org_id,vendor_id) WHERE vendor_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX entity_sources_item ON core.entity_sources(org_id,item_id) WHERE item_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE core.entity_sources ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE core.people ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE core.facilities ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON core.entity_sources,core.people,core.facilities FROM PUBLIC;
--> statement-breakpoint
DO $roles$
DECLARE r text;
BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
 EXECUTE format('REVOKE ALL ON core.entity_sources,core.people,core.facilities FROM %I',r);
 END LOOP;
END $roles$;
