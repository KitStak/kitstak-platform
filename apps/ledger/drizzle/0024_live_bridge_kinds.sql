-- The three proposed inbox kinds have no publisher. Do not discard historical rows.
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
ALTER TABLE ledger.bridge_events
  DROP CONSTRAINT bridge_events_kind_check,
  ADD CONSTRAINT bridge_events_kind_check CHECK (kind IN ('wms_bill_sent','wms_bill_changed'));
