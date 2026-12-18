import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { pulseVisibility } from '../pulse-visibility';
import { LinkedWorkPanel, PulsePanel } from './overview-panels';

vi.mock('../program-context', () => ({
  useCurrentProgram: () => ({
    key: 'MINT',
    program: { id: 'program' },
    capabilities: { seesSync: true },
    moneyHidden: false,
  }),
}));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({}),
}));
vi.mock('@/server/actions/programs', () => ({}));
const job = { id: 'job', number: 'J-1', name: 'Packing', url: 'https://pulse.example/jobs/J-1' };

const parity = {
  available: true,
  job,
  moneyHidden: false,
  state: 'matches' as const,
  text: 'Matches Pulse to the cent',
  projectsCents: '12345',
  pulseCents: '12345',
  deltaCents: '0',
  pendingSince: null,
  lastSyncAt: null,
};
const data = {
  available: true,
  moneyHidden: false,
  job: { ...job, status: 'active', unitLabel: 'Kit', path: '/jobs/J-1' },
  stamped: { totalCents: '12345', perUnitCents: '12345', feesCents: '0', byVariant: [] },
  jobTotals: { revenueCents: '12345', costCents: '200', profitCents: '12145', marginBp: 9800 },
};
const detail = { data, isError: false, isLoading: false };

it.each([
  [true, false],
  [false, true],
  [false, false],
])('checks both summary (%s) and detail (%s) before showing cached money', (summaryHidden, detailHidden) => {
  const summary = { ...parity, moneyHidden: summaryHidden };
  const pulse = { ...detail, data: { ...data, moneyHidden: detailHidden } };
  const visibility = pulseVisibility(summary, pulse, false);
  expect(visibility.check).toBe(!summaryHidden && !detailHidden);
  const html = renderToStaticMarkup(
    <PulsePanel parity={summary} pulse={pulse} showMoney={visibility.money} />,
  );
  expect(html).toContain('J-1');
  expect(html).toContain('Packing');
  expect(html).toContain('Open in Pulse');
  expect(html).toContain(job.url);
  for (const token of ['Revenue this month', 'pulse-job-totals', '123.45', 'Matches Pulse to the cent']) {
    expect(html.includes(token)).toBe(!summaryHidden && !detailHidden);
  }
});

it('drops the stale link prompt after a view only response', () => {
  const html = renderToStaticMarkup(
    <PulsePanel
      parity={{ ...parity, job: null, state: 'no_job' }}
      pulse={{ ...detail, data: { available: true, job: null, readOnly: true } }}
      showMoney={false}
    />,
  );
  expect(html).toBe('');
});

it('suppresses the settings check and overview gap on mismatched, missing or failed responses', () => {
  expect(pulseVisibility(parity, detail, true).check).toBe(false);
  expect(pulseVisibility({ ...parity, available: false }, detail, false).check).toBe(false);
  expect(pulseVisibility({ ...parity, state: 'hidden' }, detail, false).check).toBe(false);
  expect(pulseVisibility({ ...parity, projectsCents: null }, detail, false).check).toBe(false);
  expect(pulseVisibility({ ...parity, job: null }, detail, false).check).toBe(false);
  for (const pulse of [
    { ...detail, isError: true },
    { ...detail, data: undefined },
    { ...detail, data: { ...data, available: false } },
    { ...detail, data: { ...data, job: null } },
    { ...detail, data: { ...data, job: { ...data.job, id: 'previous' } } },
  ])
    expect(pulseVisibility(parity, pulse, false)).toMatchObject({
      money: false,
      check: false,
      relatedMoney: false,
    });
  expect(pulseVisibility(parity, { ...detail, data: { ...data, readOnly: true } }, false).check).toBe(true);
});

it('keeps Projects money separate from stale related totals', () => {
  const work = {
    month: '2026-11',
    programCents: '12345',
    relatedJobs: [{ ...job, revenueCents: '600' }],
    relatedCents: '600',
    totalCents: '12945',
    pulseAvailable: true,
  };
  const html = renderToStaticMarkup(<LinkedWorkPanel linkedWork={work} hideRevenue />);
  expect(html).toContain('Packing');
  expect(html).toContain('123.45');
  expect(html).not.toContain('129.45');
  expect(html).not.toContain('6.00');
});

it('hides cached job identities and links when a new response denies Pulse', () => {
  for (const pulse of [
    { ...detail, data: { available: false } },
    { ...detail, isError: true },
  ]) {
    expect(pulseVisibility(parity, pulse, false).relatedJobs).toBe(false);
    expect(renderToStaticMarkup(<PulsePanel parity={parity} pulse={pulse} showMoney={false} />)).toBe('');
  }
  expect(
    pulseVisibility(parity, { ...detail, data: { ...data, moneyHidden: true } }, false).relatedJobs,
  ).toBe(true);
});

it('drops the previous job when detail confirms the link changed or was removed', () => {
  for (const next of [null, { ...data.job, id: 'replacement' }]) {
    const pulse = { ...detail, data: { ...data, job: next } };
    expect(renderToStaticMarkup(<PulsePanel parity={parity} pulse={pulse} showMoney={false} />)).toBe('');
  }
});
