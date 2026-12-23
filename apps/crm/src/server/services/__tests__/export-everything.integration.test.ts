/**
 * "Export everything" (T-26, LIFE-04) through the real route and `withApi`, against the dev
 * Postgres: the ZIP holds this organization's rows and none of another's, only an owner or an
 * admin may make it, and it works while the plan is view only (and stays locked when the CRM is
 * not in the plan). Only the session lookup is replaced; membership, roles and the plan gate are
 * the real ones. The ZIP is a stream (F-138): more than 4.5 MB arrives whole, and a time or size
 * limit cuts it short in the open. Skipped when the database is not available.
 */
import { randomBytes } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';
import { PgSelectBuilder } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { databaseAvailable } from './db-fixture';

const sessionMock = vi.hoisted(() => ({ getSessionFromHeaders: vi.fn() }));
vi.mock('@/server/auth/session', async (original) => ({
  ...(await original<typeof import('@/server/auth/session')>()),
  getSessionFromHeaders: sessionMock.getSessionFromHeaders,
}));
const auditMock = vi.hoisted(() => ({ recordAudit: vi.fn() }));
vi.mock('@/server/audit', () => auditMock);

async function ready(): Promise<boolean> {
  if (!(await databaseAvailable())) return false;
  const pg = (await import('pg')).default;
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 1_500,
  });
  try {
    await client.connect();
    const result = await client.query<{ ok: boolean }>(
      "select to_regclass('core.entitlements') is not null as ok",
    );
    return result.rows[0]?.ok === true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await ready();
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

/** Reads a ZIP through its central directory: inflates each entry and checks its size and CRC. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // An archive that is not complete ends with a comment, which must reach exactly to the end.
  const end = Buffer.from(bytes).lastIndexOf('PK\u0005\u0006', undefined, 'latin1');
  expect(end).toBeGreaterThanOrEqual(0);
  expect(end + 22 + view.getUint16(end + 20, true)).toBe(bytes.length);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const out = new Map<string, string>();
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  for (let index = 0; index < count; index += 1) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    expect(view.getUint32(local, true), name).toBe(0x04034b50);
    const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(dataStart, dataStart + compressed);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    expect(data.length, name).toBe(size);
    expect(crc32(data), name).toBe(crc);
    out.set(name, decoder.decode(data));
    at += 46 + nameLength;
  }
  return out;
}

/** Makes the read number `nth` of a table fail, as a dropped connection or a missing column would. */
function failReads(table: unknown, nth: number, onFail?: () => void): () => void {
  // On the query builder, because the app's `db` is a lazy proxy.
  const builder = PgSelectBuilder.prototype as unknown as { from: (table: unknown) => unknown };
  const real = builder.from;
  let seen = 0;
  const spy = vi.spyOn(builder, 'from').mockImplementation(function (this: unknown, source) {
    if (source === table && (seen += 1) === nth) {
      onFail?.();
      throw new Error('read failed in the test');
    }
    return real.call(this, source);
  });
  return () => spy.mockRestore();
}

/** Reads a stream to its end. */
async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

describe.skipIf(!available)('GET /api/v1/export/everything.zip (integration)', async () => {
  const { and, eq, inArray } = await import('drizzle-orm');
  const { entitlements } = await import('@kitstak/db/schema');
  const { clearEntitlementsCache, revokeModule, setEntitlement } = await import('@kitstak/entitlements');
  type EntitlementsDbType = import('@kitstak/entitlements').EntitlementsDb;
  const { db } = await import('@/server/db');
  const schema = await import('@/server/db/schema');
  const { GET } = await import('@/app/api/v1/export/everything.zip/route');
  const { createTestOrgs } = await import('./db-fixture');
  const { mayExportEverything } = await import('../export-everything');

  const edb = db as unknown as EntitlementsDbType;
  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let orgA = '';
  let orgB = '';
  const noParams = { params: Promise.resolve({}) };

  function signIn(orgKey: 'a' | 'b', userKey: string): void {
    const entry = fixture.orgs[orgKey]!.users[userKey]!;
    sessionMock.getSessionFromHeaders.mockResolvedValue({
      user: { id: entry.id, name: userKey, email: `${userKey}@test.example` },
      session: { id: `s-${userKey}`, createdAt: new Date() },
    });
  }

  function call(orgId: string, headers: Record<string, string> = {}): Promise<Response> {
    return GET(
      new Request('http://localhost:3100/api/v1/export/everything.zip', {
        method: 'GET',
        headers: { 'x-org-id': orgId, ...headers },
      }),
      noParams,
    );
  }

  /** A workspace with one board, one group, two columns and the named items. */
  async function seedBoard(
    orgId: string,
    createdBy: string,
    input: {
      at: string;
      board: string;
      privacy?: 'main' | 'private';
      items: string[];
      archived?: boolean;
      deleted?: boolean;
    },
  ) {
    const [workspace] = await db
      .insert(schema.workspaces)
      .values({ orgId, name: `${input.board} workspace`, position: input.at, createdBy })
      .returning();
    const [board] = await db
      .insert(schema.boards)
      .values({
        orgId,
        workspaceId: workspace!.id,
        name: input.board,
        privacy: input.privacy ?? 'main',
        position: 'a0',
        createdBy,
        archivedAt: input.archived ? new Date() : null,
        deletedAt: input.deleted ? new Date() : null,
      })
      .returning();
    const [group] = await db
      .insert(schema.groups)
      .values({ orgId, boardId: board!.id, title: 'Open', position: 'a0' })
      .returning();
    await db.insert(schema.columns).values([
      { orgId, boardId: board!.id, key: 'name', title: 'Deal', type: 'name', position: 'a0' },
      { orgId, boardId: board!.id, key: 'note', title: 'Note', type: 'text', position: 'a1' },
      {
        orgId,
        boardId: board!.id,
        key: 'sub_note',
        title: 'Sub note',
        type: 'text',
        scope: 'subitem',
        position: 'a2',
      },
    ]);
    const rows = await db
      .insert(schema.items)
      .values(
        input.items.map((name, index) => ({
          orgId,
          boardId: board!.id,
          groupId: group!.id,
          name,
          position: `a${index}`,
          values: { note: `note of ${name}` },
          createdBy,
        })),
      )
      .returning();
    return { workspace: workspace!, board: board!, group: group!, items: rows };
  }

  let privateItemId = '';

  beforeAll(async () => {
    fixture = await createTestOrgs([
      { key: 'a', users: { owner: 'owner', admin: 'admin', member: 'member', viewer: 'viewer' } },
      { key: 'b', users: { owner: 'owner' } },
    ]);
    orgA = fixture.orgs.a!.orgId;
    orgB = fixture.orgs.b!.orgId;
    const a = fixture.orgs.a!.users;
    const b = fixture.orgs.b!.users;

    // Org A: a private board of the member (the admin is not on it), an archived board, one in the trash.
    const main = await seedBoard(orgA, a.member!.id, {
      at: 'a0',
      board: 'Alpha Deals',
      privacy: 'private',
      items: ['ALPHA-ONE', '=HYPERLINK("http://evil.test")', 'ALPHA-ARCHIVED', 'ALPHA-TRASHED'],
    });
    privateItemId = main.items[0]!.id;
    await db
      .insert(schema.boardMembers)
      .values({ orgId: orgA, boardId: main.board.id, userId: a.member!.id, role: 'owner' });
    await db
      .update(schema.items)
      .set({ archivedAt: new Date() })
      .where(eq(schema.items.id, main.items[2]!.id));
    await db
      .update(schema.items)
      .set({ deletedAt: new Date() })
      .where(eq(schema.items.id, main.items[3]!.id));
    await db.insert(schema.items).values({
      orgId: orgA,
      boardId: main.board.id,
      groupId: main.group.id,
      parentItemId: main.items[0]!.id,
      name: 'ALPHA-SUBITEM',
      position: 'a0',
      values: { sub_note: 'sub note text' },
    });
    const [update] = await db
      .insert(schema.updates)
      .values({
        orgId: orgA,
        boardId: main.board.id,
        itemId: main.items[0]!.id,
        authorId: a.member!.id,
        body: { type: 'doc' },
        bodyText: 'ALPHA-UPDATE-TEXT',
      })
      .returning();
    await db.insert(schema.updates).values([
      {
        orgId: orgA,
        boardId: main.board.id,
        itemId: main.items[0]!.id,
        authorId: a.owner!.id,
        parentUpdateId: update!.id,
        body: { type: 'doc' },
        bodyText: 'ALPHA-REPLY-TEXT',
      },
      {
        orgId: orgA,
        boardId: main.board.id,
        itemId: main.items[3]!.id,
        authorId: a.owner!.id,
        body: { type: 'doc' },
        bodyText: 'ALPHA-TRASHED-UPDATE',
      },
    ]);
    await db.insert(schema.files).values([
      {
        orgId: orgA,
        boardId: main.board.id,
        itemId: main.items[0]!.id,
        uploadedBy: a.member!.id,
        name: 'alpha-contract.pdf',
        mime: 'application/pdf',
        size: 1234,
        storageKey: `test-export-a-${main.items[0]!.id}`,
      },
      {
        orgId: orgA,
        boardId: main.board.id,
        itemId: main.items[3]!.id,
        name: 'alpha-trashed.pdf',
        mime: 'application/pdf',
        size: 9,
        storageKey: `test-export-a-trash-${main.items[3]!.id}`,
      },
    ]);
    await seedBoard(orgA, a.owner!.id, {
      at: 'a1',
      board: 'Alpha Archive',
      items: ['ALPHA-OLD'],
      archived: true,
    });
    await seedBoard(orgA, a.owner!.id, {
      at: 'a2',
      board: 'Alpha Bin',
      items: ['ALPHA-BINNED'],
      deleted: true,
    });
    const [team] = await db
      .insert(schema.team)
      .values({ name: 'Alpha Sales', organizationId: orgA, createdAt: new Date() })
      .returning();
    await db
      .insert(schema.teamMember)
      .values({ teamId: team!.id, userId: a.member!.id, createdAt: new Date() });

    // Org B: its own board, update and file. None of it may show in org A's export.
    const other = await seedBoard(orgB, b.owner!.id, {
      at: 'a0',
      board: 'Bravo Deals',
      items: ['BRAVO-SECRET'],
    });
    await db.insert(schema.updates).values({
      orgId: orgB,
      boardId: other.board.id,
      itemId: other.items[0]!.id,
      authorId: b.owner!.id,
      body: { type: 'doc' },
      bodyText: 'BRAVO-UPDATE-TEXT',
    });
    await db.insert(schema.files).values({
      orgId: orgB,
      boardId: other.board.id,
      itemId: other.items[0]!.id,
      name: 'bravo-contract.pdf',
      mime: 'application/pdf',
      size: 77,
      storageKey: `test-export-b-${other.items[0]!.id}`,
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    clearEntitlementsCache();
    if (orgA) await db.delete(entitlements).where(inArray(entitlements.orgId, [orgA, orgB]));
    await fixture?.cleanup();
  });

  beforeEach(() => {
    auditMock.recordAudit.mockReset().mockResolvedValue(undefined);
    clearEntitlementsCache();
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
  });

  it("holds this organization's rows and none of another organization's", async () => {
    signIn('a', 'owner');
    const response = await call(orgA);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="kitstak-crm-export-\d{4}-\d{2}-\d{2}\.zip"$/,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');

    const zip = unzip(new Uint8Array(await response.arrayBuffer()));
    expect([...zip.keys()].sort()).toEqual(
      [
        'README.txt',
        'automations.csv',
        'board_members.csv',
        'boards.csv',
        'boards/001 Alpha Deals (subitems).csv',
        'boards/001 Alpha Deals.csv',
        'boards/002 Alpha Archive.csv',
        'columns.csv',
        'dashboards.csv',
        'files.csv',
        'folders.csv',
        'groups.csv',
        'members.csv',
        'quotes.csv',
        'team_members.csv',
        'teams.csv',
        'updates.csv',
        'workspaces.csv',
      ].sort(),
    );
    const everything = [...zip.values()].join('\n');

    // This org's records, private board and archive included.
    const deals = zip.get('boards/001 Alpha Deals.csv')!;
    expect(deals.charCodeAt(0)).toBe(0xfeff);
    expect(deals.split('\r\n')[0]).toBe('\ufeffItem ID,Deal,Group,Note,Archived,Created,Updated');
    expect(deals).toContain(`${privateItemId},ALPHA-ONE,Open,note of ALPHA-ONE,No,`);
    expect(deals).toMatch(/ALPHA-ARCHIVED,Open,note of ALPHA-ARCHIVED,Yes,/);
    // A formula in a cell is neutralised.
    expect(deals).toContain('"\'=HYPERLINK(""http://evil.test"")"');
    expect(zip.get('boards/001 Alpha Deals (subitems).csv')).toContain(
      `${privateItemId},ALPHA-ONE,ALPHA-SUBITEM,sub note text,No,`,
    );
    expect(zip.get('boards/002 Alpha Archive.csv')).toContain('ALPHA-OLD');
    const index = zip.get('boards.csv')!;
    expect(index).toMatch(
      /boards\/001 Alpha Deals\.csv,boards\/001 Alpha Deals \(subitems\)\.csv,[0-9a-f-]{36},Alpha Deals,custom,Alpha Deals workspace,,private,,No,3,1,/,
    );
    expect(index).toMatch(/boards\/002 Alpha Archive\.csv,,[0-9a-f-]{36},Alpha Archive,.*,Yes,1,0,/);
    expect(zip.get('columns.csv')).toContain('Alpha Deals,Note,text,item,');
    expect(zip.get('updates.csv')).toContain('ALPHA-UPDATE-TEXT');
    expect(zip.get('updates.csv')).toContain('ALPHA-REPLY-TEXT');
    expect(zip.get('files.csv')).toContain(',alpha-contract.pdf,application/pdf,1234,Alpha Deals,');
    expect(zip.get('members.csv')!.trim().split('\r\n')).toHaveLength(5);
    expect(zip.get('members.csv')).toMatch(/member a,member\.a\.[a-z0-9]+@test\.example,member,/);
    expect(zip.get('teams.csv')).toContain('Alpha Sales,1,');
    expect(zip.get('team_members.csv')).toContain('Alpha Sales,member a,');
    expect(zip.get('board_members.csv')).toContain('Alpha Deals,member a,');
    expect(zip.get('README.txt')).toContain('Organization: Test a');
    expect(zip.get('README.txt')).toContain('This export is complete: every file holds all of its rows.');
    expect(zip.get('README.txt')).not.toContain('NOT COMPLETE');
    // README.txt is the last entry: it reports how the reading went.
    expect([...zip.keys()].at(-1)).toBe('README.txt');

    // The trash is left out.
    for (const gone of ['ALPHA-TRASHED', 'ALPHA-BINNED', 'alpha-trashed.pdf']) {
      expect(everything).not.toContain(gone);
    }
    expect(index).not.toContain('Alpha Bin');
    // Nothing of the other organization, and nothing internal.
    for (const foreign of ['BRAVO', 'Bravo', 'bravo', orgB, 'owner b', '.b.']) {
      expect(everything).not.toContain(foreign);
    }
    expect(everything).not.toContain('test-export-a-');

    expect(auditMock.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: orgA,
        actorId: fixture.orgs.a!.users.owner!.id,
        action: 'data.exported',
        targetType: 'organization',
        metadata: expect.objectContaining({ scope: 'everything', format: 'zip', boards: 2 }),
      }),
    );
  });

  it('an admin gets the private board too: admins can open every board', async () => {
    signIn('a', 'admin');
    const response = await call(orgA);
    expect(response.status).toBe(200);
    const zip = unzip(new Uint8Array(await response.arrayBuffer()));
    expect(zip.get('boards/001 Alpha Deals.csv')).toContain('ALPHA-ONE');
    // The same admin opens that private board through the normal board read path.
    const { requireBoard } = await import('../access');
    const { boards } = schema;
    const [board] = await db
      .select()
      .from(boards)
      .where(and(eq(boards.orgId, orgA), eq(boards.name, 'Alpha Deals')));
    const adminCtx = { db, orgId: orgA, userId: fixture.orgs.a!.users.admin!.id, roles: ['admin'] } as const;
    await expect(requireBoard(adminCtx, board!.id, 'read')).resolves.toBeTruthy();
  });

  it.each(['member', 'viewer'] as const)('a %s gets 403 and no data', async (userKey) => {
    signIn('a', userKey);
    const response = await call(orgA);
    expect(response.status).toBe(403);
    expect(response.headers.get('content-type')).toContain('application/json');
    const body = (await response.json()) as { ok: boolean; error: { code: string } };
    expect(body.ok).toBe(false);
    expect(JSON.stringify(body)).not.toContain('ALPHA');
    expect(auditMock.recordAudit).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'data.exported' }),
    );
  });

  it('reads a large board in pages and loses no item', async () => {
    const owner = fixture.orgs.b!.users.owner!.id;
    const big = await seedBoard(orgB, owner, { at: 'a1', board: 'Bravo Big', items: ['BRAVO-ROW-FIRST'] });
    const total = 1_203;
    await db.insert(schema.items).values(
      Array.from({ length: total - 1 }, (_, index) => ({
        orgId: orgB,
        boardId: big.board.id,
        groupId: big.group.id,
        name: `BRAVO-ROW-${index}`,
        // Many items share a position, so the page cursor must also order by id.
        position: `a${String(index % 7)}`,
      })),
    );
    signIn('b', 'owner');
    const response = await call(orgB);
    expect(response.status).toBe(200);
    const zip = unzip(new Uint8Array(await response.arrayBuffer()));
    const lines = zip.get('boards/002 Bravo Big.csv')!.trim().split('\r\n').slice(1);
    expect(lines).toHaveLength(total);
    expect(new Set(lines.map((line) => line.split(',')[1])).size).toBe(total);
    expect([...zip.values()].join('\n')).not.toContain('ALPHA');
  });

  it('a person of another organization cannot export this one', async () => {
    signIn('b', 'owner');
    const response = await call(orgA);
    expect(response.status).toBe(404);
  });

  it('is refused without a session', async () => {
    sessionMock.getSessionFromHeaders.mockResolvedValue(null);
    expect((await call(orgA)).status).toBe(401);
  });

  it('the service refuses a non admin, a system context and an API token', () => {
    const base = { db, orgId: orgA, userId: 'u' };
    expect(mayExportEverything({ ...base, roles: ['owner'] })).toBe(true);
    expect(mayExportEverything({ ...base, roles: ['admin'] })).toBe(true);
    expect(mayExportEverything({ ...base, roles: ['member'] })).toBe(false);
    expect(mayExportEverything({ ...base, roles: ['viewer'] })).toBe(false);
    expect(mayExportEverything({ ...base, roles: ['guest'] })).toBe(false);
    expect(mayExportEverything({ ...base, roles: ['owner'], viaToken: true })).toBe(false);
    expect(mayExportEverything({ ...base, roles: ['owner'], userId: null })).toBe(false);
    // A grant list that is narrower than the role (an API token's) does not cover the export.
    expect(mayExportEverything({ ...base, roles: ['owner'], permissions: ['data:export'] })).toBe(false);
  });

  it('refuses a custom role that holds every permission but is not an owner or admin (Core roles)', async () => {
    const { exportEverything } = await import('../export-everything');
    const { permissionIds, PERMISSIONS } = await import('@/server/rbac/permissions');
    const { ForbiddenError } = await import('@/server/http/errors');
    const ids = [...new Set(PERMISSIONS.flatMap((permission) => permissionIds(permission)))];
    const assignments = [
      {
        app: 'crm' as const,
        role: 'custom:compliance',
        permissions: ids.filter((id) => id.startsWith('crm.')),
      },
      { app: 'core' as const, role: 'core.admin', permissions: ids.filter((id) => id.startsWith('core.')) },
    ];
    // The admin of org A is not on the member's private board. With a custom role the CRM treats
    // them as a guest or a member, so the app hides that board and the export must refuse.
    const person = { db, orgId: orgA, userId: fixture.orgs.a!.users.admin!.id, assignments };
    for (const roles of [['guest'], ['member']] as const) {
      const ctx = { ...person, roles: [...roles] };
      expect(mayExportEverything(ctx)).toBe(false);
      await expect(exportEverything(ctx)).rejects.toBeInstanceOf(ForbiddenError);
    }
    // Org B has no private board, so no board is hidden from anyone. The app still hides a closed
    // workspace, a private dashboard and every approved quote from a person who is not an owner
    // or admin, so the role decides.
    const ownerB = fixture.orgs.b!.users.owner!.id;
    const [closed] = await db
      .insert(schema.workspaces)
      .values({ orgId: orgB, name: 'CLOSED-WORKSPACE', kind: 'closed', position: 'z1', createdBy: ownerB })
      .returning();
    await db.insert(schema.dashboards).values({
      orgId: orgB,
      workspaceId: closed!.id,
      name: 'PRIVATE-DASHBOARD',
      config: { privacy: 'private' },
      position: 'a0',
      createdBy: ownerB,
    });
    const inB = { db, orgId: orgB, userId: crypto.randomUUID(), assignments };
    expect(mayExportEverything({ ...inB, roles: ['member'] })).toBe(false);
    await expect(exportEverything({ ...inB, roles: ['member'] })).rejects.toBeInstanceOf(ForbiddenError);
    const ofB = unzip(
      await bytesOf((await exportEverything({ ...inB, userId: ownerB, roles: ['owner'] })).body),
    );
    expect(ofB.get('workspaces.csv')).toContain('CLOSED-WORKSPACE');
    expect(ofB.get('dashboards.csv')).toContain('PRIVATE-DASHBOARD');
    // The same grants on a real admin, who sees every board, still export.
    const zip = await exportEverything({ ...person, roles: ['admin'] });
    expect((await bytesOf(zip.body)).byteLength).toBeGreaterThan(0);
  });

  it('keeps team assignments in people cells and leaves out the quotes of deals in the trash', async () => {
    const a = fixture.orgs.a!.users;
    const [alphaTeam] = await db
      .select()
      .from(schema.team)
      .where(and(eq(schema.team.organizationId, orgA), eq(schema.team.name, 'Alpha Sales')));
    const [bravoTeam] = await db
      .insert(schema.team)
      .values({ name: 'Bravo Crew', organizationId: orgB, createdAt: new Date() })
      .returning();
    const teamsBoard = await seedBoard(orgA, a.owner!.id, {
      at: 'a3',
      board: 'Alpha Teams',
      items: ['TEAM-ONLY-DEAL', 'TEAM-AND-PERSON-DEAL', 'TEAM-TRASHED-DEAL', 'TEAM-TRASHED-GROUP-DEAL'],
    });
    const boardId = teamsBoard.board.id;
    await db.insert(schema.columns).values([
      { orgId: orgA, boardId, key: 'owner', title: 'Owner', type: 'people', position: 'a3' },
      {
        orgId: orgA,
        boardId,
        key: 'sub_owner',
        title: 'Sub owner',
        type: 'people',
        scope: 'subitem',
        position: 'a4',
      },
    ]);
    const [teamOnly, teamAndPerson, trashedDeal, trashedGroupDeal] = teamsBoard.items;
    // A team of another organization in the cell must not be named.
    await db
      .update(schema.items)
      .set({ values: { owner: { ids: [], teamIds: [alphaTeam!.id, bravoTeam!.id] } } })
      .where(eq(schema.items.id, teamOnly!.id));
    await db
      .update(schema.items)
      .set({ values: { owner: { ids: [a.member!.id], teamIds: [alphaTeam!.id] } } })
      .where(eq(schema.items.id, teamAndPerson!.id));
    await db.insert(schema.items).values({
      orgId: orgA,
      boardId,
      groupId: teamsBoard.group.id,
      parentItemId: teamOnly!.id,
      name: 'TEAM-ONLY-SUBITEM',
      position: 'a0',
      values: { sub_owner: { ids: [], teamIds: [alphaTeam!.id] } },
    });
    await db.update(schema.items).set({ deletedAt: new Date() }).where(eq(schema.items.id, trashedDeal!.id));
    const [trashedGroup] = await db
      .insert(schema.groups)
      .values({ orgId: orgA, boardId, title: 'Gone', position: 'a1', deletedAt: new Date() })
      .returning();
    await db
      .update(schema.items)
      .set({ groupId: trashedGroup!.id })
      .where(eq(schema.items.id, trashedGroupDeal!.id));
    const binned = await seedBoard(orgA, a.owner!.id, {
      at: 'a4',
      board: 'Alpha Bin Two',
      items: ['TEAM-BINNED-BOARD-DEAL'],
      deleted: true,
    });
    const quote = (dealId: string, title: string) => ({
      orgId: orgA,
      dealId,
      customerId: crypto.randomUUID(),
      title,
      totalCents: BigInt(12_345),
      currency: 'USD',
      approvedBy: crypto.randomUUID(),
    });
    await db
      .insert(schema.commercialQuotes)
      .values([
        { ...quote(teamOnly!.id, 'QUOTE-LIVE'), customerName: 'Corner Store' },
        quote(trashedDeal!.id, 'QUOTE-OF-TRASHED-DEAL'),
        quote(trashedGroupDeal!.id, 'QUOTE-OF-TRASHED-GROUP'),
        quote(binned.items[0]!.id, 'QUOTE-OF-TRASHED-BOARD'),
      ]);

    signIn('a', 'owner');
    const response = await call(orgA);
    expect(response.status).toBe(200);
    const zip = unzip(new Uint8Array(await response.arrayBuffer()));
    const deals = zip.get('boards/003 Alpha Teams.csv')!;
    expect(deals.split('\r\n')[0]).toBe(
      '\ufeffItem ID,Deal,Group,Note,Owner,Owner (emails),Archived,Created,Updated',
    );
    expect(deals).toContain(`${teamOnly!.id},TEAM-ONLY-DEAL,Open,,Alpha Sales,,No,`);
    expect(deals).toMatch(
      /,TEAM-AND-PERSON-DEAL,Open,,"member a, Alpha Sales",member\.a\.[a-z0-9]+@test\.example,No,/,
    );
    expect(zip.get('boards/003 Alpha Teams (subitems).csv')).toContain(
      `${teamOnly!.id},TEAM-ONLY-DEAL,TEAM-ONLY-SUBITEM,,Alpha Sales,No,`,
    );

    const quotes = zip.get('quotes.csv')!;
    expect(quotes.trim().split('\r\n')).toHaveLength(2);
    expect(quotes.split('\r\n')[0]).toMatch(/,Approved,Customer$/);
    expect(quotes.split('\r\n')[1]).toMatch(/,QUOTE-LIVE,.*,Corner Store$/);
    expect(quotes).toMatch(
      new RegExp(`[0-9a-f-]{36},QUOTE-LIVE,${teamOnly!.id},TEAM-ONLY-DEAL,[0-9a-f-]{36},123\\.45,USD,`),
    );
    const everything = [...zip.values()].join('\n');
    for (const gone of ['QUOTE-OF-TRASHED', 'TEAM-TRASHED', 'TEAM-BINNED', 'Bravo', bravoTeam!.id]) {
      expect(everything).not.toContain(gone);
    }
  });

  it('view only: the export still works, and it stays locked when the CRM is not in the plan', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    await db.delete(entitlements).where(eq(entitlements.orgId, orgA));
    // A free trial that ended yesterday: the CRM is view only.
    await setEntitlement(edb, {
      orgId: orgA,
      module: 'crm',
      status: 'trialing',
      source: 'trial',
      periodEnd: new Date(Date.now() - 24 * 60 * 60 * 1000),
      seats: null,
      stripeSubscriptionId: null,
      stripePriceId: null,
    });
    clearEntitlementsCache();
    const { orgCrmAccess } = await import('@/server/entitlements');
    expect(await orgCrmAccess(orgA)).toBe('read_only');

    signIn('a', 'owner');
    const viewOnly = await call(orgA);
    expect(viewOnly.status).toBe(200);
    expect(unzip(new Uint8Array(await viewOnly.arrayBuffer())).get('boards/001 Alpha Deals.csv')).toContain(
      'ALPHA-ONE',
    );
    // View only does not widen who may export.
    signIn('a', 'member');
    expect((await call(orgA)).status).toBe(403);

    await revokeModule(edb, orgA, 'crm');
    clearEntitlementsCache();
    signIn('a', 'owner');
    const locked = await call(orgA);
    expect(locked.status).toBe(402);
    expect(((await locked.json()) as { error: { code: string } }).error.code).toBe('entitlement.missing');
  });

  it('stops an id scan between pages once a limit is reached (updates.csv and files.csv)', async () => {
    const { eachPage } = await import('../export-everything');
    const page = (from: number, size: number) =>
      Array.from({ length: size }, (_, i) => ({ id: `r${from + i}` }));
    const loads: (string | null)[] = [];
    let seen = 0;
    const load = async (afterId: string | null) => {
      loads.push(afterId);
      return page(loads.length * 1_000, 1_000);
    };
    // Stops after the second full page: no third read, and the answer says rows are missing.
    const whole = await eachPage(
      load,
      (rows) => {
        seen += rows.length;
      },
      () => loads.length >= 2,
    );
    expect(whole).toBe(false);
    expect(loads).toHaveLength(2);
    expect(seen).toBe(2_000);
    // A last, short page is complete even when the limit is over.
    expect(
      await eachPage(
        async () => page(0, 3),
        () => undefined,
        () => true,
      ),
    ).toBe(true);
  });

  it('stops reading at the time limit, closes the archive and says so in README.txt', async () => {
    const { exportEverything } = await import('../export-everything');
    const owner = { db, orgId: orgB, userId: fixture.orgs.b!.users.owner!.id, roles: ['owner' as const] };
    // The limit is already over: the short lists are in hand and written, and no board is read.
    const zip = unzip(await bytesOf((await exportEverything(owner, { maxMs: -1 })).body));
    // The index files hold what was read (no board), so they are in the ZIP, marked as cut short.
    expect([...zip.keys()]).toEqual([
      'workspaces.csv',
      'folders.csv',
      'automations.csv',
      'dashboards.csv',
      'members.csv',
      'teams.csv',
      'team_members.csv',
      'board_members.csv',
      'boards.csv',
      'columns.csv',
      'groups.csv',
      'README.txt',
    ]);
    expect(zip.get('workspaces.csv')).toContain('Bravo Deals workspace');
    expect(zip.get('boards.csv')!.trim().split('\r\n')).toHaveLength(1);
    const readme = zip.get('README.txt')!;
    expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
    expect(readme).not.toContain('This export is complete');
    expect(readme).toMatch(/^ {2}workspaces\.csv: Workspaces \(\d+ rows\)$/m);
    expect(readme).toMatch(/^ {2}members\.csv: People of the organization \(\d+ rows\)$/m);
    expect(readme).toContain('  quotes.csv: Approved quotes on deals (NOT EXPORTED)');
    expect(readme).toContain('  files.csv: Uploaded files: names and sizes, not the content (NOT EXPORTED)');
    expect(readme).toContain('  updates.csv: Updates and replies on items (NOT EXPORTED)');
    expect(readme).toContain('  boards.csv: Index of the boards and their files (CUT SHORT after 0 rows)');
    expect(readme).toContain('    boards/001 Bravo Deals.csv: NOT EXPORTED');
    expect(readme).toContain('    boards/002 Bravo Big.csv: NOT EXPORTED');
    expect(readme).not.toMatch(/[\u2013\u2014]|--/);
    expect([...zip.values()].join('\n')).not.toContain('ALPHA');
  });

  it('goes on after a file that cannot be read, and names it (F-138)', async () => {
    const { exportEverything } = await import('../export-everything');
    const owner = { db, orgId: orgB, userId: fixture.orgs.b!.users.owner!.id, roles: ['owner' as const] };
    // As on a database without the newest column of the quotes table.
    const stop = failReads(schema.commercialQuotes, 1);
    try {
      const zip = unzip(await bytesOf((await exportEverything(owner)).body));
      const readme = zip.get('README.txt')!;
      expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
      expect(readme).toContain('  quotes.csv: Approved quotes on deals (NOT EXPORTED because of an error)');
      expect(readme.match(/because of an error\)/g)).toHaveLength(1);
      expect(readme).not.toMatch(/3\.5 GB|[\u2013\u2014]|--/);
      expect(zip.get('boards/001 Bravo Deals.csv')).toContain('BRAVO-SECRET');
    } finally {
      stop();
    }
  });

  it('marks the files that depend on a board it could not read, and still exports the other boards', async () => {
    const { exportEverything } = await import('../export-everything');
    const owner = { db, orgId: orgB, userId: fixture.orgs.b!.users.owner!.id, roles: ['owner' as const] };
    // The groups of the first board cannot be read, so nothing of that board can be written.
    const stop = failReads(schema.groups, 1);
    try {
      const zip = unzip(await bytesOf((await exportEverything(owner)).body));
      const readme = zip.get('README.txt')!;
      expect(readme).toContain('    boards/001 Bravo Deals.csv: NOT EXPORTED because of an error');
      expect(zip.has('boards/001 Bravo Deals.csv')).toBe(false);
      expect(zip.has('boards/002 Bravo Big.csv')).toBe(true);
      expect(readme).not.toContain('boards/002 Bravo Big.csv:');
      // Their rows are matched to the items, so they cannot be called complete.
      for (const name of [
        'updates.csv',
        'files.csv',
        'quotes.csv',
        'groups.csv',
        'columns.csv',
        'boards.csv',
      ])
        expect(readme, name).toMatch(
          new RegExp(`^  ${name.replace('.', '\\.')}: .*because of an error`, 'm'),
        );
      expect(readme).toMatch(/^ {2}members\.csv: People of the organization \(\d+ rows\)$/m);
    } finally {
      stop();
    }
  });

  it('counts the time of a failed board against the limit, so the archive still closes', async () => {
    const { exportEverything } = await import('../export-everything');
    const owner = { db, orgId: orgB, userId: fixture.orgs.b!.users.owner!.id, roles: ['owner' as const] };
    // The read of the first board fails after ten minutes.
    const late = Date.now() + 600_000;
    let clock: { mockRestore: () => void } | undefined;
    const stop = failReads(schema.groups, 1, () => {
      clock = vi.spyOn(Date, 'now').mockReturnValue(late);
    });
    try {
      const zip = unzip(await bytesOf((await exportEverything(owner)).body));
      expect([...zip.keys()].filter((name) => name.startsWith('boards/'))).toEqual([]);
      const readme = zip.get('README.txt')!;
      expect(readme).toContain('    boards/001 Bravo Deals.csv: NOT EXPORTED because of an error');
      expect(readme).toMatch(
        /^ {4}boards\/001 Bravo Deals \(subitems\)\.csv: NOT EXPORTED because of an error$/m,
      );
      expect(readme).toMatch(/^ {4}boards\/002 Bravo Big\.csv: NOT EXPORTED$/m);
    } finally {
      clock?.mockRestore();
      stop();
    }
  });

  it('cuts a board of many pages short at the size limit and names it', async () => {
    const { exportEverything } = await import('../export-everything');
    const owner = { db, orgId: orgB, userId: fixture.orgs.b!.users.owner!.id, roles: ['owner' as const] };
    // The short lists and the first board fit; the first page of the big board (500 items) does not.
    const zip = unzip(await bytesOf((await exportEverything(owner, { maxBytes: 20_000 })).body));
    const readme = zip.get('README.txt')!;
    expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
    expect(readme).toContain('    boards/002 Bravo Big.csv: CUT SHORT after 500 rows');
    expect(readme).not.toContain('boards/001 Bravo Deals.csv:');
    // The rows that were read are in the archive, whole, and the index says how many.
    expect(zip.get('boards/002 Bravo Big.csv')!.trim().split('\r\n')).toHaveLength(501);
    expect(zip.get('boards/001 Bravo Deals.csv')).toContain('BRAVO-SECRET');
    expect(zip.get('boards.csv')).toMatch(/boards\/002 Bravo Big\.csv,,[0-9a-f-]{36},Bravo Big,.*,No,500,0,/);
    // Nothing after the cut is read.
    expect(readme).toContain('  updates.csv: Updates and replies on items (NOT EXPORTED)');
    expect(readme).toContain('  files.csv: Uploaded files: names and sizes, not the content (NOT EXPORTED)');
    expect(zip.has('updates.csv')).toBe(false);
    expect(zip.has('files.csv')).toBe(false);
  });

  it('streams a ZIP of more than 4.5 MB, whole and valid (F-138)', async () => {
    const owner = fixture.orgs.b!.users.owner!.id;
    const huge = await seedBoard(orgB, owner, { at: 'a9', board: 'Bravo Huge', items: ['BRAVO-HUGE-FIRST'] });
    // Notes that do not compress well: about 12 MB of CSV, on many updates too.
    const total = 6_000;
    for (let at = 1; at < total; at += 500) {
      await db.insert(schema.items).values(
        Array.from({ length: Math.min(500, total - at) }, (_, index) => ({
          orgId: orgB,
          boardId: huge.board.id,
          groupId: huge.group.id,
          name: `BRAVO-HUGE-${at + index}`,
          position: `b${String(at + index).padStart(5, '0')}`,
          values: { note: randomBytes(1_000).toString('hex') },
        })),
      );
    }
    const updateCount = 2_300;
    for (let at = 0; at < updateCount; at += 500) {
      await db.insert(schema.updates).values(
        Array.from({ length: Math.min(500, updateCount - at) }, (_, index) => ({
          orgId: orgB,
          boardId: huge.board.id,
          itemId: huge.items[0]!.id,
          authorId: owner,
          body: { type: 'doc' as const },
          bodyText: `HUGE-UPDATE-${at + index} ${randomBytes(100).toString('hex')}`,
          createdAt: new Date(Date.UTC(2026, 0, 1) + (updateCount - (at + index)) * 60_000),
        })),
      );
    }

    signIn('b', 'owner');
    const response = await call(orgB);
    expect(response.status).toBe(200);
    // A stream, not a buffer of the whole archive with its length known up front.
    expect(response.body).toBeInstanceOf(ReadableStream);
    expect(response.headers.get('content-length')).toBeNull();
    let chunks = 0;
    const parts: Uint8Array[] = [];
    const reader = response.body!.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      chunks += 1;
      parts.push(next.value);
    }
    const bytes = new Uint8Array(Buffer.concat(parts));
    expect(chunks).toBeGreaterThan(10);
    expect(bytes.length).toBeGreaterThan(4.5 * 1024 * 1024);

    // `unzip` inflates every entry and checks its size and CRC against the directory.
    const zip = unzip(bytes);
    expect([...zip.keys()].at(-1)).toBe('README.txt');
    const name = [...zip.keys()].find((key) => key.endsWith('Bravo Huge.csv'))!;
    const lines = zip.get(name)!.trim().split('\r\n').slice(1);
    expect(lines).toHaveLength(total);
    expect(new Set(lines.map((line) => line.split(',')[0])).size).toBe(total);
    expect(lines.filter((line) => /,[0-9a-f]{2000},/.test(line))).toHaveLength(total - 1);
    expect(zip.get('boards.csv')).toMatch(new RegExp(`Bravo Huge,.*,No,${total},0,`));
    // Updates are read in pages by id and written in time order, every one once.
    const updates = zip
      .get('updates.csv')!
      .trim()
      .split('\r\n')
      .slice(1)
      .filter((line) => line.includes('HUGE-UPDATE-'));
    expect(updates).toHaveLength(updateCount);
    expect(new Set(updates.map((line) => /HUGE-UPDATE-\d+/.exec(line)![0])).size).toBe(updateCount);
    const created = updates.map((line) => line.split(',').at(-2)!);
    expect(created).toEqual([...created].sort());
    expect(updates[0]).toContain(`HUGE-UPDATE-${updateCount - 1} `);
    const readme = zip.get('README.txt')!;
    expect(readme).toContain('This export is complete: every file holds all of its rows.');
    expect(readme).toContain(`updates.csv: Updates and replies on items (`);
    expect([...zip.values()].join('\n')).not.toContain('ALPHA');
    // On record before the first byte was read, with what is known then.
    expect(auditMock.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: orgB,
        action: 'data.exported',
        metadata: expect.objectContaining({ scope: 'everything', format: 'zip' }),
      }),
    );
  });
});
