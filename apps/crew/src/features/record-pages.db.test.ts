/**
 * DYN-19 for Crew, on the database: every page with a record in its address, opened from its own
 * `page.tsx` by every role. Only the signed in person is stubbed. The role, the read and the page are the
 * real ones, and the test looks through everything the page returns for the record's own values.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import type { DomainContext } from '@/server/domain/_shared';
import { createAgency, createAgencyLink } from '@/server/domain/agencies';
import { addImportRows, checkImport, createImportBatch } from '@/server/domain/imports';
import { createDevice } from '@/server/domain/kiosk-devices';
import { createPerson } from '@/server/domain/people';
import { setMemberRole } from '@/server/domain/roles';
import { ensureSetup } from '@/server/domain/settings';
import { createSite } from '@/server/domain/sites';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { openPage, pagesWithAddress, signedIn } from '@/test/pages';

const request = vi.hoisted(() => ({ context: null as unknown }));
vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  requirePageContext: async () => request.context,
}));

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

/** `here` and `elsewhere` are supervisors of the record's site and of another one; the lead has no crew. */
const PEOPLE = ['owner', 'payroll', 'here', 'elsewhere', 'lead', 'viewer', 'none'] as const;
type Person = (typeof PEOPLE)[number];

interface RecordPage {
  /** The right the page needs. */
  readonly right: string;
  /** Who opens the record. Everyone else gets nothing of it. */
  readonly opens: readonly Person[];
  /** Who has the page but not this record: they get the answer of a missing record. The rest get the no access screen. */
  readonly notTheirs?: readonly Person[];
  /** The address of the record, once it is made. */
  readonly params: () => Record<string, string>;
  /** The same address naming a record that does not exist. */
  readonly missing: Record<string, string>;
  /** What the page says for a missing record. */
  readonly missingSays: string;
  /** Values of the record that must not be sent. */
  readonly secrets: readonly string[];
  /** Other ways to open the page. */
  readonly queries?: readonly Record<string, string>[];
}

const NOWHERE = randomUUID();
const made: Record<string, string> = {};
/** The title of the no access screen, which is also the answer for a record that is not there. */
const BLOCKED = 'This page is not part of your role';

const RECORD_PAGES: Readonly<Record<string, RecordPage>> = {
  '(app)/import/[batchId]/page.tsx': {
    right: 'import:run, and a supervisor of some sites only their own files',
    opens: ['owner', 'payroll'],
    notTheirs: ['here', 'elsewhere'],
    params: () => ({ batchId: made.batch! }),
    missing: { batchId: NOWHERE },
    missingSays: BLOCKED,
    secrets: ['quiet-people.csv', 'Thessaly'],
  },
  '(app)/people/[id]/page.tsx': {
    right: 'crew:read, inside their sites',
    opens: ['owner', 'payroll', 'here', 'viewer'],
    notTheirs: ['elsewhere', 'lead'],
    params: () => ({ id: made.person! }),
    missing: { id: NOWHERE },
    missingSays: 'This person is not here',
    secrets: ['Marisol', 'Quintanar', '80417'],
    queries: [
      {},
      ...['schedule', 'time', 'attendance', 'time-off', 'skills', 'pay', 'activity'].map((tab) => ({ tab })),
    ],
  },
  '(app)/people/agencies/[vendorId]/page.tsx': {
    right: 'person:manage',
    opens: ['owner', 'payroll', 'here', 'elsewhere'],
    params: () => ({ vendorId: made.agency! }),
    missing: { vendorId: NOWHERE },
    missingSays: BLOCKED,
    secrets: ['Brightway Staffing', 'desk@brightway.example'],
  },
  '(app)/time/[personId]/page.tsx': {
    right: 'hours:approve or punch:edit, inside their sites',
    opens: ['owner', 'payroll', 'here'],
    notTheirs: ['elsewhere', 'lead', 'viewer'],
    params: () => ({ personId: made.person! }),
    missing: { personId: NOWHERE },
    missingSays: BLOCKED,
    secrets: ['Marisol', 'Quintanar', '80417'],
  },
};

/** The public links: no sign in and no role, the token in the address is the right. */
const LINK_PAGES: Readonly<
  Record<string, { token: () => string; screen: string; secrets: readonly string[] }>
> = {
  'join/a/[token]/page.tsx': {
    token: () => made.agencyToken!,
    screen: 'AgencyJoinForm',
    secrets: ['Brightway Staffing', 'Harbor dock'],
  },
  // The time clock reads its site and people later, from the kiosk routes, with the same token.
  'kiosk/t/[token]/page.tsx': { token: () => made.deviceToken!, screen: 'KioskApp', secrets: [] },
};

describe('Crew pages with a record in the address (DYN-19)', () => {
  it('are all in one of the two tables', () => {
    expect(pagesWithAddress()).toEqual([...Object.keys(RECORD_PAGES), ...Object.keys(LINK_PAGES)].sort());
  });
});

describe.skipIf(!ready)('Crew record pages by role (DYN-19)', { timeout: 60_000 }, () => {
  let org: TestOrg;
  const people = {} as Record<Person, DomainContext>;

  beforeAll(async () => {
    org = await createTestOrg('crew-record-pages');
    people.owner = await org.member('owner', 'Olive Owner');
    for (const who of PEOPLE.slice(1)) people[who] = await org.member('member', `Test ${who}`);
    const { owner } = people;
    await ensureSetup(org.orgId, { timezone: 'America/New_York' });
    const site = async (code: string, name: string) =>
      (await createSite(owner, { code, name, timezone: 'America/New_York', weekStart: 0 })).id;
    const harbor = await site('HARBOR', 'Harbor dock');
    const second = await site('SECOND', 'Second site');
    const role = (
      who: Person,
      name: 'payroll' | 'supervisor' | 'lead' | 'viewer' | 'none',
      siteId?: string,
    ) => setMemberRole(owner, { userId: people[who].userId, role: name, siteIds: siteId ? [siteId] : null });
    await role('payroll', 'payroll');
    await role('here', 'supervisor', harbor);
    await role('elsewhere', 'supervisor', second);
    await role('lead', 'lead', harbor);
    await role('viewer', 'viewer');
    await role('none', 'none');

    made.agency = (
      await createAgency(owner, { name: 'Brightway Staffing', email: 'desk@brightway.example' })
    ).id;
    made.agencyToken = (await createAgencyLink(owner, made.agency, { siteId: harbor })).token;
    made.person = (
      await createPerson(owner, {
        number: '80417',
        firstName: 'Marisol',
        lastName: 'Quintanar',
        kind: 'temp',
        agencyVendorId: made.agency,
        homeSiteId: harbor,
      })
    ).id;
    made.deviceToken = (
      await createDevice(owner, {
        siteId: harbor,
        name: 'Dock tablet',
        identifyMode: 'number_pin',
        photoOnPunch: false,
        defaultLanguage: 'en',
        idleSeconds: 30,
      })
    ).token;
    const batch = await createImportBatch(owner, {
      stream: 'people',
      fileName: 'quiet-people.csv',
      fileSize: 60,
      headers: ['number', 'first_name', 'last_name'],
      columns: ['employee_number', 'first_name', 'last_name'],
    });
    made.batch = batch.id;
    await addImportRows(owner, batch.id, [{ rowNumber: 2, cells: ['80500', 'Thessaly', 'Brook'] }]);
    await checkImport(owner, batch.id);
  }, 180_000);
  afterAll(async () => {
    await org?.destroy();
  });

  const open = (
    file: string,
    who: Person,
    params: Record<string, string>,
    query?: Record<string, string>,
  ) => {
    request.context = signedIn(people[who]);
    return openPage(file, params, query);
  };

  describe.each(Object.entries(RECORD_PAGES))('%s', (file, page) => {
    const notTheirs = page.notTheirs ?? [];
    const blocked = PEOPLE.filter((who) => !page.opens.includes(who) && !notTheirs.includes(who));

    it.each(page.opens)(`opens the record for the %s (${page.right})`, async (who) => {
      const sent = await open(file, who, page.params());
      for (const value of page.secrets) expect(sent.text).toContain(value);
    });

    it.each([...blocked, ...notTheirs])('sends the %s nothing of the record', async (who) => {
      const missing = await open(file, who, page.missing);
      for (const query of page.queries ?? [{}]) {
        const sent = await open(file, who, page.params(), query);
        if (blocked.includes(who)) expect(sent.screen).toBe('BlockedPage');
        for (const value of page.secrets) expect(sent.text).not.toContain(value);
        // The same answer as for a record that does not exist, so the address tells them nothing.
        expect(sent).toEqual(missing);
      }
    });

    it.each([...page.opens, ...notTheirs])('tells the %s that a missing record is not there', async (who) => {
      const sent = await open(file, who, page.missing);
      if (page.missingSays === BLOCKED) expect(sent.screen).toBe('BlockedPage');
      else expect(sent.text).toContain(page.missingSays);
    });
  });

  it('leaves the people of other sites out of an agency for a supervisor', async () => {
    const file = '(app)/people/agencies/[vendorId]/page.tsx';
    const params = { vendorId: made.agency! };
    expect((await open(file, 'here', params)).text).toContain('Quintanar');
    const sent = await open(file, 'elsewhere', params);
    for (const value of ['Marisol', 'Quintanar', '80417']) expect(sent.text).not.toContain(value);
  });

  it.each(Object.entries(LINK_PAGES))('%s opens with its token only', async (file, page) => {
    const sent = await openPage(file, { token: page.token() });
    expect(sent.screen).toBe(page.screen);
    for (const value of page.secrets) expect(sent.text).toContain(value);
    const unknown = await openPage(file, { token: 'not-a-real-token-at-all-0000' });
    expect(unknown.screen).toBe('InactiveLink');
    for (const value of page.secrets) expect(unknown.text).not.toContain(value);
  });
});
