/**
 * First activation (LIFE-01): an organization that already exists gets Projects later and a person
 * opens it for the first time. Projects needs no default row: an org with no `pm` row is a working
 * empty workspace, and the first project brings its own statuses.
 * Throwaway orgs on the real database.
 *
 * Proves:
 *   - a new org has no `pm` row, and the reads of the shell, Home, My work, Inbox, Projects,
 *     Programs, Goals, Dashboards and Templates answer empty for an owner and for a plain member
 *     without making one (the work the shell schedules for after the response included);
 *   - the owner can then make the first space, the first project and the first task, and the
 *     plain member sees them.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

/** Work handed to `after()` (the automation sweep, the sibling event check), so a test can wait for it. */
const later = vi.hoisted(() => ({ work: [] as Promise<unknown>[], ran: 0 }));
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (run: () => unknown) => {
    later.ran += 1;
    later.work.push(Promise.resolve().then(run));
  },
}));

const ready = await databaseReady();

describe.skipIf(!ready)('the first open of Projects by an org that already exists', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let member: DomainContext;
  let domain: typeof import('./index');
  let programs: typeof import('./programs');

  /**
   * How many rows of each `pm` table belong to the org, for the tables that have any. The table
   * names are read and quoted by the database itself (`format('%I')`), never built here.
   */
  async function pmRows(): Promise<Record<string, number>> {
    const found = await org.query<{ table_name: string; n: number }>(
      `select c.table_name::text as table_name,
              (xpath('/row/n/text()', query_to_xml(
                 format('select count(*) as n from %I.%I where org_id = %L::uuid', c.table_schema, c.table_name, $1::text),
                 false, true, '')))[1]::text::int as n
         from information_schema.columns c
         join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
        where c.table_schema = 'pm' and c.column_name = 'org_id' and t.table_type = 'BASE TABLE'
        order by c.table_name`,
      [org.orgId],
    );
    return Object.fromEntries(found.filter((row) => row.n > 0).map((row) => [row.table_name, row.n]));
  }

  async function settle(): Promise<void> {
    while (later.work.length > 0) await Promise.allSettled(later.work.splice(0));
  }

  /** Every read the shell and the first screens make for one person, in the order a visit makes them. */
  async function firstScreens(ctx: DomainContext) {
    // The shell (features/shell/shell-frame.tsx) and the people cache of the layout.
    const [projects, spaces, unread] = await Promise.all([
      domain.listProjects(ctx),
      domain.listSpaces(ctx),
      domain.unreadCount(ctx),
    ]);
    const people = await domain.listOrgPeople(ctx);
    // Home (features/home/home-page.tsx).
    const [assigned, created, homeProjects, inbox, goals, prefs] = await Promise.all([
      domain.listMyTasks(ctx, { scope: 'assigned' }),
      domain.listMyTasks(ctx, { scope: 'created', includeCompleted: true, limit: 1 }),
      domain.listProjects(ctx),
      domain.listNotifications(ctx, { filter: 'unread', limit: 6 }),
      domain.listGoals(ctx),
      domain.getUserPrefs(ctx),
    ]);
    // My work, Inbox, Programs, Dashboards and the template gallery.
    const [myWork, allInbox, programList, dashboards, templates] = await Promise.all([
      domain.listMyTasks(ctx, { scope: 'assigned', include: 'all' }),
      domain.listNotifications(ctx),
      programs.listPrograms(ctx),
      domain.listDashboards(ctx),
      domain.listTemplates(ctx),
    ]);
    await settle();
    return {
      projects,
      spaces,
      unread,
      people: people.length,
      assigned,
      created,
      homeProjects,
      inbox: inbox.items,
      inboxUnread: inbox.unread,
      goals,
      prefs,
      myWork,
      allInbox: allInbox.items,
      programs: programList,
      dashboards,
      ownTemplates: templates.filter((template) => !template.id.startsWith('builtin:')),
      builtinTemplates: templates.filter((template) => template.id.startsWith('builtin:')).length > 0,
    };
  }

  const EMPTY = {
    projects: [],
    spaces: [],
    unread: 0,
    assigned: [],
    created: [],
    homeProjects: [],
    inbox: [],
    inboxUnread: 0,
    goals: [],
    prefs: {},
    myWork: [],
    allInbox: [],
    programs: [],
    dashboards: [],
    ownTemplates: [],
    builtinTemplates: true,
  };

  beforeAll(async () => {
    domain = await import('./index');
    programs = await import('./programs');
    org = await createTestOrg('projects-first-open');
    owner = await org.member('owner', 'Olive Owner');
    member = await org.member('member', 'Milo Member');
  });

  afterAll(async () => {
    await settle();
    await org?.destroy();
  });

  it('has no Projects row before anyone opens the app', async () => {
    expect(await pmRows()).toEqual({});
  });

  it('answers empty first screens to the owner and makes no row', async () => {
    const seen = await firstScreens(owner);
    expect(seen).toMatchObject(EMPTY);
    expect(seen.people).toBe(2);
    // The automation sweep and the sibling event check ran too, and found nothing to do.
    expect(later.ran).toBeGreaterThan(0);
    expect(await pmRows()).toEqual({});
  });

  it('answers empty first screens to a plain member and makes no row', async () => {
    const seen = await firstScreens(member);
    expect(seen).toMatchObject(EMPTY);
    expect(seen.people).toBe(2);
    expect(await pmRows()).toEqual({});
  });

  it('answers the same when both open it at once', async () => {
    const [first, second] = await Promise.all([firstScreens(owner), firstScreens(member)]);
    expect(first).toMatchObject(EMPTY);
    expect(second).toMatchObject(EMPTY);
    expect(await pmRows()).toEqual({});
  });

  it('lets the owner make the first space, project and task, and the member sees them', async () => {
    const space = await domain.createSpace(owner, { name: 'Operations' });
    const project = await domain.createProject(owner, { name: 'First project', spaceId: space.id });
    expect(project).toMatchObject({ name: 'First project', spaceId: space.id });
    expect(project.key).toMatch(/^[A-Z][A-Z0-9]*$/);
    // The project brings its own statuses: nothing had to exist before it.
    expect(project.statuses.length).toBeGreaterThan(0);
    const task = await domain.createTask(owner, { projectId: project.id, title: 'First task' });
    expect(task).toMatchObject({ title: 'First task', number: 1 });
    await settle();

    const rows = await pmRows();
    expect(rows).toMatchObject({ spaces: 1, projects: 1, tasks: 1 });
    expect(rows.statuses).toBe(project.statuses.length);
    expect((await domain.listProjects(member)).map((item) => item.id)).toEqual([project.id]);
    expect((await domain.listSpaces(member)).map((item) => item.id)).toEqual([space.id]);
  });

  it('lets a project start with no space at all', async () => {
    const project = await domain.createProject(owner, { name: 'No space' });
    expect(project).toMatchObject({ name: 'No space', spaceId: null });
    await settle();
  });
});
