/**
 * F-199: a file kept in Vercel Blob is stored private and is sent by the route itself, after the
 * access check and with the same headers as a file kept in the database. The browser never gets a
 * storage address. The real domain layer and database run; only the session and the Blob store are
 * set here.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const { getApiContext, auditDenied, put, get } = vi.hoisted(() => {
  process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';
  return { getApiContext: vi.fn(), auditDenied: vi.fn(), put: vi.fn(), get: vi.fn() };
});
vi.mock('@/server/session', () => ({ getApiContext, auditDenied }));
vi.mock('@vercel/blob', () => ({ put, get }));

const ready = await databaseReady(['pm.attachments']);
const PRIVATE_HOST = 'https://store.private.blob.vercel-storage.com';
const PUBLIC_HOST = 'https://store.public.blob.vercel-storage.com';
const TEXT = 'Quote for the spring order';

describe.skipIf(!ready)('Files kept in Vercel Blob (F-199)', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let outsider: DomainContext;
  let stranger: DomainContext;
  let projectId: string;

  const as = (ctx: DomainContext | null) =>
    getApiContext.mockResolvedValue(
      ctx && {
        org: { id: ctx.orgId, slug: ctx.orgSlug },
        user: { id: ctx.userId, name: ctx.userName },
        orgRole: ctx.orgRole,
        coreAssignments: [{ app: 'core', role: 'core.member', permissions: ['core.org.read'] }],
      },
    );
  const open = async (id: string, query = ''): Promise<Response> => {
    const { GET } = await import('./route');
    return GET(new Request(`https://projects.test/api/v1/attachments/${id}${query}`), {
      params: Promise.resolve({ id }),
    });
  };
  const upload = async (name = 'quote.txt', contentType = 'text/plain') => {
    const { uploadAttachment } = await import('@/server/domain');
    return uploadAttachment(owner, { projectId, name, contentType, bytes: new TextEncoder().encode(TEXT) });
  };
  /** A row written without the app: a file in the database, or one an earlier release made public. */
  const insertFile = async (storage: 'db' | 'blob', key: string | null, data: Buffer | null) => {
    const id = crypto.randomUUID();
    await org.query(
      `insert into pm.attachments (id, org_id, project_id, name, content_type, size_bytes, storage, storage_key, data)
       values ($1, $2, $3, 'quote.txt', 'text/plain', $4, $5, $6, $7)`,
      [id, org.orgId, projectId, TEXT.length, storage, key, data],
    );
    return id;
  };

  beforeAll(async () => {
    const { createProject } = await import('@/server/domain');
    org = await createTestOrg('blob-files');
    other = await createTestOrg('blob-files-other');
    owner = await org.member('owner');
    outsider = await org.member('guest');
    stranger = await other.member('owner');
    projectId = (await createProject(owner, { key: 'BLOB', name: 'Blob files' })).id;
  });

  beforeEach(() => {
    put.mockReset().mockImplementation(async (path: string) => ({ url: `${PRIVATE_HOST}/${path}` }));
    get.mockReset().mockImplementation(async () => ({
      statusCode: 200,
      stream: new Response(TEXT).body,
      blob: { contentType: 'text/html' },
    }));
    as(owner);
  });

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('stores a new file with private access and keeps no copy in the database', async () => {
    const file = await upload();
    expect(put).toHaveBeenCalledOnce();
    expect(put.mock.calls[0]?.[2]).toMatchObject({ access: 'private', token: 'test-blob-token' });
    const [row] = await org.query('select storage, storage_key, data from pm.attachments where id = $1', [
      file.id,
    ]);
    expect(row).toMatchObject({ storage: 'blob', data: null });
    expect(row?.storage_key).toContain(PRIVATE_HOST);
    expect(JSON.stringify(file)).not.toContain('blob.vercel-storage.com');
  });

  it('sends the bytes with the headers a file in the database gets, and no address', async () => {
    const stored = await open(await insertFile('db', null, Buffer.from(TEXT)));
    expect(get).not.toHaveBeenCalled();
    const answer = await open((await upload()).id);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe(TEXT);
    expect(get.mock.calls[0]).toEqual([
      expect.stringContaining(PRIVATE_HOST),
      { access: 'private', token: 'test-blob-token' },
    ]);
    const headers = Object.fromEntries(answer.headers);
    expect(headers).toEqual(Object.fromEntries(stored.headers));
    expect(headers).toMatchObject({
      'content-type': 'text/plain',
      'content-length': String(TEXT.length),
      'content-disposition': "inline; filename*=UTF-8''quote.txt",
      'x-content-type-options': 'nosniff',
    });
    expect(headers['cache-control']).toMatch(/^private/);
    expect(headers['content-security-policy']).toMatch(/default-src 'none'.*sandbox/);
    expect(headers).not.toHaveProperty('location');
  });

  it('downloads a file on request, and always one that could run in the browser', async () => {
    const text = await open((await upload()).id, '?download=1');
    expect(text.headers.get('content-disposition')).toMatch(/^attachment/);
    const page = await open((await upload('page.html', 'text/html')).id);
    expect(page.headers.get('content-type')).toBe('application/octet-stream');
    expect(page.headers.get('content-disposition')).toMatch(/^attachment/);
  });

  it('never sends the browser to a file an earlier release made public', async () => {
    const answer = await open(await insertFile('blob', `${PUBLIC_HOST}/projects/quote.txt`, null));
    expect(answer.status).toBe(200);
    expect(answer.headers.has('location')).toBe(false);
    expect(await answer.text()).toBe(TEXT);
  });

  it('refuses a person without access before the store is asked', async () => {
    const { id } = await upload();
    for (const [ctx, status] of [
      [null, 401],
      [stranger, 404],
      [outsider, 404],
    ] as const) {
      as(ctx);
      const answer = await open(id);
      expect(answer.status).toBe(status);
      expect(await answer.text()).not.toContain('blob.vercel-storage.com');
    }
    expect(get).not.toHaveBeenCalled();
  });

  it('answers not found when the store no longer has the file', async () => {
    const { id } = await upload();
    get.mockResolvedValue(null);
    expect((await open(id)).status).toBe(404);
  });
});
