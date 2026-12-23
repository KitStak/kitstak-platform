/**
 * Recovery after a lost worker (DATA-07). The lease on an outbox delivery is the row lock its
 * transaction holds, so a worker that dies takes its lease and its half done work with it: the
 * database ends the transaction, the effect it wrote is gone, the receipt is untouched, and the
 * next worker runs the event once. Here the worker is killed for real, by ending its database
 * session while its handler is running. Needs a database.
 */
import { randomUUID } from 'node:crypto';
import { workflowContracts } from '@kitstak/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { deliverWorkflow } from '../src';

const kind = 'shipment.confirmed.v1';
const yes = async () => true;
const org = randomUUID();
const order = randomUUID();
const control = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const sessions: Client[] = [];
/** One worker: its own database session, as a serverless instance has. */
const worker = async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  // A session the test ends on purpose reports its loss here.
  client.on('error', () => undefined);
  await client.connect();
  sessions.push(client);
  return drizzle(client);
};
const one = async <T>(text: string, values: unknown[] = []) =>
  (await control.query(text, values)).rows[0] as T;
/** The stored effect: one mark on the workspace per committed handler run. */
const effects = async () => (await one<{ n: number }>(effectCount, [org])).n;
const effectCount = `select length(name) - length(replace(name, '+', '')) as n from core.organization where id=$1`;
const receipt = () =>
  one<{ closed: boolean; attempts: number; parked: boolean }>(
    `select processed_at is not null closed, attempts, parked_at is not null parked
       from core.event_deliveries where org_id=$1 and consumer='pulse'`,
    [org],
  );

const database = Boolean(process.env.DATABASE_URL || process.env.REQUIRE_DB);
beforeAll(async () => {
  if (!database) return;
  const eventId = randomUUID();
  const body = workflowContracts[kind].schema.parse({
    type: kind,
    source: 'wms',
    eventId,
    tenantId: org,
    actorId: null,
    entityType: 'shipment',
    entityId: order,
    entityVersion: 1,
    occurredAt: '2026-12-22T00:00:00Z',
    payload: {
      shipmentOrderId: order,
      customerId: randomUUID(),
      shippedAt: '2026-12-22T00:00:00Z',
      carrier: null,
      tracking: null,
      units: 1,
      labelCostCents: null,
      currency: 'USD',
    },
  });
  await control.query(
    `insert into core.organization(id,name,slug,created_at) values($1,'Lost worker QA',$2,now())`,
    [org, 'lost-worker-' + org],
  );
  await control.query(
    `insert into core.event_outbox(id,org_id,source,kind,entity_id,body) values($1,$2,'wms',$3,$4,$5::jsonb)`,
    [eventId, org, kind, order, JSON.stringify(body)],
  );
  await control.query(`insert into core.event_deliveries(org_id,event_id,consumer) values($1,$2,'pulse')`, [
    org,
    eventId,
  ]);
});
afterAll(async () => {
  if (database) await control.query('delete from core.organization where id=$1', [org]);
  await Promise.all([control, ...sessions].map((session) => session.end().catch(() => undefined)));
});

it.skipIf(!database)(
  'a worker killed mid delivery loses its lease and its work, and the next worker delivers once',
  async () => {
    let pid = 0;
    let entered: () => void = () => undefined;
    const inHandler = new Promise<void>((resolve) => (entered = resolve));
    // Worker one takes the delivery, writes its effect and then hangs with the lease held.
    const lost = deliverWorkflow(await worker(), org, kind, 'pulse', yes, async (tx) => {
      const session = await tx.execute(sql`select pg_backend_pid() as pid`);
      pid = Number((session as unknown as { rows: { pid: number }[] }).rows[0]!.pid);
      await tx.execute(sql`update core.organization set name = name || '+' where id=${org}::uuid`);
      entered();
      await tx.execute(sql`select pg_sleep(120)`);
    }).then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
    await inHandler;

    // While it holds the lease no other worker can take the delivery, and nothing it wrote shows.
    const waiting = await worker();
    expect(await deliverWorkflow(waiting, org, kind, 'pulse', yes, async () => undefined)).toBe('empty');
    expect(await effects()).toBe(0);

    // The worker dies: its database session ends without a commit or a rollback from the app.
    expect((await one<{ ended: boolean }>('select pg_terminate_backend($1) as ended', [pid])).ended).toBe(
      true,
    );
    expect(await lost).toHaveProperty('error');

    // Its effect is gone and the receipt is as it was: not closed, no try counted, not parked.
    expect(await effects()).toBe(0);
    expect(await receipt()).toEqual({ closed: false, attempts: 0, parked: false });

    // The next worker takes over at once and runs the event once.
    const handled: string[] = [];
    const takeover = await worker();
    const run = () =>
      deliverWorkflow(takeover, org, kind, 'pulse', yes, async (tx, event) => {
        handled.push(event.eventId);
        await tx.execute(sql`update core.organization set name = name || '+' where id=${org}::uuid`);
      });
    expect(await run()).toBe('delivered');
    expect(await run()).toBe('empty');
    expect(handled).toHaveLength(1);
    expect(await effects()).toBe(1);
    expect(await receipt()).toEqual({ closed: true, attempts: 0, parked: false });
  },
  60_000,
);
