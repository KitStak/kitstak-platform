-- T-11. Prefer an app-only rollback: the previous app still reads and writes
-- compatible dollars. Run this physical reversal only before live handoffs,
-- after stopping writers. Never erase an order's pricing mode or cents history.
BEGIN;
DO $rollback$
DECLARE tenant text; affected integer; in_use boolean;
BEGIN
  FOR tenant IN SELECT nspname FROM pg_namespace
    WHERE nspname ~ '^wms(_[a-f0-9]{32})?$'
  LOOP
    IF to_regclass(format('%I.__tenant_migrations', tenant)) IS NOT NULL THEN
      EXECUTE format('DELETE FROM %I.__tenant_migrations WHERE name = $1',tenant)
        USING '0025_deal_order_cents';
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected > 0 THEN
        EXECUTE format('LOCK TABLE %1$I.shipment_orders, %1$I.order_lines IN ACCESS EXCLUSIVE MODE',tenant);
        EXECUTE format('SELECT EXISTS(SELECT FROM %I.shipment_orders WHERE sales_price_cents IS NOT NULL)',tenant)
          INTO in_use;
        IF in_use THEN
          RAISE EXCEPTION 'Handoff prices exist in %. Keep 0025 and roll back only the app.',tenant;
        END IF;
        EXECUTE format('DROP TRIGGER sync_deal_line_price ON %I.order_lines',tenant);
        EXECUTE format('DROP TRIGGER sync_deal_amounts ON %I.shipment_orders',tenant);
        EXECUTE format('DROP FUNCTION %I.sync_deal_line_price()',tenant);
        EXECUTE format('DROP FUNCTION %I.sync_deal_amounts()',tenant);
        EXECUTE format('ALTER TABLE %I.order_lines DROP COLUMN unit_price_cents',tenant);
        EXECUTE format('ALTER TABLE %I.shipment_orders DROP COLUMN sales_price_cents,
          DROP COLUMN total_shipping_cost_cents, DROP COLUMN discount_cents, DROP COLUMN rate_cents,
          DROP COLUMN shipping_paid_cents, DROP COLUMN tax_amount_cents, DROP COLUMN return_shipping_cost_cents',tenant);
      END IF;
    END IF;
  END LOOP;
END
$rollback$;
COMMIT;
