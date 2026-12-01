/** Page noise rules (docs/design/UI-NOISE.md): dashboard, integrations, reports, packing, product, order, locations, company. */
import { describe, expect, it } from 'vitest';
import { companyNames } from '@/components/admin/company/company-names';
import {
  dashboardCardHasContent,
  HELD_STATUSES,
  isWorthRanking,
  nonZeroColumns,
  openOrderRows,
} from '@/components/dashboard/dashboard-cards';
import { cardSpans } from '@/components/dashboard/dashboard-view';
import { catalogGroups, isBetaCard } from '@/components/integrations/catalog/catalog-groups';
import { hasZones } from '@/components/locations/zone-summary-strip';
import { hasFieldValue } from '@/components/orders/detail/order-detail-tabs';
import { packingTiles, stationFacts } from '@/components/packing/packing-kpis';
import { nonZero, setItems, shownStats } from '@/components/products/product-set-values';
import { matchesReport, REPORT_CATALOG } from '@/lib/grid-defs/reports/catalog';
import {
  BREAKDOWN_BACKLOG_STATUSES,
  IN_PROGRESS_STATUSES,
  type LiveDashboard,
  type Metric,
  type RankRow,
} from '@/server/repositories/dashboard-live';

const metric = (label: string, count: number, packQty = 0): Metric => ({
  label,
  count,
  packQty,
  href: `/orders?l=${label}`,
});
const rank = (name: string, pct: number): RankRow => ({ name, count: 1, pct, href: null });
const dashboard = (over: Partial<LiveDashboard>): LiveDashboard =>
  ({
    breakdown: [],
    jobs: { priority: [], status: [], type: [] },
    ranks: { channels: [], clients: [], carriers: [], countries: [], carriersShipped: [] },
    ...over,
  }) as unknown as LiveDashboard;

describe('dashboard cards', () => {
  it('drops zero statuses and the columns left empty', () => {
    const columns = nonZeroColumns([[metric('Open', 1), metric('On Hold', 0)], [metric('Shortage', 0)]]);
    expect(columns.map((c) => c.map((m) => m.label))).toEqual([['Open']]);
  });

  it('hides a leaderboard with one row or none', () => {
    expect(isWorthRanking([])).toBe(false);
    expect(isWorthRanking([rank('UPS', 100)])).toBe(false);
    expect(isWorthRanking([rank('UPS', 60), rank('FedEx', 40)])).toBe(true);
  });

  it('hides cards that have nothing to show and keeps the two daily ones', () => {
    const empty = dashboard({});
    for (const id of ['breakdown', 'channels', 'clients', 'carriers', 'countries', 'jobs'] as const)
      expect(dashboardCardHasContent(id, empty), id).toBe(false);
    expect(dashboardCardHasContent('progress', empty)).toBe(true);
    expect(dashboardCardHasContent('unfulfilled', empty)).toBe(true);
    const shippedOnly = dashboard({
      ranks: {
        channels: [],
        clients: [],
        countries: [],
        carriers: [rank('No carrier assigned yet', 100)],
        carriersShipped: [rank('UPS', 50), rank('FedEx', 50)],
      },
    });
    expect(dashboardCardHasContent('carriers', shippedOnly)).toBe(true);
  });

  it('gives the open orders parts that add up to the one total', () => {
    const data = {
      unfulfilled: {
        total: metric('Total', 5, 50),
        open: metric('Open', 3, 30),
        inProgress: metric('In Progress', 2, 20),
      },
      backlogTotal: { ...metric('Backlog orders', 7, 75), href: '/orders?f.clientId=in:c1' },
      breakdown: [
        [metric('Open', 3, 30)],
        [metric('Cancelled Today', 9, 90), metric('Shortage', 1, 5), metric('On Hold', 1, 20)],
      ],
    };
    const rows = openOrderRows(data);
    expect(rows.map((r) => [r.key, r.count])).toEqual([
      ['notStarted', 3],
      ['inProgress', 2],
      ['held', 2],
    ]);
    expect(rows.reduce((sum, r) => sum + r.count, 0)).toBe(data.backlogTotal.count);
    expect(rows.reduce((sum, r) => sum + r.packQty, 0)).toBe(data.backlogTotal.packQty);
    expect(rows[2]?.href).toBe('/orders?f.clientId=in:c1&f.status=in:Shortage,On%20Hold,Partially%20Shipped');
    const noHeld = openOrderRows({ ...data, breakdown: [] });
    expect(noHeld.map((r) => r.key)).toEqual(['notStarted', 'inProgress']);
  });

  it('holds exactly the backlog statuses the other two rows leave out', () => {
    const others: readonly string[] = ['Open', ...IN_PROGRESS_STATUSES];
    expect([...HELD_STATUSES]).toEqual(BREAKDOWN_BACKLOG_STATUSES.filter((s) => !others.includes(s)));
  });

  it('lets the rank cards that are left fill their row', () => {
    expect(cardSpans(['clients']).clients).toBe('lg:col-span-12');
    expect(cardSpans(['clients', 'carriers']).carriers).toBe('md:col-span-6');
    expect(cardSpans(['channels', 'clients', 'carriers', 'countries']).channels).toBe(
      'md:col-span-6 xl:col-span-3',
    );
  });
});

describe('integration catalog', () => {
  const card = (key: string, over: Partial<Parameters<typeof isBetaCard>[0]> = {}) => ({
    key,
    availability: 'available',
    connected: 0,
    hasLiveApi: false,
    liveVerified: false,
    ...over,
  });

  it('puts connected cards first and says Beta once, on the group', () => {
    const groups = catalogGroups([
      card('soon', { availability: 'coming-soon' }),
      card('unverified', { hasLiveApi: true }),
      card('beta', { availability: 'beta' }),
      card('verified', { hasLiveApi: true, liveVerified: true }),
      card('mine', { availability: 'beta', connected: 2 }),
    ]);
    expect(groups.map((g) => [g.key, g.cards.map((c) => c.key)])).toEqual([
      ['connected', ['mine']],
      ['ready', ['verified']],
      ['beta', ['unverified', 'beta']],
      ['soon', ['soon']],
    ]);
  });

  it('never calls the sandbox or the manual carrier unverified', () => {
    expect(isBetaCard(card('kitstaks-sandbox', { hasLiveApi: true }))).toBe(false);
    expect(isBetaCard(card('custom-carrier', { hasLiveApi: true }))).toBe(false);
  });

  it('leaves empty groups out', () => {
    expect(catalogGroups([])).toEqual([]);
  });
});

describe('report hub', () => {
  it('finds a report by words that are only in its description', () => {
    const items = REPORT_CATALOG.flatMap((g) => g.items);
    const item = items.find((i) => i.href === '/reports/inventory-snapshot')!;
    expect(item.label.toLowerCase()).not.toContain('point-in-time');
    expect(matchesReport(item, 'point-in-time')).toBe(true);
    expect(items.every((i) => i.description !== '')).toBe(true);
  });
});

describe('packing station numbers', () => {
  const zero = { ordersPackedToday: 0, productsPackedToday: 0, ordersToPack: 0 };

  it('keeps only Orders to pack at zero', () => {
    expect(packingTiles(zero).map((t) => t.label)).toEqual(['Orders to pack']);
  });

  it('says how my count and the station count differ', () => {
    const mine = packingTiles({ ...zero, ordersPackedToday: 2, productsPackedToday: 9 });
    expect(mine.find((t) => t.key === 'myOrders')).toMatchObject({
      label: 'My orders packed today',
      value: 2,
      caption: 'At all stations',
    });
    const station = { id: 's', code: 'PACK-1', ordersPackedToday: 3, productsPackedToday: 8, packers: 2 };
    expect(stationFacts(station).map((f) => f.value)).toEqual([3, 8, 2]);
    expect(stationFacts({ ...station, ordersPackedToday: 0 })).toEqual([]);
    expect(stationFacts(null)).toEqual([]);
  });

  it('names hospital units only when there are some', () => {
    const help = (units: number) =>
      packingTiles({ ...zero, packShortHeld: 1, hospitalUnits: units }).find((t) => t.key === 'held')?.help;
    expect(help(0)).not.toMatch(/\b0\b/);
    expect(help(1)).toContain('1 unit is in hospital locations now.');
    expect(help(4)).toContain('4 units are in hospital locations now.');
  });
});

describe('record pages draw only set values', () => {
  it('hides zero stock figures but not a negative one', () => {
    const shown = shownStats([
      { label: 'On hand', value: 0 },
      { label: 'ATP', value: -3 },
      { label: 'Inbound', value: 4 },
    ]);
    expect(shown.map((s) => s.label)).toEqual(['ATP', 'Inbound']);
  });

  it('drops unset rows and zero defaults', () => {
    const items = setItems([
      { key: 'a', label: 'A', value: null },
      { key: 'b', label: 'B', value: 'Off' },
      { key: 'c', label: 'C', value: 'None' },
      { key: 'd', label: 'D', value: 'Red' },
    ]);
    expect(items.map((i) => i.key)).toEqual(['d']);
    expect(nonZero(0, String)).toBeNull();
    expect(nonZero(null, String)).toBeNull();
    expect(nonZero(2, String)).toBe('2');
  });

  it('treats None as an empty order field', () => {
    expect(hasFieldValue('None')).toBe(false);
    expect(hasFieldValue(null)).toBe(false);
    expect(hasFieldValue('UPS')).toBe(true);
  });
});

describe('locations and company', () => {
  it('draws the zone strip only when a zone exists', () => {
    expect(hasZones([{ zoneId: null }])).toBe(false);
    expect(hasZones([{ zoneId: null }, { zoneId: 'z1' }])).toBe(true);
  });

  it('prints the display name when there is no other name', () => {
    const same = companyNames({ displayName: 'Acme', fullName: 'Old' }, false);
    expect(same).toEqual({ displayName: 'Acme', fullName: 'Acme' });
    expect(companyNames({ displayName: 'Acme', fullName: 'Acme LLC' }, true).fullName).toBe('Acme LLC');
  });
});
