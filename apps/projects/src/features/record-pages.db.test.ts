/**
 * DYN-19 for Projects, on the database: every page with a record in its address, opened from its own
 * `page.tsx` by every role. Only the signed in person is stubbed. The role, the read and the page are the
 * real ones, and the test looks through everything the page and its layout return for the record's values.
 */
import { randomUUID } from 'node:crypto';
import { setSalesWorkflow } from '@kitstak/db/sales-workflows';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDaysIso, todayIso } from '@/lib/dates';
import { db } from '@/server/db';
import type { DomainContext } from '@/server/domain/_shared';
import { createForm } from '@/server/domain/forms';
import { createGoal, linkGoalProject } from '@/server/domain/goals';
import { createProgram } from '@/server/domain/programs';
import { fixturePayload } from '@/server/domain/programs/fixture';
import { saveLine } from '@/server/domain/programs/lines';
import { addProjectMembers, createProject } from '@/server/domain/projects';
import { createTask } from '@/server/domain/tasks';
import { crmRecord } from '@/test/crm-record';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { openPage, pagesWithAddress, signedIn } from '@/test/pages';

const request = vi.hoisted(() => ({ context: null as unknown }));
vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  requirePageContext: async () => request.context,
  getContext: async () => request.context,
}));

const ready = await databaseReady();

type Person = 'owner' | 'added' | 'member' | 'viewer' | 'guest';
/** The project and the program are private: the owner made them, `added` joined them as a viewer. */
const OPENS: readonly Person[] = ['owner', 'added'];
const OUTSIDE: readonly Person[] = ['member', 'viewer', 'guest'];

const PROJECT = '(app)/p/[key]';
const PROGRAM = '(app)/programs/[key]';
const START = todayIso();
const PRICE = '7.7731';
/** The monthly target of the fixture program, in cents. */
const TARGET = '1500000';
const SECRET = {
  project: 'Quiet acquisition',
  task: 'Draft the offer letter',
  goal: 'Close the Harbor deal',
  program: 'Harbor glove kits',
  client: 'Hidden Harbor Foods',
  line: 'Quiet line nine',
  schedule: 'Quiet weekday run',
  card: 'Harbor launch rates',
  linked: 'Dock repainting',
  variant: 'Small Brown',
  build: 'HUSH-1',
};

interface Tab {
  /** Values the page reads by itself. Empty: a tab in the browser, drawn from what the layout sends. */
  readonly reads: readonly string[];
  readonly params?: Record<string, string>;
  readonly query?: Record<string, string>;
  /** The page only sends people on to this address, whoever they are. */
  readonly goesTo?: string;
}
const drawn: Tab = { reads: [] };

/** Pages of a private project or program. The right: being in it, or running the workspace. */
const RECORD_PAGES: Readonly<Record<string, Tab>> = {
  [`${PROJECT}/[number]/page.tsx`]: { reads: [SECRET.task], params: { number: '1' } },
  [`${PROJECT}/activity/page.tsx`]: drawn,
  [`${PROJECT}/board/page.tsx`]: drawn,
  [`${PROJECT}/calendar/page.tsx`]: drawn,
  [`${PROJECT}/cycles/page.tsx`]: drawn,
  [`${PROJECT}/files/page.tsx`]: drawn,
  [`${PROJECT}/list/page.tsx`]: drawn,
  [`${PROJECT}/page.tsx`]: { reads: [SECRET.goal] },
  [`${PROJECT}/settings/page.tsx`]: drawn,
  [`${PROJECT}/table/page.tsx`]: drawn,
  [`${PROJECT}/timeline/page.tsx`]: drawn,
  [`${PROJECT}/triage/page.tsx`]: drawn,
  [`${PROJECT}/workload/page.tsx`]: drawn,
  [`${PROGRAM}/[number]/page.tsx`]: { reads: [SECRET.build], params: { number: '1' } },
  [`${PROGRAM}/activity/page.tsx`]: drawn,
  [`${PROGRAM}/builds/[view]/page.tsx`]: { reads: [], params: { view: 'runs' } },
  [`${PROGRAM}/builds/page.tsx`]: drawn,
  [`${PROGRAM}/linked/page.tsx`]: { reads: [SECRET.linked] },
  [`${PROGRAM}/page.tsx`]: { reads: [SECRET.build, SECRET.variant] },
  [`${PROGRAM}/price-card/page.tsx`]: { reads: [SECRET.card] },
  [`${PROGRAM}/production/lines/page.tsx`]: { reads: [SECRET.line] },
  [`${PROGRAM}/production/page.tsx`]: { reads: [SECRET.variant] },
  [`${PROGRAM}/production/schedule/page.tsx`]: { reads: [SECRET.schedule, SECRET.line] },
  [`${PROGRAM}/production/work-orders/page.tsx`]: { reads: [SECRET.variant] },
  [`${PROGRAM}/schedule/page.tsx`]: { reads: [], goesTo: '/production/schedule' },
  [`${PROGRAM}/settings/page.tsx`]: drawn,
  [`${PROGRAM}/tickets/page.tsx`]: {
    reads: [SECRET.program, SECRET.build],
    query: { from: START, to: addDaysIso(START, 7) },
  },
  [`${PROGRAM}/variants/page.tsx`]: { reads: [SECRET.client] },
};

const QUOTE_PAGE = '(app)/projects/from-quote/[quote]/page.tsx';
const FORM_PAGE = 'forms/[id]/page.tsx';

const notFound = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };

describe('Projects pages with a record in the address (DYN-19)', () => {
  it('are all in the table, or have a test of their own', () => {
    expect(pagesWithAddress()).toEqual([...Object.keys(RECORD_PAGES), QUOTE_PAGE, FORM_PAGE].sort());
  });
});

describe.skipIf(!ready)('Projects record pages by role (DYN-19)', { timeout: 60_000 }, () => {
  let org: TestOrg;
  const people = {} as Record<Person, DomainContext>;
  const quote = randomUUID();
  const token = { open: '', internal: '' };

  beforeAll(async () => {
    org = await createTestOrg('projects-record-pages');
    people.owner = await org.member('owner', 'Olive Owner');
    people.added = await org.member('member', 'Added Member');
    for (const role of ['member', 'viewer', 'guest'] as const)
      people[role] = await org.member(role, `Test ${role}`);
    const { owner, added } = people;

    const project = await createProject(owner, { key: 'QUIET', name: SECRET.project, visibility: 'private' });
    await addProjectMembers(owner, project.id, [{ userId: added.userId, role: 'viewer' }]);
    await createTask(owner, { projectId: project.id, title: SECRET.task });
    const goal = await createGoal(owner, { name: SECRET.goal, progressMode: 'manual' });
    await linkGoalProject(owner, goal.id, project.id, true);
    const open = await createProject(owner, { key: 'OPEN', name: SECRET.linked, visibility: 'org' });

    const payload = fixturePayload({
      key: 'HUSH',
      name: SECRET.program,
      ownerId: owner.userId,
      startDate: START,
      timezone: 'UTC',
    });
    await createProgram(owner, {
      ...payload,
      priceCard: {
        ...payload.priceCard,
        lines: payload.priceCard.lines.map((line) =>
          line.kind === 'per_unit' ? { ...line, unitPrice: PRICE } : line,
        ),
      },
      schedule: { ...payload.schedule, name: SECRET.schedule, pattern: 'daily' },
      links: { ...payload.links, projectIds: [open.id] },
    });
    const [program] = await org.query<{ id: string }>(
      "select id from pm.projects where org_id = $1 and key = 'HUSH'",
      [org.orgId],
    );
    await addProjectMembers(owner, program!.id, [{ userId: added.userId, role: 'viewer' }]);
    await saveLine(owner, 'HUSH', {
      name: SECRET.line,
      workingDays: null,
      daysOff: [],
      downRanges: [],
      ratePerHour: 100,
      hoursPerDay: 8,
      downtimeMinutes: 0,
      changeoverMinutes: 0,
      variantIds: [],
    });
    await org.query('update pm.price_card_versions set label = $2 where org_id = $1', [
      org.orgId,
      SECRET.card,
    ]);

    // A client, its deal, and a quote of it that the owner approved in the CRM.
    const customer = randomUUID();
    await org.query("insert into core.customers (id, org_id, name, code) values ($1, $2, $3, 'HARBOR')", [
      customer,
      org.orgId,
      SECRET.client,
    ]);
    await org.query("update pm.projects set crm_customer_id = $2, visibility = 'private' where id = $1", [
      program!.id,
      customer,
    ]);
    const account = await crmRecord(org, 'accounts');
    const deal = await crmRecord(org, 'deals');
    await org.query('update crm.items set values = $2::jsonb where id = $1', [
      deal,
      JSON.stringify({ account: { itemIds: [account] } }),
    ]);
    await org.query(
      `insert into crm.customer_links (core_customer_id, org_id, board_id, item_id)
       select $1, org_id, board_id, id from crm.items where id = $2`,
      [customer, account],
    );
    await org.query(
      `insert into crm.commercial_quotes (id, org_id, deal_id, customer_id, title, total_cents, currency, approved_by)
       values ($1, $2, $3, $4, 'Harbor spring quote', 57250, 'USD', $5)`,
      [quote, org.orgId, deal, customer, owner.userId],
    );
    await setSalesWorkflow(db, org.orgId, owner.userId, 'crm.quotes.projects', true);

    const form = (name: string, isPublic: boolean) =>
      createForm(owner, {
        projectId: project.id,
        name,
        isPublic,
        fields: [
          { id: 'what', label: 'What do you need', type: 'short_text', required: true, mapTo: 'title' },
        ],
      });
    token.open = (await form('Ask the Harbor team', true)).publicToken as string;
    token.internal = (await form('Harbor team request', false)).publicToken as string;
  }, 180_000);
  afterAll(async () => {
    await org?.destroy();
  });

  // The Overview gives up on a slow read after a while. The clock stands still, so a busy machine cannot
  // change what is sent.
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  const as = (who: Person) => {
    request.context = signedIn(people[who]);
  };
  const quoteFor = (who: Person, id: string = quote) => {
    as(who);
    return openPage(QUOTE_PAGE, { quote: id });
  };

  describe.each(Object.entries(RECORD_PAGES))('%s', (file, tab) => {
    const inProject = file.startsWith(PROJECT);
    const layout = `${inProject ? PROJECT : PROGRAM}/layout.tsx`;
    const key = inProject ? 'QUIET' : 'HUSH';
    const fromLayout = inProject ? [SECRET.project, SECRET.task] : [SECRET.program, SECRET.variant];
    const page = (who: Person, record: string) => {
      as(who);
      return openPage(file, { ...tab.params, key: record }, tab.query);
    };
    const frame = (who: Person, record: string) => {
      as(who);
      return openPage(layout, { key: record });
    };
    /** What the page alone does for someone the layout turns away: a screen with nothing, or an error. */
    const alone = (who: Person, record: string) =>
      page(who, record).then(
        (sent) => ({ text: sent.text, answer: sent.text.replaceAll(record, '') }),
        (error: { code?: string; digest?: string; message: string }) => ({
          text: [error.digest, error.message].join(' '),
          answer: error.code ?? error.digest?.replaceAll(record, ''),
        }),
      );

    it.each(OPENS)('opens the record for its %s', async (who) => {
      const sent = await frame(who, key);
      for (const value of fromLayout) expect(sent.text).toContain(value);
      let text = sent.text;
      if (tab.goesTo)
        await expect(page(who, key)).rejects.toMatchObject({ digest: expect.stringContaining(tab.goesTo) });
      else {
        const own = await page(who, key);
        for (const value of tab.reads) expect(own.text).toContain(value);
        text += own.text;
      }
      // A viewer of a program does not see its prices or its target.
      if (who === 'added') for (const money of [PRICE, TARGET]) expect(text).not.toContain(money);
    });

    it.each(OUTSIDE)('answers a %s outside it as if it did not exist', async (who) => {
      await expect(frame(who, key)).rejects.toMatchObject(notFound);
      const sent = await alone(who, key);
      for (const value of Object.values(SECRET)) expect(sent.text).not.toContain(value);
      expect(sent.answer).toBeDefined();
      expect(sent.answer).toBe((await alone(who, 'NOPE')).answer);
    });

    it('answers a record that does not exist as missing', async () => {
      for (const who of OPENS) await expect(frame(who, 'NOPE')).rejects.toMatchObject(notFound);
    });
  });

  it.each([`${PROJECT}/[number]/page.tsx`, `${PROGRAM}/[number]/page.tsx`])(
    '%s answers a number that does not exist as missing',
    async (file) => {
      as('owner');
      const key = file.startsWith(PROJECT) ? 'QUIET' : 'HUSH';
      for (const number of ['99999', '0', 'x'])
        await expect(openPage(file, { key, number })).rejects.toMatchObject(notFound);
    },
  );

  it('sends the prices and the target of a program to its owner', async () => {
    as('owner');
    expect((await openPage(`${PROGRAM}/layout.tsx`, { key: 'HUSH' })).text).toContain(TARGET);
    expect((await openPage(`${PROGRAM}/price-card/page.tsx`, { key: 'HUSH' })).text).toContain(PRICE);
  });

  it(`${QUOTE_PAGE} shows a quote to the person who approved it only`, async () => {
    const sent = await quoteFor('owner');
    expect(sent.text).toContain(SECRET.client);
    expect(sent.text).toContain('Harbor spring quote');
    for (const who of ['added', ...OUTSIDE] as const) {
      const refused = await quoteFor(who);
      expect(refused.text).not.toContain('Harbor');
      expect(refused).toEqual(await quoteFor(who, randomUUID()));
    }
    expect((await quoteFor('owner', randomUUID())).text).toContain('This quote is unavailable');
    await expect(quoteFor('owner', 'not-an-id')).rejects.toMatchObject(notFound);
  });

  it(`${FORM_PAGE} opens a public form with its link, and an internal one for the workspace only`, async () => {
    const form = async (context: unknown, id: string) => {
      request.context = context;
      return openPage(FORM_PAGE, { id });
    };
    const stranger = signedIn({ ...people.owner, orgId: randomUUID() });
    expect((await form(null, token.open)).text).toContain('Ask the Harbor team');
    expect((await form(signedIn(people.member), token.internal)).text).toContain('Harbor team request');
    for (const context of [null, stranger]) {
      await expect(form(context, token.internal)).rejects.toMatchObject(notFound);
      await expect(form(context, 'no-such-form')).rejects.toMatchObject(notFound);
    }
  });
});
