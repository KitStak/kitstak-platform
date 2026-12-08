/**
 * The widgets of the starter Sales Dashboard. Pure. The grid is 12 wide and has no gaps
 * (sales-dashboard-widgets.test.ts checks that).
 */
export interface SalesBoards {
  readonly deals?: string;
  readonly leads?: string;
  readonly activities?: string;
}

export function salesDashboardWidgets({ deals, leads, activities }: SalesBoards) {
  const dealBoards = deals ? [deals] : [];
  const open = { columnKey: 'stage', labelIds: ['won', 'lost'], exclude: true };
  const won = { columnKey: 'stage', labelIds: ['won'], exclude: false };
  return [
    {
      type: 'number' as const,
      title: 'Open pipeline',
      config: {
        boardIds: dealBoards,
        valueColumnKey: 'deal_value',
        aggregate: 'sum',
        filter: open,
        prefix: '$',
      },
      x: 0,
      y: 0,
      w: 4,
      h: 3,
    },
    {
      type: 'number' as const,
      title: 'Weighted forecast',
      config: {
        boardIds: dealBoards,
        valueColumnKey: 'forecast',
        aggregate: 'sum',
        filter: open,
        prefix: '$',
      },
      x: 4,
      y: 0,
      w: 4,
      h: 3,
    },
    {
      type: 'number' as const,
      title: 'Closed won',
      config: {
        boardIds: dealBoards,
        valueColumnKey: 'deal_value',
        aggregate: 'sum',
        filter: won,
        prefix: '$',
      },
      x: 8,
      y: 0,
      w: 4,
      h: 3,
    },
    {
      type: 'funnel' as const,
      title: 'Pipeline by stage',
      config: {
        boardIds: dealBoards,
        groupByColumnKey: 'stage',
        valueColumnKey: 'deal_value',
        aggregate: 'sum',
        // A lost deal did not reach Won: keep it out of every stage (KS-07).
        excludeLabelIds: ['lost'],
      },
      x: 0,
      y: 3,
      w: 6,
      h: 6,
    },
    {
      type: 'leaderboard' as const,
      title: 'Top performers (closed won)',
      config: {
        boardIds: dealBoards,
        groupByColumnKey: 'owner',
        valueColumnKey: 'deal_value',
        aggregate: 'sum',
        filter: won,
      },
      x: 6,
      y: 3,
      w: 6,
      h: 6,
    },
    {
      type: 'chart' as const,
      title: 'Leads by source',
      config: {
        boardIds: leads ? [leads] : [],
        groupByColumnKey: 'source',
        aggregate: 'count',
        chartType: 'donut',
      },
      x: 0,
      y: 9,
      w: 6,
      h: 6,
    },
    {
      type: 'chart' as const,
      title: 'Activities by type',
      config: {
        boardIds: activities ? [activities] : [],
        groupByColumnKey: 'type',
        aggregate: 'count',
        chartType: 'bar',
      },
      x: 0,
      y: 15,
      w: 12,
      h: 6,
    },
    {
      type: 'workload' as const,
      title: 'Open deals per rep',
      config: { boardIds: dealBoards, groupByColumnKey: 'owner', aggregate: 'count', filter: open },
      x: 6,
      y: 9,
      w: 6,
      h: 6,
    },
  ];
}
