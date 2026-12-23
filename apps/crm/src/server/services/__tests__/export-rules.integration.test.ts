/**
 * DYN-27: a data export applies the field and scope rules of the API and the board.
 *  - a board export resolves connect_boards names through the rule the cell itself uses, so a
 *    linked item on a board the exporter cannot see, or a deleted one, never exports its name;
 *  - the users export asks for the right the users list asks for, and the export right.
 * Runs against the dev Postgres (embedded, port 5544). Skipped when no database is up.
 */
import type { Session } from '@/server/auth/session';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = process.env.REQUIRE_DB === '1' || (await databaseAvailable());

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

describe.skipIf(!available)('DYN-27 exports apply the field and scope rules of the API', () => {
  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let dealsBoardId: string;

  const text = (body: Uint8Array) => new TextDecoder().decode(body);

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    const { eq } = await import('drizzle-orm');
    const { items } = await import('@/server/db/schema');
    const { createWorkspace } = await import('../workspaces');
    const { createBoard } = await import('../boards');
    const { createColumn } = await import('../columns');
    const { createItem, setCellValue } = await import('../items');
    fixture = await createTestOrgs([
      { key: 'dyn27', users: { owner: 'owner', admin: 'admin', rep: 'member' } },
    ]);
    org = fixture.orgs.dyn27 as TestOrg;
    const owner = await ctxFor(org, 'owner');
    const workspace = await createWorkspace(owner, { name: 'Sales', color: 'blue', kind: 'open' });
    const board = (name: string, privacy: 'main' | 'private') =>
      createBoard(owner, { workspaceId: workspace.id, name, privacy, withSampleData: false });
    const deals = await board('Deals', 'main');
    const open = await board('Accounts', 'main');
    const secret = await board('Acquisitions', 'private');
    dealsBoardId = deals.id;
    const column = await createColumn(owner, deals.id, {
      title: 'Linked',
      type: 'connect_boards',
      scope: 'item',
      hidden: false,
      settings: { boardIds: [open.id, secret.id] },
    });
    const visible = await createItem(owner, open.id, { name: 'Visible Account 7731' });
    const removed = await createItem(owner, open.id, { name: 'Deleted Account 4410' });
    const hidden = await createItem(owner, secret.id, { name: 'Secret Target 9925' });
    const deal = await createItem(owner, deals.id, { name: 'Fleet rollout' });
    await setCellValue(owner, deal.id, {
      columnKey: column.key,
      value: { itemIds: [visible.id, removed.id, hidden.id] },
    });
    // The deleted item stays referenced by the cell, as a trashed item does.
    await owner.db.update(items).set({ deletedAt: new Date() }).where(eq(items.id, removed.id));
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fixture?.cleanup();
  });

  it('a member who cannot see a private board exports no name of its items or of a deleted item', async () => {
    const { exportBoard } = await import('../import-export-export');
    const { resolveLinkedItems } = await import('../cells-support');
    const { LINKED_ITEM_UNAVAILABLE } = await import('@/features/cells/lib/values');
    const rep = await ctxFor(org, 'rep');
    for (const format of ['csv', 'xlsx'] as const) {
      const file = await exportBoard(rep, { boardId: dealsBoardId, format, includeSubitems: false });
      expect(file.rowCount).toBeGreaterThan(0);
      // The workbook is a stored (uncompressed) zip, so its cell text reads straight from the bytes.
      const csv = text(file.body);
      expect(csv).toContain('Fleet rollout');
      expect(csv).toContain('Visible Account 7731');
      expect(csv).not.toContain('Secret Target 9925');
      expect(csv).not.toContain('Deleted Account 4410');
      // The same text the cell shows for a linked item the reader may not see.
      expect(csv).toContain(LINKED_ITEM_UNAVAILABLE);
    }
    // The export and the linked items API agree on what this member may read.
    const { and, eq, inArray } = await import('drizzle-orm');
    const { items } = await import('@/server/db/schema');
    const linked = await rep.db
      .select({ id: items.id })
      .from(items)
      .where(
        and(eq(items.orgId, org.orgId), inArray(items.name, ['Secret Target 9925', 'Deleted Account 4410'])),
      );
    expect(linked).toHaveLength(2);
    expect(
      await resolveLinkedItems(
        rep,
        linked.map((row) => row.id),
      ),
    ).toEqual([]);
  });

  it('an owner still exports the names of linked items on a private board, never a deleted one', async () => {
    const { exportBoard } = await import('../import-export-export');
    const owner = await ctxFor(org, 'owner');
    const file = await exportBoard(owner, { boardId: dealsBoardId, format: 'csv', includeSubitems: false });
    const csv = text(file.body);
    expect(csv).toContain('Visible Account 7731');
    expect(csv).toContain('Secret Target 9925');
    expect(csv).not.toContain('Deleted Account 4410');
  });

  it('the users export answers 403 for a plain member and 200 for an admin', async () => {
    const session = await import('@/server/auth/session');
    const { GET: exportUsers } = await import('@/app/api/v1/admin/users/export/route');
    const { GET: listUsers } = await import('@/app/api/v1/admin/users/route');
    const as = (userKey: string) => {
      const identity = { user: { id: org.users[userKey]!.id }, session: { id: crypto.randomUUID() } };
      vi.spyOn(session, 'getSessionFromHeaders').mockResolvedValue(identity as Session);
    };
    const request = (path: string) =>
      new Request(`http://localhost:3100${path}`, {
        headers: { 'x-org-id': org.orgId, origin: 'http://localhost:3100' },
      });
    const context = { params: Promise.resolve({}) };

    as('rep');
    // A member holds the export right, and is refused both doors to the directory.
    const { permissionsFor } = await import('@/server/rbac');
    expect(permissionsFor(['member'])).toContain('data:export');
    expect((await listUsers(request('/api/v1/admin/users'), context)).status).toBe(403);
    const refused = await exportUsers(request('/api/v1/admin/users/export'), context);
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain('@test.example');

    as('admin');
    expect((await listUsers(request('/api/v1/admin/users'), context)).status).toBe(200);
    const allowed = await exportUsers(request('/api/v1/admin/users/export'), context);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('content-type')).toContain('text/csv');
    expect(await allowed.text()).toContain('@test.example');
  });
});
