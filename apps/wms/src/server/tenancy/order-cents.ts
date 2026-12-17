/**
 * T-11. No rewrite of warehouse history. A non-null sales_price_cents at INSERT
 * identifies a deal handoff. Keep that choice immutable, including across edits
 * made by legacy writers (shipping, line replacement, imports and workflows).
 * The dollar columns are a backwards-compatible projection. Never silently round
 * fractional cents, nor accept values where adjacent cents alias in float8.
 */
const header = [
  'sales_price',
  'total_shipping_cost',
  'discount',
  'rate',
  'shipping_paid',
  'tax_amount',
  'return_shipping_cost',
];

function sync(field: string) {
  return `
    IF NEW.${field} IS NULL THEN
      NEW.${field}_cents := NULL;
    ELSE
      IF abs(NEW.${field}) >= 35184372088832 THEN
        RAISE EXCEPTION 'Shipment amount outside exact range' USING ERRCODE = '22003';
      END IF;
      NEW.${field}_cents := round(NEW.${field} * 100)::bigint;
      IF NEW.${field} <> NEW.${field}_cents::float8 / 100 THEN
        RAISE EXCEPTION 'Shipment amounts must use whole cents' USING ERRCODE = '23514';
      END IF;
      NEW.${field} := NEW.${field}_cents::float8 / 100;
    END IF;`;
}

export const ORDER_CENTS = [
  `ALTER TABLE __TENANT__.shipment_orders ${header.map((f) => 'ADD COLUMN ' + f + '_cents bigint').join(', ')}`,
  'ALTER TABLE __TENANT__.order_lines ADD COLUMN unit_price_cents bigint',
  `CREATE FUNCTION __TENANT__.sync_deal_amounts() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $$
  BEGIN
    IF TG_OP = 'UPDATE' AND
       ((OLD.sales_price_cents IS NULL) <> (NEW.sales_price_cents IS NULL)) THEN
      RAISE EXCEPTION 'Cannot change shipment pricing mode' USING ERRCODE = '23514';
    END IF;
    IF NEW.sales_price_cents IS NOT NULL THEN
      ${header.map(sync).join('\n')}
    ELSE
      ${header.map((f) => 'NEW.' + f + '_cents := NULL;').join('\n')}
    END IF;
    RETURN NEW;
  END $$`,
  `CREATE TRIGGER sync_deal_amounts BEFORE INSERT OR UPDATE OF
    ${header.flatMap((f) => [f, f + '_cents']).join(', ')}
    ON __TENANT__.shipment_orders FOR EACH ROW EXECUTE FUNCTION __TENANT__.sync_deal_amounts()`,
  `CREATE FUNCTION __TENANT__.sync_deal_line_price() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $$
  BEGIN
    IF EXISTS (SELECT 1 FROM __TENANT__.shipment_orders
               WHERE id = NEW.order_id AND sales_price_cents IS NOT NULL) THEN
      ${sync('unit_price')}
    ELSE
      NEW.unit_price_cents := NULL;
    END IF;
    RETURN NEW;
  END $$`,
  `CREATE TRIGGER sync_deal_line_price BEFORE INSERT OR UPDATE OF order_id, unit_price, unit_price_cents
    ON __TENANT__.order_lines FOR EACH ROW EXECUTE FUNCTION __TENANT__.sync_deal_line_price()`,
].join('\n--> statement-breakpoint\n');
