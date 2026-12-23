/**
 * "Download everything" as a stream (F-138), against the local database and through the real
 * route handler and wrapper, with only the session and the plan level stood in:
 *
 *   - a ZIP of more than 4.5 MB (the most a serverless function may answer as one buffer) arrives
 *     whole and valid, as a stream;
 *   - reading stops at the time limit, the archive still closes, and README.txt says what is missing;
 *   - the export is on record before the first byte is read.
 * Skipped with no database.
 */
import { crc32, inflateRawSync } from 'node:zlib';
import { PgDatabase } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

const { getApiContext, auditDenied } = vi.hoisted(() => ({ getApiContext: vi.fn(), auditDenied: vi.fn() }));
vi.mock('@/server/session', () => ({ getApiContext, auditDenied }));
vi.mock('@/server/plan-gate', () => ({
  assertPlanAllows: async () => undefined,
  isPlanSafeMethod: (method: string) => method === 'GET',
}));

const { GET } = await import('@/app/api/v1/export/everything.zip/route');
const { exportEverything } = await import('./doc-exports');
const { ensureLedgerSetup } = await import('./setup');

const ready = await databaseReady();
if (!ready && process.env.REQUIRE_DB === '1') throw new Error('Ledger export test requires Postgres');

/** Reads a ZIP back into its files from the directory at its end: inflates each entry and checks its size and CRC. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // An archive that is not complete ends with a comment, which must reach exactly to the end.
  const end = Buffer.from(bytes).lastIndexOf('PK\u0005\u0006', undefined, 'latin1');
  expect(end).toBeGreaterThanOrEqual(0);
  expect(end + 22 + view.getUint16(end + 20, true)).toBe(bytes.length);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = new Map<string, string>();
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  for (let i = 0; i < count; i += 1) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    expect(view.getUint32(local, true), name).toBe(0x04034b50);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + compressed);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    expect(data.length, name).toBe(size);
    expect(crc32(data), name).toBe(crc);
    files.set(name, decoder.decode(data));
    at += 46 + nameLength;
  }
  return files;
}

const ROWS = 25_000;

describe.skipIf(!ready)('Ledger download everything, streamed', { timeout: 180_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;

  const exportsLogged = async () =>
    (
      await org.query<{ n: number }>(
        "select count(*)::int as n from ledger.activity where org_id = $1 and verb = 'export.run' and meta->>'stream' = 'everything'",
        [org.orgId],
      )
    )[0]!.n;

  beforeAll(async () => {
    org = await createTestOrg('ledger-everything');
    owner = await org.member('owner');
    await ensureLedgerSetup(org.orgId);
    getApiContext.mockResolvedValue({
      user: { id: owner.userId, name: owner.userName },
      org: { id: org.orgId, slug: org.slug },
      orgRole: 'owner',
    });
    // Names that do not compress well: about 12 MB of CSV in customers.csv.
    await org.query(
      `insert into core.customers (org_id, code, name)
       select $1, 'BIG-' || n, (select string_agg(md5(random()::text || n || i), '') from generate_series(1, 15) as i)
       from generate_series(1, $2::int) as n`,
      [org.orgId, ROWS],
    );
  });

  afterAll(async () => {
    await org?.destroy();
  });

  it('streams a ZIP of more than 4.5 MB, whole and valid', async () => {
    const response = await GET(new Request('https://ledger.test/api/v1/export/everything.zip'), {
      params: Promise.resolve({}),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toMatch(
      new RegExp(`^attachment; filename="ledger-${org.slug}-\\d{4}-\\d{2}-\\d{2}\\.zip"$`),
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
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
    const files = unzip(bytes);
    const names = [...files.keys()];
    expect(names).toEqual(
      expect.arrayContaining(['customers.csv', 'invoices.csv', 'journal.csv', 'audit_log.csv']),
    );
    // README.txt is the last entry: it reports how the reading went.
    expect(names[names.length - 1]).toBe('README.txt');
    for (const name of names.filter((item) => item.endsWith('.csv')))
      expect(files.get(name)!.charCodeAt(0), name).toBe(0xfeff);

    // No cell of the big rows holds a line break, so lines are rows.
    const big = files
      .get('customers.csv')!
      .split('\r\n')
      .filter((line) => line.includes('BIG-'));
    expect(big).toHaveLength(ROWS);
    expect(new Set(big.map((line) => /BIG-\d+/.exec(line)![0])).size).toBe(ROWS);
    expect(big.every((line) => /[0-9a-f]{480}/.test(line))).toBe(true);

    const readme = files.get('README.txt')!;
    expect(readme).toContain(`Workspace: ${org.slug}`);
    expect(readme).toContain('This export is complete: every file holds all of its rows.');
    expect(readme).not.toContain('NOT');
    for (const name of names.filter((item) => item !== 'README.txt')) expect(readme).toContain(name);
    expect(readme).not.toMatch(/[\u2013\u2014]|--|billing|subscription/i);
  });

  it('stops reading at the time limit, closes the archive and says so in README.txt', async () => {
    // The limit is already over: the first file is read, every file after it is not.
    const zip = await exportEverything(owner, { maxMs: -1 });
    const files = unzip(new Uint8Array(await new Response(zip.body).arrayBuffer()));
    const [first, ...rest] = zip.files;
    expect(rest.length).toBeGreaterThan(3);
    expect([...files.keys()]).toEqual([first, 'README.txt']);
    const readme = files.get('README.txt')!;
    expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
    expect(readme).not.toContain('This export is complete');
    expect(readme).toMatch(new RegExp(`^  ${first!.replace('.', '\\.')} +complete$`, 'm'));
    for (const name of rest)
      expect(readme).toMatch(new RegExp(`^  ${name.replace('.', '\\.')} +NOT EXPORTED$`, 'm'));
    expect(readme).not.toMatch(/[\u2013\u2014]|--|billing|subscription/i);
  });

  it('leaves out a file that cannot be read, names it and goes on', async () => {
    // On the class, because the app's `db` is a lazy proxy.
    const target = PgDatabase.prototype as unknown as { execute: (query: unknown) => unknown };
    const real = target.execute;
    const failing = vi.spyOn(target, 'execute').mockImplementation(function (this: unknown, query) {
      if (
        JSON.stringify((query as { queryChunks?: unknown }).queryChunks ?? '').includes(
          'from ledger.bank_lines',
        )
      )
        throw new Error('read failed in the test');
      return real.call(this, query);
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const zip = await exportEverything(owner);
      const files = unzip(new Uint8Array(await new Response(zip.body).arrayBuffer()));
      expect([...files.keys()]).toEqual([
        ...zip.files.filter((name) => name !== 'bank_lines.csv'),
        'README.txt',
      ]);
      const readme = files.get('README.txt')!;
      expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
      expect(readme).toMatch(/^ {2}bank_lines\.csv +NOT EXPORTED because of an error$/m);
      expect(readme.match(/because of an error$/gm)).toHaveLength(1);
      expect(readme).not.toMatch(/3\.5 GB|[\u2013\u2014]|--/);
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining('could not be read'),
        expect.objectContaining({ file: 'bank_lines.csv' }),
      );
    } finally {
      failing.mockRestore();
      logged.mockRestore();
    }
  });

  it('puts the export on record before the first byte is read', async () => {
    const before = await exportsLogged();
    const zip = await exportEverything(owner);
    expect(await exportsLogged()).toBe(before + 1);
    const [row] = await org.query<{ actor_id: string; meta: { files: string[] } }>(
      "select actor_id, meta from ledger.activity where org_id = $1 and verb = 'export.run' and meta->>'stream' = 'everything' order by created_at desc limit 1",
      [org.orgId],
    );
    expect(row!.actor_id).toBe(owner.userId);
    expect(row!.meta.files).toEqual(zip.files);
    await new Response(zip.body).arrayBuffer();
  });
});
