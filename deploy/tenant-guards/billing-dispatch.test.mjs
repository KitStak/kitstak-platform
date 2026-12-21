// Disposable PostgreSQL regression. No networks, host mounts, downloads or database URLs.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const script = (file) =>
  read(file).replace('\\ir billing-dispatch-verify.sql', () => read('./billing-dispatch-verify.sql'));
const install = script('./billing-dispatch.sql');
// A new handled family must be reviewed before unbound events can be ignored.
const handled = Array.from(
  read('../../packages/billing/src/server/webhook.ts').matchAll(/case ['"]([^'"]+)['"]:/g),
  (m) => m[1],
);
assert.ok(handled.length >= 10);
for (const kind of handled) assert.match(kind, /^(invoice|customer|checkout|payment_method)\./);
const remove = script('./billing-dispatch-reverse.sql');
const control = script('./billing-dispatch-control.sql');
const choose = (name) =>
  "SET kitstak.billing_consumer='" + name + "';\n" + control + '\nRESET kitstak.billing_consumer;\n';
const activate = choose('worker');
// Actual migration statements for the customer binding and the event journal.
const migration = (name) => read('../../packages/db/drizzle/' + name + '.sql');
const init = migration('0000_core_init');
const billing = migration('0007_core_billing');
const ddl = [
  ...init
    .split('--> statement-breakpoint')
    .filter((block) => /CREATE TABLE IF NOT EXISTS "core"."(billing_events|stripe_customers)"/.test(block)),
  ...billing
    .split('--> statement-breakpoint')
    .filter(
      (block) =>
        block.includes('"core"."billing_events"') &&
        !block.includes('billing_events_org_id_organization_id_fk'),
    ),
  migration('0001_core_fks').match(
    /ALTER TABLE "core"."stripe_customers" ADD CONSTRAINT "stripe_customers_org_id_organization_id_fk"[^;]+;/,
  )?.[0],
  billing.match(
    /ALTER TABLE "core"."billing_events" ADD CONSTRAINT "billing_events_org_id_organization_id_fk"[^;]+;/,
  )?.[0],
];
assert.equal(ddl.length, 12);
assert.ok(ddl.every(Boolean));
const fixture = `
SET kitstak.billing_fixture='synthetic';
CREATE SCHEMA core;
CREATE ROLE kitstak_billing_dispatch LOGIN NOINHERIT;
CREATE ROLE kitstak_portal LOGIN;
CREATE ROLE kitstak_crm LOGIN;
CREATE ROLE kitstak_auth NOLOGIN;
GRANT kitstak_auth TO kitstak_portal,kitstak_crm WITH INHERIT FALSE, SET TRUE;
CREATE TABLE core.organization(id uuid PRIMARY KEY);
${ddl.join('\n')}
INSERT INTO core.organization SELECT lpad(i::text,32,'0')::uuid FROM generate_series(1,201) i;
INSERT INTO core.billing_events(id,type,payload,org_id,gateway,status) VALUES('evt_Known','invoice.paid','{}',lpad('201',32,'0')::uuid,'stripe','processed');
INSERT INTO core.stripe_customers SELECT id,'cus_ABC123' FROM core.organization ORDER BY id DESC LIMIT 1;
GRANT USAGE ON SCHEMA core TO kitstak_portal;
GRANT SELECT,UPDATE ON core.stripe_customers TO kitstak_portal;
GRANT SELECT,INSERT,UPDATE,DELETE ON core.billing_events TO kitstak_portal;
ALTER TABLE core.billing_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY runtime_allow ON core.billing_events TO kitstak_portal USING
 (org_id=nullif(current_setting('core.org_id',true),'')::uuid);
CREATE POLICY runtime_limit ON core.billing_events AS RESTRICTIVE TO kitstak_portal USING
 (org_id=nullif(current_setting('core.org_id',true),'')::uuid);
ALTER TABLE core.stripe_customers ENABLE ROW LEVEL SECURITY;
CREATE POLICY scoped ON core.stripe_customers TO kitstak_portal USING
 (org_id=nullif(current_setting('core.org_id',true),'')::uuid);
`;

const test = `
DO $$ BEGIN
 IF has_table_privilege('kitstak_auth','kitstak_billing_worker.progress','SELECT,UPDATE')
 OR has_table_privilege('kitstak_portal','kitstak_billing_worker.progress','SELECT,UPDATE')
 OR has_function_privilege('public','kitstak_billing_worker.claim(uuid,text)','EXECUTE')
 OR has_function_privilege('public','kitstak_billing_worker.ignore_unbound(jsonb)','EXECUTE')
 OR has_table_privilege('kitstak_auth','core.billing_events','SELECT,INSERT,UPDATE,DELETE')
 OR has_function_privilege('public','kitstak_billing_worker.customer_workspace(text)','EXECUTE')
 THEN RAISE EXCEPTION 'Unexpected privilege'; END IF;
END $$;
SET SESSION AUTHORIZATION kitstak_portal;
DO $$ BEGIN
 BEGIN
   PERFORM kitstak_billing_worker.claim(gen_random_uuid(),'start');
   RAISE EXCEPTION 'Portal dispatch permission';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET ROLE kitstak_auth;
DO $$ BEGIN
 BEGIN
   PERFORM kitstak_billing_worker.event_work('next','null');
   RAISE EXCEPTION 'Unbound Portal dispatch permission';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION kitstak_crm;
SET ROLE kitstak_auth;
DO $$ BEGIN
 BEGIN
  PERFORM kitstak_billing_worker.customer_workspace('cus_ABC123');
  RAISE EXCEPTION 'Sibling mapping';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   PERFORM kitstak_billing_worker.ignore_unbound('{}');
   RAISE EXCEPTION 'Sibling journal';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   PERFORM kitstak_billing_worker.claim(gen_random_uuid(),'start');
   RAISE EXCEPTION 'Sibling cursor';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION kitstak_billing_dispatch;
DO $$
DECLARE
 e jsonb:='{"object":"event","created":1,"livemode":false,"type":"unrelated.test","id":"evt_A","data":{"object":{"object":"invoice","customer":"cus_Unknown"}}}';
 binding text:='bound:'||lpad('201',32,'0')::uuid::text;
BEGIN
 IF kitstak_billing_worker.ignore_unbound(e) IS DISTINCT FROM 'ignored'
 THEN RAISE EXCEPTION 'Unknown event'; END IF;
 IF kitstak_billing_worker.ignore_unbound(e) IS DISTINCT FROM 'duplicate'
 OR kitstak_billing_worker.ignore_unbound(e||'{"id":"evt_Known"}') IS DISTINCT FROM 'retry'
 OR kitstak_billing_worker.ignore_unbound(e||'{"type":"invoice.created"}') IS DISTINCT FROM 'retry'
 OR kitstak_billing_worker.ignore_unbound(e||'{"account":"other"}') IS DISTINCT FROM 'retry'
 OR kitstak_billing_worker.ignore_unbound(jsonb_set(e,'{data,object,metadata}','{"kitstak_org_id":"other"}')) IS DISTINCT FROM 'retry'
 OR kitstak_billing_worker.ignore_unbound(jsonb_set(e||'{"id":"evt_C"}','{data,object,customer}','"cus_ABC123"')) IS DISTINCT FROM binding
 OR kitstak_billing_worker.ignore_unbound(jsonb_set(e||'{"id":"evt_D"}','{data,object,customer}','{"id":"cus_ABC123"}')) IS DISTINCT FROM binding
 OR kitstak_billing_worker.ignore_unbound(e||jsonb_build_object('id','evt_new','type','invoice.paid','created',floor(extract(epoch FROM now()))::bigint)) IS DISTINCT FROM 'retry'
 OR kitstak_billing_worker.ignore_unbound((e||'{"id":"evt_B"}')#-'{data,object,customer}') IS DISTINCT FROM 'ignored'
 THEN RAISE EXCEPTION 'Bound customer, replay or conflict'; END IF;
END $$;
DO $$ BEGIN
 IF kitstak_billing_worker.customer_workspace('cus_ABC123') IS DISTINCT FROM lpad('201',32,'0')::uuid
 OR kitstak_billing_worker.customer_workspace('cus_OTHER') IS NOT NULL THEN
   RAISE EXCEPTION 'Mapping'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION kitstak_portal;
DO $$ BEGIN
 PERFORM set_config('core.org_id',lpad('1',32,'0'),true);
 IF EXISTS(SELECT FROM core.stripe_customers WHERE stripe_customer_id='cus_ABC123' FOR SHARE)
   THEN RAISE EXCEPTION 'Cross-scope'; END IF;
 PERFORM set_config('core.org_id',lpad('201',32,'0'),true);
 IF NOT EXISTS(SELECT FROM core.stripe_customers WHERE stripe_customer_id='cus_ABC123' FOR SHARE)
   THEN RAISE EXCEPTION 'Own scope unavailable'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE core.stripe_customers SET stripe_customer_id='cus_NEW';
DO $$ BEGIN
 IF (SELECT count(*) FROM core.billing_events WHERE org_id IS NULL AND status='ignored')<>2
 OR NOT EXISTS(SELECT FROM core.billing_events WHERE id='evt_Known' AND status='processed' AND org_id IS NOT NULL)
 THEN RAISE EXCEPTION 'Unexpected journal edit'; END IF;
END $$;
SET SESSION AUTHORIZATION kitstak_portal;
DO $$ BEGIN
 PERFORM set_config('core.org_id',lpad('201',32,'0'),true);
 IF EXISTS(SELECT FROM core.stripe_customers WHERE stripe_customer_id='cus_ABC123' FOR SHARE)
   THEN RAISE EXCEPTION 'Stale customer'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
`;

function page(first, size, abandon = false) {
  return `
  UPDATE kitstak_billing_worker.progress SET resume_at='-infinity',lease_until='-infinity';
  SET SESSION AUTHORIZATION kitstak_billing_dispatch;
  DO $$
  DECLARE token uuid:=gen_random_uuid(); candidate uuid;
  BEGIN
    FOR i IN 0..${size - 1} LOOP
      candidate:=kitstak_billing_worker.claim(token,CASE WHEN i=0 THEN 'start' ELSE 'next' END);
      IF candidate IS DISTINCT FROM lpad((i+${first})::text,32,'0')::uuid THEN
        RAISE EXCEPTION 'Skipped key on page starting % at index %',${first},i; END IF;
    END LOOP;
    IF kitstak_billing_worker.claim(gen_random_uuid(),'start') IS NOT NULL THEN
      RAISE EXCEPTION 'Competing lease'; END IF;
    BEGIN
      PERFORM kitstak_billing_worker.claim(gen_random_uuid(),'next');
      RAISE EXCEPTION 'Wrong holder';
    EXCEPTION WHEN sqlstate '55000' THEN NULL; END;
    ${size === 20 ? "IF kitstak_billing_worker.claim(token,'next') IS NOT NULL THEN RAISE EXCEPTION 'Page cap'; END IF;" : ''}
    ${abandon ? '' : "PERFORM kitstak_billing_worker.claim(token,'finish');"}
    IF kitstak_billing_worker.claim(gen_random_uuid(),'start') IS NOT NULL THEN
      RAISE EXCEPTION 'Missing cooldown'; END IF;
  END $$;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  `;
}
const sweep = [
  page(1, 1, true),
  page(1, 1),
  ...Array.from({ length: 10 }, (_, n) => page(2 + 20 * n, 20)),
  page(1, 1),
].join('\n');
const reverse = "SET kitstak.billing_dispatch_reverse='approved';\n" + remove;
const drift = `
BEGIN;
SET LOCAL search_path=pg_catalog;
${read('./billing-dispatch-verify.sql')}
DO $$
DECLARE mutation text;
BEGIN
 FOREACH mutation IN ARRAY ARRAY[
  'ALTER FUNCTION kitstak_billing_worker.claim(uuid,text) SECURITY INVOKER',
  'GRANT EXECUTE ON FUNCTION kitstak_billing_worker.customer_workspace(text) TO PUBLIC',
  'GRANT SELECT ON kitstak_billing_worker.progress TO kitstak_portal',
  'ALTER TABLE kitstak_billing_worker.progress ADD COLUMN extra integer'
 ] LOOP
   BEGIN
     EXECUTE mutation;
     PERFORM pg_temp.dispatch_state();
     RAISE EXCEPTION 'Drift was accepted';
   EXCEPTION WHEN raise_exception THEN
     IF SQLERRM<>'Billing definition or grant drift' THEN RAISE; END IF;
   END;
 END LOOP;
END $$;
ROLLBACK;
`;
const initial =
  fixture +
  reverse +
  install +
  reverse +
  reverse +
  install +
  install +
  drift +
  choose('legacy') +
  `
SET SESSION AUTHORIZATION kitstak_billing_dispatch;
DO $$ BEGIN
 BEGIN
  PERFORM kitstak_billing_worker.event_work('alerts','null');
  RAISE EXCEPTION 'Concurrent consumers';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Billing worker inactive' THEN RAISE; END IF; END;
END $$;
RESET SESSION AUTHORIZATION;
` +
  choose('paused') +
  activate +
  test +
  sweep;
// Model a delivery exception that consumes the rest of a tick. The first
// workspace fails again on retry. The next fresh claim must reach workspace two.
const repeatedFailure =
  `
BEGIN;
UPDATE kitstak_billing_worker.progress SET last_id=NULL, cycle_end=NULL, pending=NULL,
  retried=NULL,retry_ids='{}',holder=NULL,lease_until='-infinity',resume_at='-infinity';
` +
  [1, 1, 2]
    .map(
      (expected) => `
  UPDATE kitstak_billing_worker.progress SET resume_at='-infinity';
  SET SESSION AUTHORIZATION kitstak_billing_dispatch;
  DO $$
  DECLARE token uuid:=gen_random_uuid();
  BEGIN
    IF kitstak_billing_worker.claim(token,'start') IS DISTINCT FROM lpad('${expected}',32,'0')::uuid
      THEN RAISE EXCEPTION 'Repeated failure interrupted the billing cursor'; END IF;
    ${expected === 1 ? "PERFORM kitstak_billing_worker.claim(token,'defer');" : ''}
    PERFORM kitstak_billing_worker.claim(token,'finish');
  END $$;
  RESET SESSION AUTHORIZATION;
  `,
    )
    .join('') +
  'ROLLBACK;\n';

const finish =
  "SET kitstak.billing_fixture='synthetic';\n" +
  "SET kitstak.billing_dispatch_resume='approved';\n" +
  install +
  activate +
  page(2, 1) +
  `
  UPDATE kitstak_billing_worker.progress SET resume_at='-infinity';
  SET SESSION AUTHORIZATION kitstak_billing_dispatch;
  DO $$
  DECLARE token uuid:=gen_random_uuid();
  BEGIN
    PERFORM kitstak_billing_worker.event_work('verified','null');
    IF kitstak_billing_worker.event_work('ready','null') IS DISTINCT FROM 'ready'
      THEN RAISE EXCEPTION 'Successful tick was not recorded'; END IF;
    PERFORM kitstak_billing_worker.event_work('attempt','null');
    IF kitstak_billing_worker.event_work('ready','null') IS DISTINCT FROM 'stale'
      THEN RAISE EXCEPTION 'Unfinished tick reused previous success'; END IF;
    IF kitstak_billing_worker.claim(token,'start') IS DISTINCT FROM lpad('3',32,'0')::uuid
      THEN RAISE EXCEPTION 'Unexpected retry start'; END IF;
    PERFORM kitstak_billing_worker.claim(token,'defer');
    PERFORM kitstak_billing_worker.claim(token,'finish');
  END $$;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  ` +
  page(3, 2) +
  repeatedFailure +
  reverse;
// Independent sessions on the disposable Unix socket. The writer holds both
// transactions open until the checks observe the corresponding advisory locks.
const pending =
  '{"object":"event","created":1,"livemode":false,"type":"invoice.paid","id":"evt_Pending","data":{"object":{"object":"invoice","customer":"cus_Pending"}}}';
const duplicate = pending
  .replace('invoice.paid', 'unrelated.test')
  .replace('evt_Pending', 'evt_Duplicate')
  .replace('cus_Pending', 'cus_Unrelated');
const check = (body, outcome) => `DO $$ BEGIN
 IF kitstak_billing_worker.ignore_unbound('${body}') IS DISTINCT FROM '${outcome}'
 THEN RAISE EXCEPTION 'Incorrect event outcome, expected ${outcome}'; END IF;
END $$;`;
const waitFor = (key) => `DO $$ BEGIN
 FOR i IN 1..300 LOOP
   IF EXISTS (SELECT FROM pg_locks WHERE locktype='advisory' AND classid=0 AND objid=${key} AND granted)
     THEN RETURN; END IF;
   PERFORM pg_sleep(0.01);
 END LOOP;
 RAISE EXCEPTION 'Missing test session';
END $$;`;
const run = `initdb -D "$PGDATA" -E UTF8 --locale=C --auth-host=reject --auth-local=trust >/dev/null
pg_ctl -D "$PGDATA" -o "-c listen_addresses='' -c unix_socket_directories=/tmp" -l /tmp/fixture.log -w start
db() { psql -h /tmp -U "$1" -d postgres -X -w -q -v ON_ERROR_STOP=1 -f -; }
db postgres <<'SETUP'
${initial}
SETUP
db kitstak_billing_dispatch <<'DRAIN' &
SELECT pg_advisory_lock_shared(hashtextextended('kitstak-billing-drain',0));
SELECT pg_advisory_lock(hashtextextended('kitstak-billing-tick',0));
SELECT pg_advisory_lock(703);
SELECT pg_sleep(3);
DRAIN
pid=$!
if db postgres <<'DRAIN_TEST'
${waitFor(703)}
DO $$ BEGIN
 IF pg_try_advisory_lock(hashtextextended('kitstak-billing-tick',0)) THEN RAISE EXCEPTION 'Unfenced tick'; END IF;
END $$;
SET kitstak.billing_fixture='synthetic';
${reverse}
DRAIN_TEST
then exit 15; fi
wait "$pid"
db postgres <<'BIND' &
BEGIN;
INSERT INTO core.stripe_customers VALUES (lpad('200',32,'0')::uuid,'cus_Pending');
SELECT pg_advisory_xact_lock(701);
SELECT pg_sleep(1.5);
COMMIT;
BIND
pid=$!
db kitstak_billing_dispatch <<'OBSERVE'
${waitFor(701)}
${check(pending, 'retry')}
DO $$ BEGIN
 IF kitstak_billing_worker.event_work('hold','${pending}') IS DISTINCT FROM 'held'
 THEN RAISE EXCEPTION 'Deferred event unavailable'; END IF;
END $$;
OBSERVE
wait "$pid"
db postgres <<'QUEUE'
UPDATE kitstak_billing_worker.deferred SET due=now()-interval '1 minute';
QUEUE
db kitstak_billing_dispatch <<'EVENT' &
DO $$ BEGIN
 IF kitstak_billing_worker.event_work('next','null') IS DISTINCT FROM 'evt_Pending'
 THEN RAISE EXCEPTION 'Expected durable retry'; END IF;
 IF kitstak_billing_worker.event_work('next','null') IS NOT NULL
 THEN RAISE EXCEPTION 'Retry consumed twice'; END IF;
END $$;
${check(pending.replace('cus_Pending', 'cus_Other'), 'retry')}
${check(pending.replace('"created":1', '"created":1,"api_version":"different"'), 'retry')}
${check(pending.replace('"created":1', '"created":1,"pending_webhooks":4'), 'bound:00000000-0000-0000-0000-000000000200')}
${check(pending, 'bound:00000000-0000-0000-0000-000000000200')}
SELECT kitstak_billing_worker.event_work('done','${pending}');
BEGIN;
${check(duplicate, 'ignored')}
SELECT pg_advisory_xact_lock(702);
SELECT pg_sleep(1.5);
COMMIT;
EVENT
pid=$!
db kitstak_billing_dispatch <<'REPLAY'
${waitFor(702)}
${check(duplicate, 'duplicate')}
REPLAY
wait "$pid"
db postgres <<'ENDPOINT'
BEGIN;
INSERT INTO kitstak_billing_worker.deferred(id,fingerprint)
 SELECT 'evt_Batch'||i,sha256(convert_to(i::text,'UTF8')) FROM generate_series(1,1000)i;
SET SESSION AUTHORIZATION kitstak_billing_dispatch;
DO $$ BEGIN
 IF kitstak_billing_worker.event_work('hold','${pending}')<>'quarantine'
 THEN RAISE EXCEPTION 'Active capacity exceeded'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
ROLLBACK;
BEGIN;
INSERT INTO kitstak_billing_worker.deferred(id,fingerprint,attempts)
 SELECT 'evt_Batch'||i,sha256(convert_to(i::text,'UTF8')),8 FROM generate_series(1,1000)i;
SET LOCAL ROLE kitstak_billing_dispatch;
RESET ROLE;
SET SESSION AUTHORIZATION kitstak_billing_dispatch;
DO $$ BEGIN
 IF kitstak_billing_worker.event_work('hold','${pending}') IS DISTINCT FROM 'held'
 OR kitstak_billing_worker.event_work('alerts','null') IS DISTINCT FROM '1000'
 OR kitstak_billing_worker.event_work('next','null') IS NOT NULL
 THEN RAISE EXCEPTION 'Queue saturation or attempt budget'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
DO $$ BEGIN
 IF (SELECT count(*) FROM kitstak_billing_worker.deferred)<>1
 OR (SELECT count(*) FROM kitstak_billing_worker.quarantine)<>1000
 THEN RAISE EXCEPTION 'Retired events occupied active slots'; END IF;
END $$;
ROLLBACK;
SET kitstak.billing_fixture='synthetic';
INSERT INTO kitstak_billing_worker.deferred(id,fingerprint,received)
 VALUES('evt_Old',sha256('old'::bytea),clock_timestamp()-interval '25 hours');
SET SESSION AUTHORIZATION kitstak_billing_dispatch;
DO $$ BEGIN IF kitstak_billing_worker.event_work('alerts','null')<>'1' THEN RAISE EXCEPTION 'Missing alert'; END IF; END $$;
RESET SESSION AUTHORIZATION;
SET kitstak.billing_event_id='evt_Old';
SET kitstak.billing_ticket='QA-123';
${control}
DO $$ BEGIN IF NOT EXISTS (SELECT FROM kitstak_billing_worker.quarantine WHERE id='evt_Old' AND ticket='QA-123' AND acknowledged_by='postgres' AND reason='expired') THEN RAISE EXCEPTION 'Missing acknowledgement'; END IF; END $$;
SET SESSION AUTHORIZATION kitstak_billing_dispatch;
DO $$ BEGIN IF kitstak_billing_worker.event_work('alerts','null')<>'0' THEN RAISE EXCEPTION 'Stale alert'; END IF; END $$;
RESET SESSION AUTHORIZATION;
INSERT INTO core.billing_events(id,type,payload,org_id,gateway,status) VALUES
 ('evt_Pending','invoice.paid','${pending}',lpad('200',32,'0')::uuid,'stripe','processed'),
 ('evt_Failed','invoice.paid','${pending.replace('evt_Pending', 'evt_Failed')}',lpad('200',32,'0')::uuid,'stripe','failed');
ENDPOINT
db kitstak_portal <<'SCOPED'
BEGIN;
DO $$ BEGIN
  IF EXISTS(SELECT FROM core.billing_events) THEN RAISE EXCEPTION 'Unscoped ledger'; END IF;
  PERFORM set_config('core.org_id',lpad('200',32,'0'),true);
  IF (SELECT count(*) FROM core.billing_events)<>2 THEN RAISE EXCEPTION 'Own ledger'; END IF;
  BEGIN
    INSERT INTO core.billing_events(id,type,payload,status) VALUES ('evt_Invalid','invoice.paid','{}','ignored');
    RAISE EXCEPTION 'Unbound journal write permitted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM 1 FROM core.stripe_customers WHERE org_id=lpad('200',32,'0')::uuid
    AND stripe_customer_id='cus_Pending' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Binding lost'; END IF;
  UPDATE core.billing_events SET attempts=attempts+1 WHERE id='evt_Failed' AND status='failed';
  IF NOT FOUND THEN RAISE EXCEPTION 'Scoped retry write'; END IF;
END $$;
COMMIT;
DO $$ BEGIN
 IF EXISTS (SELECT FROM core.billing_events) THEN RAISE EXCEPTION 'Leaked transaction scope'; END IF;
END $$;
SCOPED
db postgres <<'COMPLETE'
SET SESSION AUTHORIZATION kitstak_billing_dispatch;
${check(pending.replace('evt_Pending', 'evt_Failed'), 'bound:00000000-0000-0000-0000-000000000200')}
RESET ROLE;
RESET SESSION AUTHORIZATION;
UPDATE core.stripe_customers SET org_id=lpad('199',32,'0')::uuid WHERE stripe_customer_id='cus_Pending';
SET SESSION AUTHORIZATION kitstak_billing_dispatch;
${check(pending, 'duplicate')}
${check(pending.replace('evt_Pending', 'evt_Failed'), 'retry')}
RESET ROLE;
RESET SESSION AUTHORIZATION;
COMPLETE
if db postgres <<'NO_APPROVAL'
SET kitstak.billing_fixture='synthetic';
${remove}
NO_APPROVAL
then exit 12; fi
if db postgres <<'ACTIVE_LEASE'
SET kitstak.billing_fixture='synthetic';
UPDATE kitstak_billing_worker.progress SET holder=gen_random_uuid(),lease_until=clock_timestamp()+interval '1 hour';
${reverse}
ACTIVE_LEASE
then exit 13; fi
db postgres <<'SUSPEND'
SET kitstak.billing_fixture='synthetic';
UPDATE kitstak_billing_worker.progress SET holder=NULL,lease_until='-infinity';
${choose('paused')}
${choose('legacy')}
DO $$ BEGIN IF NOT EXISTS(SELECT FROM kitstak_billing_worker.progress WHERE consumer='legacy') THEN RAISE EXCEPTION 'Fallback failed'; END IF; END $$;
${choose('paused')}
${reverse}
${reverse}
DO $$ BEGIN
 IF has_schema_privilege('kitstak_billing_dispatch','kitstak_billing_worker','USAGE') OR
  (SELECT last_id FROM kitstak_billing_worker.progress) IS DISTINCT FROM lpad('1',32,'0')::uuid
  THEN RAISE EXCEPTION 'Suspension changed progress or retained access'; END IF;
END $$;
SUSPEND
if db postgres <<'NO_RESUME'
SET kitstak.billing_fixture='synthetic';
${install}
NO_RESUME
then exit 14; fi
db postgres <<'FINISH'
${finish}
FINISH
`;
const image = 'postgres@sha256:2c8b5bd9fc09bfde001dd6a6f7cd19294a20be098d555b64c945a1de8a233a49';
assert.ok(['linux', 'win32'].includes(process.platform));
const result = spawnSync(
  'docker',
  [
    '--host',
    process.platform === 'win32'
      ? 'npipe:////./pipe/dockerDesktopLinuxEngine'
      : 'unix:///var/run/docker.sock',
    'run',
    '--pull=never',
    '--rm',
    '-i',
    '--network=none',
    '--read-only',
    '--user=999:999',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--log-driver=none',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,nodev,size=512m,mode=1777',
    '--tmpfs',
    '/var/lib/postgresql/data:rw,noexec,nosuid,nodev,size=512m,mode=0700,uid=999,gid=999',
    '--entrypoint',
    'sh',
    image,
    '-se',
  ],
  { input: run.replaceAll('\r\n', '\n'), encoding: 'utf8', timeout: 90000 },
);
assert.equal(result.status, 0, result.stderr?.slice(-1000));
assert.deepEqual(
  Array.from(result.stderr.matchAll(/ERROR:\s+(.*)/g), (m) => m[1]),
  [
    'Billing work in flight',
    'Explicit suspension required',
    'Approval and inactive billing dispatcher required',
    'Reconcile the suspended cursor before resuming',
  ],
);
assert.deepEqual(
  Array.from(result.stderr.matchAll(/NOTICE:\s+Billing dispatcher (.*)/g), (m) => m[1]),
  [
    'already inactive',
    'installed',
    'pristine removal',
    'already inactive',
    'installed',
    'verified unchanged',
    'suspended',
    'already inactive',
    'resumed',
    'suspended',
  ],
);
console.log(
  'PASS 201 keys, retry and wrap, expired/competing leases, sibling denial, concurrent binding and replay, scoped journal, drift guards, suspension and resume',
);
