/**
 * "Export everything" against the local database (T-26, LIFE-04), through the real route handler,
 * plan gate and permission check, with only the session and the plan level stood in:
 *
 *   - the ZIP holds this workspace's rows, read in pages, and none of another workspace's;
 *   - no hash, key or file body is in it, and formula like text is guarded;
 *   - a supervisor and a payroll person get 403, a viewer and a person with no role get 404, and
 *     nothing is read;
 *   - a view only workspace can export, a locked one cannot (402);
 *   - a reader without pay or private rights gets the ZIP without those files and columns;
 *   - the export is written to the activity log;
 *   - the ZIP is a stream: more than 4.5 MB arrives whole, and a time limit cuts it short in the open.
 * Runs with the database guard on when it is ready. Skipped with no database.
 */
import { randomUUID } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';
import { PgSelectBuilder } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ModuleAccess } from '@kitstak/entitlements';
import { parseCsv } from '@/lib/csv/parse';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { leakText } from '@/test/leak-text';
import type { DomainContext } from './_shared';

const mocks = vi.hoisted(() => ({
  readers: new Map<string, unknown>(),
  plan: new Map<string, string>(),
  auditDenied: vi.fn(async () => undefined),
}));
vi.mock('@/server/session', () => ({
  getApiContext: async (request: Request) =>
    mocks.readers.get(request.headers.get('x-test-reader') ?? '') ?? null,
  auditDenied: mocks.auditDenied,
}));
vi.mock('@/server/entitlements', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/entitlements')>();
  return {
    ...real,
    // The plan level under test, decided per workspace; the real `assertPlanAllows` reads it.
    orgCrewAccess: async (org: { id: string }) => (mocks.plan.get(org.id) ?? 'full') as ModuleAccess,
  };
});

const { GET } = await import('@/app/api/v1/export/everything.zip/route');
const { EVERYTHING_FILES, EXPORT_PAGE_SIZE, exportEverything, mayExportEverything } =
  await import('./export-everything');
const { dbGuardStatus } = await import('@/server/db/system');
const { withOrg } = await import('@/server/db/scope');
const { crewAccessFor } = await import('./access');
const { createPerson } = await import('./people');
const { setMemberRole } = await import('./roles');
const { ensureSetup } = await import('./settings');

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/Chicago';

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
  const decoder = new TextDecoder();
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
    files.set(name, new TextDecoder('utf-8', { ignoreBOM: true }).decode(data));
    at += 46 + nameLength;
  }
  return files;
}

/** Makes the read number `nth` of a table fail, as a dropped connection or a missing column would. */
function failReads(table: unknown, nth: number): () => void {
  // On the query builder, because the app's `db` is a lazy proxy.
  const builder = PgSelectBuilder.prototype as unknown as { from: (table: unknown) => unknown };
  const real = builder.from;
  let seen = 0;
  const spy = vi.spyOn(builder, 'from').mockImplementation(function (this: unknown, source) {
    if (source === table && (seen += 1) === nth) throw new Error('read failed in the test');
    return real.call(this, source);
  });
  return () => spy.mockRestore();
}

/** Reads a stream to its end. */
async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A CSV file as objects by header. */
function table(csv: string | undefined): Record<string, string>[] {
  expect(csv, 'the file is in the ZIP').toBeDefined();
  expect(csv!.charCodeAt(0)).toBe(0xfeff);
  const parsed = parseCsv(csv!, { delimiter: ',' });
  expect(parsed.problems).toEqual([]);
  return parsed.rows.map((row) =>
    Object.fromEntries(parsed.headers.map((header, at) => [header, row[at] ?? ''])),
  );
}

describe.skipIf(!ready)('Crew export everything', { timeout: 180_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let admin: DomainContext;
  let payroll: DomainContext;
  let supervisor: DomainContext;
  let viewer: DomainContext;
  let nobody: DomainContext;
  let otherOwner: DomainContext;
  let site: string;
  let otherSite: string;
  let ana: string;

  const register = (ctx: DomainContext) => {
    mocks.readers.set(ctx.userId, {
      session: null,
      user: { id: ctx.userId, name: ctx.userName, email: `${ctx.userId}@crew-test.example` },
      org: {
        id: ctx.orgId,
        name: ctx.orgSlug,
        slug: ctx.orgSlug,
        logo: null,
        role: ctx.orgRole,
        roleString: ctx.orgRole,
      },
      orgRole: ctx.orgRole,
      orgs: [],
    });
    return ctx;
  };
  const download = (ctx: DomainContext) =>
    GET(
      new Request('https://crew.kitstak.test/api/v1/export/everything.zip', {
        headers: { 'x-test-reader': ctx.userId },
      }),
      { params: Promise.resolve({}) },
    );
  const filesOf = async (response: Response) => unzip(new Uint8Array(await response.arrayBuffer()));
  const exportsLogged = async (orgId: string) =>
    (
      await org.query<{ n: number }>(
        "select count(*)::int as n from crew.activity where org_id = $1 and verb = 'export.everything'",
        [orgId],
      )
    )[0]!.n;

  beforeAll(async () => {
    org = await createTestOrg('crew-everything');
    other = await createTestOrg('crew-everything-b');
    owner = register(await org.member('owner', 'Olive Owner'));
    admin = register(await org.member('admin', 'Adam Admin'));
    payroll = register(await org.member('member', 'Pia Payroll'));
    supervisor = register(await org.member('member', 'Sue Supervisor'));
    viewer = register(await org.member('member', 'Vic Viewer'));
    nobody = register(await org.member('member', 'Ned Norole'));
    otherOwner = register(await other.member('owner', 'Other Owner'));
    site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    otherSite = (await ensureSetup(otherOwner.orgId, { timezone: TZ })).defaultSite.id;
    await setMemberRole(owner, { userId: payroll.userId, role: 'payroll' });
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor' });
    await setMemberRole(owner, { userId: viewer.userId, role: 'viewer' });
    ana = (
      await createPerson(owner, {
        number: '7001',
        firstName: 'Ana',
        lastName: 'Alvarez',
        homeSiteId: site,
        email: 'ana@example.com',
        phone: '555-0101',
        badge: 'BADGE-SECRET-7001',
      })
    ).id;
    await createPerson(otherOwner, {
      number: 'OTHR-77',
      firstName: 'Zed',
      lastName: 'Otherorg',
      homeSiteId: otherSite,
      email: 'zed-otherorg@example.com',
    });
    // Rows the domain would not let a test type: set straight in the tables.
    await org.query(
      `update crew.people set notes = '=HYPERLINK("http://evil.example","x")', pin_hash = 'PIN-HASH-SECRET' where id = $1`,
      [ana],
    );
    await org.query('update crew.sites set geo_lat = 41.878100, geo_lng = -87.629800 where id = $1', [site]);
    await org.query(
      `insert into crew.person_private (org_id, person_id, emergency_name, emergency_phone) values ($1, $2, 'Eva Emergency', '555-0199')`,
      [org.orgId, ana],
    );
    // A removed person: their private details stay out of the export with them.
    const gone = (
      await createPerson(owner, { number: '7002', firstName: 'Gus', lastName: 'Gone', homeSiteId: site })
    ).id;
    await org.query(
      `insert into crew.person_private (org_id, person_id, emergency_name, home_address) values ($1, $2, 'Gone Emergency', '{"line1":"1 Removed Road"}')`,
      [org.orgId, gone],
    );
    await org.query('update crew.people set deleted_at = now() where id = $1', [gone]);
    await org.query(
      `insert into crew.person_pay (org_id, person_id, pay_type) values ($1, $2, 'hourly') on conflict do nothing`,
      [org.orgId, ana],
    );
    await org.query(
      `insert into crew.person_wages (org_id, person_id, effective_from, wage_cents) values ($1, $2, '2026-01-05', 2150)`,
      [org.orgId, ana],
    );
    await org.query(
      `insert into crew.attachments (org_id, owner_type, owner_id, name, content_type, size_bytes, storage, data)
       values ($1, 'certification', $2, 'forklift-card.png', 'image/png', 9, 'db', 'FILE-BODY'::bytea)`,
      [org.orgId, randomUUID()],
    );
    await org.query(
      `insert into crew.attachments (org_id, owner_type, owner_id, name, content_type, size_bytes, storage, data)
       values ($1, 'payroll_export', $2, 'payroll-week-2.csv', 'text/csv', 9, 'db', 'FILE-BODY'::bytea)`,
      [org.orgId, randomUUID()],
    );
    await org.query(
      `insert into crew.activity (org_id, actor_kind, verb, entity_type, entity_id)
       values ($1, 'user', 'wage.sight-probe', 'person_wage', $2), ($1, 'user', 'private.sight-probe', 'person_private', $2),
              ($1, 'user', 'person.sight-probe', 'person', $2)`,
      [org.orgId, ana],
    );
    // More than one page in a table walked by id and in one walked by a two column key.
    await org.query(
      `insert into crew.plan_inputs (org_id, site_id, work_date, label, units)
       select $1, $2, date '2026-01-01' + (n % 200), 'Paged work ' || n, n from generate_series(1, $3::int) as n`,
      [org.orgId, site, EXPORT_PAGE_SIZE + 7],
    );
    await org.query(
      `insert into crew.plan_days (org_id, site_id, work_date, indirect_hours)
       select $1, $2, date '2020-01-01' + n, 1.5 from generate_series(1, $3::int) as n`,
      [org.orgId, site, EXPORT_PAGE_SIZE + 5],
    );
    await other.query(
      `insert into crew.plan_inputs (org_id, site_id, work_date, label, units) values ($1, $2, '2026-01-01', 'Otherorg work', 3)`,
      [other.orgId, otherSite],
    );
    await other.query(
      `insert into crew.person_wages (org_id, person_id, effective_from, wage_cents)
       select $1, id, '2026-01-05', 9999 from crew.people where org_id = $1`,
      [other.orgId],
    );
  });

  afterAll(async () => {
    mocks.readers.clear();
    mocks.plan.clear();
    await org?.destroy();
    await other?.destroy();
  });

  it('gives an owner a ZIP of this workspace only, read in pages, with the download headers', async () => {
    const response = await download(owner);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toMatch(
      new RegExp(`^attachment; filename="crew-${org.slug}-\\d{4}-\\d{2}-\\d{2}\\.zip"$`),
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const files = await filesOf(response);
    // README.txt is the last entry: it reports how the reading went.
    expect([...files.keys()]).toEqual([...EVERYTHING_FILES.map((file) => file.name), 'README.txt']);

    const people = table(files.get('people.csv'));
    expect(people.map((row) => row.number)).toEqual(['7001']);
    expect(people[0]).toMatchObject({
      id: ana,
      first_name: 'Ana',
      home_site_id: site,
      email: 'ana@example.com',
      phone: '555-0101',
    });
    expect(people[0]!.home_site_code).not.toBe('');
    const privateRows = table(files.get('people_private.csv'));
    expect(privateRows).toHaveLength(1);
    expect(privateRows[0]).toMatchObject({
      person_id: ana,
      person_number: '7001',
      emergency_name: 'Eva Emergency',
    });
    expect(files.get('people_private.csv')).not.toContain('Removed Road');
    expect(table(files.get('wages.csv'))).toEqual([
      expect.objectContaining({ person_number: '7001', effective_from: '2026-01-05', wage_cents: '2150' }),
    ]);
    expect(
      table(files.get('roles.csv'))
        .map((row) => `${row.user_name}:${row.role}`)
        .sort(),
    ).toEqual(['Pia Payroll:payroll', 'Sue Supervisor:supervisor', 'Vic Viewer:viewer']);
    const attached = table(files.get('attachments.csv'));
    expect(attached).toHaveLength(2);
    expect(attached).toContainEqual(
      expect.objectContaining({
        name: 'forklift-card.png',
        size_bytes: '9',
        owner_type: 'certification',
      }),
    );
    // An owner sees pay, so the payroll file and the pay and private activity rows are listed.
    expect(attached).toContainEqual(expect.objectContaining({ name: 'payroll-week-2.csv' }));
    expect(files.get('activity.csv')).toContain('wage.sight-probe');
    expect(files.get('activity.csv')).toContain('private.sight-probe');

    expect(files.get('labor_classes.csv')).toContain('wage_cents');
    expect(files.get('settings.csv')).toContain('payroll_codes');

    // Both page walks returned every row once.
    const inputs = table(files.get('plan_inputs.csv'));
    expect(inputs).toHaveLength(EXPORT_PAGE_SIZE + 7);
    expect(new Set(inputs.map((row) => row.id)).size).toBe(EXPORT_PAGE_SIZE + 7);
    const days = table(files.get('plan_days.csv'));
    expect(days).toHaveLength(EXPORT_PAGE_SIZE + 5);
    expect(new Set(days.map((row) => row.work_date)).size).toBe(EXPORT_PAGE_SIZE + 5);
    expect(days[0]).toMatchObject({ site_id: site, indirect_hours: '1.50' });

    // Nothing of the other workspace, and nothing secret.
    const all = [...files.values()].join('\n');
    for (const leak of [other.orgId, otherSite, 'Otherorg', 'OTHR-77', otherOwner.userId])
      expect(all).not.toContain(leak);
    for (const secret of ['PIN-HASH-SECRET', 'BADGE-SECRET-7001', 'FILE-BODY', 'pin_hash', 'badge_hash'])
      expect(all).not.toContain(secret);
    expect(all).not.toMatch(/token_hash|private_key|public_key|storage_key|ip_hash/);

    // A formula like note has the apostrophe; a negative longitude stays a number.
    expect(files.get('people.csv')).toContain(`"'=HYPERLINK(""http://evil.example"",""x"")"`);
    expect(files.get('sites.csv')).toContain(',41.878100,-87.629800,');

    const readme = files.get('README.txt')!;
    expect(readme).toContain(`Workspace: ${org.slug}`);
    for (const file of EVERYTHING_FILES) expect(readme).toContain(file.name);
    expect(readme).toContain(`${EXPORT_PAGE_SIZE + 7} rows`);
    expect(readme).toContain('This export is complete: every file holds all of its rows.');
    expect(readme).not.toContain('NOT COMPLETE');
    expect(readme).not.toMatch(/[\u2013\u2014]|--/);
  });

  it('lists the roles held in Core when Crew roles are managed there', async () => {
    const grant = (ctx: DomainContext, template: string) =>
      org.query(
        "insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,'crew',$3,$4)",
        [ctx.orgId, ctx.userId, template, { site: 'all' }],
      );
    await grant(owner, 'crew.owner');
    await grant(payroll, 'crew.payroll');
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'crew');
    try {
      const files = unzip(await bytesOf((await exportEverything(owner)).body));
      // Sue and Vic still have their old `crew.member_roles` rows, and no role in Core.
      expect(
        table(files.get('roles.csv'))
          .map((row) => `${row.user_name}:${row.role}:${row.site_ids}`)
          .sort(),
      ).toEqual(['Olive Owner:owner:', 'Pia Payroll:payroll:']);
    } finally {
      vi.unstubAllEnvs();
      await org.query("delete from core.member_roles where org_id=$1 and app='crew'", [owner.orgId]);
    }
  });

  it('writes the export to the activity log', async () => {
    const before = await exportsLogged(org.orgId);
    const zip = await exportEverything(admin);
    expect(await exportsLogged(org.orgId)).toBe(before + 1);
    const [row] = await org.query<{ actor_id: string; meta: { files: string[]; rows: number } }>(
      "select actor_id, meta from crew.activity where org_id = $1 and verb = 'export.everything' order by created_at desc limit 1",
      [org.orgId],
    );
    expect(row!.actor_id).toBe(admin.userId);
    expect(row!.meta.files).toEqual(zip.files.map((file) => file.name));
    expect(await exportsLogged(other.orgId)).toBe(0);
    await zip.body.cancel();
  });

  it('streams a ZIP of more than 4.5 MB, whole and valid (F-138)', async () => {
    // Text that does not compress well, in its own workspace: about 17 MB of CSV.
    const big = await createTestOrg('crew-everything-big');
    try {
      const bigOwner = register(await big.member('owner', 'Bea Bigorg'));
      const bigSite = (await ensureSetup(bigOwner.orgId, { timezone: TZ })).defaultSite.id;
      const rows = 20_000;
      await big.query(
        `insert into crew.plan_inputs (org_id, site_id, work_date, label, units, note, wms_ref)
         select $1, $2, date '2026-01-01' + (n % 200), 'Big work ' || n, n,
                (select string_agg(md5(random()::text || n || i), '') from generate_series(1, 15) as i),
                (select string_agg(md5(random()::text || n || i), '') from generate_series(1, 8) as i)
         from generate_series(1, $3::int) as n`,
        [big.orgId, bigSite, rows],
      );
      const response = await download(bigOwner);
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
      const files = unzip(bytes);
      expect([...files.keys()]).toEqual([...EVERYTHING_FILES.map((file) => file.name), 'README.txt']);
      // Too big for the import parser (10 MB): no cell here holds a line break, so lines are rows.
      const csv = files.get('plan_inputs.csv')!;
      expect(csv.length).toBeGreaterThan(15_000_000);
      expect(csv.charCodeAt(0)).toBe(0xfeff);
      const [header, ...lines] = csv.slice(1, -2).split('\r\n');
      const names = header!.split(',');
      expect(lines).toHaveLength(rows);
      const cells = lines.map((line) => line.split(','));
      expect(new Set(cells.map((row) => row[names.indexOf('id')])).size).toBe(rows);
      expect(
        cells.every(
          (row) =>
            row[names.indexOf('note')]!.length === 480 && row[names.indexOf('wms_ref')]!.length === 256,
        ),
      ).toBe(true);
      const readme = files.get('README.txt')!;
      expect(readme).toContain(`${rows} rows`);
      expect(readme).toContain('This export is complete: every file holds all of its rows.');
    } finally {
      await big.destroy();
    }
  });

  it('stops reading at the time limit, closes the archive and says so in README.txt', async () => {
    // The limit is already over: the first file is read (one page), every file after it is not.
    const zip = await exportEverything(owner, { maxMs: -1 });
    const files = unzip(await bytesOf(zip.body));
    expect([...files.keys()]).toEqual(['settings.csv', 'README.txt']);
    expect(table(files.get('settings.csv'))).toHaveLength(1);
    const readme = files.get('README.txt')!;
    expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
    expect(readme).not.toContain('This export is complete');
    expect(readme).toMatch(/ {2}settings\.csv +1 row\./);
    expect(readme.match(/NOT EXPORTED\./g)).toHaveLength(EVERYTHING_FILES.length - 1);
    for (const file of EVERYTHING_FILES) expect(readme).toContain(file.name);
    expect(readme).not.toMatch(/[\u2013\u2014]|--/);
  });

  it('closes a file that cannot be read to its end, names it and goes on (F-138)', async () => {
    const { planInputs } = await import('@/server/db/schema');
    const stop = failReads(planInputs, 2);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const zip = await exportEverything(owner);
      // `unzip` checks that the archive opens and that every entry is whole.
      const files = unzip(await bytesOf(zip.body));
      expect([...files.keys()]).toEqual([...EVERYTHING_FILES.map((file) => file.name), 'README.txt']);
      expect(table(files.get('plan_inputs.csv'))).toHaveLength(EXPORT_PAGE_SIZE);
      const readme = files.get('README.txt')!;
      expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
      expect(readme).toMatch(/plan_inputs\.csv +NOT COMPLETE because of an error, holds 1000 rows\./);
      expect(readme.match(/because of an error[.,]/g)).toHaveLength(1);
      expect(readme).not.toContain('This export is complete');
      expect(readme).not.toMatch(/3\.5 GB|[\u2013\u2014]|--/);
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining('could not be read'),
        expect.objectContaining({ file: 'plan_inputs.csv' }),
      );
    } finally {
      stop();
      logged.mockRestore();
    }
  });

  it('cuts a file of many pages short at the size limit and names it', async () => {
    // The small files before the two paged ones fit; the first page of a paged file does not.
    const zip = await exportEverything(owner, { maxBytes: 60_000 });
    const files = unzip(await bytesOf(zip.body));
    const readme = files.get('README.txt')!;
    expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
    const cut = [...readme.matchAll(/^ {2}(\S+\.csv) +CUT SHORT after (\d+) rows\./gm)];
    expect(cut).toHaveLength(1);
    const [, name, rows] = cut[0]!;
    expect(['plan_inputs.csv', 'plan_days.csv']).toContain(name);
    expect(Number(rows)).toBe(EXPORT_PAGE_SIZE);
    // The rows that were read are in the archive, whole.
    expect(table(files.get(name!))).toHaveLength(EXPORT_PAGE_SIZE);
    // Every file after the cut one is named as not exported, and is not in the archive.
    const names = EVERYTHING_FILES.map((file) => file.name);
    const after = names.slice(names.indexOf(name!) + 1);
    expect(after.length).toBeGreaterThan(0);
    for (const later of after) {
      expect(files.has(later), later).toBe(false);
      expect(readme).toMatch(new RegExp(`^  ${later.replace('.', '\\.')} +NOT EXPORTED\\.`, 'm'));
    }
  });

  it('refuses everyone who does not run Crew for every site, and reads nothing', async () => {
    const before = await exportsLogged(org.orgId);
    mocks.auditDenied.mockClear();
    // People who may export single files are told why: 403, written to the denied log.
    for (const reader of [payroll, supervisor]) {
      const response = await download(reader);
      expect(response.status, reader.userName).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
      expect(await mayExportEverything(reader)).toBe(false);
    }
    expect(mocks.auditDenied).toHaveBeenCalledTimes(2);
    // People with no export right get the wrapper's answer for a file they may not have: 404.
    for (const reader of [viewer, nobody]) {
      const response = await download(reader);
      expect(response.status, reader.userName).toBe(404);
      expect(await mayExportEverything(reader)).toBe(false);
    }
    expect(await exportsLogged(org.orgId)).toBe(before);
    expect(await mayExportEverything(owner)).toBe(true);
    expect(await mayExportEverything(admin)).toBe(true);
  });

  it('refuses a supervisor whose Crew role is tied to one site', async () => {
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor', siteIds: [site] });
    expect((await download(supervisor)).status).toBe(403);
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor' });
  });

  it('answers 401 with no session', async () => {
    const response = await GET(new Request('https://crew.kitstak.test/api/v1/export/everything.zip'), {
      params: Promise.resolve({}),
    });
    expect(response.status).toBe(401);
  });

  it('lets a view only workspace export, and keeps a locked one locked', async () => {
    mocks.plan.set(org.orgId, 'read_only');
    try {
      const response = await download(owner);
      expect(response.status).toBe(200);
      expect(table((await filesOf(response)).get('people.csv')).map((row) => row.number)).toEqual(['7001']);
      // View only does not widen who may export.
      expect((await download(supervisor)).status).toBe(403);
      mocks.plan.set(org.orgId, 'locked');
      const locked = await download(owner);
      expect(locked.status).toBe(402);
      expect(await locked.json()).toMatchObject({ error: { code: 'NOT_ENTITLED' } });
    } finally {
      mocks.plan.delete(org.orgId);
    }
  });

  it('leaves pay and private files and columns out for a reader without those rights', async () => {
    // No built in role runs Crew without pay and private sight, so the sight is stood in here.
    const access = await import('./access');
    const real = await withOrg(owner.orgId, () => crewAccessFor(owner));
    const spy = vi
      .spyOn(access, 'requireCrew')
      .mockResolvedValue({ ...real, canSeePay: false, canSeePrivate: false });
    try {
      const files = unzip(await bytesOf((await exportEverything(owner)).body));
      for (const name of ['pay.csv', 'wages.csv', 'payroll_exports.csv', 'people_private.csv'])
        expect(files.has(name), name).toBe(false);
      const person = table(files.get('people.csv'))[0]!;
      expect(person.number).toBe('7001');
      expect(person).not.toHaveProperty('email');
      expect(person).not.toHaveProperty('phone');
      expect(person).not.toHaveProperty('notes');
      expect(files.get('attachments.csv')).toContain('forklift-card.png');
      expect(files.get('attachments.csv')).not.toContain('payroll-week-2.csv');
      expect(files.get('activity.csv')).toContain('person.sight-probe');
      expect(files.get('activity.csv')).not.toContain('wage.sight-probe');
      expect(files.get('activity.csv')).not.toContain('private.sight-probe');
      expect(files.get('labor_classes.csv')).not.toContain('wage_cents');
      expect(files.get('settings.csv')).not.toContain('payroll_codes');
      const all = leakText([...files.values()].join('\n'));
      for (const hidden of ['Eva Emergency', 'ana@example.com', '555-0101'])
        expect(all).not.toContain(hidden);
      const readme = files.get('README.txt')!;
      expect(readme).toContain('wages.csv is for people who may see pay, so it is left out.');
      expect(readme).toContain('people.csv: email, phone, notes left out');
      expect(readme).toContain('activity.csv: rows about pay or private details left out');
    } finally {
      spy.mockRestore();
    }
  });

  it('streams the files list from the documents service in pages, cut at the limit like the others', async () => {
    // The other workspace is small, so its files list is the first file with more than one page.
    await other.query(
      `insert into core.document_files
         (org_id, app, purpose, owner_type, owner_id, name, content_type, size_bytes, sha256, storage, data)
       select $1, 'crew', kind, kind, gen_random_uuid()::text, kind || '-' || n, 'image/png', 9,
              encode(sha256('FILE-BODY'::bytea), 'hex'), 'db', 'FILE-BODY'::bytea
         from generate_series(1, $2::int) as n, unnest(array['punch_photo', 'payroll_export']) as kind`,
      [other.orgId, EXPORT_PAGE_SIZE + 3],
    );
    const listOf = async (options?: { maxBytes: number }) => {
      const files = unzip(await bytesOf((await exportEverything(otherOwner, options)).body));
      return { rows: table(files.get('attachments.csv')), readme: files.get('README.txt')! };
    };

    const whole = await listOf();
    expect(whole.rows).toHaveLength(2 * (EXPORT_PAGE_SIZE + 3));
    expect(new Set(whole.rows.map((row) => row.id)).size).toBe(2 * (EXPORT_PAGE_SIZE + 3));

    const cut = await listOf({ maxBytes: 60_000 });
    expect(cut.rows).toHaveLength(EXPORT_PAGE_SIZE);
    expect(cut.readme).toMatch(
      new RegExp(`^  attachments\\.csv +CUT SHORT after ${EXPORT_PAGE_SIZE} rows`, 'm'),
    );

    // Without pay sight no payroll file is on any page.
    const access = await import('./access');
    const real = await withOrg(other.orgId, () => crewAccessFor(otherOwner));
    const spy = vi.spyOn(access, 'requireCrew').mockResolvedValue({ ...real, canSeePay: false });
    try {
      const { rows, readme } = await listOf();
      expect(rows).toHaveLength(EXPORT_PAGE_SIZE + 3);
      expect(new Set(rows.map((row) => row.owner_type))).toEqual(new Set(['punch_photo']));
      expect(readme).toContain('attachments.csv: rows about pay or private details left out');
    } finally {
      spy.mockRestore();
    }
  });
});
