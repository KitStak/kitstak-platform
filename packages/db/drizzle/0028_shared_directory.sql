-- Explicitly shared business data only. Issued documents and shipment recipients remain private snapshots.
CREATE TABLE core.contacts (
 org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 source_key uuid NOT NULL,
 display_name text NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 200),
 version integer NOT NULL DEFAULT 1,
 archived_at timestamptz,
 PRIMARY KEY(org_id,id), UNIQUE(org_id,source_key)
);
--> statement-breakpoint
CREATE TABLE core.contact_channels (
 org_id uuid NOT NULL,contact_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('email','phone')),
 purpose text NOT NULL DEFAULT 'business' CHECK(purpose='business'),
 visibility text NOT NULL DEFAULT 'org_managers' CHECK(visibility='org_managers'),
 value text NOT NULL CHECK(length(trim(value)) BETWEEN 1 AND 320),
 PRIMARY KEY(org_id,contact_id,kind),
 FOREIGN KEY(org_id,contact_id) REFERENCES core.contacts(org_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE core.contact_owners (
 org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,contact_id uuid NOT NULL,
 customer_id uuid,vendor_id uuid,
 CHECK(num_nonnulls(customer_id,vendor_id)=1),
 UNIQUE(org_id,contact_id,customer_id),UNIQUE(org_id,contact_id,vendor_id),
 FOREIGN KEY(org_id,contact_id) REFERENCES core.contacts(org_id,id) ON DELETE CASCADE,
 FOREIGN KEY(org_id,customer_id) REFERENCES core.customers(org_id,id),
 FOREIGN KEY(org_id,vendor_id) REFERENCES core.vendors(org_id,id)
);
--> statement-breakpoint
CREATE TABLE core.addresses (
 org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
 id uuid NOT NULL DEFAULT gen_random_uuid(),source_key uuid NOT NULL,
 customer_id uuid,vendor_id uuid,facility_id uuid,
 purpose text NOT NULL CHECK(purpose IN ('billing','shipping','remittance','site')),
 CHECK(num_nonnulls(customer_id,vendor_id,facility_id)=1),
 CHECK((purpose='billing' AND customer_id IS NOT NULL) OR (purpose='remittance' AND vendor_id IS NOT NULL)
   OR (purpose='site' AND facility_id IS NOT NULL) OR purpose='shipping'),
 line1 text NOT NULL CHECK(length(trim(line1)) BETWEEN 1 AND 200),line2 text,
 locality text NOT NULL CHECK(trim(locality)<>''), region text,postal_code text,
 country text NOT NULL CHECK(country ~ '^[A-Z]{2}$'),
 version integer NOT NULL DEFAULT 1,archived_at timestamptz,
 PRIMARY KEY(org_id,id),UNIQUE(org_id,source_key),
 FOREIGN KEY(org_id,customer_id) REFERENCES core.customers(org_id,id),
 FOREIGN KEY(org_id,vendor_id) REFERENCES core.vendors(org_id,id),
 FOREIGN KEY(org_id,facility_id) REFERENCES core.facilities(org_id,id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX addresses_customer_default ON core.addresses(org_id,customer_id,purpose) WHERE archived_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX addresses_vendor_default ON core.addresses(org_id,vendor_id,purpose) WHERE archived_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX addresses_facility_default ON core.addresses(org_id,facility_id,purpose) WHERE archived_at IS NULL;
--> statement-breakpoint
CREATE TABLE core.directory_history (
 org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
 contact_id uuid,address_id uuid,version integer NOT NULL,
 actor_id uuid NOT NULL,recorded_at timestamptz NOT NULL DEFAULT now(),
 snapshot jsonb NOT NULL,
 CHECK(num_nonnulls(contact_id,address_id)=1),
 UNIQUE(org_id,contact_id,version),UNIQUE(org_id,address_id,version),
 FOREIGN KEY(org_id,contact_id) REFERENCES core.contacts(org_id,id),
 FOREIGN KEY(org_id,address_id) REFERENCES core.addresses(org_id,id)
);
--> statement-breakpoint
DO $private$
DECLARE t text; r text;
BEGIN
 FOREACH t IN ARRAY ARRAY['contacts','contact_channels','contact_owners','addresses','directory_history'] LOOP
 EXECUTE format('ALTER TABLE core.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('REVOKE ALL ON core.%I FROM PUBLIC',t);
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
 EXECUTE format('REVOKE ALL ON core.%I FROM %I',t,r);
 END LOOP;
 END LOOP;
END $private$;
