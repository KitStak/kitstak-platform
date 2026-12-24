/**
 * DYN-14 and DYN-19 for Projects, on the database: what Home and a project hand to the browser, per role.
 * Only the signed in person is stubbed. The role, the reads and the page are the real ones, and the test
 * looks through everything the page returns for the record's own values.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';
import { addProjectMembers, createProject } from '@/server/domain/projects';
import { createGoal, linkGoalProject } from '@/server/domain/goals';
import { createTask } from '@/server/domain/tasks';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { sentBy, signedIn } from '@/test/pages';

const request = vi.hoisted(() => ({ context: null as unknown }));
vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  requirePageContext: async () => request.context,
}));

const ready = await databaseReady();
const SECRET = {
  project: 'Quiet acquisition',
  description: 'Terms for the Harbor deal',
  task: 'Draft the offer letter',
  goal: 'Close the Harbor deal',
};
const OPEN = 'Dock repainting';

describe.skipIf(!ready)('Projects pages by role (DYN-14, DYN-19)', { timeout: 60_000 }, () => {
  let org: TestOrg;
  const people = {} as Record<'owner' | 'added' | 'member' | 'viewer' | 'guest', DomainContext>;

  beforeAll(async () => {
    org = await createTestOrg('projects-role-pages');
    people.owner = await org.member('owner', 'Olive Owner');
    people.added = await org.member('member', 'Added Member');
    for (const role of ['member', 'viewer', 'guest'] as const)
      people[role] = await org.member(role, `Test ${role}`);
    await createProject(people.owner, { key: 'OPEN', name: OPEN, visibility: 'org' });
    const secret = await createProject(people.owner, {
      key: 'QUIET',
      name: SECRET.project,
      description: SECRET.description,
      visibility: 'private',
    });
    await addProjectMembers(people.owner, secret.id, [{ userId: people.added.userId, role: 'viewer' }]);
    await createTask(people.owner, { projectId: secret.id, title: SECRET.task });
    const goal = await createGoal(people.owner, { name: SECRET.goal, progressMode: 'manual' });
    await linkGoalProject(people.owner, goal.id, secret.id, true);
  }, 120_000);
  afterAll(async () => {
    await org?.destroy();
  });

  const home = async (who: DomainContext) => {
    request.context = signedIn(who);
    const { HomePage } = await import('./home/home-page');
    return sentBy(HomePage({}));
  };
  const project = async (who: DomainContext) => {
    request.context = signedIn(who);
    const { default: Layout } = await import('@/app/(app)/p/[key]/layout');
    return sentBy(Layout({ children: null, params: Promise.resolve({ key: 'QUIET' }) }));
  };

  it.each(['owner', 'added'] as const)(
    'names a private project and its goal on Home for its %s',
    async (who) => {
      const sent = await home(people[who]);
      expect(sent.text).toContain(SECRET.project);
      expect(sent.text).toContain(SECRET.goal);
      expect(sent.text).toContain(OPEN);
    },
  );

  it.each(['member', 'viewer', 'guest'] as const)(
    'leaves a private project, its tasks and its goal out of Home for a %s outside it',
    async (who) => {
      const sent = await home(people[who]);
      expect(sent.screen).toBe('HomeView');
      for (const value of Object.values(SECRET)) expect(sent.text).not.toContain(value);
      // A guest sees only the projects they were added to; the others see what is open to the workspace.
      expect(sent.text.includes(OPEN)).toBe(who !== 'guest');
    },
  );

  it.each(['owner', 'added'] as const)('opens the project with its tasks for its %s', async (who) => {
    const sent = await project(people[who]);
    expect(sent.text).toContain(SECRET.project);
    expect(sent.text).toContain(SECRET.task);
  });

  it.each(['member', 'viewer', 'guest'] as const)(
    'answers a %s outside the project with not found, so its existence stays private',
    async (who) => {
      await expect(project(people[who])).rejects.toMatchObject({ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' });
    },
  );
});
