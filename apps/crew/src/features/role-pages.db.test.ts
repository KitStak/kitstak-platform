/**
 * DYN-19 for Crew, on the database: what a person's page hands to the browser, per role. Only the signed
 * in person is stubbed. The role, the read and the page are the real ones, and the test looks through
 * everything the page returns for the record's own values.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import type { DomainContext } from '@/server/domain/_shared';
import { createPerson } from '@/server/domain/people';
import { setMemberRole } from '@/server/domain/roles';
import { ensureSetup } from '@/server/domain/settings';
import { createSite } from '@/server/domain/sites';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { sentBy, signedIn } from '@/test/pages';

const request = vi.hoisted(() => ({ context: null as unknown }));
vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  requirePageContext: async () => request.context,
}));

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const SECRET = { number: '80417', first: 'Marisol', last: 'Quintanar' };

describe.skipIf(!ready)('Crew person page by role (DYN-19)', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let personId: string;
  const people = {} as Record<'owner' | 'here' | 'elsewhere' | 'none', DomainContext>;

  beforeAll(async () => {
    org = await createTestOrg('crew-role-pages');
    people.owner = await org.member('owner', 'Olive Owner');
    for (const who of ['here', 'elsewhere', 'none'] as const) people[who] = await org.member('member', who);
    const site = (await ensureSetup(org.orgId, { timezone: 'America/New_York' })).defaultSite.id;
    const other = await createSite(people.owner, {
      code: 'SECOND',
      name: 'Second site',
      timezone: 'America/New_York',
      weekStart: 0,
    });
    const role = (who: DomainContext, name: 'supervisor' | 'none', siteIds: string[] | null) =>
      setMemberRole(people.owner, { userId: who.userId, role: name, siteIds });
    await role(people.here, 'supervisor', [site]);
    await role(people.elsewhere, 'supervisor', [other.id]);
    await role(people.none, 'none', null);
    personId = (
      await createPerson(people.owner, {
        number: SECRET.number,
        firstName: SECRET.first,
        lastName: SECRET.last,
        homeSiteId: site,
      })
    ).id;
  }, 180_000);
  afterAll(async () => {
    await org?.destroy();
  });

  const open = async (who: DomainContext, tab?: string) => {
    request.context = signedIn(who);
    const { PersonPage } = await import('./people/person-page');
    return sentBy(PersonPage({ personId, tab }));
  };

  it.each(['owner', 'here'] as const)('opens the person for the %s reader', async (who) => {
    const sent = await open(people[who]);
    for (const value of Object.values(SECRET)) expect(sent.text).toContain(value);
  });

  it.each([undefined, 'time', 'pay'])(
    'tells a supervisor of another site that the person is not here (tab %s)',
    async (tab) => {
      const sent = await open(people.elsewhere, tab);
      expect(sent.text).toContain('This person is not here');
      for (const value of Object.values(SECRET)) expect(sent.text).not.toContain(value);
    },
  );

  it.each([undefined, 'time', 'pay'])(
    'shows a person with no Crew role the no access screen (tab %s)',
    async (tab) => {
      const sent = await open(people.none, tab);
      expect(sent.screen).toBe('BlockedPage');
      for (const value of Object.values(SECRET)) expect(sent.text).not.toContain(value);
    },
  );
});
