/**
 * DYN-14 for the CRM: Home's recents and favorites, the sidebar tree and the palette name a dashboard,
 * a workspace or a folder only for a person who can open it. Old visits and stars stay in the database
 * after a role change, a dashboard made private or a workspace closed, so the check is made on every
 * read. Skipped with no database.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServiceContext } from '../context';
import { createTestOrgs, ctxFor, databaseAvailable } from './db-fixture';

const available = await databaseAvailable();

describe.skipIf(!available)('recents and favorites by role (DYN-14)', () => {
  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  const ids = { workspace: '', folder: '', dashboard: '' };

  const ctx = async (role: 'admin' | 'member' | 'viewer' | 'guest') => ({
    ...(await ctxFor(fixture.orgs.home!, 'person')),
    roles: [role],
  });

  beforeAll(async () => {
    fixture = await createTestOrgs([{ key: 'home', users: { person: 'member', maker: 'member' } }]);
    const { db } = await import('@/server/db');
    const { dashboards, favorites, folders, recentVisits, workspaces } = await import('@/server/db/schema');
    const org = fixture.orgs.home!;
    const userId = org.users.person!.id;
    const [workspace] = await db
      .insert(workspaces)
      .values({ orgId: org.orgId, name: 'Sales', position: 'a0' })
      .returning();
    ids.workspace = workspace!.id;
    const [folder] = await db
      .insert(folders)
      .values({ orgId: org.orgId, workspaceId: ids.workspace, name: 'Quarterly', position: 'a0' })
      .returning();
    ids.folder = folder!.id;
    const [dashboard] = await db
      .insert(dashboards)
      .values({ orgId: org.orgId, workspaceId: ids.workspace, name: 'Revenue', position: 'a0' })
      .returning();
    ids.dashboard = dashboard!.id;
    const refs = (['workspace', 'folder', 'dashboard'] as const).map((entityType) => ({
      orgId: org.orgId,
      userId,
      entityType,
      entityId: ids[entityType],
    }));
    await db.insert(recentVisits).values(refs);
    await db.insert(favorites).values(refs.map((ref, index) => ({ ...ref, position: `a${index}` })));
  }, 60_000);

  afterAll(async () => {
    await fixture?.cleanup();
  });

  it.each(['member', 'viewer'] as const)('names all three for a %s', async (role) => {
    const { listFavorites, listRecents } = await import('../personal');
    const who = await ctx(role);
    const types = ['dashboard', 'folder', 'workspace'];
    expect((await listRecents(who)).map((row) => row.entityType).sort()).toEqual(types);
    expect((await listFavorites(who)).map((row) => row.entityType).sort()).toEqual(types);
  });

  it('names none of them for the same person as a guest', async () => {
    const { addFavorite, listFavorites, listRecents } = await import('../personal');
    const who = await ctx('guest');
    expect(await listRecents(who)).toEqual([]);
    expect(await listFavorites(who)).toEqual([]);
    // A guest cannot use a star to ask whether one of them exists.
    for (const entityType of ['dashboard', 'workspace', 'folder'] as const)
      await expect(addFavorite(who, { entityType, entityId: ids[entityType] })).rejects.toMatchObject({
        status: 404,
      });
  });

  it('leaves it out of the Home payload', async () => {
    const { shellHome } = await import('../shell-home');
    const query = { today: '2026-12-23', weekEnd: '2026-12-27', overdueFrom: '2026-11-23' };
    expect((await shellHome(await ctx('member'), query)).recents.map((row) => row.name)).toEqual(['Revenue']);
    expect(JSON.stringify(await shellHome(await ctx('guest'), query))).not.toContain('Revenue');
  });

  /** What each surface names, for one person. */
  const named = async (who: ServiceContext) => {
    const { listFavorites, listRecents } = await import('../personal');
    const { shellSearch } = await import('../shell-search');
    const search = async (q: string) =>
      shellSearch(who, { q, limit: 5 } as Parameters<typeof shellSearch>[1]);
    return {
      recents: (await listRecents(who)).map((row) => row.name).sort(),
      favorites: (await listFavorites(who)).map((row) => row.name).sort(),
      palette: [
        ...(await search('Revenue')).dashboards.map((row) => row.name),
        ...(await search('Sales')).workspaces.map((row) => row.name),
      ],
    };
  };
  const EVERYTHING = {
    recents: ['Quarterly', 'Revenue', 'Sales'],
    favorites: ['Quarterly', 'Revenue', 'Sales'],
    palette: ['Revenue', 'Sales'],
  };

  it('stops naming a dashboard once its maker makes it private, but not for the maker or an admin', async () => {
    const { db } = await import('@/server/db');
    const { dashboards } = await import('@/server/db/schema');
    const { getWorkspaceTree } = await import('../workspaces');
    const { addFavorite } = await import('../personal');
    const tree = async (who: ServiceContext) =>
      (await getWorkspaceTree(who, ids.workspace)).dashboards.map((row) => row.name);
    const maker = await ctxFor(fixture.orgs.home!, 'maker');
    await db
      .update(dashboards)
      .set({ config: { privacy: 'private' }, createdBy: maker.userId })
      .where(eq(dashboards.id, ids.dashboard));
    try {
      const member = await ctx('member');
      expect(await named(member)).toEqual({
        recents: ['Quarterly', 'Sales'],
        favorites: ['Quarterly', 'Sales'],
        palette: ['Sales'],
      });
      expect(await tree(member)).toEqual([]);
      await expect(
        addFavorite(member, { entityType: 'dashboard', entityId: ids.dashboard }),
      ).rejects.toMatchObject({ status: 404 });
      expect(await tree(maker)).toEqual(['Revenue']);
      expect(await named(await ctx('admin'))).toEqual(EVERYTHING);
    } finally {
      await db.update(dashboards).set({ config: {} }).where(eq(dashboards.id, ids.dashboard));
    }
    expect(await named(await ctx('member'))).toEqual(EVERYTHING);
  });

  it('leaves dashboards out of the sidebar for a role that opens workspaces but not dashboards', async () => {
    const { getWorkspaceTree } = await import('../workspaces');
    const { permissionsFor } = await import('@/server/rbac/permissions');
    const member = await ctx('member');
    expect((await getWorkspaceTree(member, ids.workspace)).dashboards).toHaveLength(1);
    const permissions = permissionsFor(['member']).filter((permission) => permission !== 'dashboard:read');
    const tree = await getWorkspaceTree({ ...member, permissions }, ids.workspace);
    expect(tree.dashboards).toEqual([]);
    expect(tree.folders).toHaveLength(1);
  });

  it('stops naming a closed workspace, its folders and its dashboards for a person outside it', async () => {
    const { db } = await import('@/server/db');
    const { workspaceMembers, workspaces } = await import('@/server/db/schema');
    await db.update(workspaces).set({ kind: 'closed' }).where(eq(workspaces.id, ids.workspace));
    const member = await ctx('member');
    expect(await named(member)).toEqual({ recents: [], favorites: [], palette: [] });
    expect(await named(await ctx('admin'))).toEqual(EVERYTHING);
    await db
      .insert(workspaceMembers)
      .values({ orgId: member.orgId, workspaceId: ids.workspace, userId: member.userId });
    expect(await named(member)).toEqual(EVERYTHING);
  });
});
