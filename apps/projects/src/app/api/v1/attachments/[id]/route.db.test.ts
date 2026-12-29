/**
 * F-217: a file an earlier release kept in the public Blob store is sent by the route itself, after
 * the access check and with the same headers as every other file. The browser never gets its address.
 * The real domain layer and database run; only the session and the answer of the store are set here.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const { getApiContext, auditDenied, orgProjectsAccess } = vi.hoisted(() => ({
  getApiContext: vi.fn(),
  auditDenied: vi.fn(),
  orgProjectsAccess: vi.fn(async () => 'full'),
}));
vi.mock('@/server/session', () => ({ getApiContext, auditDenied }));
vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgProjectsAccess,
}));

const ready = await databaseReady(['pm.attachments', 'core.document_files']);
const ADDRESS = 'https://store.public.blob.vercel-storage.com/projects/proof.png';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe.skipIf(!ready)('Files an earlier release kept in the public Blob store (F-217)', () => {
  const store = vi.fn<typeof fetch>();
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let guest: DomainContext;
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
  const oldFile = async (address = ADDRESS, contentType = 'image/png') => {
    const id = crypto.randomUUID();
    await org.query(
      `insert into pm.attachments (id, org_id, project_id, name, content_type, size_bytes, storage, storage_key)
       values ($1, $2, $3, 'proof.png', $4, $5, 'blob', $6)`,
      [id, org.orgId, projectId, contentType, PNG.byteLength, address],
    );
    return id;
  };

  beforeAll(async () => {
    const { createProject } = await import('@/server/domain');
    org = await createTestOrg('blob-files');
    other = await createTestOrg('blob-files-other');
    owner = await org.member('owner');
    guest = await org.member('guest');
    stranger = await other.member('owner');
    projectId = (await createProject(owner, { key: 'BLOB', name: 'Blob files', visibility: 'private' })).id;
  });

  beforeEach(() => {
    store.mockReset().mockImplementation(async () => new Response(PNG, { headers: { 'X-Store': '1' } }));
    vi.stubGlobal('fetch', store);
    as(owner);
    orgProjectsAccess.mockReset().mockResolvedValue('full');
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await org?.destroy();
    await other?.destroy();
  });

  it('sends the file with the headers every other file gets, and no address', async () => {
    const { uploadAttachment } = await import('@/server/domain');
    const file = { projectId, name: 'proof.png', contentType: 'image/png', bytes: PNG };
    const current = await open((await uploadAttachment(owner, file)).id);
    expect(new Uint8Array(await current.arrayBuffer())).toEqual(PNG);
    expect(store).not.toHaveBeenCalled();

    const old = await open(await oldFile());
    expect(old.status).toBe(200);
    expect(new Uint8Array(await old.arrayBuffer())).toEqual(PNG);
    expect(String(store.mock.calls[0]?.[0])).toBe(ADDRESS);
    const headers = Object.fromEntries(old.headers);
    expect(headers).toEqual(Object.fromEntries(current.headers));
    expect(headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff' });
    expect(headers['content-disposition']).toMatch(/^inline/);
    expect(headers['cache-control']).toMatch(/^private/);
    expect(headers['content-security-policy']).toMatch(/default-src 'none'.*sandbox/);
    expect(headers).not.toHaveProperty('location');
  });

  it('downloads a file on request, and always one that could run in the browser', async () => {
    const asked = await open(await oldFile(), '?download=1');
    expect(asked.headers.get('content-disposition')).toMatch(/^attachment/);
    const page = await open(await oldFile(ADDRESS, 'text/html'));
    expect(page.headers.get('content-type')).toBe('application/octet-stream');
    expect(page.headers.get('content-disposition')).toMatch(/^attachment/);
  });

  it('refuses a person without access before the store is asked', async () => {
    const id = await oldFile();
    for (const [ctx, status] of [
      [null, 401],
      [stranger, 404],
      [guest, 404],
    ] as const) {
      as(ctx);
      const answer = await open(id);
      expect(answer.status).toBe(status);
      expect(await answer.text()).not.toContain('blob.vercel-storage.com');
    }
    expect(store).not.toHaveBeenCalled();
  });

  it('opens files on a view only plan, and none once Projects is not in the plan (F-241)', async () => {
    const id = await oldFile();
    orgProjectsAccess.mockResolvedValue('read_only');
    expect((await open(id)).status).toBe(200);
    store.mockClear();
    orgProjectsAccess.mockResolvedValue('locked');
    const refused = await open(id);
    expect(refused.status).toBe(402);
    expect(await refused.json()).toMatchObject({ error: { code: 'NOT_ENTITLED' } });
    expect(store).not.toHaveBeenCalled();
  });

  it('asks no other host', async () => {
    for (const address of [
      'https://files.example.test/proof.png',
      'http://store.public.blob.vercel-storage.com/proof.png',
      'https://store.public.blob.vercel-storage.com.example.test/proof.png',
      'proof.png',
    ])
      expect((await open(await oldFile(address))).status, address).toBe(404);
    expect(store).not.toHaveBeenCalled();
  });

  it('says so when the store has lost the file or fails, without its address', async () => {
    const id = await oldFile();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const [answer, status] of [
      [404, 404],
      [503, 500],
    ] as const) {
      store.mockResolvedValue(new Response('no', { status: answer }));
      const sent = await open(id);
      expect(sent.status).toBe(status);
      expect(await sent.text()).not.toContain('blob.vercel-storage.com');
    }
  });
});
