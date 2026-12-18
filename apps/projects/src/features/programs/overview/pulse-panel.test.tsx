import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { PulsePanel } from './overview-panels';

const detail = vi.hoisted(() => vi.fn());
vi.mock('@/lib/hooks/use-programs', () => ({ useProgramPulse: detail }));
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
it.each([
  [true, false],
  [false, true],
  [false, false],
])('checks both summary (%s) and detail (%s) before showing cached money', (summaryHidden, detailHidden) => {
  detail.mockReturnValue({
    data: {
      available: true,
      moneyHidden: detailHidden,
      job: { ...job, status: 'active' },
      stamped: { totalCents: '12345' },
      jobTotals: { revenueCents: '12345', costCents: '200', profitCents: '12145', marginBp: 9800 },
    },
  });
  const html = renderToStaticMarkup(
    <PulsePanel
      parity={{
        available: true,
        job,
        moneyHidden: summaryHidden,
        state: 'matches',
        text: 'Matches Pulse to the cent',
        projectsCents: null,
        pulseCents: null,
        deltaCents: null,
        pendingSince: null,
        lastSyncAt: null,
      }}
    />,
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
  detail.mockReturnValue({ data: { available: true, job: null, readOnly: true } });
  const html = renderToStaticMarkup(
    <PulsePanel
      parity={{
        available: true,
        job: null,
        state: 'no_job',
        text: 'No job',
        projectsCents: null,
        pulseCents: null,
        deltaCents: null,
        pendingSince: null,
        lastSyncAt: null,
      }}
    />,
  );
  expect(html).toBe('');
});
