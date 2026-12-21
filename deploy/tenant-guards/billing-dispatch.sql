-- 2026-12-18. Review draft. Provision a dedicated NOINHERIT dispatch login first. Run node deploy/tenant-guards/billing-dispatch.test.mjs.
-- Expected notice: installed, verified unchanged, or resumed after explicit approval.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout='15s';
\ir billing-dispatch-verify.sql
DO $install$
DECLARE prior text := pg_temp.dispatch_state();
BEGIN
IF prior='active' THEN
  RAISE NOTICE 'Billing dispatcher verified unchanged';
  RETURN;
END IF;
IF prior='absent' THEN
CREATE SCHEMA kitstak_billing_worker;
REVOKE ALL ON SCHEMA kitstak_billing_worker FROM PUBLIC;
CREATE TABLE kitstak_billing_worker.progress (
  consumer text NOT NULL DEFAULT 'paused' CHECK(consumer IN ('paused','legacy','worker')),
  verified_at timestamptz,
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_id uuid,
  cycle_end uuid,
  pending uuid,
  retried uuid,
  retry_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(retry_ids)<=40),
  holder uuid,
  lease_until timestamptz NOT NULL DEFAULT '-infinity',
  resume_at timestamptz NOT NULL DEFAULT '-infinity',
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 20)
);
REVOKE ALL ON TABLE kitstak_billing_worker.progress FROM PUBLIC, kitstak_auth, kitstak_portal;
ALTER TABLE kitstak_billing_worker.progress ENABLE ROW LEVEL SECURITY;
INSERT INTO kitstak_billing_worker.progress DEFAULT VALUES;
CREATE TABLE kitstak_billing_worker.deferred (
  id text PRIMARY KEY,
  fingerprint bytea NOT NULL,
  received timestamptz NOT NULL DEFAULT clock_timestamp(),
  due timestamptz NOT NULL DEFAULT clock_timestamp()+interval '1 minute',
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 8)
);
REVOKE ALL ON kitstak_billing_worker.deferred FROM PUBLIC,kitstak_billing_dispatch,kitstak_auth,kitstak_portal;
ALTER TABLE kitstak_billing_worker.deferred ENABLE ROW LEVEL SECURITY;
CREATE INDEX deferred_due ON kitstak_billing_worker.deferred(due,id) WHERE attempts<8;
CREATE TABLE kitstak_billing_worker.quarantine (
  id text PRIMARY KEY, fingerprint bytea NOT NULL, received timestamptz NOT NULL,
  attempts integer NOT NULL, reason text NOT NULL CHECK(reason IN ('expired','exhausted')),
  moved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  acknowledged_at timestamptz, acknowledged_by name, ticket text,
  CHECK ((acknowledged_at IS NULL AND acknowledged_by IS NULL AND ticket IS NULL) OR
         (acknowledged_at IS NOT NULL AND acknowledged_by IS NOT NULL AND ticket IS NOT NULL))
);
ALTER TABLE kitstak_billing_worker.quarantine ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON kitstak_billing_worker.quarantine FROM PUBLIC,kitstak_auth,kitstak_portal,kitstak_billing_dispatch;
ELSE
  IF current_setting('kitstak.billing_dispatch_resume',true) IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'Reconcile the suspended cursor before resuming';
  END IF;
END IF;

-- One UUID per claim. Advance before invoking external work so that a timeout
-- cannot starve later workspaces. One retry per tick, then resume normal paging.
CREATE FUNCTION kitstak_billing_worker.claim(token uuid, operation text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
SET row_security = off AS $$
DECLARE
  state kitstak_billing_worker.progress%ROWTYPE;
  candidate uuid;
  stamp timestamptz;
BEGIN
  IF session_user <> 'kitstak_billing_dispatch' OR current_setting('role') <> 'none'
     OR token IS NULL OR operation IS NULL OR operation NOT IN ('start','next','finish','defer','check') THEN
    RAISE EXCEPTION 'Billing dispatcher unavailable' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT state FROM kitstak_billing_worker.progress WHERE singleton FOR UPDATE;
  IF state.consumer<>'worker' THEN RAISE EXCEPTION 'Billing worker inactive'; END IF;
  stamp := clock_timestamp();
  IF operation='start' THEN
    IF stamp < state.resume_at OR (state.holder IS NOT NULL AND stamp < state.lease_until)
      THEN RETURN NULL; END IF;
    IF state.pending IS NOT NULL AND state.pending IS DISTINCT FROM state.retried
      AND cardinality(state.retry_ids)<40 AND state.pending<>ALL(state.retry_ids) THEN
      state.retry_ids:=array_append(state.retry_ids,state.pending);
    END IF;
    state.retried:=NULL;
    state.holder := token;
    state.lease_until := stamp + interval '75 seconds';
    state.resume_at := stamp + interval '55 seconds';
    state.attempts := 0;
    -- A full or interrupted final page may have ended exactly on the last key.
    IF state.cycle_end IS NULL OR NOT EXISTS (
      SELECT FROM core.organization o WHERE o.id > state.last_id AND o.id <= state.cycle_end
    ) THEN
      state.last_id := NULL;
      SELECT o.id INTO state.cycle_end FROM core.organization o ORDER BY o.id DESC LIMIT 1;
    END IF;
    IF cardinality(state.retry_ids)>0 THEN
      candidate:=state.retry_ids[1];
      state.retry_ids:=state.retry_ids[2:];
      IF EXISTS(SELECT FROM core.organization o WHERE o.id=candidate) THEN
        UPDATE kitstak_billing_worker.progress SET pending=candidate,retried=candidate,
          retry_ids=state.retry_ids,holder=token,lease_until=state.lease_until,resume_at=state.resume_at,
          attempts=1 WHERE singleton;
        RETURN candidate;
      END IF;
    END IF;
  ELSIF state.holder IS DISTINCT FROM token OR stamp >= state.lease_until THEN
    RAISE EXCEPTION 'Inactive billing lease' USING ERRCODE='55000';
  ELSIF operation='check' THEN RETURN state.pending;
  ELSIF operation='defer' THEN
    UPDATE kitstak_billing_worker.progress SET retry_ids=array_append(retry_ids,pending),pending=NULL
      WHERE singleton AND pending IS NOT NULL AND pending IS DISTINCT FROM retried
      AND cardinality(retry_ids)<40 AND pending<>ALL(retry_ids);
    RETURN NULL;
  ELSIF operation='finish' THEN
    UPDATE kitstak_billing_worker.progress SET holder=NULL,pending=NULL,retried=NULL WHERE singleton;
    RETURN NULL;
  END IF;
  IF state.attempts >= 20 THEN RETURN NULL; END IF;
  SELECT o.id INTO candidate FROM core.organization o
    WHERE (state.last_id IS NULL OR o.id > state.last_id) AND o.id <= state.cycle_end
      AND o.id IS DISTINCT FROM state.retried
    ORDER BY o.id LIMIT 1;
  UPDATE kitstak_billing_worker.progress SET
    pending=candidate,retried=state.retried,retry_ids=state.retry_ids,
    last_id=candidate, cycle_end=CASE WHEN candidate IS NULL THEN NULL ELSE state.cycle_end END,
    holder=CASE WHEN candidate IS NULL THEN NULL ELSE state.holder END,
    lease_until=state.lease_until, resume_at=state.resume_at,
    attempts=state.attempts + CASE WHEN candidate IS NULL THEN 0 ELSE 1 END
  WHERE singleton;
  RETURN candidate;
END;
$$;

-- The unique customer binding supplies the only authoritative workspace.
-- Caller verifies signature and gateway mode before lookup, then locks and
-- rechecks under tenant RLS before either a success or failure journal write.
CREATE FUNCTION kitstak_billing_worker.customer_workspace(customer text)
RETURNS uuid LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog
SET row_security = off AS $$
  SELECT c.org_id FROM core.stripe_customers c
  JOIN kitstak_billing_worker.progress p ON p.consumer='worker'
  WHERE session_user='kitstak_billing_dispatch' AND current_setting('role')='none'
    AND customer ~ '^cus_[a-zA-Z0-9]{1,128}$' AND c.stripe_customer_id=customer
$$;
-- Store only a provider ID and a digest of the signed event. The worker must
-- retrieve the original from Stripe before retrying. Bound the queue and attempts.
CREATE FUNCTION kitstak_billing_worker.event_work(operation text, envelope jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE
 eid text:=envelope->>'id';
 stamp bytea;
 selected text;
BEGIN
 IF session_user<>'kitstak_billing_dispatch' OR current_setting('role')<>'none'
 THEN RAISE EXCEPTION 'Invalid worker identity' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT FROM kitstak_billing_worker.progress WHERE consumer='worker')
 THEN RAISE EXCEPTION 'Billing worker inactive'; END IF;
 IF operation='attempt' THEN
   UPDATE kitstak_billing_worker.progress SET verified_at=NULL WHERE singleton;
   RETURN 'attempt';
 END IF;
 IF operation='verified' THEN
   UPDATE kitstak_billing_worker.progress SET verified_at=clock_timestamp() WHERE singleton;
   RETURN 'verified';
 END IF;
 IF operation='ready' THEN
   RETURN (SELECT CASE WHEN verified_at>clock_timestamp()-interval '2 minutes' THEN 'ready' ELSE 'stale' END
           FROM kitstak_billing_worker.progress WHERE singleton);
 END IF;
 IF operation IN ('alerts','next','hold') THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('billing-event-capacity',0));
   WITH retired AS (
     DELETE FROM kitstak_billing_worker.deferred WHERE attempts>=8 OR received<clock_timestamp()-interval '24 hours'
     RETURNING id,fingerprint,received,attempts
   )
   INSERT INTO kitstak_billing_worker.quarantine(id,fingerprint,received,attempts,reason)
     SELECT id,fingerprint,received,attempts,CASE WHEN attempts>=8 THEN 'exhausted' ELSE 'expired' END FROM retired;
 END IF;
 IF operation='alerts' THEN
   RETURN (SELECT count(*)::text FROM kitstak_billing_worker.quarantine WHERE acknowledged_at IS NULL);
 END IF;
 IF operation='next' THEN
   UPDATE kitstak_billing_worker.deferred SET attempts=attempts+1,
     due=clock_timestamp()+make_interval(mins=>least(120,1<<attempts))
   WHERE id=(SELECT d.id FROM kitstak_billing_worker.deferred d WHERE d.attempts<8
      AND d.due<=clock_timestamp() AND d.received>=clock_timestamp()-interval '24 hours'
      ORDER BY d.due,d.id LIMIT 1 FOR UPDATE SKIP LOCKED)
   RETURNING id INTO selected;
   RETURN selected;
 END IF;
 IF eid IS NULL OR eid !~ '^evt_[A-Za-z0-9]{1,128}$' OR pg_column_size(envelope)>1048576
 THEN RETURN 'quarantine'; END IF;
 stamp:=sha256(convert_to((envelope-'pending_webhooks')::text,'UTF8'));
 IF operation='done' THEN
   DELETE FROM kitstak_billing_worker.deferred WHERE id=eid AND fingerprint=stamp;
   RETURN 'done';
 END IF;
 IF operation IS DISTINCT FROM 'hold' THEN RAISE EXCEPTION 'Invalid worker operation'; END IF;
 IF EXISTS(SELECT FROM kitstak_billing_worker.quarantine WHERE id=eid) THEN RETURN 'quarantine'; END IF;
 IF EXISTS(SELECT FROM kitstak_billing_worker.deferred WHERE id=eid AND fingerprint=stamp) THEN RETURN 'held'; END IF;
 IF (SELECT count(*) FROM kitstak_billing_worker.deferred)>=1000 THEN RETURN 'quarantine'; END IF;
 INSERT INTO kitstak_billing_worker.deferred(id,fingerprint) VALUES(eid,stamp) ON CONFLICT(id) DO NOTHING;
 IF EXISTS(SELECT FROM kitstak_billing_worker.deferred WHERE id=eid AND
        (fingerprint<>stamp OR attempts>=8 OR received<clock_timestamp()-interval '24 hours'))
 THEN RETURN 'quarantine'; END IF;
 RETURN 'held';
END;
$$;
-- Check the immutable replay identity before resolving current customer ownership.
-- Append only for an unbound, signed platform event with no workspace hint.
-- Signature and mode verification are mandatory in Portal before this call.
-- Derive identity from the single immutable envelope. Never update on conflict.
CREATE FUNCTION kitstak_billing_worker.ignore_unbound(envelope jsonb)
RETURNS text LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog
SET row_security = off AS $$
DECLARE
  obj jsonb:=envelope#>'{data,object}';
  customer text;
  eid text:=envelope->>'id';
  kind text:=envelope->>'type';
  prior record;
  bound uuid;
  hinted boolean;
BEGIN
  IF session_user <> 'kitstak_billing_dispatch' OR current_setting('role') <> 'none' THEN
    RAISE EXCEPTION 'Invalid worker identity' USING ERRCODE='42501';
  END IF;
  IF envelope->>'object' IS DISTINCT FROM 'event' OR jsonb_typeof(obj) IS DISTINCT FROM 'object'
    OR jsonb_typeof(envelope->'livemode') IS DISTINCT FROM 'boolean'
    OR envelope->>'account' IS NOT NULL OR envelope->>'context' IS NOT NULL
    OR eid IS NULL OR eid !~ '^evt_[A-Za-z0-9]{1,128}$'
    OR kind IS NULL OR kind !~ '^[a-z][a-z0-9_.]{1,127}$'
    OR obj->>'object' IS NULL OR pg_column_size(envelope)>1048576
  THEN RETURN 'retry'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('billing-event:'||eid,0));
  IF NOT EXISTS(SELECT FROM kitstak_billing_worker.progress WHERE consumer='worker')
    THEN RAISE EXCEPTION 'Billing worker inactive'; END IF;
  IF EXISTS(SELECT FROM kitstak_billing_worker.quarantine q WHERE q.id=eid
    AND q.fingerprint<>sha256(convert_to((envelope-'pending_webhooks')::text,'UTF8')))
    THEN RETURN 'retry'; END IF;
  IF EXISTS(SELECT FROM kitstak_billing_worker.deferred d WHERE d.id=eid
    AND d.fingerprint<>sha256(convert_to((envelope-'pending_webhooks')::text,'UTF8')))
    THEN RETURN 'retry'; END IF;
  SELECT e.type,e.gateway,e.status,e.payload,e.org_id INTO prior FROM core.billing_events e WHERE e.id=eid;
  IF FOUND THEN
    IF prior.gateway IS DISTINCT FROM 'stripe' OR prior.type IS DISTINCT FROM kind
      OR (prior.payload-'pending_webhooks') IS DISTINCT FROM (envelope-'pending_webhooks') THEN RETURN 'retry'; END IF;
    IF prior.status IN ('processed','ignored') THEN RETURN 'duplicate'; END IF;
    IF prior.status IS DISTINCT FROM 'failed' OR prior.org_id IS NULL THEN RETURN 'retry'; END IF;
  END IF;
  hinted:=obj#>>'{metadata,kitstak_org_id}' IS NOT NULL
    OR obj#>>'{parent,subscription_details,metadata,kitstak_org_id}' IS NOT NULL
    OR (obj->>'object'='checkout.session' AND obj->>'client_reference_id' IS NOT NULL);
  customer:=CASE WHEN obj->>'object'='customer' THEN obj->>'id'
    ELSE coalesce(obj#>>'{customer,id}',obj->>'customer') END;
  IF (obj->>'object'='customer' AND customer IS NULL)
    OR (customer IS NOT NULL AND customer !~ '^cus_[A-Za-z0-9]{1,128}$')
  THEN RETURN 'retry'; END IF;
  SELECT c.org_id INTO bound FROM core.stripe_customers c WHERE c.stripe_customer_id=customer;
  IF hinted AND customer IS NULL AND kind='checkout.session.expired' THEN RETURN 'recover'; END IF;
  IF prior.status='failed' AND bound IS DISTINCT FROM prior.org_id THEN RETURN 'retry'; END IF;
  IF bound IS NOT NULL THEN RETURN 'bound:'||bound::text; END IF;
  IF hinted THEN RETURN 'retry'; END IF;
  -- Actionable notifications wait for authoritative mapping. Never commit an
  -- ignored journal row that would permanently mask a later binding.
  IF kind ~ '^(invoice[.]|customer[.]|checkout[.]|payment_method[.])'
    THEN RETURN 'retry'; END IF;
  -- A missing row cannot be locked FOR SHARE. Refuse rather than wait on any
  -- concurrent customer mutation, then recheck under a fresh READ COMMITTED snapshot.
  IF current_setting('transaction_isolation')<>'read committed' THEN RETURN 'retry'; END IF;
  LOCK TABLE core.stripe_customers IN SHARE MODE NOWAIT;
  INSERT INTO core.billing_events(id,type,payload,org_id,gateway,status)
    SELECT eid,kind,envelope,NULL,'stripe','ignored'
    WHERE NOT EXISTS (SELECT FROM core.stripe_customers c WHERE c.stripe_customer_id=customer)
    ON CONFLICT(id) DO NOTHING;
  IF FOUND THEN RETURN 'ignored'; END IF;
  RETURN 'retry';
EXCEPTION WHEN lock_not_available THEN RETURN 'retry';
END;
$$;
REVOKE ALL ON FUNCTION kitstak_billing_worker.claim(uuid,text),
  kitstak_billing_worker.event_work(text,jsonb),
  kitstak_billing_worker.ignore_unbound(jsonb),
  kitstak_billing_worker.customer_workspace(text) FROM PUBLIC;
GRANT USAGE ON SCHEMA kitstak_billing_worker TO kitstak_billing_dispatch;
GRANT EXECUTE ON FUNCTION kitstak_billing_worker.claim(uuid,text),
  kitstak_billing_worker.event_work(text,jsonb),
  kitstak_billing_worker.ignore_unbound(jsonb),
  kitstak_billing_worker.customer_workspace(text) TO kitstak_billing_dispatch;
IF pg_temp.dispatch_state() IS DISTINCT FROM 'active' THEN RAISE EXCEPTION 'Billing postcheck failed'; END IF;
RAISE NOTICE 'Billing dispatcher %',CASE WHEN prior='absent' THEN 'installed' ELSE 'resumed' END;
END;
$install$;
DROP FUNCTION pg_temp.dispatch_state();
COMMIT;
