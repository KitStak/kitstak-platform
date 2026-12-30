/**
 * Concurrent writers of one item (DB-08), against the dev Postgres. An item's fields live in one
 * `values` jsonb that is written whole, so every writer locks the row before it reads the values
 * it changes: two edits of different columns both land, and a deal closes once however many
 * requests mark it won. Each case runs several rounds because the race needs both requests to
 * read before either writes. Throwaway org, removed afterwards. Skipped with no database.
 */
import { and, eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = await databaseAvailable();

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const ROUNDS = 20;

describe.skipIf(!available)('concurrent writers of one item (integration)', async () => {
  const { db } = await import('@/server/db');
  const { activityLog, groups, items } = await import('@/server/db/schema');
  const { createWorkspace } = await import('../workspaces');
  const { createBoard, duplicateBoard, getBoardPayload } = await import('../boards');
  const { changeItemLifecycle, createItem, duplicateItem, moveItem, setCellValue, updateItem } =
    await import('../items');
  const { bulkItems } = await import('../items-bulk');
  const { runImportBatch } = await import('../import-export-batch');
  const { undoImport } = await import('../import-export-import');
  const { createColumn, updateColumn } = await import('../columns');
  const { requireItem } = await import('../access');
  const { inTransaction } = await import('../context');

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

  /**
   * Another request that has changed `probability` on the item and not committed yet. The writer
   * under test starts while it holds the row, and it commits a moment later. A writer that read
   * the row before taking the lock would write the old probability back.
   */
  async function whileAnotherRequestSetsProbability<T>(
    itemId: string,
    probability: number,
    writer: () => Promise<T>,
  ): Promise<T> {
    const other = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await other.connect();
    try {
      await other.query('begin');
      await other.query(
        `update crm.items set "values" = jsonb_set("values", '{probability}', $2::jsonb) where id = $1`,
        [itemId, String(probability)],
      );
      const pending = writer();
      await new Promise((resolve) => setTimeout(resolve, 400));
      await other.query('commit');
      return await pending;
    } finally {
      await other.end();
    }
  }

  /** Starts `writer` while another request has run `statements` and not committed them yet. */
  async function whileAnotherRequestRuns<T>(
    statements: readonly (readonly [text: string, values: readonly unknown[]])[],
    writer: () => Promise<T>,
  ): Promise<T> {
    const other = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await other.connect();
    try {
      await other.query('begin');
      for (const [text, values] of statements) await other.query(text, [...values]);
      const pending = writer();
      await new Promise((resolve) => setTimeout(resolve, 400));
      await other.query('commit');
      return await pending;
    } finally {
      await other.end();
    }
  }

  const stateOf = (row: { archivedAt: Date | null; deletedAt: Date | null }) =>
    row.deletedAt ? 'deleted' : row.archivedAt ? 'archived' : 'live';

  it.each(['archive', 'delete'] as const)(
    '%s takes a subitem along that is being added (F-204)',
    async (action) => {
      const owner = await ctxFor(org, 'owner');
      const parent = await createItem(owner, boardId, { name: `Parent to ${action}` });
      const name = `Added during ${action}`;
      await whileAnotherRequestRuns(
        [
          ['select id from crm.items where id = $1 for no key update', [parent.id]],
          [
            `insert into crm.items (org_id, board_id, group_id, parent_item_id, name, position)
           select org_id, board_id, group_id, id, $2, 'a0' from crm.items where id = $1`,
            [parent.id, name],
          ],
        ],
        () => changeItemLifecycle(owner, parent.id, action),
      );
      const [subitem] = await db.select().from(items).where(eq(items.parentItemId, parent.id));
      expect(subitem?.name).toBe(name);
      expect(stateOf(subitem!)).toBe(stateOf(await storedItem(parent.id)));
      expect(stateOf(subitem!)).not.toBe('live');
    },
  );

  it('puts a subitem away that is added while its parent is being archived (F-204)', async () => {
    const owner = await ctxFor(org, 'owner');
    const parent = await createItem(owner, boardId, { name: 'Being archived' });
    const added = await whileAnotherRequestRuns(
      [['update crm.items set archived_at = now() where id = $1', [parent.id]]],
      () => createItem(owner, boardId, { name: 'Late subitem', parentItemId: parent.id }),
    );
    expect(stateOf(await storedItem(added.id))).toBe('archived');
    await changeItemLifecycle(owner, parent.id, 'restore');
    expect(stateOf(await storedItem(added.id))).toBe('live');
  });

  it('restores an item in the group it was just moved to (F-204)', async () => {
    const owner = await ctxFor(org, 'owner');
    const closed = groupByTitle.get('Closed lost') as string;
    const [gone] = await db
      .insert(groups)
      .values({ orgId: org.orgId, boardId, title: 'Old group', position: 'zz', archivedAt: new Date() })
      .returning();
    const item = await createItem(owner, boardId, { name: 'Moved, then restored', groupId: gone!.id });
    await changeItemLifecycle(owner, item.id, 'archive');
    await whileAnotherRequestRuns(
      [['update crm.items set group_id = $2 where id = $1', [item.id, closed]]],
      () => changeItemLifecycle(owner, item.id, 'restore'),
    );
    const stored = await storedItem(item.id);
    expect(stateOf(stored)).toBe('live');
    expect(stored.groupId).toBe(closed);
  });

  it('leaves an archived subitem out of a copy of its item (F-204)', async () => {
    const owner = await ctxFor(org, 'owner');
    const parent = await createItem(owner, boardId, { name: 'Copied with subitems' });
    await createItem(owner, boardId, { name: 'Still open', parentItemId: parent.id });
    const done = await createItem(owner, boardId, { name: 'Put away', parentItemId: parent.id });
    await changeItemLifecycle(owner, done.id, 'archive');
    const copy = await duplicateItem(owner, parent.id, { withSubitems: true, withUpdates: false });
    const copied = await db.select().from(items).where(eq(items.parentItemId, copy.id));
    expect(copied.map((row) => row.name)).toEqual(['Still open']);
  });

  it('does not turn a subitem into an item when its archived parent is not copied (F-204)', async () => {
    const owner = await ctxFor(org, 'owner');
    const kept = await createItem(owner, boardId, { name: 'Copied parent' });
    await createItem(owner, boardId, { name: 'Copied subitem', parentItemId: kept.id });
    const parent = await createItem(owner, boardId, { name: 'Archived parent' });
    const alone = await createItem(owner, boardId, { name: 'Left alone', parentItemId: parent.id });
    await changeItemLifecycle(owner, parent.id, 'archive');
    await changeItemLifecycle(owner, alone.id, 'restore');
    const copy = await duplicateBoard(owner, boardId, { mode: 'items' });
    const copied = await db.select().from(items).where(eq(items.boardId, copy.id));
    const names = copied.map((row) => row.name);
    expect(names).not.toContain('Left alone');
    expect(copied.find((row) => row.name === 'Copied subitem')?.parentItemId).toBe(
      copied.find((row) => row.name === 'Copied parent')?.id,
    );
  });

  it('keeps an edit that lands while an import updates, and then undoes, the same item', async () => {
    const owner = await ctxFor(org, 'owner');
    const groupId = groupByTitle.get('This quarter') as string;
    const deal = await createItem(owner, boardId, {
      name: 'Import target',
      groupId,
      values: { deal_value: { amount: 100, currency: 'USD' }, probability: 10 },
    });
    const batchId = `lock-${Date.now()}`;
    const result = await whileAnotherRequestSetsProbability(deal.id, 55, () =>
      runImportBatch(owner, {
        batchId,
        boardId,
        groupId,
        fileName: 'deals.csv',
        dedupe: { mode: 'update', key: 'name' },
        createMissingLinks: false,
        rows: [
          {
            row: 1,
            name: 'Import target',
            key: 'Import target',
            values: { deal_value: { amount: 777, currency: 'USD' } },
          },
        ],
      }),
    );
    expect(result).toMatchObject({ updated: 1, created: 0, failed: [] });
    let stored = await storedItem(deal.id);
    expect(stored.values.deal_value).toMatchObject({ amount: 777 });
    expect(stored.values.probability).toBe(55);

    const undone = await whileAnotherRequestSetsProbability(deal.id, 66, () =>
      undoImport(owner, { batchId, boardId, removeSchema: false, deleteBoard: false }),
    );
    expect(undone.reverted).toBe(1);
    stored = await storedItem(deal.id);
    expect(stored.values.deal_value).toMatchObject({ amount: 100 });
    expect(stored.values.probability).toBe(66);
  });

  it('an import run is undone once when two requests undo it together', async () => {
    const owner = await ctxFor(org, 'owner');
    const groupId = groupByTitle.get('This quarter') as string;
    const batchId = `undo-${Date.now()}`;
    await runImportBatch(owner, {
      batchId,
      boardId,
      groupId,
      fileName: 'new.csv',
      dedupe: { mode: 'create', key: null },
      createMissingLinks: false,
      rows: [{ row: 1, name: 'Made by an import', values: {} }],
    });
    const undo = () => undoImport(owner, { batchId, boardId, removeSchema: false, deleteBoard: false });
    const outcomes = await Promise.allSettled([undo(), undo()]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const refused = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult;
    expect(String(refused.reason?.message)).toBe('This import was already undone');
  });

  it('keeps an edit that lands while a column is converted to another type', async () => {
    const owner = await ctxFor(org, 'owner');
    const column = await createColumn(owner, boardId, {
      title: 'Units',
      type: 'text',
      scope: 'item',
      hidden: false,
    });
    const deal = await createItem(owner, boardId, {
      name: 'Convert target',
      groupId: groupByTitle.get('This quarter'),
      values: { [column.key]: '42', probability: 10 },
    });
    await whileAnotherRequestSetsProbability(deal.id, 77, () =>
      updateColumn(owner, boardId, column.id, { type: 'number' }),
    );
    const stored = await storedItem(deal.id);
    expect(stored.values[column.key]).toBe(42);
    expect(stored.values.probability).toBe(77);
  });

  it('runs a transaction again when Postgres ends it to break a deadlock', async () => {
    const owner = await ctxFor(org, 'owner');
    const groupId = groupByTitle.get('This quarter');
    const first = await createItem(owner, boardId, { name: 'Deadlock one', groupId });
    const second = await createItem(owner, boardId, { name: 'Deadlock two', groupId });
    let attempts = 0;
    let holding = 0;
    let bothHold!: () => void;
    const barrier = new Promise<void>((resolve) => (bothHold = resolve));
    // Each writer locks one item, waits until the other holds its own, then asks for the other's.
    const writer = (mine: string, theirs: string) =>
      inTransaction(owner, async (tx) => {
        attempts += 1;
        await requireItem(tx, mine, 'write', { forUpdate: true });
        holding += 1;
        if (holding >= 2) bothHold();
        await barrier;
        await requireItem(tx, theirs, 'write', { forUpdate: true });
        await tx.db.update(items).set({ updatedAt: new Date() }).where(eq(items.id, theirs));
        return mine;
      });
    const done = await Promise.all([writer(first.id, second.id), writer(second.id, first.id)]);
    expect(done).toEqual([first.id, second.id]);
    // Two first runs, and the one Postgres rolled back ran once more.
    expect(attempts).toBe(3);
  });

  it('undo gives back the value from before the import when two rows of a file wrote it', async () => {
    const owner = await ctxFor(org, 'owner');
    const groupId = groupByTitle.get('This quarter') as string;
    const deal = await createItem(owner, boardId, {
      name: 'Repeated target',
      groupId,
      values: { deal_value: { amount: 100, currency: 'USD' } },
    });
    const batchId = `repeat-${Date.now()}`;
    const line = (row: number, amount: number) => ({
      row,
      name: 'Repeated target',
      key: 'Repeated target',
      values: { deal_value: { amount, currency: 'USD' } },
    });
    const run = (rows: ReturnType<typeof line>[]) =>
      runImportBatch(owner, {
        batchId,
        boardId,
        groupId,
        fileName: 'deals.csv',
        dedupe: { mode: 'update', key: 'name' },
        createMissingLinks: false,
        rows,
      });
    // Twice in one batch, and once more in the next batch of the same run.
    await run([line(1, 200), line(2, 300)]);
    await run([line(3, 400)]);
    expect((await storedItem(deal.id)).values.deal_value).toMatchObject({ amount: 400 });
    await undoImport(owner, { batchId, boardId, removeSchema: false, deleteBoard: false });
    expect((await storedItem(deal.id)).values.deal_value).toMatchObject({ amount: 100 });
  });

  it('runs an import batch again when a row of it is ended by a deadlock', async () => {
    const owner = await ctxFor(org, 'owner');
    const groupId = groupByTitle.get('This quarter') as string;
    const deal = await createItem(owner, boardId, {
      name: 'Deadlock import',
      groupId,
      values: { deal_value: { amount: 100, currency: 'USD' } },
    });
    const other = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await other.connect();
    try {
      // The other side never looks for the deadlock itself, so Postgres always ends the import.
      await other.query(`set deadlock_timeout = '60s'`);
      const { rows } = await other.query('select pg_backend_pid() as pid');
      await other.query('begin');
      // The history line of the import row needs the board, and holds the item by then.
      await other.query('select id from crm.boards where id = $1 for update', [boardId]);
      const pending = runImportBatch(owner, {
        batchId: `deadlock-${Date.now()}`,
        boardId,
        groupId,
        fileName: 'deals.csv',
        dedupe: { mode: 'update', key: 'name' },
        createMissingLinks: false,
        rows: [
          {
            row: 1,
            name: 'Deadlock import',
            key: 'Deadlock import',
            values: { deal_value: { amount: 777, currency: 'USD' } },
          },
        ],
      });
      await vi.waitFor(
        async () => {
          const waiting = await db.execute(
            sql`select 1 from pg_stat_activity where ${rows[0].pid}::int = any(pg_blocking_pids(pid))`,
          );
          expect(waiting.rows).toHaveLength(1);
        },
        { timeout: 5000, interval: 25 },
      );
      await other.query('select id from crm.items where id = $1 for update', [deal.id]);
      await other.query('commit');
      expect(await pending).toMatchObject({ updated: 1, failed: [] });
    } finally {
      await other.end();
    }
    expect((await storedItem(deal.id)).values.deal_value).toMatchObject({ amount: 777 });
  });
});
