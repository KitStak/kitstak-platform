/**
 * F-200: what the plain ledger role may write in `core.event_deliveries`. It settles the receipts
 * other apps address to Ledger and addresses its own two events to Pulse. It cannot add a
 * receipt addressed to Ledger, of any kind, or one for another app or workspace. The deliveries
 * themselves are proved in `bill-delivery`, `quote-delivery`, `program-invoices` and
 * `invoice-events.db.test.ts`.
 * Skipped with no database.
 */
import { randomUUID } from 'node:crypto';
import { emitBridgeEvent } from '@kitstak/pulse-bridge';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { dbGuardRefusals, withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const SIGNAL = 'ledger_document.changed.v1';

describe.skipIf(!ready)('delivery receipts under the ledger role', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;

  beforeAll(async () => {
    org = await createTestOrg('ledger-receipts');
    other = await createTestOrg('ledger-receipts-b');
    await org.query(
      "insert into core.entitlements(id,org_id,module,status,source) values($1,$2,'pulse','active','manual')",
      [randomUUID(), org.orgId],
    );
  });
  afterAll(async () => {
    for (const each of [org, other]) {
      await each?.query('delete from core.event_outbox where org_id = $1', [each.orgId]);
      await each?.destroy();
    }
  });

  /** An event as another app leaves it, written by the owner, with a receipt when `consumer` is given. */
  const event = async (at: TestOrg, source: string, kind: string, consumer?: string) => {
    const id = randomUUID();
    await at.query(
      "insert into core.event_outbox(id,org_id,kind,source,entity_id,body) values($1,$2,$3,$4,'record','{}')",
      [id, at.orgId, kind, source],
    );
    if (consumer)
      await at.query('insert into core.event_deliveries(org_id,event_id,consumer) values($1,$2,$3)', [
        at.orgId,
        id,
        consumer,
      ]);
    return id;
  };
  const deliver = (target: TestOrg, id: string, consumer: string) =>
    withOrg(org.orgId, () =>
      db.execute(sql`insert into core.event_deliveries(org_id,event_id,consumer)
                     values(${target.orgId}::uuid,${id}::uuid,${consumer})`),
    );
  const consumersOf = (id: string) =>
    org.query<{ consumer: string; done: boolean }>(
      'select consumer, processed_at is not null as done from core.event_deliveries where event_id = $1',
      [id],
    );

  it('refuses every receipt but its own events addressed to Pulse', async () => {
    const bill = await event(org, 'wms', 'warehouse_bill.sent.v1');
    const quote = await event(org, 'crm', 'quote.approved.v1');
    const feed = await event(org, 'projects', 'projects_feed.invalidated.v1');
    const unread = await event(org, 'crew', 'time_entry.approved.v1');
    const own = await event(org, 'ledger', SIGNAL);
    const paid = await event(org, 'ledger', 'invoice.paid.v1');
    const foreign = await event(other, 'ledger', SIGNAL);
    const refused: [TestOrg, string, string][] = [
      // Addressed to Ledger: the kinds it reads, a kind it does not, and its own events.
      [org, bill, 'ledger'],
      [org, quote, 'ledger'],
      [org, feed, 'ledger'],
      [org, unread, 'ledger'],
      [org, own, 'ledger'],
      [org, paid, 'ledger'],
      // Addressed to Pulse: an event of another app. Addressed to any other app: its own signal.
      [org, bill, 'pulse'],
      [org, own, 'crm'],
      // Another workspace, for either app.
      [other, foreign, 'pulse'],
      [other, foreign, 'ledger'],
    ];
    for (const [target, id, consumer] of refused) {
      const error = await deliver(target, id, consumer).then(
        () => null,
        (cause: unknown) => cause as { cause?: { code?: string; message?: string } },
      );
      expect(error?.cause, `${consumer} ${id}`).toMatchObject({
        code: '42501',
        message: expect.stringContaining('row-level security policy'),
      });
      expect(await consumersOf(id)).toEqual([]);
    }
    // These refusals are the point of this test; any other one still fails the file.
    expect(dbGuardRefusals(true)).toHaveLength(refused.length);
  });

  it('still addresses its own document signal to Pulse', async () => {
    const target = randomUUID();
    const result = await withOrg(org.orgId, () =>
      db.transaction((tx) =>
        emitBridgeEvent(
          tx as unknown as Parameters<typeof emitBridgeEvent>[0],
          { orgId: org.orgId },
          { kind: 'ledger_doc_changed', targetId: target },
        ),
      ),
    );
    expect(result).toEqual({ queued: true });
    expect(
      await org.query(
        `select e.kind, d.consumer from core.event_outbox e join core.event_deliveries d on d.event_id = e.id
          where e.org_id = $1 and e.entity_id = $2`,
        [org.orgId, target],
      ),
    ).toEqual([{ kind: SIGNAL, consumer: 'pulse' }]);
  });

  it('reads and settles only the receipts addressed to Ledger in its workspace', async () => {
    const mine = await event(org, 'wms', 'warehouse_bill.sent.v1', 'ledger');
    const pulse = await event(org, 'wms', 'wms_feed.invalidated.v1', 'pulse');
    const foreign = await event(other, 'wms', 'warehouse_bill.sent.v1', 'ledger');
    const ids = sql`(${mine}::uuid,${pulse}::uuid,${foreign}::uuid)`;
    const seen = await withOrg(org.orgId, () =>
      db.execute(sql`select event_id::text as id from core.event_deliveries where event_id in ${ids}`),
    );
    expect(seen.rows).toEqual([{ id: mine }]);
    const settled = await withOrg(org.orgId, () =>
      db.execute(sql`update core.event_deliveries set processed_at = now() where event_id in ${ids}
                     returning event_id::text as id`),
    );
    expect(settled.rows).toEqual([{ id: mine }]);
    expect(await consumersOf(pulse)).toEqual([{ consumer: 'pulse', done: false }]);
    expect(await consumersOf(foreign)).toEqual([{ consumer: 'ledger', done: false }]);
  });
});
