import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { progress } from '@/lib/production-progress';
import { PROGRAM_TABS, routes } from '@/lib/routes';
import { rollupWorkOrders } from '@/lib/work-orders';
import {
  productionAlerts,
  productionMetrics,
  type ProductionPlan,
} from '@/server/domain/programs/production-metrics';
import { Executive } from './executive';
import { ProductionTab } from './production-tab';

const calendar = {
  timezone: 'UTC',
  workingDays: [1, 2, 3, 4, 5],
  activeFrom: null,
  activeTo: '2026-11-30',
  daysOff: ['2026-11-30'],
  extraWorkDays: [],
  paused: [],
};
const today = '2026-11-27';
/** The overview fields a test does not care about, empty. */
const overview = {
  range: { kind: 'week' as const, from: '2026-11-23', to: '2026-11-29' },
  series: [],
  materials: [],
  counts: { open: 0, completed: 0, held: 0, late: 0 },
  orders: [],
  openOrders: 0,
  deadlines: [],
  goods: null,
  todayPlanned: 0,
  todayActual: 0,
  alerts: [],
};
const row: ProductionPlan = {
  builds: 1,
  finished: 0,
  planned: 990,
  built: 743,
  fulfilled: 743,
  remaining: 247,
  short: false,
  scheduled: 247,
  minutes: 2,
  deadline: today,
};

describe('production dashboard', () => {
  it('puts Production immediately after Overview', () => {
    expect(PROGRAM_TABS.slice(0, 3)).toEqual(['overview', 'production', 'builds']);
    expect(routes.programTab('MINT', 'production')).toBe('/programs/MINT/production');
  });
  it('shows all four example orders and the sum still open', () => {
    const orders = [
      [990, 743],
      [540, 367],
      [168, 120],
      [168, 144],
    ].map(([planned, prior], i) => ({
      key: 'WO' + i,
      title: 'Mint',
      plannedQty: String(planned),
      priorQty: String(prior),
      builtQty: '0',
      held: i === 0,
      active: true,
    }));
    const html = renderToStaticMarkup(<Executive orders={orders} unit="cases" open={() => {}} />);
    for (const label of ['75.1%', '68.0%', '71.4%', '85.7%', '492']) expect(html).toContain(label);
  });
  it('adds fractional output exactly and never shows negative demand', () => {
    expect(progress({ plannedQty: '1.11', priorQty: '0.1', builtQty: '1.01' })).toMatchObject({
      label: '100.0%',
      remaining: '0.000',
    });
    expect(progress({ plannedQty: '1', builtQty: '3' }).remaining).toBe('0.000');
  });
  it('projects past a weekend, holiday and deadline at the trailing pace', () => {
    const metrics = productionMetrics([row], [{ day: today, units: 250 }], today, calendar, false, 10);
    expect(metrics.projected).toBe('2026-12-07');
    expect(metrics.days).toHaveLength(7);
    expect(metrics.hours).toBeCloseTo(8.2333);
    expect(
      productionMetrics([row], [{ day: today, units: 250 }], today, calendar, true, 10).projected,
    ).toBeNull();
  });
  it('rolls the open schedule across month boundaries and shows shortage quantities', () => {
    const metrics = productionMetrics([row], [], today, calendar, false, 10, [
      { day: today, key: 'MINT-1', remaining: 7.1, held: true },
      { day: today, key: 'MINT-2', remaining: 1.2, held: false },
      { day: '2026-12-11', key: 'MINT-3', remaining: 10, held: false },
    ]);
    expect(metrics.schedule).toHaveLength(14);
    expect(metrics.schedule[0]).toMatchObject({ day: today, remaining: 8.3 });
    expect(metrics.schedule.at(-1)?.day).toBe('2026-12-10');
    expect(metrics.schedule[3]?.working).toBe(false);
    const html = renderToStaticMarkup(
      <ProductionTab
        data={{
          ...overview,
          ...metrics,
          key: 'MINT',
          unit: 'cases',
          today,
          held: false,
          holds: 1,
          unknown: 0,
          shortages: [{ sku: 'PACK-1', qty: 31.25 }],
        }}
      />,
    );
    for (const value of ['75.1%', 'Print report', 'PACK-1', '31.25', '2 WOs', 'Next 14 days'])
      expect(html).toContain(value);
  });
  it('handles missing standards and missing activity without invented metrics', () => {
    const metrics = productionMetrics([{ ...row, minutes: null }], [], today, calendar, false, 0);
    expect(metrics.projected).toBeNull();
    expect(metrics.hours).toBeNull();
    const html = renderToStaticMarkup(
      <ProductionTab
        data={{
          ...overview,
          ...metrics,
          key: 'MINT',
          unit: 'cases',
          today,
          held: false,
          holds: 0,
          shortages: [],
          unknown: 1,
        }}
      />,
    );
    expect(html).toContain('--dash-data: var(--chart-1)');
    expect(html).toContain('role="progressbar"');
    expect(html).not.toMatch(
      /Based on the last|No program hold|Includes holds|ks-dash-pill|--dash-data: var\(--chart-4/,
    );
    expect(html).toContain('No estimate');
    expect(html).toContain('Material coverage incomplete');
    expect(html).not.toMatch(/NaN|Infinity|revenue|price card/i);
  });
  it('draws the overview: work order bars, both charts, deadlines, goods and alerts', () => {
    const metrics = productionMetrics([row], [{ day: today, units: 250 }], today, calendar, false, 10);
    const orders = rollupWorkOrders(
      [
        {
          id: '00000000-0000-4000-8000-000000000001',
          key: 'MINT-1',
          title: 'Mint',
          workOrderRef: 'WO-001',
          splitFromId: null,
          variantId: null,
          variantName: 'Mint tin',
          plannedQty: 1000,
          priorQty: 400,
          builtQty: 350,
          category: 'in_progress',
          statusName: 'Building',
          held: false,
          holdReason: null,
          closedShort: false,
          buildDate: '2026-11-25',
          customerDueOn: '2026-12-01',
        },
      ],
      today,
    );
    const series = [
      { day: '2026-11-26', working: true, planned: 100, actual: 90, cumulative: 650, hours: 4 },
      { day: today, working: true, planned: 120, actual: 250, cumulative: 900, hours: 12 },
      { day: '2026-11-28', working: false, planned: 0, actual: null, cumulative: null, hours: 0 },
    ];
    const alerts = productionAlerts({
      held: false,
      today,
      workOrders: [{ number: 'WO-001', status: 'hold', late: true, holdReason: 'Film' }],
      shortages: 1,
      unknown: 0,
      capacity: 10,
      series,
      deadline: today,
      projected: '2026-12-07',
      remaining: 247,
    });
    expect(alerts.map((a) => a.id)).toEqual(['late', 'holds', 'shortages', 'behind', 'capacity']);
    expect(alerts.map((a) => a.text).join(' ')).toContain('WO-001 is on hold: Film.');
    const html = renderToStaticMarkup(
      <ProductionTab
        data={{
          ...overview,
          ...metrics,
          key: 'MINT',
          unit: 'cases',
          today,
          held: false,
          holds: 0,
          unknown: 0,
          shortages: [],
          series,
          orders,
          openOrders: 1,
          deadlines: orders,
          counts: { open: 1, completed: 0, held: 0, late: 1 },
          goods: { onHand: 40, available: 30, demand: 55, linked: 1, missing: 0 },
          todayPlanned: 120,
          todayActual: 250,
          alerts,
        }}
      />,
    );
    for (const value of [
      'WO-001',
      '75%',
      'Planned and actual',
      'Daily output',
      'Upcoming deadlines',
      'Owed to orders',
      'of 120 planned',
      'WO-001 is on hold: Film.',
      'All 1 open',
    ])
      expect(html).toContain(value);
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
  });
});
