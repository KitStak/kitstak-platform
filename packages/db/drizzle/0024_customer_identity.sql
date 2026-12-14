-- Fail the transaction on a collision. No reassignment or customer deletion.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE UNIQUE INDEX customers_org_reserved_code_idx ON core.customers (org_id,lower(btrim(code)));
--> statement-breakpoint
ALTER TABLE core.customers ADD CONSTRAINT customers_org_identity UNIQUE(org_id,id);
--> statement-breakpoint
ALTER TABLE crm.customer_links
  ADD CONSTRAINT customer_links_one_account UNIQUE(org_id,item_id),
  DROP CONSTRAINT customer_links_core_customer_id_customers_id_fk,
  ADD CONSTRAINT customer_links_customer_org_fk FOREIGN KEY(org_id,core_customer_id)
    REFERENCES core.customers(org_id,id) ON DELETE CASCADE;
