-- KitStak Ledger feeds Pulse and closes its months (docs/ledger/SPEC.md 9.4, 9.8).
--
-- Ledger's sent invoices become billed memo rows, its approved bills and expenses with a Pulse cost
-- category become cost rows, both with `source = 'ledger'` and `source_ref = ledger:line:<id>`,
-- through `src/server/domain/sync-ledger.ts`. This adds:
--   <stream table>.source   may be 'ledger' (every stream table, so the CHECKs stay one list)
--   sync_state.source       may be 'ledger' (the lease and last run of the Ledger sync)
--   sync_runs.source        may be 'ledger'
--   bridge_events.kind      gains 'ledger_doc_changed' (Ledger posted something, refresh soon)
--   settings.billed_source  'wms' or 'ledger': where billed memo comes from. Ledger's first sent
--                           invoice switches it, and WMS billed rows in open months are then
--                           soft deleted so a bill and its invoice never both count.
--   periods.closed_via      'pulse' or 'ledger': who closed the month
--   periods.snapshot_pending  true when Ledger closed the month inside its own transaction and
--                           Pulse still has to fill its snapshot on its next request
-- No row changes. Safe to run again.
DO $$
DECLARE
  t text;
  stream_tables text[] := ARRAY['production_entries','indirect_entries','paid_hours','material_usage','cost_entries','revenue_entries','vas_entries',
    'clients','jobs','labor_rates','items','vas_services','standards','targets'];
BEGIN
  FOREACH t IN ARRAY stream_tables LOOP
    EXECUTE format('ALTER TABLE "pulse".%I DROP CONSTRAINT IF EXISTS %I', t, t || '_source_check');
    EXECUTE format($f$ALTER TABLE "pulse".%I ADD CONSTRAINT %I CHECK ("source" IN ('manual','csv','wms','crm','projects','punch','system','sample','ledger'))$f$, t, t || '_source_check');
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE "pulse"."time_punches" DROP CONSTRAINT IF EXISTS "time_punches_source_check";
--> statement-breakpoint
ALTER TABLE "pulse"."time_punches" ADD CONSTRAINT "time_punches_source_check"
  CHECK ("source" IN ('manual','csv','wms','crm','projects','punch','system','sample','crew','ledger'));
--> statement-breakpoint
ALTER TABLE "pulse"."sync_state" DROP CONSTRAINT IF EXISTS "sync_state_source_check";
--> statement-breakpoint
ALTER TABLE "pulse"."sync_state" ADD CONSTRAINT "sync_state_source_check" CHECK ("source" IN ('wms', 'crm', 'projects', 'crew', 'ledger'));
--> statement-breakpoint
ALTER TABLE "pulse"."sync_runs" DROP CONSTRAINT IF EXISTS "sync_runs_source_check";
--> statement-breakpoint
ALTER TABLE "pulse"."sync_runs" ADD CONSTRAINT "sync_runs_source_check" CHECK ("source" IN ('wms', 'crm', 'projects', 'crew', 'ledger'));
--> statement-breakpoint
ALTER TABLE "pulse"."bridge_events" DROP CONSTRAINT IF EXISTS "bridge_events_kind_check";
--> statement-breakpoint
ALTER TABLE "pulse"."bridge_events" ADD CONSTRAINT "bridge_events_kind_check"
  CHECK ("kind" IN ('wms_work_order_changed','crm_deal_stage_changed','pm_time_logged','pm_program_changed','ledger_doc_changed'));
--> statement-breakpoint
ALTER TABLE "pulse"."settings" ADD COLUMN IF NOT EXISTS "billed_source" text NOT NULL DEFAULT 'wms';
--> statement-breakpoint
ALTER TABLE "pulse"."settings" DROP CONSTRAINT IF EXISTS "settings_billed_source_check";
--> statement-breakpoint
ALTER TABLE "pulse"."settings" ADD CONSTRAINT "settings_billed_source_check" CHECK ("billed_source" IN ('wms', 'ledger'));
--> statement-breakpoint
ALTER TABLE "pulse"."periods" ADD COLUMN IF NOT EXISTS "closed_via" text NOT NULL DEFAULT 'pulse';
--> statement-breakpoint
ALTER TABLE "pulse"."periods" DROP CONSTRAINT IF EXISTS "periods_closed_via_check";
--> statement-breakpoint
ALTER TABLE "pulse"."periods" ADD CONSTRAINT "periods_closed_via_check" CHECK ("closed_via" IN ('pulse', 'ledger'));
--> statement-breakpoint
ALTER TABLE "pulse"."periods" ADD COLUMN IF NOT EXISTS "snapshot_pending" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
-- Ledger closes and reopens a Pulse month inside its own transaction, as its plain database role
-- (ledger_app), which holds no Pulse table grant. This one function, owned by the table owner, is the
-- door: it changes only `periods` and writes the `activity` row, and refuses a workspace other than
-- the one Ledger's guard has set (`ledger.org_id`). Answers 'closed', 'already_closed', 'opened' or
-- 'not_closed'.
CREATE OR REPLACE FUNCTION "pulse"."ledger_set_month"(p_org uuid, p_user uuid, p_month date, p_close boolean, p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pulse, pg_temp AS $fn$
DECLARE
  v_scope text := nullif(current_setting('ledger.org_id', true), '');
  v_id uuid;
  v_status text;
BEGIN
  IF v_scope IS NOT NULL AND v_scope <> p_org::text THEN
    RAISE EXCEPTION 'A Ledger call for one workspace tried to change another workspace.' USING ERRCODE = '42501';
  END IF;
  IF p_month IS NULL OR extract(day FROM p_month) <> 1 THEN
    RAISE EXCEPTION 'The month must be its first day.' USING ERRCODE = '22023';
  END IF;
  SELECT id, status INTO v_id, v_status FROM pulse.periods WHERE org_id = p_org AND period_month = p_month FOR UPDATE;
  IF p_close THEN
    IF v_status = 'closed' THEN RETURN 'already_closed'; END IF;
    INSERT INTO pulse.periods (org_id, period_month, status, closed_at, closed_by, closed_via, snapshot_pending)
    VALUES (p_org, p_month, 'closed', now(), p_user, 'ledger', true)
    ON CONFLICT (org_id, period_month) DO UPDATE
      SET status = 'closed', closed_at = now(), closed_by = excluded.closed_by, closed_via = 'ledger', snapshot_pending = true, updated_at = now()
    RETURNING id INTO v_id;
    INSERT INTO pulse.activity (org_id, actor_id, actor_kind, verb, entity_type, entity_id, before, after, meta)
    VALUES (p_org, p_user, 'integration', 'period.closed', 'period', v_id, '{"status":"open"}'::jsonb, '{"status":"closed"}'::jsonb,
            jsonb_build_object('periodMonth', p_month, 'closedVia', 'ledger'));
    RETURN 'closed';
  END IF;
  IF v_status IS DISTINCT FROM 'closed' THEN RETURN 'not_closed'; END IF;
  UPDATE pulse.periods SET status = 'open', reopened_at = now(), reopened_by = p_user, reopen_reason = left(p_reason, 500), snapshot_pending = false, updated_at = now()
   WHERE id = v_id;
  INSERT INTO pulse.activity (org_id, actor_id, actor_kind, verb, entity_type, entity_id, before, after, meta)
  VALUES (p_org, p_user, 'integration', 'period.reopened', 'period', v_id, '{"status":"closed"}'::jsonb,
          jsonb_build_object('status', 'open', 'reopenReason', left(p_reason, 500)), jsonb_build_object('periodMonth', p_month, 'closedVia', 'ledger'));
  RETURN 'opened';
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "pulse"."ledger_set_month"(uuid, uuid, date, boolean, text) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledger_app') THEN
    GRANT USAGE ON SCHEMA "pulse" TO ledger_app;
    GRANT EXECUTE ON FUNCTION "pulse"."ledger_set_month"(uuid, uuid, date, boolean, text) TO ledger_app;
  END IF;
END $$;
