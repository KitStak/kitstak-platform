/**
 * DYN-14 for the CRM: Home's recents and favorites name a dashboard, a workspace or a folder only for
 * a person whose role opens them. A person moved to guest keeps their old visits and stars in the
 * database, so the check is made on every read. Skipped with no database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable } from './db-fixture';

const available = await databaseAvailable();

describe.skipIf(!available)('recents and favorites by role (DYN-14)', () => {
  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  const ids = { workspace: '', folder: '', dashboard: '' };

  const ctx = async (role: 'member' | 'viewer' | 'guest') => ({
    ...(await ctxFor(fixture.orgs.home!, 'person')),
    roles: [role],
  });

  beforeAll(async () => {
    fixture = await createTestOrgs([{ key: 'home', users: { person: 'member' } }]);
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
    // A guest cannot use a star to ask whether a dashboard exists.
    await expect(
      addFavorite(who, { entityType: 'dashboard', entityId: ids.dashboard }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('leaves it out of the Home payload', async () => {
    const { shellHome } = await import('../shell-home');
    const query = { today: '2026-12-23', weekEnd: '2026-12-27', overdueFrom: '2026-11-23' };
    expect((await shellHome(await ctx('member'), query)).recents.map((row) => row.name)).toEqual(['Revenue']);
    expect(JSON.stringify(await shellHome(await ctx('guest'), query))).not.toContain('Revenue');
  });
});
