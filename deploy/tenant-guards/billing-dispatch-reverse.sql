-- 2026-12-18. Review draft. Drain every worker before reversal. Run node deploy/tenant-guards/billing-dispatch.test.mjs.
-- Stop workers first. Expected notice: pristine removal, suspended or already inactive.
-- Preserve ignored journal records and completed business effects.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout='15s';
\ir billing-dispatch-verify.sql
DO $reverse$
DECLARE prior text:=pg_temp.dispatch_state();
BEGIN
  IF current_setting('kitstak.billing_dispatch_reverse',true) IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'Explicit suspension required';
  END IF;
  IF prior<>'active' THEN RAISE NOTICE 'Billing dispatcher already inactive'; RETURN; END IF;
  IF EXISTS (SELECT FROM kitstak_billing_worker.progress WHERE holder IS NOT NULL AND lease_until > clock_timestamp() FOR UPDATE)
  THEN RAISE EXCEPTION 'Approval and inactive billing dispatcher required'; END IF;
REVOKE USAGE ON SCHEMA kitstak_billing_worker FROM kitstak_billing_dispatch;
UPDATE kitstak_billing_worker.progress SET consumer='paused',verified_at=NULL;
DROP FUNCTION kitstak_billing_worker.event_work(text,jsonb);
DROP FUNCTION kitstak_billing_worker.claim(uuid,text);
DROP FUNCTION kitstak_billing_worker.ignore_unbound(jsonb);
DROP FUNCTION kitstak_billing_worker.customer_workspace(text);
IF pg_temp.dispatch_state() IS DISTINCT FROM 'suspended' THEN RAISE EXCEPTION 'Suspension failed'; END IF;
-- An untouched initial installation can be reversed exactly. Once any work
-- has been claimed preserve all progress, even if a complete sweep wrapped.
IF NOT EXISTS(SELECT FROM kitstak_billing_worker.quarantine) AND NOT EXISTS(SELECT FROM kitstak_billing_worker.deferred) AND EXISTS(SELECT FROM kitstak_billing_worker.progress WHERE singleton
  AND holder IS NULL AND pending IS NULL AND retried IS NULL AND retry_ids='{}'
  AND cycle_end IS NULL AND last_id IS NULL AND attempts=0
  AND lease_until='-infinity' AND resume_at='-infinity') THEN
  DROP TABLE kitstak_billing_worker.deferred RESTRICT;
  DROP TABLE kitstak_billing_worker.quarantine RESTRICT;
  DROP TABLE kitstak_billing_worker.progress RESTRICT;
  DROP SCHEMA kitstak_billing_worker RESTRICT;
  IF pg_temp.dispatch_state() IS DISTINCT FROM 'absent' THEN RAISE EXCEPTION 'Unexpected residual schema'; END IF;
  RAISE NOTICE 'Billing dispatcher pristine removal';
  RETURN;
END IF;
RAISE NOTICE 'Billing dispatcher suspended';
END;
$reverse$;
DROP FUNCTION pg_temp.dispatch_state();
COMMIT;
