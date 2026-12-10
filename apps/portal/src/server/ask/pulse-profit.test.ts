import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ParsedQuestion } from '@/lib/ask/parse';

vi.mock('server-only', () => ({}));

const bridge = vi.hoisted(() => ({
  resolvePulseAccess: vi.fn(),
  getClientProfit: vi.fn(),
  getOrgSummary: vi.fn(),
}));
vi.mock('@kitstak/pulse-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/pulse-bridge')>()),
  ...bridge,
}));

const { answerPulseProfit } = await import('./pulse-profit');

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const MAHCO = '33333333-3333-4333-8333-333333333333';
const JOB = '44444444-4444-4444-8444-444444444444';
const PERIOD = { from: '2026-07-01', to: '2026-09-30' };

const manager = {
  role: 'manager',
  source: 'org',
  seesMoney: true,
  seesWages: false,
  canLog: true,
  canManageJobs: true,
};
const parsed: ParsedQuestion = {
  intent: 'pulse.profit',
  focus: 'margin',
  entityText: 'mahco',
  period: PERIOD,
  periodNamed: true,
};
const totals = {
  from: PERIOD.from,
  to: PERIOD.to,
  revenueCents: 4_500_000,
  costCents: 3_266_000,
  profitCents: 1_234_000,
  marginBp: 2742,
  unitsGood: '0',
  hours: '0',
};

/** A stand in for the transaction: answers each statement with the next list of rows. */
function fakeDb(...answers: readonly (readonly unknown[])[]) {
  const queue = [...answers];
  const execute = vi.fn(async () => ({ rows: queue.shift() ?? [] }));
  return { db: { execute } as never, execute };
}

function ctx(db: never) {
  return { db, orgId: ORG, userId: USER, pulseUrl: 'https://pulse.test' };
}

beforeEach(() => {
  vi.clearAllMocks();
  bridge.resolvePulseAccess.mockResolvedValue(manager);
  bridge.getClientProfit.mockResolvedValue({
    available: true,
    client: { id: MAHCO, name: 'Mahco' },
    period: totals,
  });
  bridge.getOrgSummary.mockResolvedValue({ available: true, ...totals });
});

describe('answerPulseProfit', () => {
  test('a person with no Pulse role gets no number and no query runs', async () => {
    bridge.resolvePulseAccess.mockResolvedValue({ ...manager, role: 'none', seesMoney: false });
    const { db, execute } = fakeDb();

    const outcome = await answerPulseProfit(ctx(db), { parsed, clientId: null, period: null });

    expect(outcome.status).toBe('no_access');
    expect(execute).not.toHaveBeenCalled();
    expect(bridge.getClientProfit).not.toHaveBeenCalled();
  });

  test.each([
    ['who does not see money', { ...manager, role: 'operator', seesMoney: false }],
    ['who is a supervisor, even with the money switch', { ...manager, role: 'supervisor', seesMoney: true }],
  ])('a person %s gets no number', async (_name, access) => {
    bridge.resolvePulseAccess.mockResolvedValue(access);
    const { db, execute } = fakeDb();

    const outcome = await answerPulseProfit(ctx(db), { parsed, clientId: null, period: null });

    expect(outcome.status).toBe('no_access');
    expect(execute).not.toHaveBeenCalled();
  });

  test('a name no customer has is "not found"', async () => {
    const { db } = fakeDb([]);
    expect(await answerPulseProfit(ctx(db), { parsed, clientId: null, period: null })).toEqual({
      ok: true,
      status: 'not_found',
      entityText: 'mahco',
      period: PERIOD,
    });
  });

  test('a name several customers fit asks which one, and sums nothing', async () => {
    const { db } = fakeDb([
      { id: MAHCO, name: 'Mahco West', code: 'MHW', status: 'active' },
      { id: JOB, name: 'Mahco East', code: null, status: 'inactive' },
    ]);

    const outcome = await answerPulseProfit(ctx(db), { parsed, clientId: null, period: null });

    expect(outcome).toMatchObject({
      status: 'ambiguous',
      choices: [
        { id: MAHCO, name: 'Mahco West', detail: 'MHW' },
        { id: JOB, name: 'Mahco East', detail: 'Inactive' },
      ],
    });
    expect(bridge.getClientProfit).not.toHaveBeenCalled();
  });

  test('answers for one customer with the totals of the bridge and its jobs as evidence', async () => {
    const { db } = fakeDb(
      [{ id: MAHCO, name: 'Mahco', code: 'MAH', status: 'active' }],
      [
        {
          id: JOB,
          title: 'Holiday kits',
          number: 'J-1042',
          status: 'active',
          revenue: '4000000',
          cost: '3000000',
          margin_bp: 2500,
          total: '11',
        },
        {
          id: null,
          title: null,
          number: null,
          status: null,
          revenue: '500000',
          cost: '266000',
          margin_bp: 4680,
          total: '11',
        },
      ],
    );

    const outcome = await answerPulseProfit(ctx(db), { parsed, clientId: null, period: null });

    expect(bridge.getClientProfit).toHaveBeenCalledWith(
      db,
      { orgId: ORG, userId: USER },
      { pulseClientId: MAHCO },
      { from: PERIOD.from, to: PERIOD.to, jobLimit: 0 },
    );
    expect(outcome).toMatchObject({
      status: 'answer',
      answer: {
        focus: 'margin',
        subject: { id: MAHCO, name: 'Mahco' },
        period: PERIOD,
        revenueCents: 4_500_000,
        profitCents: 1_234_000,
        marginBp: 2742,
        sentence: 'Mahco made $12,340 profit on $45,000 revenue, a 27.4% margin, from Jul 1 to Sep 30, 2026.',
        rowsOf: 'jobs',
        moreRows: 9,
        openHref: `https://pulse.test/profit?by=job&client=${MAHCO}&from=2026-07-01&to=2026-09-30`,
      },
    });
    if (outcome.status !== 'answer' || outcome.answer.intent !== 'pulse.profit')
      throw new Error('expected a profit answer');
    expect(outcome.answer.rows).toEqual([
      {
        id: JOB,
        title: 'J-1042 Holiday kits',
        subtitle: 'Active',
        href: 'https://pulse.test/jobs/J-1042',
        revenueCents: 4_000_000,
        costCents: 3_000_000,
        profitCents: 1_000_000,
        marginBp: 2500,
      },
      {
        id: 'none',
        title: 'Not tied to a job',
        subtitle: null,
        href: null,
        revenueCents: 500_000,
        costCents: 266_000,
        profitCents: 234_000,
        marginBp: 4680,
      },
    ]);
  });

  test('a customer picked from "Did you mean" is looked up by id, in this organization', async () => {
    const { db, execute } = fakeDb([{ id: MAHCO, name: 'Mahco West', code: null, status: 'active' }], []);

    const outcome = await answerPulseProfit(ctx(db), { parsed, clientId: MAHCO, period: null });

    expect(outcome).toMatchObject({ status: 'answer', answer: { subject: { name: 'Mahco West' } } });
    expect(JSON.stringify(execute.mock.calls[0])).toContain(ORG);
  });

  test('a picked customer that is not in this organization is "not found"', async () => {
    const { db } = fakeDb([]);
    expect((await answerPulseProfit(ctx(db), { parsed, clientId: MAHCO, period: null })).status).toBe(
      'not_found',
    );
  });

  test('a question that names nobody is about the whole company, with customers as evidence', async () => {
    const { db } = fakeDb([
      {
        id: MAHCO,
        title: 'Mahco',
        number: 'MAH',
        status: null,
        revenue: '4500000',
        cost: '3266000',
        margin_bp: 2742,
        total: '1',
      },
    ]);

    const outcome = await answerPulseProfit(ctx(db), {
      parsed: { ...parsed, entityText: '' },
      clientId: null,
      period: null,
    });

    expect(bridge.getOrgSummary).toHaveBeenCalledWith(db, { orgId: ORG, userId: USER }, PERIOD);
    expect(outcome).toMatchObject({
      status: 'answer',
      answer: {
        subject: null,
        rowsOf: 'customers',
        moreRows: 0,
        rows: [{ title: 'Mahco', subtitle: 'MAH', href: `https://pulse.test/clients/${MAHCO}` }],
        openHref: 'https://pulse.test/profit?by=client&from=2026-07-01&to=2026-09-30',
      },
    });
  });

  test('a period picked on the answer replaces the one in the question', async () => {
    const picked = { from: '2026-01-01', to: '2026-03-31' };
    const { db } = fakeDb([{ id: MAHCO, name: 'Mahco', code: null, status: 'active' }], []);

    const outcome = await answerPulseProfit(ctx(db), {
      parsed: { ...parsed, periodNamed: false },
      clientId: null,
      period: picked,
    });

    expect(outcome).toMatchObject({ status: 'answer', answer: { period: picked, periodNamed: true } });
    expect(bridge.getClientProfit.mock.calls[0]?.[3]).toMatchObject(picked);
  });

  test('fails loudly when Pulse gives no totals to a person who sees money', async () => {
    bridge.getClientProfit.mockResolvedValue({
      available: true,
      client: { id: MAHCO, name: 'Mahco' },
      period: { ...totals, revenueCents: null },
    });
    const { db } = fakeDb([{ id: MAHCO, name: 'Mahco', code: null, status: 'active' }]);

    await expect(answerPulseProfit(ctx(db), { parsed, clientId: null, period: null })).rejects.toThrow();
  });
});
