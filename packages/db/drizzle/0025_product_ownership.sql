-- A SKU can be owned by the organization itself. Keep the existing customer SKU
-- constraint so deployed WMS upserts continue to infer the conflict target.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE core.items
  ALTER COLUMN customer_id DROP NOT NULL,
  DROP CONSTRAINT items_customer_id_customers_id_fk,
  ADD CONSTRAINT items_org_identity UNIQUE(org_id,id),
  ADD CONSTRAINT items_organization_fk FOREIGN KEY(org_id) REFERENCES core.organization(id) ON DELETE CASCADE,
  ADD CONSTRAINT items_customer_org_fk FOREIGN KEY(org_id,customer_id)
    REFERENCES core.customers(org_id,id) ON DELETE NO ACTION;
--> statement-breakpoint
CREATE UNIQUE INDEX items_org_sku_idx ON core.items(org_id,lower(btrim(sku))) WHERE customer_id IS NULL;
