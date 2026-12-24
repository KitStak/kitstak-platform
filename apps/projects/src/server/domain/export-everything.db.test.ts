/**
 * "Export everything" (T-26, LIFE-04) against the database: the ZIP holds this organization's rows
 * and none of another's, only an owner or admin who sees everything may call it, it works while
 * the plan is view only, and it stays locked when Projects is not in the plan.
 */
import { crc32, inflateRawSync } from 'node:zlib';
import { PgSelectBuilder } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

const { getApiContext, auditDenied, access } = vi.hoisted(() => ({
  getApiContext: vi.fn(),
  auditDenied: vi.fn(),
  access: { current: 'full' as 'full' | 'read_only' | 'locked' },
}));
vi.mock('@/server/session', () => ({ getApiContext, auditDenied }));
// The real plan gate runs; only the answer of the entitlements read is set by each test.
vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgProjectsAccess: async () => access.current,
}));

const ready = await databaseReady(['pm.projects', 'pm.builds', 'pm.program_settings', 'core.organization']);

// `ignoreBOM` keeps the byte order mark in the text, so the tests can see it.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/** Reads a ZIP through its central directory, inflating each entry and checking its size and CRC. */
function unzip(zip: Uint8Array): Map<string, string> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // An archive that is not complete ends with a comment, which must reach exactly to the end.
  const end = Buffer.from(zip).lastIndexOf('PK\u0005\u0006', undefined, 'latin1');
  expect(end).toBeGreaterThanOrEqual(0);
  expect(end + 22 + view.getUint16(end + 20, true)).toBe(zip.length);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = new Map<string, string>();
  for (let i = 0; i < count; i += 1) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(zip.subarray(at + 46, at + 46 + nameLength));
    expect(view.getUint32(local, true), name).toBe(0x04034b50);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = zip.subarray(start, start + compressed);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    expect(data.length, name).toBe(size);
    expect(crc32(data), name).toBe(crc);
    files.set(name, decoder.decode(data));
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

/** Lines of a CSV file without the byte order mark (no cell in these tests holds a line break). */
function lines(file: string | undefined): string[] {
  expect(file).toBeDefined();
  const text = file as string;
  expect(text.charCodeAt(0)).toBe(0xfeff);
  return text.slice(1).split('\r\n').filter(Boolean);
}

const session = (ctx: DomainContext) => ({
  org: { id: ctx.orgId, slug: ctx.orgSlug },
  user: { id: ctx.userId, name: ctx.userName },
  orgRole: ctx.orgRole,
  ...(ctx.assignments ? { assignments: ctx.assignments } : {}),
});

const URL_ZIP = 'https://projects.test/api/v1/export/everything.zip';
const route = { params: Promise.resolve({}) };

describe.skipIf(!ready)('export everything', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let admin: DomainContext;
  let memberCtx: DomainContext;
  let secretProjectId = '';
  let secretSpaceId = '';
  let publicToken = '';

  beforeAll(async () => {
    const { createSpace } = await import('./spaces');
    const { createProject } = await import('./projects');
    const { createTask, setTaskLabels, updateTask } = await import('./tasks');
    const { createLabel, createCustomField, deleteCustomField } = await import('./structure');
    const { addComment } = await import('./comments');
    const { addManualTime } = await import('./time');
    const { uploadAttachment } = await import('./attachments');
    const { createGoal } = await import('./goals');
    const { createMaterial, deleteMaterial } = await import('./materials');
    const { createForm } = await import('./forms');

    org = await createTestOrg('export-all');
    other = await createTestOrg('export-other');
    owner = await org.member('owner', 'Olive Owner');
    admin = await org.member('admin', 'Adam Admin');
    memberCtx = await org.member('member', 'Mia Member');

    const space = await createSpace(owner, { name: 'Secret space', isPrivate: true });
    secretSpaceId = space.id;
    const open = await createProject(owner, { key: 'OPEN', name: 'Open project', visibility: 'org' });
    const secret = await createProject(owner, {
      key: 'HIDE',
      name: 'Hidden project',
      spaceId: space.id,
      visibility: 'private',
    });
    secretProjectId = secret.id;
    const label = await createLabel(owner, { projectId: null, name: 'Urgent' });
    const field = await createCustomField(owner, {
      projectId: null,
      name: 'Region',
      type: 'select',
      config: { options: [{ id: 'opt-west', label: 'West coast', color: 'blue' }] },
    });
    const task = await createTask(owner, {
      projectId: secret.id,
      title: '=HYPERLINK("http://evil.test","Click")',
      assigneeId: admin.userId,
      dueDate: '2026-12-31',
      customFields: { [field.id]: 'opt-west' },
    });
    // A deleted field: its values stay in the task row and must not be exported.
    const dropped = await createCustomField(owner, { projectId: null, name: 'Dropped field', type: 'text' });
    await updateTask(owner, task.id, {
      customFields: { [field.id]: 'opt-west', [dropped.id]: 'DROPPED-VALUE' },
    });
    await deleteCustomField(owner, dropped.id);
    await setTaskLabels(owner, task.id, [label.id]);
    await createTask(owner, { projectId: open.id, title: 'Plain task, with a comma' });
    await addComment(owner, { taskId: task.id, body: 'A private note' });
    await addManualTime(owner, { taskId: task.id, minutes: 45, note: '+15 extra' });
    await uploadAttachment(owner, {
      taskId: task.id,
      name: 'contract.txt',
      contentType: 'text/plain',
      bytes: new TextEncoder().encode('ATTACHMENT-BYTES-NEVER-EXPORTED'),
    });
    await createMaterial(owner, secret.id, {
      name: 'Shelf bracket',
      sku: 'BR-100',
      quantity: '12.5',
      unit: 'box',
      neededBy: '2026-11-30',
      status: 'ordered',
      note: '=SUM(1)',
    });
    const removed = await createMaterial(owner, open.id, { name: 'DELETED-MATERIAL', quantity: 1 });
    await deleteMaterial(owner, removed.id);
    const goal = await createGoal(owner, { name: 'Ship the export' });
    await createForm(owner, {
      projectId: open.id,
      name: 'Intake form',
      fields: [{ id: 'q1', label: 'What do you need?', type: 'short_text', required: true, mapTo: 'title' }],
    });
    const [form] = await org.query<{ public_token: string }>(
      'select public_token from pm.forms where org_id = $1',
      [org.orgId],
    );
    publicToken = form?.public_token ?? '';
    // More labels than one page holds, so the export has to follow its cursor.
    await org.query(
      `insert into pm.labels (org_id, project_id, name)
       select $1, null, 'Bulk label ' || n from generate_series(1, 1005) n`,
      [org.orgId],
    );
    // More goal links than one page holds: that file is paged by a two column key.
    await org.query(
      `insert into pm.projects (org_id, key, name, position)
       select $1, 'B' || n, 'Bulk project ' || n, 'z' || lpad(n::text, 5, '0') from generate_series(1, 1003) n`,
      [org.orgId],
    );
    await org.query(
      `insert into pm.goal_projects (goal_id, project_id, org_id)
       select $2, id, $1 from pm.projects where org_id = $1 and key like 'B%'`,
      [org.orgId, goal.id],
    );

    const stranger = await other.member('owner', 'Otto Otherorg');
    const theirs = await createProject(stranger, {
      key: 'ZZZ',
      name: 'OTHERORG-PROJECT',
      visibility: 'org',
    });
    const theirTask = await createTask(stranger, { projectId: theirs.id, title: 'OTHERORG-TASK' });
    await addComment(stranger, { taskId: theirTask.id, body: 'OTHERORG-COMMENT' });
    await createLabel(stranger, { projectId: null, name: 'OTHERORG-LABEL' });
    await createGoal(stranger, { name: 'OTHERORG-GOAL' });
    await createMaterial(stranger, theirs.id, { name: 'OTHERORG-MATERIAL', quantity: 1 });
  }, 120_000);

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('holds every record of this organization and none of another', async () => {
    const { exportEverything, EXPORT_PAGE_SIZE } = await import('./export-everything');
    expect(EXPORT_PAGE_SIZE).toBe(1000);
    const result = await exportEverything(owner);
    expect(result.fileName).toMatch(/^projects-export-all-[0-9a-f]{8}-\d{4}-\d{2}-\d{2}\.zip$/);
    const files = unzip(await bytesOf(result.body));
    expect([...files.keys()]).toEqual(result.files);
    // The last entry, because it reports how the reading went.
    expect(result.files.at(-1)).toBe('README.txt');
    for (const name of [
      'people.csv',
      'spaces.csv',
      'projects.csv',
      'project_members.csv',
      'statuses.csv',
      'material_requirements.csv',
      'labels.csv',
      'custom_fields.csv',
      'tasks.csv',
      'task_custom_field_values.csv',
      'task_watchers.csv',
      'goal_projects.csv',
      'comments.csv',
      'attachments.csv',
      'time_entries.csv',
      'cycles.csv',
      'goals.csv',
      'forms.csv',
      'form_submissions.csv',
      'activity.csv',
      'program_settings.csv',
      'program_ledger.csv',
    ])
      expect(result.files, name).toContain(name);
    const readme = files.get('README.txt') ?? '';
    for (const name of result.files.slice(0, -1)) expect(readme, name).toContain(name);
    expect(readme).toContain('This export is complete: every file holds all of its rows.');
    expect(readme).not.toMatch(/[\u2013\u2014]|-{2}/);

    const everything = [...files.values()].join('\n');
    expect(everything).not.toContain('OTHERORG');
    expect(everything).not.toContain(other.orgId);
    expect(everything).not.toContain('ATTACHMENT-BYTES-NEVER-EXPORTED');
    expect(publicToken.length).toBeGreaterThan(8);
    expect(everything).not.toContain(publicToken);

    const projects = lines(files.get('projects.csv'));
    expect(projects[0]).toContain('id,space_id,key,kind,name');
    expect(projects[0]).not.toContain('org_id');
    expect(projects).toHaveLength(1 + 2 + 1003);
    expect(projects.some((line) => line.includes('HIDE') && line.includes('Secret space'))).toBe(true);
    expect(lines(files.get('spaces.csv')).some((line) => line.includes('Secret space'))).toBe(true);

    const tasks = lines(files.get('tasks.csv'));
    expect(tasks).toHaveLength(3);
    expect(tasks[0]).not.toContain('search');
    const hidden = tasks.find((line) => line.includes('HIDE-1')) ?? '';
    // The formula title is text: one apostrophe in front, quotes doubled.
    expect(hidden).toContain('"\'=HYPERLINK(""http://evil.test"",""Click"")"');
    expect(hidden).toContain('2026-12-31');
    expect(hidden).toContain('Adam Admin');
    expect(hidden).toContain('"[""Urgent""]"');
    expect(tasks.some((line) => line.includes('"Plain task, with a comma"'))).toBe(true);

    const values = lines(files.get('task_custom_field_values.csv'));
    expect(values).toHaveLength(2);
    expect(values[1]).toContain('HIDE-1');
    expect(values[1]).toContain('Region,select,West coast');
    for (const name of ['tasks.csv', 'task_custom_field_values.csv', 'custom_fields.csv'])
      expect(files.get(name)).not.toContain('DROPPED-VALUE');
    expect(files.get('tasks.csv')).toContain('opt-west');

    expect(lines(files.get('comments.csv')).some((line) => line.includes('A private note'))).toBe(true);
    const time = lines(files.get('time_entries.csv'));
    expect(time.some((line) => line.includes(",'+15 extra,"))).toBe(true);
    const attachments = lines(files.get('attachments.csv'));
    expect(attachments[0]).toContain('name,content_type,size_bytes');
    expect(attachments[0]).not.toMatch(/(^|,)(data|storage|storage_key)(,|$)/);
    expect(attachments[1]).toContain('contract.txt,text/plain,31');
    expect(lines(files.get('forms.csv'))[0]).not.toContain('public_token');
    expect(lines(files.get('goals.csv')).some((line) => line.includes('Ship the export'))).toBe(true);

    // The material list (F-149): live rows only, the project in words, a formula kept as text.
    const materials = lines(files.get('material_requirements.csv'));
    expect(materials[0]).toBe(
      'id,project_id,name,sku,quantity,unit,needed_by,status,note,created_by,created_at,updated_at,project_key,created_by_name,created_by_email',
    );
    expect(materials).toHaveLength(2);
    expect(materials[1]).toContain(",Shelf bracket,BR-100,12.500,box,2026-11-30,ordered,'=SUM(1),");
    expect(materials[1]).toMatch(/,HIDE,Olive Owner,[^,]+$/);
    expect(materials.join('\n')).not.toContain('DELETED-MATERIAL');

    // Both paged keys: one uuid (labels) and two uuids (goal links), each past one page.
    const labels = lines(files.get('labels.csv'));
    expect(labels).toHaveLength(1 + 1 + 1005);
    expect(new Set(labels).size).toBe(labels.length);
    const links = lines(files.get('goal_projects.csv'));
    expect(links).toHaveLength(1 + 1003);
    expect(new Set(links).size).toBe(links.length);
    expect(links.every((line, index) => index === 0 || /,B\d+$/.test(line))).toBe(true);

    const people = lines(files.get('people.csv'));
    expect(people[0]).toBe('user_id,name,email,org_role');
    expect(people).toHaveLength(4);
    expect(people.some((line) => line.includes('Mia Member') && line.endsWith(',member'))).toBe(true);

    const logged = await org.query<{ actor_id: string; meta: { stream: string; files: string[] } }>(
      "select actor_id, meta from pm.activity where org_id = $1 and verb = 'export.run'",
      [org.orgId],
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ actor_id: owner.userId, meta: { stream: 'everything' } });
    expect(logged[0]?.meta.files).toEqual(result.files);
  });

  it('gives an admin what the app already shows an admin, private work included', async () => {
    const { exportEverything, mayExportEverything } = await import('./export-everything');
    const { listSpaces } = await import('./spaces');
    const { requireProject } = await import('./access');
    // The app shows an admin the private space and the private project, so the export may too.
    expect((await listSpaces(admin)).map((space) => space.id)).toContain(secretSpaceId);
    expect((await requireProject(admin, { key: 'HIDE' })).project.id).toBe(secretProjectId);
    expect(await mayExportEverything(admin)).toBe(true);
    const files = unzip(await bytesOf((await exportEverything(admin)).body));
    expect(lines(files.get('projects.csv')).some((line) => line.includes('HIDE'))).toBe(true);
  });

  it('refuses everyone who cannot see all of the organization', async () => {
    const { exportEverything, mayExportEverything, EXPORT_FORBIDDEN_MESSAGE } =
      await import('./export-everything');
    const viewer = await org.member('viewer', 'Vera Viewer');
    const guest = await org.member('guest', 'Gus Guest');
    // An admin grant that reaches one project only does not see everything.
    const scopedAdmin: DomainContext = {
      ...admin,
      assignments: [
        { app: 'projects', role: 'projects.admin', permissions: [], scopes: { project: [secretProjectId] } },
      ],
    };
    const { TEMPLATES } = await import('@kitstak/permissions/apps/projects');
    const { assignmentOf } = await import('@kitstak/permissions/effective');
    const adminTemplate = TEMPLATES.find((template) => template.id === 'projects.admin')!;
    // An admin of every project whose other role hides money: the app blanks build rates and
    // revenue for them, in an organization with no program as well.
    const moneyDenied: DomainContext = {
      ...admin,
      assignments: [
        assignmentOf(adminTemplate, { project: 'all' }),
        { app: 'projects', role: 'custom:no-money', permissions: [], denies: ['projects.money'] },
      ],
    };
    const automation: DomainContext = { ...owner, actorKind: 'automation' };
    const before = await org.query("select id from pm.activity where org_id = $1 and verb = 'export.run'", [
      org.orgId,
    ]);
    for (const ctx of [memberCtx, viewer, guest, scopedAdmin, moneyDenied, automation]) {
      expect(await mayExportEverything(ctx)).toBe(false);
      await expect(exportEverything(ctx)).rejects.toMatchObject({
        code: 'FORBIDDEN',
        status: 403,
        message: EXPORT_FORBIDDEN_MESSAGE,
      });
    }
    // The same admin grant without the deny still exports.
    const fullAdmin: DomainContext = { ...admin, assignments: [moneyDenied.assignments![0]!] };
    expect(await mayExportEverything(fullAdmin)).toBe(true);
    expect(EXPORT_FORBIDDEN_MESSAGE).not.toMatch(/[\u2013\u2014]|-{2}/);
    const after = await org.query("select id from pm.activity where org_id = $1 and verb = 'export.run'", [
      org.orgId,
    ]);
    expect(after).toHaveLength(before.length);
  });

  it('answers the route with a ZIP for an owner, and 403 for a member', async () => {
    access.current = 'full';
    const { GET, maxDuration } = await import('@/app/api/v1/export/everything.zip/route');
    expect(maxDuration).toBe(300);
    getApiContext.mockResolvedValue(session(owner));
    const ok = await GET(new Request(URL_ZIP), route);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('application/zip');
    expect(ok.headers.get('content-disposition')).toMatch(
      /^attachment; filename="projects-export-all-[0-9a-f]{8}-\d{4}-\d{2}-\d{2}\.zip"$/,
    );
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    const files = unzip(new Uint8Array(await ok.arrayBuffer()));
    expect(files.has('README.txt')).toBe(true);
    expect([...files.values()].join('\n')).not.toContain('OTHERORG');

    auditDenied.mockClear();
    getApiContext.mockResolvedValue(session(memberCtx));
    const denied = await GET(new Request(URL_ZIP), route);
    expect(denied.status).toBe(403);
    expect((await denied.json()).error.code).toBe('FORBIDDEN');
    expect(auditDenied).toHaveBeenCalledOnce();

    getApiContext.mockResolvedValue(null);
    expect((await GET(new Request(URL_ZIP), route)).status).toBe(401);
  });

  it('exports while the plan is view only, and stays locked when Projects is not in the plan', async () => {
    const { GET } = await import('@/app/api/v1/export/everything.zip/route');
    const { assertPlanAllows } = await import('@/server/plan-gate');
    getApiContext.mockResolvedValue(session(owner));
    try {
      access.current = 'read_only';
      // The gate is the real one: in view only it still refuses a change.
      await expect(assertPlanAllows(owner.orgId, { write: true })).rejects.toMatchObject({
        code: 'plan.read_only',
      });
      const viewOnly = await GET(new Request(URL_ZIP), route);
      expect(viewOnly.status).toBe(200);
      expect(unzip(new Uint8Array(await viewOnly.arrayBuffer())).has('projects.csv')).toBe(true);
      // View only widens nothing: a member is still refused.
      getApiContext.mockResolvedValue(session(memberCtx));
      expect((await GET(new Request(URL_ZIP), route)).status).toBe(403);

      access.current = 'locked';
      getApiContext.mockResolvedValue(session(owner));
      const locked = await GET(new Request(URL_ZIP), route);
      expect(locked.status).toBe(402);
      expect((await locked.json()).error.code).toBe('NOT_ENTITLED');
    } finally {
      access.current = 'full';
    }
  });

  it('streams a ZIP of more than 4.5 MB, whole and valid (F-138)', async () => {
    // Text that does not compress well, in its own organization: about 16 MB of CSV.
    const big = await createTestOrg('export-big');
    try {
      const bigOwner = await big.member('owner', 'Bea Bigorg');
      const rows = 25_000;
      await big.query(
        `insert into pm.labels (org_id, project_id, name)
         select $1, null, (select string_agg(md5(random()::text || n || i), '') from generate_series(1, 20) as i)
         from generate_series(1, $2::int) as n`,
        [big.orgId, rows],
      );
      access.current = 'full';
      const { GET } = await import('@/app/api/v1/export/everything.zip/route');
      getApiContext.mockResolvedValue(session(bigOwner));
      const response = await GET(new Request(URL_ZIP), route);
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
      expect([...files.keys()].at(-1)).toBe('README.txt');
      const labels = lines(files.get('labels.csv'));
      expect(labels).toHaveLength(rows + 1);
      const names = labels[0]!.split(',');
      const cells = labels.slice(1).map((line) => line.split(','));
      expect(new Set(cells.map((row) => row[names.indexOf('id')])).size).toBe(rows);
      expect(cells.every((row) => row[names.indexOf('name')]!.length === 640)).toBe(true);
      const readme = files.get('README.txt')!;
      expect(readme).toContain(`${rows} rows`);
      expect(readme).toContain('This export is complete: every file holds all of its rows.');
    } finally {
      await big.destroy();
    }
  }, 180_000);

  it('stops reading at the time limit, closes the archive and says so in README.txt', async () => {
    const { exportEverything } = await import('./export-everything');
    // The limit is already over: the first file is read to its end (it is shorter than a page),
    // every file after it is not read.
    const zip = await exportEverything(owner, { maxMs: -1 });
    const files = unzip(await bytesOf(zip.body));
    expect([...files.keys()]).toEqual(['people.csv', 'README.txt']);
    expect(lines(files.get('people.csv')).length).toBeGreaterThan(3);
    const readme = files.get('README.txt')!;
    expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
    expect(readme).toMatch(/projects\.csv\s+NOT EXPORTED/);
    expect(readme).not.toContain('This export is complete');
    expect(readme).not.toMatch(/[\u2013\u2014]|-{2}/);
  });

  it('closes a file that cannot be read to its end, names it and goes on (F-138)', async () => {
    const { exportEverything } = await import('./export-everything');
    const { goalProjects } = await import('@/server/db/schema');
    const zip = await exportEverything(owner);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // Planning the files names this table in subqueries too, so count only from here.
    const stop = failReads(goalProjects, 2);
    try {
      // `unzip` checks that the archive opens and that every entry is whole.
      const files = unzip(await bytesOf(zip.body));
      expect([...files.keys()]).toEqual([...zip.files]);
      expect(lines(files.get('goal_projects.csv'))).toHaveLength(1 + 1000);
      const readme = files.get('README.txt')!;
      expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
      expect(readme).toMatch(/goal_projects\.csv +NOT COMPLETE because of an error, holds 1000 rows\./);
      expect(readme.match(/because of an error[.,]/g)).toHaveLength(1);
      expect(readme).not.toContain('This export is complete');
      expect(readme).not.toMatch(/3\.5 GB|[\u2013\u2014]|-{2}/);
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining('could not be read'),
        expect.objectContaining({ file: 'goal_projects.csv' }),
      );
    } finally {
      stop();
      logged.mockRestore();
    }
  });

  it('cuts a file short at the size limit and marks it in README.txt', async () => {
    const { exportEverything } = await import('./export-everything');
    // 1005 labels are two pages: the size limit is over after the first, so the second is not read.
    const zip = await exportEverything(owner, { maxBytes: 2_000 });
    const files = unzip(await bytesOf(zip.body));
    const readme = files.get('README.txt')!;
    expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
    const cut = readme.split('\r\n').filter((line) => line.includes('CUT SHORT after'));
    expect(cut).toHaveLength(1);
    const name = cut[0]!.trim().split(/\s+/)[0]!;
    expect(cut[0]).toContain('CUT SHORT after 1000 rows');
    expect(lines(files.get(name))).toHaveLength(1001);
    // Every file listed after the cut one is not in the archive.
    const listed = readme.split('\r\n').filter((line) => line.includes('NOT EXPORTED.'));
    expect(listed.length).toBeGreaterThan(0);
    for (const line of listed) expect(files.has(line.trim().split(/\s+/)[0]!)).toBe(false);
  });
});
