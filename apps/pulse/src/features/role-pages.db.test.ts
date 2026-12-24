/**
 * DYN-14 and DYN-19 for Pulse, on the database: what Home and a job page hand to the browser, per role.
 * Only the signed in person is stubbed. The role, the reads and the page are the real ones, and the test
 * looks through everything the page returns for the record's own values.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';
import { createClient, createJob, setMemberRole } from '@/server/domain';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { sentBy, signedIn } from '@/test/pages';

const request = vi.hoisted(() => ({ context: null as unknown }));
vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  requirePageContext: async () => request.context,
}));

const ready = await databaseReady();
const SECRET = { job: 'Winter gift boxes', client: 'Hidden Harbor Foods', price: '7.7700' };

describe.skipIf(!ready)('Pulse pages by role (DYN-14, DYN-19)', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let number: string;
  const people = {} as Record<'owner' | 'manager' | 'viewer' | 'supervisor' | 'none', DomainContext>;

  beforeAll(async () => {
    org = await createTestOrg('pulse-role-pages');
    people.owner = await org.member('owner', 'Olive Owner');
    for (const role of ['manager', 'viewer', 'supervisor', 'none'] as const) {
      people[role] = await org.member('member', `Test ${role}`);
      await setMemberRole(people.owner, people[role].userId, { role, seesMoney: false });
    }
    const client = await createClient(people.owner, { name: SECRET.client });
    // Late and unfinished, so Home lists it under the jobs that need you.
    const job = await createJob(people.owner, {
      name: SECRET.job,
      clientId: client.id,
      status: 'active',
      plannedUnits: '1000',
      unitPrice: SECRET.price,
      dueDate: '2026-01-05',
    });
    number = job.number;
  }, 120_000);
  afterAll(async () => {
    await org?.destroy();
  });

  const home = async (who: DomainContext, query: Record<string, string> = {}) => {
    request.context = signedIn(who);
    const { HomePage } = await import('./home/home-page');
    return sentBy(HomePage({ searchParams: Promise.resolve(query) }));
  };
  const job = async (who: DomainContext, tab: 'overview' | 'plan' | 'money-in' = 'overview') => {
    request.context = signedIn(who);
    const { JobPage } = await import('./jobs/job-page');
    return sentBy(JobPage({ params: Promise.resolve({ ref: number }), tab }));
  };

  // `money:read`: an owner, an admin and a manager always; anyone else only with the per person switch.
  it.each(['owner', 'manager'] as const)('sends Home with its money to a %s', async (role) => {
    const sent = await home(people[role]);
    expect(sent.text).toContain(SECRET.job);
    expect(sent.money).not.toEqual([]);
  });

  it('sends Home to a viewer with no money in it, until the person is given the switch', async () => {
    const sent = await home(people.viewer);
    expect(sent.text).toContain(SECRET.job);
    expect(sent.money).toEqual([]);
    await setMemberRole(people.owner, people.viewer.userId, { seesMoney: true });
    try {
      expect((await home(people.viewer)).money).not.toEqual([]);
    } finally {
      await setMemberRole(people.owner, people.viewer.userId, { seesMoney: false });
    }
    expect((await home(people.viewer)).money).toEqual([]);
  });

  it('sends a supervisor to Log work, and the floor version of Home with no money', async () => {
    await expect(home(people.supervisor)).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT'),
    });
    expect((await home(people.supervisor, { floor: '1' })).money).toEqual([]);
  });

  it('answers a person with no Pulse role with the no access screen and nothing of the workspace', async () => {
    const sent = await home(people.none);
    expect(sent.screen).toBe('PageBlocked');
    for (const value of Object.values(SECRET)) expect(sent.text).not.toContain(value);
  });

  it('opens the job for an owner, and for a viewer without its price', async () => {
    const owner = await job(people.owner);
    expect(owner.text).toContain(SECRET.job);
    expect(owner.money).not.toEqual([]);
    const viewer = await job(people.viewer);
    expect(viewer.text).toContain(SECRET.job);
    expect(viewer.money).toEqual([]);
    expect(viewer.text).not.toContain(SECRET.price);
  });

  it.each(['plan', 'money-in'] as const)(
    'keeps the %s tab from a person who may not see money',
    async (tab) => {
      const sent = await job(people.viewer, tab);
      expect(sent.screen).toBe('PageBlocked');
      for (const value of Object.values(SECRET)) expect(sent.text).not.toContain(value);
    },
  );

  it('answers a person with no Pulse role on a job with no field of it', async () => {
    const sent = await job(people.none);
    expect(sent.screen).toBe('PageBlocked');
    for (const value of Object.values(SECRET)) expect(sent.text).not.toContain(value);
  });
});
