/**
 * F-168: files and updates follow their item, and its subitems, to the board the item moves to.
 * Runs against the dev Postgres (embedded, port 5544). Skipped when no database is up.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = process.env.REQUIRE_DB === '1' || (await databaseAvailable());

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

type Ctx = Awaited<ReturnType<typeof ctxFor>>;

describe.skipIf(!available)('F-168 files and updates follow a moved item', () => {
  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let owner: Ctx;
  let rep: Ctx;
  let uploads: string;
  let workspaceId: string;
  let from: string;
  let to: string;
  let itemId: string;
  let subitemId: string;
  let fileIds: string[];

  const text = (body: string) => ({
    type: 'doc' as const,
    content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }],
  });

  async function group(boardId: string): Promise<string> {
    const { listGroups } = await import('../groups');
    return (await listGroups(owner, boardId))[0]!.id;
  }

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    uploads = await mkdtemp(path.join(tmpdir(), 'crm-f168-'));
    vi.stubEnv('UPLOAD_DIR', uploads);
    const { createWorkspace } = await import('../workspaces');
    fixture = await createTestOrgs([{ key: 'f168', users: { owner: 'owner', rep: 'member' } }]);
    org = fixture.orgs.f168 as TestOrg;
    owner = await ctxFor(org, 'owner');
    rep = await ctxFor(org, 'rep');
    workspaceId = (await createWorkspace(owner, { name: 'Sales', color: 'blue', kind: 'open' })).id;
  });

  beforeEach(async () => {
    const { createBoard } = await import('../boards');
    const { createItem } = await import('../items');
    const { createUpdate } = await import('../updates');
    const { uploadFile } = await import('../files');
    const board = (name: string, privacy: 'main' | 'private') =>
      createBoard(owner, { workspaceId, name, privacy, withSampleData: false });
    from = (await board('Open', 'main')).id;
    to = (await board('Private', 'private')).id;
    itemId = (await createItem(owner, from, { name: 'Contract' })).id;
    subitemId = (await createItem(owner, from, { name: 'Annex', parentItemId: itemId })).id;
    fileIds = [];
    for (const id of [itemId, subitemId]) {
      const update = await createUpdate(owner, id, { body: text(`Note on ${id}`) });
      for (const updateId of [null, update.id]) {
        const file = new File(['terms'], 'terms.txt', { type: 'text/plain' });
        fileIds.push((await uploadFile(owner, { itemId: id, updateId, file })).id);
      }
    }
  });

  afterEach(async () => {
    const { eq } = await import('drizzle-orm');
    const { boards } = await import('@/server/db/schema');
    await owner.db.delete(boards).where(eq(boards.workspaceId, workspaceId));
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await fixture?.cleanup();
    if (uploads) await rm(uploads, { recursive: true, force: true });
  });

  const readable = async (ctx: Ctx) => {
    const { readFileForDownload } = await import('../files');
    const results = await Promise.allSettled(fileIds.map((id) => readFileForDownload(ctx, id, false)));
    return results.map((result) => result.status === 'fulfilled');
  };
  const listed = async (ctx: Ctx, boardId: string) => {
    const { listBoardFiles } = await import('../files');
    return (await listBoardFiles(ctx, boardId)).map((file) => file.id).sort();
  };

  const moves: Array<[string, () => Promise<unknown>]> = [
    [
      'one item',
      async () =>
        (await import('../items')).moveItem(owner, itemId, { boardId: to, groupId: await group(to) }),
    ],
    [
      'a bulk move',
      async () =>
        (await import('../items-bulk')).bulkItems(owner, {
          action: 'move',
          itemIds: [itemId],
          boardId: to,
          groupId: await group(to),
        }),
    ],
    [
      'a whole group',
      async () =>
        (await import('../groups')).updateGroup(owner, from, await group(from), { targetBoardId: to }),
    ],
  ];

  it.each(moves)('%s: the board the item is on now decides who opens its files', async (_name, move) => {
    expect(await readable(rep)).toEqual([true, true, true, true]);
    await move();
    expect(await readable(rep)).toEqual([false, false, false, false]);
    expect(await listed(rep, from)).toEqual([]);
    expect(await readable(owner)).toEqual([true, true, true, true]);
    expect(await listed(owner, to)).toEqual([...fileIds].sort());
  });

  it('a person with the new board only opens the files after the move', async () => {
    const { boards } = await import('@/server/db/schema');
    const { eq } = await import('drizzle-orm');
    await owner.db.update(boards).set({ privacy: 'private' }).where(eq(boards.id, from));
    await owner.db.update(boards).set({ privacy: 'main' }).where(eq(boards.id, to));
    expect(await readable(rep)).toEqual([false, false, false, false]);
    await moves[0]![1]();
    expect(await readable(rep)).toEqual([true, true, true, true]);
    expect(await listed(rep, to)).toEqual([...fileIds].sort());
  });

  it('removing the old board for good leaves the files and updates of the moved item', async () => {
    const { eq } = await import('drizzle-orm');
    const { boards } = await import('@/server/db/schema');
    const { listItemUpdates } = await import('../updates');
    await moves[0]![1]();
    await owner.db.delete(boards).where(eq(boards.id, from));
    expect(await readable(owner)).toEqual([true, true, true, true]);
    expect(await listItemUpdates(owner, itemId)).toHaveLength(1);
    expect(await listItemUpdates(owner, subitemId)).toHaveLength(1);
  });

  it('a move to another group of the same board changes no file', async () => {
    const { createGroup } = await import('../groups');
    const { moveItem } = await import('../items');
    const next = await createGroup(owner, from, { title: 'Later' });
    await moveItem(owner, itemId, { groupId: next.id });
    expect(await listed(rep, from)).toEqual([...fileIds].sort());
    expect(await readable(rep)).toEqual([true, true, true, true]);
  });

  it('a file or an update added while the item moves lands on the new board', async () => {
    const { eq, sql } = await import('drizzle-orm');
    const { files, updates } = await import('@/server/db/schema');
    const { moveItem } = await import('../items');
    const { uploadFile } = await import('../files');
    const { createUpdate } = await import('../updates');
    const groupId = await group(to);
    let late: Array<Promise<{ id: string }>> = [];
    await owner.db.transaction(async (tx) => {
      await moveItem({ ...owner, db: tx } as unknown as Ctx, itemId, { boardId: to, groupId });
      const file = new File(['late'], 'late.txt', { type: 'text/plain' });
      late = [uploadFile(owner, { itemId, file }), createUpdate(owner, itemId, { body: text('Late') })];
      // Both have read the item on the old board, or wait for it, before the move is committed.
      await tx.execute(sql`select pg_sleep(1)`);
    });
    const [file, update] = await Promise.all(late);
    const [fileRow] = await owner.db.select().from(files).where(eq(files.id, file!.id));
    const [updateRow] = await owner.db.select().from(updates).where(eq(updates.id, update!.id));
    expect([fileRow?.boardId, updateRow?.boardId]).toEqual([to, to]);
  });

  it('a subitem added while its parent moves does not stay behind on the old board', async () => {
    const { and, eq, sql } = await import('drizzle-orm');
    const { items } = await import('@/server/db/schema');
    const { createItem, moveItem } = await import('../items');
    const groupId = await group(to);
    let late: Promise<unknown> = Promise.resolve();
    await owner.db.transaction(async (tx) => {
      await moveItem({ ...owner, db: tx } as unknown as Ctx, itemId, { boardId: to, groupId });
      late = createItem(owner, from, { name: 'Late', parentItemId: itemId }).then(
        () => 'added',
        (error: Error) => error.message,
      );
      await tx.execute(sql`select pg_sleep(1)`);
    });
    expect(await late).toMatch(/parent item/i);
    const behind = await owner.db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.parentItemId, itemId), eq(items.boardId, from)));
    expect(behind).toEqual([]);
  });

  const duplicates: Array<[string, () => Promise<unknown>]> = [
    [
      'one subitem',
      async () =>
        (await import('../items')).duplicateItem(owner, subitemId, {
          withSubitems: false,
          withUpdates: false,
        }),
    ],
    [
      'a bulk duplicate',
      async () =>
        (await import('../items-bulk')).bulkItems(owner, { action: 'duplicate', itemIds: [subitemId] }),
    ],
  ];

  it.each(duplicates)(
    'F-175 %s: a copy made while the parent moves does not stay behind',
    async (_name, copy) => {
      const { eq, sql } = await import('drizzle-orm');
      const { items } = await import('@/server/db/schema');
      const { moveItem } = await import('../items');
      const groupId = await group(to);
      let late: Promise<unknown> = Promise.resolve();
      await owner.db.transaction(async (tx) => {
        await moveItem({ ...owner, db: tx } as unknown as Ctx, itemId, { boardId: to, groupId });
        late = copy().then(
          () => 'copied',
          (error: Error) => error.message,
        );
        await tx.execute(sql`select pg_sleep(1)`);
      });
      const outcome = await late;
      const subitems = await owner.db
        .select({ boardId: items.boardId })
        .from(items)
        .where(eq(items.parentItemId, itemId));
      // Either refused or copied next to the original: never left on the old board.
      expect(outcome === 'copied' || /item/i.test(String(outcome))).toBe(true);
      expect(subitems.every((row) => row.boardId === to)).toBe(true);
      expect(subitems).toHaveLength(outcome === 'copied' ? 2 : 1);
    },
  );

  it.each(duplicates)(
    'F-175 %s: a copy without a move still lands next to the original',
    async (_name, copy) => {
      const { eq } = await import('drizzle-orm');
      const { items } = await import('@/server/db/schema');
      await copy();
      const subitems = await owner.db
        .select({ boardId: items.boardId })
        .from(items)
        .where(eq(items.parentItemId, itemId));
      expect(subitems).toEqual([{ boardId: from }, { boardId: from }]);
    },
  );
});
