/**
 * DYN-19 for Pulse, on the database: every page with a record in its address, opened from its own
 * `page.tsx` by every role. Only the signed in person is stubbed. The role, the read and the page are the
 * real ones, and the test looks through everything the page returns for the record's own values.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';
import {
  createClient,
  createDeviceLink,
  createJob,
  createVasService,
  setMemberRole,
  trackProgram,
} from '@/server/domain';
import { createImportBatch } from '@/server/domain/imports';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';
import { openPage, pagesWithAddress, signedIn } from '@/test/pages';
import { seedGloveFixture } from '../../../../packages/db/src/programs/test-support';

const request = vi.hoisted(() => ({ context: null as unknown }));
vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  requirePageContext: async () => request.context,
}));
// Floor tablets open only in a workspace without Crew.
vi.mock('@/server/integrations/crew', async (original) => ({
  ...(await original<typeof import('@/server/integrations/crew')>()),
  crewOwnsTime: async () => false,
}));

const ready = await databaseReady();

const PEOPLE = ['owner', 'manager', 'viewer', 'supervisor', 'none'] as const;
type Person = (typeof PEOPLE)[number];
const SEES_MONEY: readonly Person[] = ['owner', 'manager'];
const EVERY_ROLE: readonly Person[] = ['owner', 'manager', 'viewer', 'supervisor'];

interface RecordPage {
  /** The right the page needs. */
  readonly right: string;
  /** Who opens the record. Everyone else gets nothing of it. */
  readonly opens: readonly Person[];
  /** Who has the page but not this record, and what they are told. The rest get the no access screen. */
  readonly refused?: { readonly who: readonly Person[]; readonly says: string };
  /** The address of the record, once it is made. */
  readonly params: () => Record<string, string>;
  /** The same address naming a record that does not exist. */
  readonly missing: Record<string, string>;
  /** What the page says for a missing record. Left out: the not found page. */
  readonly missingSays?: string;
  /** Values of the record that must not be sent. */
  readonly secrets: readonly string[];
  readonly query?: Record<string, string>;
  /** The address picks from a list in code, so an unknown one is not found for everyone, right or no right. */
  readonly fromList?: true;
}

const NOWHERE = randomUUID();
const made: Record<string, string> = {};
const PRICE = '7.77';

const jobPage = (right: string, opens: readonly Person[]): RecordPage => ({
  right,
  opens,
  params: () => ({ ref: made.job! }),
  missing: { ref: 'J-999999' },
  missingSays: 'We could not find that job',
  secrets: ['Winter gift boxes', 'Hidden Harbor Foods'],
});

const RECORD_PAGES: Readonly<Record<string, RecordPage>> = {
  '(app)/clients/[id]/page.tsx': {
    right: 'money:read',
    opens: SEES_MONEY,
    params: () => ({ id: made.client! }),
    missing: { id: NOWHERE },
    secrets: ['Hidden Harbor Foods', 'Ines Contact'],
  },
  '(app)/import/[batchId]/page.tsx': {
    right: 'import:run for this kind of file',
    opens: SEES_MONEY,
    refused: { who: ['viewer', 'supervisor'], says: 'Your role cannot open this import' },
    params: () => ({ batchId: made.batch! }),
    missing: { batchId: NOWHERE },
    missingSays: 'We could not find that import',
    secrets: ['quiet-clients.csv'],
  },
  '(app)/jobs/[ref]/activity/page.tsx': jobPage('pulse:read', EVERY_ROLE),
  '(app)/jobs/[ref]/materials/page.tsx': jobPage('pulse:read', EVERY_ROLE),
  '(app)/jobs/[ref]/money-in/page.tsx': jobPage('money:read', SEES_MONEY),
  '(app)/jobs/[ref]/page.tsx': jobPage('pulse:read', EVERY_ROLE),
  '(app)/jobs/[ref]/plan/page.tsx': jobPage('money:read', SEES_MONEY),
  '(app)/jobs/[ref]/work/page.tsx': jobPage('pulse:read', EVERY_ROLE),
  '(app)/programs/[key]/page.tsx': {
    right: 'pulse:read',
    opens: EVERY_ROLE,
    params: () => ({ key: 'GLOVE' }),
    missing: { key: 'NOPE' },
    missingSays: 'We could not find that program',
    secrets: ['Glove program', 'Hidden Harbor Foods'],
    query: { month: '2026-11' },
  },
  '(app)/reports/[slug]/page.tsx': {
    right: 'money:read for a money report',
    opens: SEES_MONEY,
    params: () => ({ slug: 'profit-by-client' }),
    missing: { slug: 'no-such-report' },
    secrets: ['Hidden Harbor Foods'],
    fromList: true,
  },
  '(app)/services/[id]/page.tsx': {
    right: 'money:read',
    opens: SEES_MONEY,
    params: () => ({ id: made.service! }),
    missing: { id: NOWHERE },
    secrets: ['Quiet relabeling', 'RELABEL-Q'],
  },
};

/** The public links: no sign in and no role, the token in the address is the right. */
const LINK_PAGES: Readonly<Record<string, { token: () => string; opens: string; unknown: string }>> = {
  'kiosk/t/[token]/page.tsx': { token: () => made.kioskToken!, opens: 'KioskApp', unknown: 'NotActive' },
  'wall/t/[token]/page.tsx': { token: () => made.wallToken!, opens: 'WallScreen', unknown: 'WallMessage' },
};

const notFound = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };

describe('Pulse pages with a record in the address (DYN-19)', () => {
  it('are all in one of the two tables', () => {
    expect(pagesWithAddress()).toEqual([...Object.keys(RECORD_PAGES), ...Object.keys(LINK_PAGES)].sort());
  });
});

describe.skipIf(!ready)('Pulse record pages by role (DYN-19)', { timeout: 60_000 }, () => {
  let org: TestOrg;
  const people = {} as Record<Person, DomainContext>;

  beforeAll(async () => {
    org = await createTestOrg('pulse-record-pages');
    people.owner = await org.member('owner', 'Olive Owner');
    const { owner } = people;
    for (const role of ['manager', 'viewer', 'supervisor', 'none'] as const) {
      people[role] = await org.member('member', `Test ${role}`);
      await setMemberRole(owner, people[role].userId, { role, seesMoney: false });
    }
    made.client = (
      await createClient(owner, { name: 'Hidden Harbor Foods', contactName: 'Ines Contact' })
    ).id;
    made.job = (
      await createJob(owner, {
        name: 'Winter gift boxes',
        clientId: made.client,
        status: 'active',
        plannedUnits: '1000',
        unitPrice: `${PRICE}00`,
      })
    ).number;
    made.service = (
      await createVasService(owner, { name: 'Quiet relabeling', code: 'RELABEL-Q', unitLabel: 'label' })
    ).id;
    made.batch = (
      await createImportBatch(owner, { stream: 'clients', fileName: 'quiet-clients.csv', headers: ['name'] })
    ).batch.id;
    made.kioskToken = (await createDeviceLink(owner, { kind: 'kiosk', name: 'Line 2 tablet' })).token;
    made.wallToken = (await createDeviceLink(owner, { kind: 'wall', name: 'Dock screen' })).token;

    // A program lives in Projects: the shared fixture writes one there, and Pulse tracks it.
    const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
    try {
      const glove = await seedGloveFixture({
        orgId: org.orgId,
        userId: owner.userId,
        tx: async (fn: (conn: pg.PoolClient) => Promise<unknown>) => {
          const conn = await pool.connect();
          try {
            await conn.query('begin');
            const result = await fn(conn);
            await conn.query('commit');
            return result;
          } finally {
            conn.release(true);
          }
        },
      } as unknown as Parameters<typeof seedGloveFixture>[0]);
      await trackProgram(owner, glove.programId, { clientId: made.client });
    } finally {
      await pool.end();
    }
  }, 180_000);
  afterAll(async () => {
    await org?.destroy();
  });

  const open = (file: string, who: Person, params: Record<string, string>) => {
    request.context = signedIn(people[who]);
    return openPage(file, params, RECORD_PAGES[file]?.query);
  };

  describe.each(Object.entries(RECORD_PAGES))('%s', (file, page) => {
    const refused = page.refused?.who ?? [];
    const blocked = PEOPLE.filter((who) => !page.opens.includes(who) && !refused.includes(who));

    it.each(page.opens)(`opens the record for the %s (${page.right})`, async (who) => {
      const sent = await open(file, who, page.params());
      for (const value of page.secrets) expect(sent.text).toContain(value);
      if (SEES_MONEY.includes(who)) return;
      expect(sent.money).toEqual([]);
      expect(sent.text).not.toContain(PRICE);
    });

    it.each(blocked)('shows the %s the no access screen and nothing of the record', async (who) => {
      const sent = await open(file, who, page.params());
      expect(sent.screen).toBe('PageBlocked');
      for (const value of page.secrets) expect(sent.text).not.toContain(value);
      // The same answer as for a record that does not exist, so the address tells them nothing.
      if (!page.fromList) expect(sent).toEqual(await open(file, who, page.missing));
    });

    if (refused.length > 0)
      it.each(refused)('refuses the %s, with nothing of the record', async (who) => {
        const sent = await open(file, who, page.params());
        expect(sent.text).toContain(page.refused!.says);
        for (const value of page.secrets) expect(sent.text).not.toContain(value);
      });

    it('answers a record that does not exist as missing', async () => {
      for (const who of page.fromList ? PEOPLE : [...page.opens, ...refused]) {
        const answer = open(file, who, page.missing);
        if (page.missingSays) expect((await answer).text).toContain(page.missingSays);
        else await expect(answer).rejects.toMatchObject(notFound);
      }
    });
  });

  it.each(Object.entries(LINK_PAGES))('%s opens with its token only', async (file, page) => {
    expect((await openPage(file, { token: page.token() })).screen).toBe(page.opens);
    const unknown = await openPage(file, { token: 'not-a-real-token-at-all-0000' });
    expect(unknown.screen).toBe(page.unknown);
    expect(unknown.text).not.toContain('Winter gift boxes');
  });
});
