/**
 * What the dashboard draws and what it leaves out (docs/design/UI-NOISE.md, rules 2 and 4).
 * Pure: the view filters the viewer's layout through these, so a card with nothing to say is never
 * drawn and never leaves a hole in the grid.
 */
import type { LiveDashboard, Metric, Progress, RankRow } from '@/server/repositories/dashboard-live';
import type { DashboardCardId } from './dashboard-layout';

/** Open orders the Not started and In progress rows do not hold (the backlog statuses left over). */
export const HELD_STATUSES = ['Shortage', 'On Hold', 'Partially Shipped'] as const;

/** A leaderboard compares things: one row (always 100%) or none is not one. */
export function isWorthRanking(rows: readonly Pick<RankRow, 'name'>[]): boolean {
  return rows.length > 1;
}

export function nonZeroMetrics(metrics: readonly Metric[]): Metric[] {
  return metrics.filter((m) => m.count > 0);
}

/** Breakdown columns with their zero lines, and then the empty columns, taken out. */
export function nonZeroColumns(columns: readonly (readonly Metric[])[]): Metric[][] {
  return columns.map(nonZeroMetrics).filter((column) => column.length > 0);
}

/** Progress rows that have work in them. */
export function hasProgress(p: Pick<Progress, 'total'>): boolean {
  return p.total > 0;
}

function hasRank(ranks: LiveDashboard['ranks'], id: 'channels' | 'clients' | 'countries'): boolean {
  return isWorthRanking(ranks[id]);
}

/** True when the viewer's role includes what the card shows (DYN-14). The server sends no rows for the rest. */
export function dashboardCardAllowed(
  id: DashboardCardId,
  access: LiveDashboard['access'] | undefined,
): boolean {
  if (!access) return true;
  if (id === 'jobs') return access.jobs;
  if (id === 'progress') return access.orders || access.tasks;
  return access.orders;
}

/** Does this card have anything to show for the current selection? */
export function dashboardCardHasContent(id: DashboardCardId, data: LiveDashboard): boolean {
  if (!dashboardCardAllowed(id, data.access)) return false;
  switch (id) {
    case 'breakdown':
      return nonZeroColumns(data.breakdown).length > 0;
    case 'channels':
    case 'clients':
    case 'countries':
      return hasRank(data.ranks, id);
    case 'carriers':
      return isWorthRanking(data.ranks.carriers) || isWorthRanking(data.ranks.carriersShipped ?? []);
    case 'jobs':
      return Object.values(data.jobs).some((rows) => rows.length > 0);
    // The shift clock and "Open orders" answer questions people ask every day, so they stay at 0.
    case 'progress':
    case 'unfulfilled':
      return true;
  }
}

export interface OpenOrderRow {
  readonly key: 'notStarted' | 'inProgress' | 'held';
  readonly label: string;
  readonly count: number;
  readonly packQty: number;
  readonly href: string;
}

const withFilter = (href: string, filter: string): string =>
  `${href}${href.includes('?') ? '&' : '?'}${filter}`;

/** The held orders: the breakdown lines of the statuses the row links to, so count and list agree. */
function heldTotals(breakdown: LiveDashboard['breakdown']): Pick<OpenOrderRow, 'count' | 'packQty'> {
  const held = breakdown.flat().filter((m) => (HELD_STATUSES as readonly string[]).includes(m.label));
  return {
    count: held.reduce((sum, m) => sum + m.count, 0),
    packQty: held.reduce((sum, m) => sum + (m.packQty ?? 0), 0),
  };
}

/**
 * The parts of "Open orders". They add up to the total, which is every order not shipped yet (the
 * same orders the rank cards count). The old card left the held orders out and still said "Total".
 */
export function openOrderRows(
  data: Pick<LiveDashboard, 'unfulfilled' | 'backlogTotal' | 'breakdown'>,
): OpenOrderRow[] {
  const { open, inProgress } = data.unfulfilled;
  const heldFilter = `f.status=in:${HELD_STATUSES.map((s) => encodeURIComponent(s)).join(',')}`;
  const rows: OpenOrderRow[] = [
    {
      key: 'notStarted',
      label: 'Not started',
      count: open.count,
      packQty: open.packQty ?? 0,
      href: open.href,
    },
    {
      key: 'inProgress',
      label: 'In progress',
      count: inProgress.count,
      packQty: inProgress.packQty ?? 0,
      href: inProgress.href,
    },
    {
      key: 'held',
      label: 'On hold, short or partly shipped',
      ...heldTotals(data.breakdown),
      href: withFilter(data.backlogTotal.href, heldFilter),
    },
  ];
  return rows.filter((row) => row.count > 0);
}
