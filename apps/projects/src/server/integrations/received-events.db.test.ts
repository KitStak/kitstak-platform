/**
 * `inventory.received.v1` from the warehouse (EVT-06) against the live database: Projects answers
 * it with the warehouse recipes, the run the warehouse feed starts, which claims a purchase order
 * once. One run answers a burst, a run that fails keeps the event for the next drain, and the
 * cron finds a workspace by this kind. Skipped when no database answers.
 */
import { randomUUID } from 'node:crypto';
import { publishFact } from '@kitstak/events';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '@/server/domain/_shared';

const ready = await databaseReady(['pm.projects', 'core.organization', 'core.event_outbox']);

describe.skipIf(!ready)('inventory.received.v1 reaches Projects', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let drain: typeof import('./events').drainIntegrationEvents;
  let recipes: typeof import('./record-triggers');

  beforeAll(async () => {
    ({ drainIntegrationEvents: drain } = await import('./events'));
    recipes = await import('./record-triggers');
    org = await createTestOrg('pm-received');
    owner = await org.member('owner', 'Receiving Owner');
    await org.query(
      "insert into core.entitlements(org_id,module,status,source) values ($1,'projects','active','manual') on conflict do nothing",
      [org.orgId],
    );
  }, 60_000);
  afterAll(async () => {
    await org?.query('delete from core.event_outbox where org_id = $1', [org.orgId]);
    await org?.destroy();
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    await org.query('delete from core.event_outbox where org_id = $1', [org.orgId]);
  });

  /** The warehouse side: what a receive writes in its own transaction. */
  const receive = async () => {
    const { db } = await import('@/server/db');
    const receipt = randomUUID();
    expect(
      await publishFact(db, org.orgId, 'inventory.received.v1', {
        actorId: null,
        entityId: receipt,
        entityVersion: 2,
        payload: {
          receiptId: receipt,
          purchaseOrderId: randomUUID(),
          customerId: randomUUID(),
          lines: [{ itemId: 'item-1', expected: 10, received: 7, damaged: 1 }],
          receivedAt: '2026-12-22T15:00:00.000Z',
        },
      }),
    ).toBe('published');
  };
  const receipts = () =>
    org.query<{ closed: boolean; attempts: number; reason: string | null }>(
      `select d.processed_at is not null as closed, d.attempts, d.reason
         from core.event_deliveries d join core.event_outbox e on (e.org_id,e.id)=(d.org_id,d.event_id)
        where d.org_id=$1 and d.consumer='projects' and e.kind='inventory.received.v1' order by e.sequence_no`,
      [org.orgId],
    );

  it('one recipe run answers a burst, and a second drain runs nothing', async () => {
    const run = vi.spyOn(recipes, 'runRecordTriggers').mockResolvedValue(0);
    await receive();
    await receive();
    expect(await drain(owner, { force: true })).toBe(1);
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0]![0]).toMatchObject({ orgId: org.orgId });
    expect(run.mock.calls[0]![1]).toEqual({ force: true, delivery: true, wmsDelivery: true });
    expect(await receipts()).toEqual([
      { closed: true, attempts: 0, reason: null },
      { closed: true, attempts: 0, reason: null },
    ]);
    expect(await drain(owner, { force: true })).toBe(0);
    expect(run).toHaveBeenCalledOnce();
  });

  it('a recipe run that fails keeps the event for the next drain', async () => {
    const run = vi.spyOn(recipes, 'runRecordTriggers').mockRejectedValueOnce(new Error('Warehouse busy'));
    await receive();
    expect(await drain(owner, { force: true })).toBe(0);
    expect(await receipts()).toEqual([{ closed: false, attempts: 1, reason: 'handler_failed' }]);
    await org.query('update core.event_deliveries set available_at=now() where org_id=$1', [org.orgId]);
    run.mockResolvedValue(0);
    expect(await drain(owner, { force: true })).toBe(1);
    expect((await receipts())[0]).toMatchObject({ closed: true, reason: null });
  });

  it('the cron lookup wakes Projects for this kind', async () => {
    const [fn] = await org.query<{ body: string }>(
      "select pg_get_functiondef('core.pending_signal_orgs(text,uuid,integer)'::regprocedure) as body",
    );
    expect(fn?.body).toContain("'inventory.received.v1'");
  });
});
