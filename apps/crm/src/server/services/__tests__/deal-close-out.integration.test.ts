/**
 * Moving a deal to Won through the item service (fix F-12), against the dev Postgres: the deal
 * goes to 100% close probability, its forecast becomes its full value, and it moves to the
 * "Closed won" group. Throwaway org, removed afterwards. Skipped with no database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = await databaseAvailable();

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

describe.skipIf(!available)('a won deal leaves the pipeline (integration)', async () => {
  const { createWorkspace } = await import('../workspaces');
  const { createBoard, getBoardPayload } = await import('../boards');
  const { createItem, updateItem } = await import('../items');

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
