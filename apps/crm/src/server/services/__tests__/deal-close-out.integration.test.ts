/**
 * Moving a deal to Won through the item service (fix F-12), against the dev Postgres: the deal
 * goes to 100% close probability, its forecast becomes its full value, and it moves to the
 * "Closed won" group. Throwaway org, removed afterwards. Skipped with no database.
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = await databaseAvailable();

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

describe.skipIf(!available)('a won deal leaves the pipeline (integration)', async () => {
  const { createWorkspace } = await import('../workspaces');
  const { createBoard, getBoardPayload } = await import('../boards');
  const { createItem, updateItem } = await import('../items');

  const { workflowWon } = await import('../deal-won');
  it.each([
    ['Won', false, false],
    ['Review', undefined, false],
    ['Lost', true, false],
    ['Won', true, true],
  ] as const)('checks workflow eligibility for %s with done=%s', (name, isDone, expected) => {
    expect(workflowWon({ labels: [{ id: 'won', name, isDone }] }, { labelId: 'won' })).toBe(expected);
  });

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let boardId: string;
  let groupByTitle: Map<string, string>;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fixture = await createTestOrgs([{ key: 'closeout', users: { owner: 'owner' } }]);
    org = fixture.orgs.closeout as TestOrg;
    const owner = await ctxFor(org, 'owner');
    const workspace = await createWorkspace(owner, { name: 'Sales', color: 'blue', kind: 'open' });
    boardId = (
      await createBoard(owner, {
        workspaceId: workspace.id,
        name: 'Deals',
        templateId: 'crm-deals',
        privacy: 'main',
        withSampleData: false,
      })
    ).id;
    const payload = await getBoardPayload(owner, boardId, { limit: 50 });
    groupByTitle = new Map(payload.groups.map((group) => [group.title, group.id]));
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await fixture?.cleanup();
  });

  it('goes to 100%, forecasts its full value and moves to Closed won', async () => {
    const owner = await ctxFor(org, 'owner');
    const deal = await createItem(owner, boardId, {
      name: 'Glow Co. fulfillment',
      groupId: groupByTitle.get('This quarter'),
    });
    await updateItem(owner, deal.id, {
      values: {
        stage: { labelId: 'negotiation' },
        probability: 80,
        deal_value: { amount: 22_018, currency: 'USD' },
      },
    });
    const won = await updateItem(owner, deal.id, { values: { stage: { labelId: 'won' } } });
    expect(won.values.probability).toBe(100);
    expect(won.computed.forecast).toEqual({ result: 22_018 });
    expect(won.groupId).toBe(groupByTitle.get('Closed won'));
  });

  it('publishes a won transition once, in the same transaction as the CRM edit', async () => {
    const owner = await ctxFor(org, 'owner');
    const deal = await createItem(owner, boardId, { name: 'Native workflow' });
    const won = { values: { stage: { labelId: 'won' } } };
    const lost = { values: { stage: { labelId: 'lost' } } };
    const receipts = async (db: typeof owner.db) =>
      (
        await db.execute(sql`select e.id, e.body->'payload' as payload,
        array_agg(d.consumer order by d.consumer) as destinations
        from core.event_outbox e join core.event_deliveries d on d.event_id=e.id and d.org_id=e.org_id
        where e.org_id=${org.orgId} and e.kind='deal.won.v1' and e.entity_id=${deal.id} group by e.id`)
      ).rows;
    const previous = process.env.KITSTAK_DEAL_WON_PREVIEW_ORG;
    try {
      process.env.KITSTAK_DEAL_WON_PREVIEW_ORG = crypto.randomUUID();
      await updateItem(owner, deal.id, won);
      expect(await receipts(owner.db)).toHaveLength(0);
      process.env.KITSTAK_DEAL_WON_PREVIEW_ORG = org.orgId;
      await updateItem(owner, deal.id, lost);
      expect(await receipts(owner.db)).toHaveLength(0);
      await expect(
        owner.db.transaction(async (db) => {
          await updateItem({ ...owner, db }, deal.id, won);
          expect(await receipts(db)).toHaveLength(1);
          throw new Error('rollback CRM edit');
        }),
      ).rejects.toThrow('rollback CRM edit');
      expect(await receipts(owner.db)).toHaveLength(0);
      const { requireItem } = await import('../access');
      const { loadBoardColumns } = await import('../item-reads');
      const { persistItemChanges } = await import('../item-values');
      const stale = await requireItem(owner, deal.id, 'write');
      const columns = await loadBoardColumns(owner, boardId);
      await Promise.all([updateItem(owner, deal.id, won), updateItem(owner, deal.id, won)]);
      const merged = await owner.db.transaction((db) =>
        persistItemChanges({ ...owner, db }, stale.item, stale.board, columns, { probability: 95 }),
      );
      expect(merged.row.values.stage).toEqual({ labelId: 'won' });
      expect(await receipts(owner.db)).toEqual([
        {
          id: expect.any(String),
          payload: { dealId: deal.id, boardId, customerId: null },
          destinations: ['projects', 'wms'],
        },
      ]);
      await updateItem(owner, deal.id, lost);
      await updateItem(owner, deal.id, won);
      expect(await receipts(owner.db)).toHaveLength(2);
    } finally {
      if (previous === undefined) delete process.env.KITSTAK_DEAL_WON_PREVIEW_ORG;
      else process.env.KITSTAK_DEAL_WON_PREVIEW_ORG = previous;
    }
  });

  it('a lost deal goes to 0% and to Closed lost', async () => {
    const owner = await ctxFor(org, 'owner');
    const deal = await createItem(owner, boardId, {
      name: 'Lost one',
      groupId: groupByTitle.get('This quarter'),
    });
    await updateItem(owner, deal.id, { values: { probability: 60 } });
    const lost = await updateItem(owner, deal.id, { values: { stage: { labelId: 'lost' } } });
    expect(lost.values.probability).toBe(0);
    expect(lost.groupId).toBe(groupByTitle.get('Closed lost'));
  });
});
