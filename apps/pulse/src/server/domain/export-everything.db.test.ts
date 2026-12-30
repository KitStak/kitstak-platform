/**
 * "Download everything" as a stream (F-207), against a real database: the archive is whole and
 * valid past the 4.5 MB a serverless function may send as one buffer, a refusal comes before the
 * first byte, and an export that is not complete says so. Skipped when no database answers.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PgDatabase } from 'drizzle-orm/pg-core';
import { INCOMPLETE_COMMENT, TOO_LARGE_COMMENT } from '@kitstak/export-archive/readme';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { readZip, readZipStream } from '@/test/read-zip';
import type { DomainContext } from './_shared';

const getApiContext = vi.fn();
vi.mock('@/server/session', () => ({ getApiContext, auditDenied: async () => undefined }));
vi.mock('@/server/plan-gate', () => ({
  assertPlanAllows: async () => undefined,
  isPlanSafeMethod: (method: string) => method === 'GET',
}));

const { GET } = await import('@/app/api/v1/export/[file]/route');
const { GET: getTemplate } = await import('@/app/api/v1/templates/[file]/route');
const { exportEverything } = await import('./exports');
const { createClient } = await import('./catalog');
const { createJob } = await import('./jobs');

const ready = await databaseReady();
const ROWS = 25_000;

describe.skipIf(!ready)('Pulse download everything, streamed (F-207)', { timeout: 180_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;

  const get = (query = '') =>
    GET(new Request(`https://pulse.test/api/v1/export/everything.zip${query}`), {
      params: Promise.resolve({ file: 'everything.zip' }),
    });
  const exportsLogged = async () =>
    (
      await org.query<{ n: number }>(
        "select count(*)::int as n from pulse.activity where org_id = $1 and verb = 'export.run' and meta->>'stream' = 'everything'",
        [org.orgId],
      )
    )[0]!.n;
  const find = (files: Map<string, string>, part: string) =>
    [...files.keys()].find((name) => name.includes(part));

  beforeAll(async () => {
    org = await createTestOrg('pulse-everything');
    other = await createTestOrg('pulse-everything-other');
    owner = await org.member('owner', 'Olive Owner');
    getApiContext.mockResolvedValue({
      user: { id: owner.userId, name: owner.userName },
      org: { id: org.orgId, slug: org.slug },
      orgRole: 'owner',
    });
    const client = await createClient(owner, { name: 'Keeper Goods' });
    await createJob(owner, { name: 'Keeper job', clientId: client.id, status: 'active', plannedUnits: '10' });
    await createClient(await other.member('owner'), { name: 'Somebody Else Goods' });
    // Names that do not compress well: about 12 MB in the clients file.
    await org.query(
      `insert into pulse.clients (org_id, code, name)
       select $1, 'BIG-' || n, n || ' ' || (select string_agg(md5(random()::text || n || i), '') from generate_series(1, 15) as i)
       from generate_series(1, $2::int) as n`,
      [org.orgId, ROWS],
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('streams a whole, valid ZIP of more than 4.5 MB', async () => {
    const before = await exportsLogged();
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename=".*everything.*\.zip"$/,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-length')).toBeNull();
    let chunks = 0;
    const parts: Uint8Array[] = [];
    const reader = response.body!.getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      chunks += 1;
      parts.push(next.value);
    }
    const bytes = new Uint8Array(Buffer.concat(parts));
    expect(chunks).toBeGreaterThan(10);
    expect(bytes.length).toBeGreaterThan(4.5 * 1024 * 1024);
    const { files, comment } = readZip(bytes);
    expect(comment).toBe('');
    const names = [...files.keys()];
    expect(names.at(-1)).toBe('README.txt');
    expect(files.get('README.txt')).toContain('This export is complete.');
    const clients = files.get(find(files, 'clients')!)!;
    expect(clients.trimEnd().split('\r\n')).toHaveLength(ROWS + 2);
    expect(clients).toContain('Keeper Goods');
    expect(files.get(find(files, 'jobs')!)).toContain('Keeper job');
    expect([...files.values()].join('\n')).not.toContain('Somebody Else Goods');
    expect(await exportsLogged()).toBe(before + 1);
  });

  it('refuses a bad date range before the first byte and does not log an export', async () => {
    const before = await exportsLogged();
    const response = await get('?from=2026-02-01&to=2026-01-01');
    expect(response.status).toBe(422);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await exportsLogged()).toBe(before);
  });

  it('names the files that did not fit the time and the size limit', async () => {
    for (const options of [{ maxMs: -1 }, { maxBytes: 0 }]) {
      const { files, comment } = await readZipStream((await exportEverything(owner, {}, options)).body);
      expect(comment).toBe(TOO_LARGE_COMMENT);
      const readme = files.get('README.txt')!;
      expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
      expect(readme).toMatch(/jobs[^\n]*: NOT EXPORTED/);
      expect(find(files, 'clients')).toBeDefined();
      expect(find(files, 'jobs')).toBeUndefined();
    }
  });

  it('goes on after a file that could not be read, and names it', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // The export is made first, so the failure hits a read of the stream and not the access check.
    const { body } = await exportEverything(owner);
    const real = PgDatabase.prototype.execute;
    let failed = 0;
    vi.spyOn(PgDatabase.prototype, 'execute').mockImplementation(function (this: never, query: never) {
      if (
        failed === 0 &&
        JSON.stringify(query, (key, v) => (key === 'table' ? undefined : v)).includes('pulse.jobs j')
      ) {
        failed += 1;
        throw new Error('the connection was lost');
      }
      return real.call(this, query);
    } as never);
    const { files, comment } = await readZipStream(body);
    expect(failed).toBe(1);
    expect(comment).toBe(INCOMPLETE_COMMENT);
    expect(files.get('README.txt')).toContain('NOT EXPORTED because of an error');
    expect(files.get('README.txt')).not.toContain('the connection was lost');
    expect(find(files, 'clients')).toBeDefined();
    expect(files.size).toBeGreaterThan(2);
    expect(logged).toHaveBeenCalled();
  });

  it('still sends every import template in one ZIP', async () => {
    const response = await getTemplate(new Request('https://pulse.test/api/v1/templates/all.zip'), {
      params: Promise.resolve({ file: 'all.zip' }),
    });
    expect(response.status).toBe(200);
    const { files, comment } = await readZipStream(response.body!);
    expect(comment).toBe('');
    expect(files.size).toBe(17 * 2 + 1);
    expect(find(files, 'production-how-to')).toBeDefined();
  });
});
