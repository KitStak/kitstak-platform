import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ParsedQuestion } from '@/lib/ask/parse';

vi.mock('server-only', () => ({}));

const pulse = vi.hoisted(() => ({ getOverheadSummary: vi.fn() }));
const ledger = vi.hoisted(() => ({ getOverheadSummary: vi.fn() }));
vi.mock('@kitstak/pulse-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/pulse-bridge')>()),
  ...pulse,
}));
vi.mock('@kitstak/ledger-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/ledger-bridge')>()),
  ...ledger,
}));

const { answerOverhead } = await import('./overhead');

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const PERIOD = { from: '2026-11-01', to: '2026-11-30' };
const parsed: ParsedQuestion = {
  intent: 'overhead',
  focus: 'overhead',
  entityText: '',
  period: PERIOD,
  periodNamed: true,
};
const db = {} as never;

function summary(path: string, byCategory: readonly { category: string; cents: number }[]) {
  return {
    available: true,
    moneyHidden: false,
    ...PERIOD,
    totalCents: byCategory.reduce((sum, row) => sum + row.cents, 0),
    byCategory,
    path,
  };
}
const HIDDEN = {
  available: true,
  moneyHidden: true,
  ...PERIOD,
  totalCents: null,
  byCategory: [{ category: 'rent', cents: null }],
  path: '/overhead',
};
const NOT_INSTALLED = { available: false, reason: 'not_installed' };

function ctx(apps: { hasPulse: boolean; hasLedger: boolean }) {
  return {
    db,
    orgId: ORG,
    userId: USER,
    pulseUrl: 'https://pulse.test',
    ledgerUrl: 'https://ledger.test',
    ...apps,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  pulse.getOverheadSummary.mockResolvedValue(
    summary('/overhead', [
      { category: 'rent', cents: 500_000 },
      { category: 'salaried_staff', cents: 2_000_000 },
    ]),
  );
  ledger.getOverheadSummary.mockResolvedValue(
    summary('/reports/overhead', [{ category: 'rent', cents: 400_000 }]),
  );
});

describe('answerOverhead', () => {
  test('answers from Pulse when the organization has both apps', async () => {
    const outcome = await answerOverhead(ctx({ hasPulse: true, hasLedger: true }), { parsed, period: null });
    expect(outcome).toMatchObject({
      status: 'answer',
      answer: {
        intent: 'overhead',
        source: 'pulse',
        totalCents: 2_500_000,
        openHref: 'https://pulse.test/overhead',
        openLabel: 'Open in Pulse',
        sentence: 'Overhead was $25,000 from Nov 1 to Nov 30, 2026, most of it salaried staff ($20,000).',
      },
    });
    expect(pulse.getOverheadSummary).toHaveBeenCalledWith(db, { orgId: ORG, userId: USER }, PERIOD);
    expect(ledger.getOverheadSummary).not.toHaveBeenCalled();
  });

  test('answers from Ledger for a Ledger only organization, and never reads Pulse', async () => {
    const outcome = await answerOverhead(ctx({ hasPulse: false, hasLedger: true }), { parsed, period: null });
    expect(outcome).toMatchObject({
      status: 'answer',
      answer: {
        source: 'ledger',
        totalCents: 400_000,
        openHref: 'https://ledger.test/reports/overhead',
        openLabel: 'Open in Ledger',
      },
    });
    expect(pulse.getOverheadSummary).not.toHaveBeenCalled();
  });

  test('falls back to Ledger when the person may not see Pulse money', async () => {
    pulse.getOverheadSummary.mockResolvedValue(HIDDEN);
    const outcome = await answerOverhead(ctx({ hasPulse: true, hasLedger: true }), { parsed, period: null });
    expect(outcome).toMatchObject({ status: 'answer', answer: { source: 'ledger' } });
  });

  test('never shows a hidden amount as zero: it says the role does not include it', async () => {
    pulse.getOverheadSummary.mockResolvedValue(HIDDEN);
    const outcome = await answerOverhead(ctx({ hasPulse: true, hasLedger: false }), { parsed, period: null });
    expect(outcome).toEqual({
      ok: true,
      status: 'no_access',
      message: expect.stringContaining('Your role in Pulse'),
    });
  });

  test('says neither app is on the plan, without reading anything', async () => {
    const outcome = await answerOverhead(ctx({ hasPulse: false, hasLedger: false }), {
      parsed,
      period: null,
    });
    expect(outcome).toMatchObject({
      status: 'no_access',
      message: expect.stringContaining('neither is on this organization'),
    });
    expect(pulse.getOverheadSummary).not.toHaveBeenCalled();
    expect(ledger.getOverheadSummary).not.toHaveBeenCalled();
  });

  test('says neither is set up when both bridges are unavailable', async () => {
    pulse.getOverheadSummary.mockResolvedValue(NOT_INSTALLED);
    ledger.getOverheadSummary.mockResolvedValue(NOT_INSTALLED);
    const outcome = await answerOverhead(ctx({ hasPulse: true, hasLedger: true }), { parsed, period: null });
    expect(outcome).toMatchObject({
      status: 'no_access',
      message: expect.stringContaining('neither is set up for you'),
    });
  });

  test('a period picked on the answer wins over the one in the question', async () => {
    const picked = { from: '2026-01-01', to: '2026-03-31' };
    const outcome = await answerOverhead(ctx({ hasPulse: true, hasLedger: false }), {
      parsed: { ...parsed, periodNamed: false },
      period: picked,
    });
    expect(pulse.getOverheadSummary).toHaveBeenCalledWith(db, { orgId: ORG, userId: USER }, picked);
    expect(outcome).toMatchObject({ answer: { period: picked, periodNamed: true } });
  });
});
