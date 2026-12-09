/**
 * Home for two readers, rendered to static markup: someone who sees money, and someone who does
 * not. The second must get units, hours and pace, and not one money figure or money tile.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanyBridgeDTO, JobListItemDTO, ProfitResponse, ProfitRowDTO, SummaryDTO } from '@/lib/types';

vi.mock('@/components/charts/charts.css', () => ({}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

const shell = { seesMoney: true, programs: false };
vi.mock('@/features/shell/shell-context', () => ({
  useShell: () => ({
    seesMoney: shell.seesMoney,
    programs: shell.programs,
    can: () => true,
    user: { id: 'u1' },
  }),
}));

const row = (key: string, label: string, money: boolean, patch: Partial<ProfitRowDTO> = {}): ProfitRowDTO => {
  const m = <T,>(value: T): T | null => (money ? value : null);
  return {
    key,
    label,
    sublabel: null,
    revenueCents: m(4821000),
    baseRevenueCents: m(4821000),
    vasRevenueCents: m(0),
    otherRevenueCents: m(0),
    laborCents: m(2000000),
    materialCents: m(900000),
    otherCents: m(100000),
    sharedCents: m(326500),
    costCents: m(3326500),
    profitCents: m(1494500),
    marginBp: m(3100),
    marginBeforeSharedBp: m(3777),
    laborPctBp: m(4149),
    billedCents: m(1000000),
    unitsGood: '12480.000',
    unitsScrap: '10.000',
    hours: '312.00',
    uph: '40.000',
    costPerUnitCents: m(267),
    profitPerUnitCents: m(120),
    jobCount: 3,
    prior: null,
    trend: null,
    laborMissing: false,
    costMissing: false,
    riskStatus: null,
    ...patch,
  } as ProfitRowDTO;
};

function fixtures(money: boolean) {
  const m = <T,>(value: T): T | null => (money ? value : null);
  const total = row('total', 'Total', money);
  const trend: ProfitResponse = {
    by: 'day',
    from: '2026-11-01',
    to: '2026-11-17',
    rows: [row('2026-11-16', '', money), row('2026-11-17', '', money)],
    total,
    moneyHidden: !money,
  };
  const bridge: CompanyBridgeDTO = {
    from: '2026-11-01',
    to: '2026-11-17',
    workProfitCents: m(1494500),
    sharedGapCents: m(115000),
    missingCostCents: m(236000),
    companyCostCents: m(0),
    overheadAbsorbedCents: m(0),
    overheadGapCents: null,
    companyProfitCents: m(1143500),
    indirectCents: m(0),
    sharedAppliedCents: m(0),
    directHours: '312.00',
    indirectHours: '20.00',
    paidHours: '340.00',
    missingHours: '8.00',
    utilizationBp: 9176,
    paidCents: null,
    grossPayCents: m(0),
    payrollGapCents: null,
    overLoggedDays: 0,
    hasCompanyCosts: false,
    companyCostPartial: false,
    companyCostNote: null,
    companyCostSpread: 'calendar',
    companyCostParts: [],
    moneyHidden: !money,
  };
  const summary: SummaryDTO = {
    from: '2026-11-01',
    to: '2026-11-17',
    openJobs: 9,
    atRisk: 2,
    losing: 1,
    headsUp: 1,
    onTrack: 5,
    noData: 0,
    programsLosing: 0,
    programsAtRisk: 0,
    total,
    prior: null,
    bridge,
    entryProgress: {
      activeJobs: 9,
      loggedToday: 7,
      date: '2026-11-17',
      daysReviewedThisWeek: 1,
      workDaysThisWeek: 1,
    },
    notBilledYetCents: m(2500000),
    openAlerts: 0,
    thingsToFix: { needsRate: 2, noPrice: 1, unitsNoHours: 3, serviceNoPrice: 0 },
    moneyHidden: !money,
  };
  const job = {
    id: 'j1',
    number: 'J-1026',
    name: 'Chew toy 3 pack',
    clientName: 'Orchard Pet Supply',
    stats: {
      riskStatus: 'losing',
      headline: money
        ? 'At this pace the job ends in the red.'
        : 'The crew is running behind the target pace.',
      projectedProfitCents: m(-463200),
      confidence: 'solid',
    },
  } as unknown as JobListItemDTO;
  const byClient: ProfitResponse = {
    ...trend,
    by: 'client',
    rows: [
      row('c1', 'Lumen Skincare', money),
      row('c2', 'Orchard Pet Supply', money, { profitCents: m(-212400) }),
    ],
  };
  return { trend, summary, job, byClient };
}

let data: ReturnType<typeof fixtures> & { alerts?: unknown[] } = fixtures(true);
const ok = <T,>(value: T) => ({
  data: value,
  isError: false,
  isFetching: false,
  isLoading: false,
  error: null,
  refetch: () => undefined,
});
vi.mock('@/lib/hooks/use-data', () => ({
  useSummary: () => ok(data.summary),
  useProfit: (by: string) => ok(by === 'client' || by === 'type' ? data.byClient : data.trend),
  useJobsNeedingAttention: () => ok([data.job]),
  useAlerts: () => ok(data.alerts ?? []),
  useExplain: () => ({ data: undefined, isError: false }),
}));

const programRow = (key: string, revenueCents: number, health: string, money: boolean) => ({
  programId: key,
  key,
  name: `${key} program`,
  customerName: null,
  status: 'active',
  statusLabel: 'Running',
  deleted: false,
  unit: { singular: 'kit', plural: 'kits' },
  jobId: null,
  jobNumber: null,
  units: '800.000',
  plannedUnits: '1000.000',
  hours: '10.00',
  unitsPerHour: '80.000',
  revenueCents: money ? revenueCents : null,
  costCents: money ? 1000 : null,
  profitCents: money ? revenueCents - 1000 : null,
  marginBp: money ? 6800 : null,
  targetMarginBp: money ? 3000 : null,
  forecastRevenueCents: null,
  forecastMarginBp: null,
  health,
  healthReason: null,
  lastActivityDate: null,
  path: `/programs/${key}`,
  projectsPath: `/programs/${key}`,
});
let programList: unknown = undefined;
vi.mock('@/features/programs/use-programs', () => ({ useProgramList: () => ok(programList) }));

const { HomeView } = await import('./home-view');

const render = (): string =>
  renderToStaticMarkup(
    <HomeView
      today="2026-11-17"
      weekStart={1}
      targetMarginBp={3000}
      initialRange={{ from: '2026-11-01', to: '2026-11-17' }}
    />,
  );

/** The answer and the tiles: everything above the lists and the charts. */
const topOf = (html: string): string => html.slice(0, html.indexOf('data-testid="home-attention"'));

describe('Home', () => {
  beforeEach(() => {
    shell.seesMoney = true;
    shell.programs = false;
    programList = undefined;
    data = fixtures(true);
  });

  it('shows Programs this month, top 5 by revenue, only where programs are tracked', () => {
    expect(render()).not.toContain('Programs this month');
    shell.programs = true;
    const programs = ['A1', 'B2', 'C3', 'D4', 'E5', 'F6'].map((key, index) =>
      programRow(key, (index + 1) * 100000, index === 5 ? 'at_risk' : 'on_track', true),
    );
    programList = {
      available: true,
      reason: null,
      month: '2026-11',
      programs,
      notTracked: [],
      totals: {},
      canTrack: true,
      moneyHidden: false,
    };
    const html = render();
    expect(html).toContain('Programs this month');
    expect(html).toContain('All 6 programs');
    expect(html).toContain('$6,000');
    expect(html).not.toContain('A1 program');
    expect(html).toContain('68%');
    expect(html).toContain('of 30% target');
    programList = {
      available: true,
      reason: null,
      month: '2026-11',
      programs: [],
      notTracked: [],
      totals: {},
      canTrack: true,
      moneyHidden: false,
    };
    expect(render()).not.toContain('Programs this month');
  });

  it('says a program is losing money instead of "No job is losing money" (F-10)', () => {
    data.summary = { ...data.summary, losing: 0, atRisk: 0, noData: 0, openAlerts: 2, programsLosing: 1 };
    const html = topOf(render());
    expect(html).toContain('1 program is losing money or at risk.');
    expect(html).toContain('href="/programs"');
    expect(html).not.toContain('No job is losing money or at risk.');
    expect(html).toContain('2 alerts are open.');
  });

  it('gives a money reader the two line answer, the money tiles and the bridge', () => {
    const html = render();
    expect(html).toContain('Your jobs made');
    expect(html).toContain('$14,945');
    expect(html).toContain('31%');
    // No company costs in the fixture: the sentence must not claim overhead was checked.
    expect(html).toContain('After time not on a job, the company made');
    expect(html).not.toContain('and overhead, the company made');
    expect(html).not.toContain('home-company-cost-note');
    expect(html).toContain('$11,435');
    expect(html).toContain('3 jobs need you.');
    expect(html).toContain('data-testid="home-tiles"');
    for (const label of ['Revenue', 'Labor as % of revenue', 'Units per person per hour', 'Not billed yet'])
      expect(html, label).toContain(label);
    // The answer has profit and margin, so they get no tile: three tiles, and the two in the answer only once.
    expect(html.match(/data-testid="kpi-tile"/g)?.length).toBe(5);
    expect(topOf(html).match(/\$14,945/g)).toHaveLength(1);
    expect(topOf(html).match(/\$11,435/g)).toHaveLength(1);
    // Every figure in the answer is a link to what it counts.
    expect(html).toMatch(/<a href="\/profit\?by=job[^>]*>\$14,945<\/a>/);
    expect(html).toMatch(/<a href="\/profit\?by=month[^>]*>\$11,435<\/a>/);
    expect(html).toContain('7 of 9 active jobs logged today');
    expect(html).toContain('J-1026');
    expect(html).toContain('-$4,632');
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('undefined');
  });

  it('names overhead only when company costs were counted, and says when they cover part of a month', () => {
    data = fixtures(true);
    data.summary = {
      ...data.summary,
      bridge: {
        ...data.summary.bridge,
        hasCompanyCosts: true,
        companyCostCents: 4230000,
        overheadAbsorbedCents: 4000000,
        overheadGapCents: 230000,
        companyCostPartial: true,
        companyCostNote: 'Company costs for 18 of 30 days.',
      },
    };
    const html = render();
    expect(html).toContain('After time not on a job and overhead, the company made');
    expect(html).toContain('data-testid="home-company-cost-note"');
    expect(html).toContain('Company costs for 18 of 30 days.');
    // The step that moved the company number most, in plain words (round four, designer issue 9).
    expect(html).toContain('The biggest step down is paid time not on any job.');
  });

  it('says why the company made more than its jobs', () => {
    data = fixtures(true);
    data.summary = {
      ...data.summary,
      bridge: {
        ...data.summary.bridge,
        hasCompanyCosts: true,
        companyCostCents: 4000000,
        overheadAbsorbedCents: 4800000,
        overheadGapCents: -800000,
        companyProfitCents: 1494500 - 115000 - 236000 + 800000,
        companyCostPartial: true,
        companyCostNote: 'Company costs for 17 of 30 days.',
      },
    };
    const html = render();
    expect(html).toContain('The company made more than its jobs:');
    expect(html).toContain(
      'Your hourly rates covered more overhead than the company costs for these days, so overhead added to profit.',
    );
  });

  it('gives a reader without money units, hours and pace, and no money anywhere', () => {
    shell.seesMoney = false;
    data = fixtures(false);
    const html = render();
    expect(html).toContain('Your crews finished');
    expect(html).toContain('12,480');
    expect(html).toContain('units per person per hour');
    expect(html).toContain('data-testid="home-tiles-floor"');
    for (const label of ['labor hours', 'Share of paid time spent on jobs', 'Units and pace'])
      expect(html, label).toContain(label);
    expect(html).not.toContain('data-testid="home-tiles"');
    for (const label of [
      'Revenue',
      'Profit by client',
      'Not billed yet',
      'Where the cost went',
      'Your jobs made',
    ])
      expect(html, label).not.toContain(label);
    // No dollar amount anywhere on the page.
    expect(html).not.toMatch(/\$\s?\d/);
    // Things to fix that are about money (prices, rates) are left out; missing hours stay.
    expect(html).toContain('days have units and no hours');
    expect(html).not.toContain('no labor rate');
    expect(html).not.toContain('no price');
    expect(html).toContain('The crew is running behind the target pace.');
    expect(html).toContain('3 jobs need you.');
  });

  it('never says all is well while an alert is open, and counts the alerts once', () => {
    data = fixtures(true);
    data.summary = { ...data.summary, losing: 0, atRisk: 0, headsUp: 0, openAlerts: 1 };
    const html = render();
    expect(html).toContain('No job is losing money or at risk.');
    expect(html).toContain('1 alert is open.');
    expect(html).not.toContain('No job needs you right now.');
    expect(html).not.toContain('open in all');
  });

  it('keeps a zero that is bad news: no paid time on jobs, no units for the hours', () => {
    shell.seesMoney = false;
    data = fixtures(false);
    data.summary = { ...data.summary, bridge: { ...data.summary.bridge, utilizationBp: 0 } };
    expect(render()).toContain('Share of paid time spent on jobs');
    shell.seesMoney = true;
    data = fixtures(true);
    data.trend = { ...data.trend, total: { ...data.trend.total, revenueCents: 0, uph: '0.000' } };
    const html = render();
    expect(topOf(html)).toContain('Revenue');
    expect(topOf(html)).toContain('Units per person per hour');
  });

  it('never shows the all clear line while the page lists something to do', () => {
    data = fixtures(true);
    data.summary = { ...data.summary, losing: 0, atRisk: 0, headsUp: 0, openAlerts: 0 };
    expect(render()).not.toContain('No job needs you right now.');
  });

  it('says the company made the same instead of the same money twice', () => {
    data = fixtures(true);
    data.summary = {
      ...data.summary,
      bridge: { ...data.summary.bridge, companyProfitCents: 1494500, sharedGapCents: 0, missingCostCents: 0 },
    };
    const html = render();
    expect(html).toContain('the same');
    expect(topOf(html).match(/\$14,945/g)).toHaveLength(1);
    expect(html).not.toContain('home-company-margin');
  });

  it('draws no trend of one day, no ranking of one row and no card at zero', () => {
    data = fixtures(true);
    data.trend = { ...data.trend, rows: data.trend.rows.slice(0, 1) };
    data.byClient = { ...data.byClient, rows: data.byClient.rows.slice(0, 1) };
    data.summary = {
      ...data.summary,
      notBilledYetCents: 0,
      bridge: { ...data.summary.bridge, missingHours: '0.00' },
      thingsToFix: { needsRate: 0, noPrice: 0, unitsNoHours: 0, serviceNoPrice: 0 },
    };
    const html = render();
    for (const gone of [
      'home-trend',
      'home-by-client',
      'home-by-type',
      'Not billed yet',
      'Paid time not on any job',
      'home-fix',
    ])
      expect(html, gone).not.toContain(gone);
  });

  it('calls job margin what it is and shows the company margin next to it', () => {
    const html = render();
    // "Margin after all costs" was the margin on jobs only, before overhead and paid time on no job.
    expect(html).not.toContain('Margin after all costs');
    expect(html).not.toContain('Margin on jobs');
    expect(html).toContain('job margin');
    // Company profit $11,435 on revenue $48,210 is 23.7%.
    expect(html).toContain('company margin');
    expect(html).toContain('23.7%');
  });

  it('labels an alert figure that is not live', () => {
    data = {
      ...fixtures(true),
      alerts: [
        {
          id: 'a1',
          title: 'J-1026 is losing money',
          body: 'Old words',
          severity: 'critical',
          impactCents: -466200,
          impactAsOf: 'fired',
          url: null,
        },
      ],
    };
    const html = render();
    expect(html).toContain('-$4,662');
    expect(html).toContain('when it fired');
  });

  it('shows the first run checklist when there is nothing yet', () => {
    const empty = fixtures(true);
    const zero = row('total', 'Total', true, {
      revenueCents: 0,
      costCents: 0,
      profitCents: 0,
      unitsGood: '0.000',
      hours: '0.00',
      uph: null,
      marginBp: null,
    });
    data = {
      ...empty,
      trend: { ...empty.trend, rows: [], total: zero },
      summary: { ...empty.summary, openJobs: 0, losing: 0, atRisk: 0, total: zero },
    };
    const html = render();
    expect(html).toContain('data-testid="home-first-run"');
    expect(html).toContain('Five steps to your first profit number');
    expect(html).toContain('home-first-run');
  });
});
