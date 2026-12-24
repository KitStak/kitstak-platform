/**
 * Files on items and updates: who may add, open and remove one, what is refused, and what the
 * browser is told. Against the dev Postgres with isolated throwaway orgs; the object store is kept in
 * memory.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';
import { bytesOf, unzip } from './zip-fixture';

const stored = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock('@/server/storage', async (original) => ({
  ...(await original<typeof import('@/server/storage')>()),
  objectStore: () => ({
    put: async (key: string, bytes: Uint8Array) => {
      stored.set(key, bytes);
    },
    get: async (key: string) => stored.get(key) ?? null,
    delete: async (key: string) => {
      stored.delete(key);
    },
  }),
}));

const available = await databaseAvailable();
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const png = (name = 'photo.png') => new File([PNG], name, { type: 'image/png' });
const note = (body: string, name = 'note.txt') => new File([body], name, { type: 'text/plain' });

describe.skipIf(!available)('files (integration)', async () => {
  const { db } = await import('@/server/db');
  const schema = await import('@/server/db/schema');
  const { deleteFile, listBoardFiles, listItemFiles, readFileForDownload, uploadFile } =
    await import('../files');
  const { exportEverything } = await import('../export-everything');
  const { purgeExpiredTrash } = await import('../admin-trash');
  const { changeItemLifecycle } = await import('../items');
  const { permissionsFor } = await import('@/server/rbac/permissions');
  const { NotFoundError, ValidationError } = await import('@/server/http/errors');

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let other: TestOrg;
  let boardId: string;
  let itemId: string;
  let updateId: string;
  let otherItemId: string;

  const place = async (target: TestOrg) => {
    const [workspace] = await db
      .insert(schema.workspaces)
      .values({ orgId: target.orgId, name: 'Files', position: 'a0' })
      .returning();
    const [board] = await db
      .insert(schema.boards)
      .values({ orgId: target.orgId, workspaceId: workspace!.id, name: 'Files', position: 'a0' })
      .returning();
    const [group] = await db
      .insert(schema.groups)
      .values({ orgId: target.orgId, boardId: board!.id, title: 'Open', position: 'a0' })
      .returning();
    const [item] = await db
      .insert(schema.items)
      .values({ orgId: target.orgId, boardId: board!.id, groupId: group!.id, name: 'Deal', position: 'a0' })
      .returning();
    return { boardId: board!.id, itemId: item!.id };
  };

  beforeAll(async () => {
    fixture = await createTestOrgs([
      { key: 'files-a', users: { owner: 'owner', viewer: 'viewer' } },
      { key: 'files-b', users: { owner: 'owner' } },
    ]);
    org = fixture.orgs['files-a']!;
    other = fixture.orgs['files-b']!;
    ({ boardId, itemId } = await place(org));
    ({ itemId: otherItemId } = await place(other));
    const [update] = await db
      .insert(schema.updates)
      .values({
        orgId: org.orgId,
        boardId,
        itemId,
        authorId: org.users.owner!.id,
        body: { type: 'doc', content: [] },
        bodyText: 'hello',
      })
      .returning();
    updateId = update!.id;
  });
  afterAll(async () => {
    await fixture?.cleanup();
  });

  it('keeps a file on an item and hands the same bytes back, shown in place', async () => {
    const ctx = await ctxFor(org, 'owner');
    const file = await uploadFile(ctx, { itemId, columnKey: 'docs', file: png('../a/My "photo".png') });
    expect(file).toMatchObject({
      name: 'My photo.png',
      mime: 'image/png',
      size: PNG.byteLength,
      boardId,
      itemId,
      updateId: null,
      columnKey: 'docs',
      uploadedBy: org.users.owner!.id,
      url: `/api/v1/orgs/${org.orgId}/files/${file.id}`,
    });
    const shown = await readFileForDownload(ctx, file.id, false);
    expect(Buffer.from(shown.body)).toEqual(Buffer.from(PNG));
    expect(shown.headers).toMatchObject({
      'Content-Type': 'image/png',
      'Content-Length': String(PNG.byteLength),
      'X-Content-Type-Options': 'nosniff',
    });
    expect(shown.headers['Content-Disposition']).toMatch(/^inline;/);
    expect(shown.headers['Content-Security-Policy']).toContain('sandbox');
    const saved = await readFileForDownload(ctx, file.id, true);
    expect(saved.headers['Content-Disposition']).toMatch(/^attachment;/);
    expect((await listItemFiles(ctx, itemId)).map((row) => row.id)).toContain(file.id);
    expect((await listBoardFiles(ctx, boardId)).map((row) => row.id)).toContain(file.id);
  });

  it('cuts a long name before an emoji, never through it', async () => {
    const ctx = await ctxFor(org, 'owner');
    const file = await uploadFile(ctx, { itemId, file: png(`${'a'.repeat(199)}\u{1F600}.png`) });
    expect(file.name).toBe('a'.repeat(199));
  });

  it('never shows text in place', async () => {
    const ctx = await ctxFor(org, 'owner');
    const file = await uploadFile(ctx, { itemId, file: note('<script>alert(1)</script>') });
    const shown = await readFileForDownload(ctx, file.id, false);
    expect(shown.headers['Content-Disposition']).toMatch(/^attachment;/);
  });

  it('attaches a file to an update of the same item only', async () => {
    const ctx = await ctxFor(org, 'owner');
    expect(await uploadFile(ctx, { itemId, updateId, file: note('on the update') })).toMatchObject({
      updateId,
    });
    await expect(
      uploadFile(ctx, { itemId, updateId: crypto.randomUUID(), file: note('x') }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('refuses an empty file, a kind that is not allowed and bytes that are not what they say', async () => {
    const ctx = await ctxFor(org, 'owner');
    for (const file of [
      note(''),
      new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' }),
      new File(['<p>'], 'a.html', { type: 'text/html' }),
      new File(['not a picture'], 'a.png', { type: 'image/png' }),
    ])
      await expect(uploadFile(ctx, { itemId, file })).rejects.toBeInstanceOf(ValidationError);
  });

  it('is closed to another organization and to someone who may only look', async () => {
    const file = await uploadFile(await ctxFor(org, 'owner'), { itemId, file: note('ours') });
    const stranger = await ctxFor(other, 'owner');
    await expect(readFileForDownload(stranger, file.id, false)).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteFile(stranger, file.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(uploadFile(stranger, { itemId, file: note('x') })).rejects.toBeInstanceOf(NotFoundError);
    expect(await listItemFiles(stranger, otherItemId)).toEqual([]);
    // The route asks for `file:write` before it calls the service.
    expect(permissionsFor(['viewer'])).not.toContain('file:write');
  });

  it('no longer lists or opens a removed file', async () => {
    const ctx = await ctxFor(org, 'owner');
    const file = await uploadFile(ctx, { itemId, file: note('gone') });
    expect(await deleteFile(ctx, file.id)).toEqual({ id: file.id });
    await expect(readFileForDownload(ctx, file.id, false)).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteFile(ctx, file.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await listItemFiles(ctx, itemId)).map((row) => row.id)).not.toContain(file.id);
  });

  const documents = async (id: string) =>
    (
      await db.execute<{ owner_id: string; content_type: string; gone: boolean }>(sql`
        select owner_id, content_type, deleted_at is not null as gone from core.document_files
         where id = ${id}::uuid and app = 'crm'`)
    ).rows;
  const keyOf = async (id: string) =>
    (
      await db
        .select({ key: schema.files.storageKey })
        .from(schema.files)
        .where(sql`id = ${id}`)
    )[0]?.key;

  it('keeps a new file in the documents service only', async () => {
    const ctx = await ctxFor(org, 'owner');
    const before = stored.size;
    const file = await uploadFile(ctx, { itemId: itemId.toUpperCase(), file: note('new home') });
    expect(stored.size).toBe(before);
    expect(await keyOf(file.id)).toBeNull();
    expect(await documents(file.id)).toEqual([{ owner_id: itemId, content_type: 'text/plain', gone: false }]);
    expect(Buffer.from((await readFileForDownload(ctx, file.id, false)).body).toString()).toBe('new home');
    await deleteFile(ctx, file.id);
    expect(await documents(file.id)).toMatchObject([{ gone: true }]);
  });

  it('leaves a removed file removed when its item comes back from the trash', async () => {
    const ctx = await ctxFor(org, 'owner');
    const kept = await uploadFile(ctx, { itemId, file: note('kept') });
    const removed = await uploadFile(ctx, { itemId, file: note('removed') });
    await deleteFile(ctx, removed.id);
    await changeItemLifecycle(ctx, itemId, 'delete');
    await changeItemLifecycle(ctx, itemId, 'restore');
    const listed = (await listItemFiles(ctx, itemId)).map((row) => row.id);
    expect(listed).toContain(kept.id);
    expect(listed).not.toContain(removed.id);
    expect(Buffer.from((await readFileForDownload(ctx, kept.id, false)).body).toString()).toBe('kept');
    await expect(readFileForDownload(ctx, removed.id, false)).rejects.toBeInstanceOf(NotFoundError);
    expect(await documents(removed.id)).toMatchObject([{ gone: true }]);
  });

  it('keeps an old Office file under its own kind, as a download', async () => {
    const ctx = await ctxFor(org, 'owner');
    const bytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 1]);
    const file = await uploadFile(ctx, {
      itemId,
      file: new File([bytes], 'old.doc', { type: 'application/msword' }),
    });
    expect(file.mime).toBe('application/msword');
    const shown = await readFileForDownload(ctx, file.id, false);
    expect(Buffer.from(shown.body)).toEqual(Buffer.from(bytes));
    expect(shown.headers['Content-Disposition']).toMatch(/^attachment;/);
  });

  it('still opens and removes a file from the object store', async () => {
    const ctx = await ctxFor(org, 'owner');
    const key = `${org.orgId}/${crypto.randomUUID()}`;
    stored.set(key, PNG);
    const [row] = await db
      .insert(schema.files)
      .values({
        orgId: org.orgId,
        boardId,
        itemId,
        name: 'old.png',
        mime: 'image/png',
        size: 12,
        storageKey: key,
      })
      .returning();
    const shown = await readFileForDownload(ctx, row!.id, false);
    expect(Buffer.from(shown.body)).toEqual(Buffer.from(PNG));
    expect(shown.headers['Content-Disposition']).toMatch(/^inline;/);
    expect(await documents(row!.id)).toEqual([]);
    await deleteFile(ctx, row!.id);
    await expect(readFileForDownload(ctx, row!.id, false)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('gives a file exactly one home', async () => {
    const ctx = await ctxFor(org, 'owner');
    const refused = { cause: { code: '23514', constraint: 'files_one_home' } };
    const values = { orgId: org.orgId, boardId, itemId, name: 'x', mime: 'text/plain', size: 1 };
    await expect(db.insert(schema.files).values(values)).rejects.toMatchObject(refused);
    const file = await uploadFile(ctx, { itemId, file: note('one home') });
    await expect(
      db
        .update(schema.files)
        .set({ storageKey: 'a/b' })
        .where(sql`id = ${file.id}`),
    ).rejects.toMatchObject(refused);
  });

  it('lets the earlier release store a file while the core table is not there yet', async () => {
    const { Client } = await import('pg');
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    const insert = (key: string | null) =>
      client.query(
        "insert into crm.files (org_id, name, mime, size, storage_key) values ($1, 'a', 'text/plain', 1, $2)",
        [org.orgId, key],
      );
    try {
      await client.query('begin');
      // The CRM runner goes before the core runner. Everything here is rolled back.
      await client.query('alter table core.document_files rename to document_files_gone');
      expect((await insert(`probe/${org.orgId}`)).rowCount).toBe(1);
      await expect(insert(null)).rejects.toThrow(/document_files/);
    } finally {
      await client.query('rollback');
      await client.end();
    }
  });

  it('exports a file with no storage key', async () => {
    const ctx = await ctxFor(org, 'owner');
    const file = await uploadFile(ctx, { itemId, file: note('exported', 'exported.txt') });
    const zip = unzip(await bytesOf((await exportEverything(ctx)).body));
    const row = zip
      .get('files.csv')
      ?.split('\r\n')
      .find((line) => line.includes('exported.txt'));
    expect(row).toMatch(new RegExp(`^${file.id},exported\\.txt,text/plain,${file.size},.*,${itemId},`));
  });

  it('deletes the file with its item, its board and its organization', async () => {
    const owner = await ctxFor(org, 'owner');
    const place1 = await place(org);
    const place2 = await place(org);
    const withItem = await uploadFile(owner, { itemId: place1.itemId, file: note('item') });
    const withBoard = await uploadFile(owner, { itemId: place2.itemId, file: note('board') });
    const past = new Date(Date.now() - 400 * 86_400_000);
    await db
      .update(schema.items)
      .set({ deletedAt: past })
      .where(sql`id = ${place1.itemId}`);
    await db
      .update(schema.boards)
      .set({ deletedAt: past })
      .where(sql`id = ${place2.boardId}`);
    await purgeExpiredTrash(owner);
    expect(await documents(withItem.id)).toEqual([]);
    expect(await documents(withBoard.id)).toEqual([]);

    const gone = await createTestOrgs([{ key: 'files-c', users: { owner: 'owner' } }]);
    const target = gone.orgs['files-c']!;
    const last = await uploadFile(await ctxFor(target, 'owner'), {
      itemId: (await place(target)).itemId,
      file: note('organization'),
    });
    expect(await documents(last.id)).toHaveLength(1);
    await gone.cleanup();
    expect(await documents(last.id)).toEqual([]);
  });

  it('gives the guard role only the CRM files of its own organization', async () => {
    const file = await uploadFile(await ctxFor(org, 'owner'), { itemId, file: note('guarded') });
    const { Client } = (await import('pg')).default;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query('begin');
      // The guard scripts make this role after the migrations. Everything here is rolled back.
      await client.query(
        "do $$ begin if not exists (select from pg_roles where rolname = 'crm_app') then create role crm_app nologin nosuperuser nobypassrls noinherit; end if; end $$",
      );
      const migration = readFileSync(resolve(process.cwd(), 'drizzle/0013_core_documents.sql'), 'utf8');
      await client.query(migration.split('--> statement-breakpoint')[0]!);
      await client.query('grant usage on schema core to crm_app');
      await client.query('set local role crm_app');
      const seen = async (orgId: string) => {
        await client.query("select set_config('crm.org_id', $1, true)", [orgId]);
        return (await client.query('select id from core.document_files where id = $1', [file.id])).rowCount;
      };
      expect(await seen(org.orgId)).toBe(1);
      expect(await seen(other.orgId)).toBe(0);
      expect(await seen('')).toBe(0);
      await seen(org.orgId);
      await expect(
        client.query(
          "insert into core.document_files(org_id,app,purpose,owner_type,owner_id,name,content_type,size_bytes,sha256,storage,data) values($1,'projects','attachment','task','1','x','text/plain',1,repeat('0',64),'db','x')",
          [org.orgId],
        ),
      ).rejects.toThrow(/row-level security/);
    } finally {
      await client.query('rollback');
      await client.end();
    }
  });
});
