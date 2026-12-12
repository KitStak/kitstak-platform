-- Integration event leases (architecture finding AF-04).
--
-- The Projects drain claimed an event by setting processed_at, so an event whose handler threw
-- after a crash, or whose process died mid batch, was never tried again. A claim is now a lease,
-- the way Pulse and Ledger read their bridge inboxes:
--   claimed_until  a drain holds the event until then; once it passes, any drain may take it again
--   processed_at   set only after the event was handled
-- A failed event keeps its error, gives the lease back and is tried again, up to five tries.
-- Adds one nullable column, so it is safe to run again and old rows need no change.
ALTER TABLE "pm"."integration_events" ADD COLUMN IF NOT EXISTS "claimed_until" timestamptz;
