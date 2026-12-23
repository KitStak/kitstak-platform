/**
 * DYN-18, DYN-21 and DYN-23 in Projects, through the real routes and server actions, so the
 * session, the plan gate and the permission check are the ones that refuse.
 *
 *  - DYN-18 (data tables): the project list and the task list follow the reader's row scope. A
 *    private project is missing for a member who is not on it, and another workspace reads nothing.
 *  - DYN-21 (workflows): making a task is refused without the permission, on a view only plan and
 *    in an archived project, and each refusal stores nothing.
 *  - DYN-23 (reports): the portfolio report counts only the projects the reader may see, works in
 *    view only and is locked when Projects is not in the plan.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './domain/_shared';

const { getApiContext, requireActionContext, auditDenied, access } = vi.hoisted(() => ({
  getApiContext: vi.fn(),
  requireActionContext: vi.fn(),
  auditDenied: vi.fn(),
  access: { current: 'full' as 'full' | 'read_only' | 'locked' },
}));
vi.mock('@/server/session', () => ({ getApiContext, requireActionContext, auditDenied }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
// The real plan gate runs; only the answer of the entitlements read is set by each test.
vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgProjectsAccess: async () => access.current,
}));

const ready = await databaseReady();

/** The session a signed in person has: their org role and the Core grant every member holds. */
const session = (ctx: DomainContext) => ({
  org: { id: ctx.orgId, slug: ctx.orgSlug },
  user: { id: ctx.userId, name: ctx.userName },
  orgRole: ctx.orgRole,
  coreAssignments: [{ app: 'core', role: 'core.member', permissions: ['core.org.read'] }],
});

interface Answer {
  readonly status: number;
  readonly body: { data?: unknown; error?: { code: string; message: string } };
}

describe.skipIf(!ready)('Projects gates on lists, workflows and reports', { timeout: 30_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let member: DomainContext;
  let viewer: DomainContext;
  let stranger: DomainContext;
  let secret: string;
  let open: string;
  let shelved: string;

  const as = (ctx: DomainContext) => {
    getApiContext.mockResolvedValue(session(ctx));
    requireActionContext.mockResolvedValue(session(ctx));
  };
  const get = async (
    handler: (request: Request, route: { params: Promise<never> }) => Promise<Response>,
    path: string,
    params: Record<string, string> = {},
  ): Promise<Answer> => {
    const response = await handler(new Request(`https://projects.test${path}`), {
      params: Promise.resolve(params as never),
    });
    return { status: response.status, body: (await response.json()) as Answer['body'] };
  };
  const taskCount = async (projectId: string) =>
    (
      await org.query<{ n: number }>('select count(*)::int as n from pm.tasks where project_id = $1', [
        projectId,
      ])
    )[0]!.n;

  beforeAll(async () => {
    const { createProject, archiveProject } = await import('./domain/projects');
    const { createTask } = await import('./domain/tasks');
    org = await createTestOrg('gates');
    other = await createTestOrg('gates-other');
    owner = await org.member('owner');
    member = await org.member('member');
    viewer = await org.member('viewer');
    stranger = await other.member('owner');
    secret = (await createProject(owner, { key: 'SEC', name: 'Quiet launch', visibility: 'private' })).id;
    open = (await createProject(owner, { key: 'OPN', name: 'Open launch', visibility: 'org' })).id;
    shelved = (await createProject(owner, { key: 'OLD', name: 'Old launch', visibility: 'org' })).id;
    await createTask(owner, { projectId: secret, title: 'Quiet task' });
    await createTask(owner, { projectId: open, title: 'Open task' });
    await archiveProject(owner, shelved);
  }, 120_000);

  beforeEach(() => {
    access.current = 'full';
  });

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('DYN-18 the project list holds only the projects the reader may see', async () => {
    const { GET } = await import('@/app/api/v1/projects/route');
    const ids = async (ctx: DomainContext) => {
      as(ctx);
      const answer = await get(GET, '/api/v1/projects');
      expect(answer.status).toBe(200);
      return (answer.body.data as { id: string }[]).map((project) => project.id);
    };
    expect(await ids(owner)).toEqual(expect.arrayContaining([secret, open]));
    for (const ctx of [member, viewer]) {
      const seen = await ids(ctx);
      expect(seen).toContain(open);
      expect(seen).not.toContain(secret);
    }
    expect(await ids(stranger)).toEqual([]);
  });

  it('DYN-18 the task list of a private project is missing for a member who is not on it', async () => {
    const { GET } = await import('@/app/api/v1/projects/[key]/tasks/route');
    as(owner);
    const mine = await get(GET, `/api/v1/projects/${secret}/tasks`, { key: secret });
    expect(mine.status).toBe(200);
    expect((mine.body.data as { title: string }[]).map((task) => task.title)).toEqual(['Quiet task']);

    for (const ctx of [member, viewer, stranger]) {
      as(ctx);
      for (const key of [secret, 'SEC']) {
        const answer = await get(GET, `/api/v1/projects/${key}/tasks`, { key });
        expect(answer.status).toBe(404);
        expect(answer.body.error?.code).toBe('NOT_FOUND');
        expect(JSON.stringify(answer.body)).not.toContain('Quiet task');
      }
    }

    as(member);
    const shared = await get(GET, `/api/v1/projects/${open}/tasks`, { key: open });
    expect((shared.body.data as { title: string }[]).map((task) => task.title)).toEqual(['Open task']);
    getApiContext.mockResolvedValue(null);
    expect((await get(GET, `/api/v1/projects/${open}/tasks`, { key: open })).status).toBe(401);
  });

  it('DYN-21 making a task is refused without the permission, and nothing is stored', async () => {
    const { createTaskAction } = await import('./actions/tasks');
    const before = await taskCount(open);
    as(viewer);
    const refused = await createTaskAction({ projectId: open, title: 'Not allowed' });
    expect(refused).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(await taskCount(open)).toBe(before);

    as(member);
    const hidden = await createTaskAction({ projectId: secret, title: 'Slipped in' });
    expect(hidden).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await taskCount(secret)).toBe(1);

    const made = await createTaskAction({ projectId: open, title: 'Allowed' });
    expect(made.ok).toBe(true);
    expect(await taskCount(open)).toBe(before + 1);
  });

  it('DYN-21 on a view only plan a task is not made or changed, and the list still reads', async () => {
    const { createTaskAction, updateTaskAction } = await import('./actions/tasks');
    const { archiveProjectAction } = await import('./actions/projects');
    const { GET } = await import('@/app/api/v1/projects/[key]/tasks/route');
    as(owner);
    const before = await taskCount(open);
    const [task] = await org.query<{ id: string; title: string }>(
      'select id, title from pm.tasks where project_id = $1 order by created_at limit 1',
      [open],
    );

    access.current = 'read_only';
    const viewOnly = { ok: false, error: { code: 'plan.read_only' } };
    expect(await createTaskAction({ projectId: open, title: 'While view only' })).toMatchObject(viewOnly);
    expect(await updateTaskAction({ taskId: task!.id, patch: { title: 'Renamed' } })).toMatchObject(viewOnly);
    expect(await archiveProjectAction({ projectId: open, archived: true })).toMatchObject(viewOnly);
    expect(await taskCount(open)).toBe(before);
    const [after] = await org.query<{ title: string; archived: boolean }>(
      `select t.title, p.archived_at is not null as archived
         from pm.tasks t join pm.projects p on p.id = t.project_id where t.id = $1`,
      [task!.id],
    );
    expect(after).toEqual({ title: task!.title, archived: false });
    expect((await get(GET, `/api/v1/projects/${open}/tasks`, { key: open })).status).toBe(200);

    access.current = 'locked';
    expect(await createTaskAction({ projectId: open, title: 'While locked' })).toMatchObject({
      ok: false,
      error: { code: 'NOT_ENTITLED' },
    });
    const locked = await get(GET, `/api/v1/projects/${open}/tasks`, { key: open });
    expect(locked.status).toBe(402);
    expect(locked.body.error?.code).toBe('NOT_ENTITLED');
    expect(await taskCount(open)).toBe(before);
  });

  it('DYN-21 an archived project takes no new task until it is restored', async () => {
    const { createTaskAction } = await import('./actions/tasks');
    const { archiveProjectAction } = await import('./actions/projects');
    as(owner);
    const refused = await createTaskAction({ projectId: shelved, title: 'Too late' });
    expect(refused).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION', message: 'This project is archived. Restore it to add tasks.' },
    });
    expect(await taskCount(shelved)).toBe(0);

    expect((await archiveProjectAction({ projectId: shelved, archived: false })).ok).toBe(true);
    expect((await createTaskAction({ projectId: shelved, title: 'In time' })).ok).toBe(true);
    expect(await taskCount(shelved)).toBe(1);
  });

  it('DYN-23 the portfolio report counts only the projects the reader may see', async () => {
    const { GET } = await import('@/app/api/v1/reports/route');
    const report = async (ctx: DomainContext, query = '') => {
      as(ctx);
      return get(GET, `/api/v1/reports${query}`);
    };
    const count = (answer: Answer) =>
      (answer.body.data as { scope: { projectCount: number } }).scope.projectCount;

    const all = await report(owner);
    const part = await report(member);
    expect(all.status).toBe(200);
    expect(count(all) - count(part)).toBe(1);
    expect(count(await report(viewer))).toBe(count(part));
    expect(count(await report(stranger))).toBe(0);

    for (const ctx of [member, viewer, stranger]) {
      const one = await report(ctx, `?project=${secret}`);
      expect(one.status).toBe(404);
      expect(JSON.stringify(one.body)).not.toContain('Quiet');
    }
    expect((await report(owner, `?project=${secret}`)).status).toBe(200);
  });

  it('DYN-23 the report reads in view only and is locked when Projects is not in the plan', async () => {
    const { GET } = await import('@/app/api/v1/reports/route');
    as(owner);
    access.current = 'read_only';
    expect((await get(GET, '/api/v1/reports')).status).toBe(200);
    access.current = 'locked';
    const locked = await get(GET, '/api/v1/reports');
    expect(locked.status).toBe(402);
    expect(locked.body.error?.code).toBe('NOT_ENTITLED');
    expect(locked.body.data).toBeUndefined();
    getApiContext.mockResolvedValue(null);
    access.current = 'full';
    expect((await get(GET, '/api/v1/reports')).status).toBe(401);
  });
});
