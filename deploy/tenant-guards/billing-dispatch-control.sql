-- psql with ON_ERROR_STOP. Owner sets kitstak.billing_consumer to paused, worker or legacy.
-- For acknowledgement only, set kitstak.billing_event_id and kitstak.billing_ticket instead.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';
\ir billing-dispatch-verify.sql
DO $control$
DECLARE
 target text:=nullif(current_setting('kitstak.billing_consumer',true),'');
 eid text:=nullif(current_setting('kitstak.billing_event_id',true),'');
 ref text:=nullif(current_setting('kitstak.billing_ticket',true),'');
BEGIN
 IF pg_temp.dispatch_state()<>'active' THEN RAISE EXCEPTION 'Install reviewed dispatcher first'; END IF;
 IF target IN ('paused','legacy','worker') AND eid IS NULL AND ref IS NULL THEN
   IF EXISTS(SELECT FROM kitstak_billing_worker.progress WHERE
       (consumer<>'paused' AND target<>'paused' AND consumer<>target)
       OR (holder IS NOT NULL AND lease_until>clock_timestamp()))
     THEN RAISE EXCEPTION 'Drain and pause before changing consumer'; END IF;
   UPDATE kitstak_billing_worker.progress SET consumer=target,verified_at=NULL WHERE consumer<>target;
 ELSIF target IS NULL AND eid IS NOT NULL AND ref ~ '^[A-Za-z0-9_-]{3,80}$' THEN
   UPDATE kitstak_billing_worker.quarantine SET acknowledged_at=clock_timestamp(),acknowledged_by=session_user,ticket=ref
     WHERE id=eid AND acknowledged_at IS NULL;
   IF NOT FOUND THEN RAISE EXCEPTION 'No pending quarantine record'; END IF;
 ELSE RAISE EXCEPTION 'Expected one explicit consumer or acknowledged event and ticket'; END IF;
END
$control$;
DROP FUNCTION pg_temp.dispatch_state();
COMMIT;
