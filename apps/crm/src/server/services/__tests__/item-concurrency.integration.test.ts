/**
 * Concurrent writers of one item (DB-08), against the dev Postgres. An item's fields live in one
 * `values` jsonb that is written whole, so every writer locks the row before it reads the values
 * it changes: two edits of different columns both land, and a deal closes once however many
 * requests mark it won. Each case runs several rounds because the race needs both requests to
 * read before either writes. Throwaway org, removed afterwards. Skipped with no database.
 */
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = await databaseAvailable();

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const ROUNDS = 20;

describe.skipIf(!available)('concurrent writers of one item (integration)', async () => {
  const { db } = await import('@/server/db');
  const { activityLog, items } = await import('@/server/db/schema');
  const { createWorkspace } = await import('../workspaces');
  const { createBoard, getBoardPayload } = await import('../boards');
  const { createItem, moveItem, setCellValue, updateItem } = await import('../items');
  const { bulkItems } = await import('../items-bulk');

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let boardId: string;
  let groupByTitle: Map<string, string>;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fixture = await createTestOrgs([{ key: 'concurrency', users: { owner: 'owner', rep: 'member' } }]);
    org = fixture.orgs.concurrency as TestOrg;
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

  async function storedItem(itemId: string) {
    const [row] = await db
      .select()
      .from(items)
      .where(and(eq(items.id, itemId), eq(items.orgId, org.orgId)));
    if (!row) throw new Error('item not found');
    return row;
  }

  async function activityOf(itemId: string) {
    return db
      .select({ action: activityLog.action, columnKey: activityLog.columnKey, after: activityLog.after })
      .from(activityLog)
      .where(and(eq(activityLog.itemId, itemId), eq(activityLog.orgId, org.orgId)));
  }

  it('keeps both edits when two people change different columns of one deal', async () => {
    const owner = await ctxFor(org, 'owner');
    const rep = await ctxFor(org, 'rep');
    const deal = await createItem(owner, boardId, {
      name: 'Two editors',
      groupId: groupByTitle.get('This quarter'),
    });
    for (let round = 1; round <= ROUNDS; round += 1) {
      await Promise.all([
        setCellValue(owner, deal.id, {
          columnKey: 'deal_value',
          value: { amount: 1_000 + round, currency: 'USD' },
        }),
        setCellValue(rep, deal.id, { columnKey: 'probability', value: round }),
      ]);
      const stored = await storedItem(deal.id);
      expect(stored.values.deal_value, `round ${round}`).toMatchObject({ amount: 1_000 + round });
      expect(stored.values.probability, `round ${round}`).toBe(round);
    }
  });

  it('closes a deal once when two requests mark it won at the same time', async () => {
    const owner = await ctxFor(org, 'owner');
    const rep = await ctxFor(org, 'rep');
    for (let round = 1; round <= ROUNDS; round += 1) {
      const deal = await createItem(owner, boardId, {
        name: `Double won ${round}`,
        groupId: groupByTitle.get('This quarter'),
        values: { stage: { labelId: 'negotiation' }, probability: 80 },
      });
      const [first, second] = await Promise.all([
        updateItem(owner, deal.id, { values: { stage: { labelId: 'won' } } }),
        updateItem(rep, deal.id, { values: { stage: { labelId: 'won' } } }),
      ]);
      for (const result of [first, second]) {
        expect(result.values.stage).toEqual({ labelId: 'won' });
        expect(result.values.probability).toBe(100);
        expect(result.groupId).toBe(groupByTitle.get('Closed won'));
      }
      // One stage change, one probability change and one move were recorded: the second request
      // found the deal already won, changed nothing and emitted no event.
      const activity = await activityOf(deal.id);
      const changes = activity.filter((row) => row.action === 'item.value_changed');
      expect(
        changes.filter((row) => row.columnKey === 'stage'),
        `round ${round}`,
      ).toHaveLength(1);
      expect(
        changes.filter((row) => row.columnKey === 'probability'),
        `round ${round}`,
      ).toHaveLength(1);
      expect(
        activity.filter((row) => row.action === 'item.moved'),
        `round ${round}`,
      ).toHaveLength(1);
    }
  });

  it('keeps a cell edit made while the deal is being moved', async () => {
    const owner = await ctxFor(org, 'owner');
    const rep = await ctxFor(org, 'rep');
    const groupIds = [groupByTitle.get('This quarter'), groupByTitle.get('Closed lost')] as string[];
    const deal = await createItem(owner, boardId, { name: 'Moved and edited', groupId: groupIds[0] });
    for (let round = 1; round <= ROUNDS; round += 1) {
      const groupId = groupIds[round % 2] as string;
      await Promise.all([
        moveItem(owner, deal.id, { groupId }),
        setCellValue(rep, deal.id, { columnKey: 'probability', value: round }),
      ]);
      const stored = await storedItem(deal.id);
      expect(stored.groupId, `round ${round}`).toBe(groupId);
      expect(stored.values.probability, `round ${round}`).toBe(round);
    }
  });

  it('keeps a cell edit made during a bulk edit of another column', async () => {
    const owner = await ctxFor(org, 'owner');
    const rep = await ctxFor(org, 'rep');
    const groupId = groupByTitle.get('This quarter');
    const deal = await createItem(owner, boardId, { name: 'Bulk and cell', groupId });
    const other = await createItem(owner, boardId, { name: 'Bulk only', groupId });
    for (let round = 1; round <= ROUNDS; round += 1) {
      await Promise.all([
        bulkItems(owner, {
          action: 'update',
          itemIds: [other.id, deal.id],
          values: { probability: round },
        }),
        setCellValue(rep, deal.id, {
          columnKey: 'deal_value',
          value: { amount: 2_000 + round, currency: 'USD' },
        }),
      ]);
      const stored = await storedItem(deal.id);
      expect(stored.values.probability, `round ${round}`).toBe(round);
      expect(stored.values.deal_value, `round ${round}`).toMatchObject({ amount: 2_000 + round });
      expect((await storedItem(other.id)).values.probability, `round ${round}`).toBe(round);
    }
  });
});
