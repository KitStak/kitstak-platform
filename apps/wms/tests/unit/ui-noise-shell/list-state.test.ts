import { describe, expect, it } from 'vitest';
import { carrierLabel } from '@/lib/carrier-label';
import {
  emptyCopy,
  isBareList,
  isSameLabel,
  NO_MATCH_HINT,
  noMatchTitle,
  showAllChip,
  statusChips,
  visibleChips,
} from '@/lib/list-state';
import { TASKS_EXPORT_TITLE, WAVE_RULES_EXPORT_TITLE } from '@/lib/grid-defs/jobs/export-titles';
import { CHANNEL_SALES_DEF } from '@/lib/grid-defs/reports/orders';
import { exportTitleOf } from '@/lib/grid-defs/reports/types';
import { isDefaultFilterOnly } from '@/components/jobs/list-shell';

const EMPTY = { total: 0, filtered: false, loading: false, error: false };

describe('isBareList', () => {
  it('is true only for a settled empty list without filters', () => {
    expect(isBareList(EMPTY)).toBe(true);
    expect(isBareList({ ...EMPTY, total: 1 })).toBe(false);
    expect(isBareList({ ...EMPTY, filtered: true })).toBe(false);
    expect(isBareList({ ...EMPTY, loading: true })).toBe(false);
    expect(isBareList({ ...EMPTY, error: true })).toBe(false);
    expect(isBareList({ ...EMPTY, stale: true })).toBe(false);
  });
});

describe('emptyCopy', () => {
  it('keeps the words of an unfiltered list', () => {
    const copy = { title: 'No return orders yet', description: 'Make one.' };
    expect(emptyCopy(false, copy)).toBe(copy);
  });

  it('says "match" for a filtered list', () => {
    expect(emptyCopy(true, { title: 'No return orders yet', description: 'Make one.' })).toEqual({
      title: 'No return orders match',
      description: NO_MATCH_HINT,
    });
    expect(noMatchTitle('No open jobs')).toBe('No open jobs match');
    expect(noMatchTitle('Nothing to put away')).toBe('Nothing matches');
  });

  it('keeps words a page wrote for the filtered case', () => {
    const copy = { title: 'No roles match these filters', description: 'Clear a filter.' };
    expect(emptyCopy(true, copy)).toBe(copy);
  });
});

describe('visibleChips', () => {
  it('drops zeros unless the chip is the active filter', () => {
    const chips = [
      { key: 'a', count: 0, active: false },
      { key: 'b', count: 2, active: false },
      { key: 'c', count: 0, active: true },
    ];
    expect(visibleChips(chips).map((c) => c.key)).toEqual(['b', 'c']);
    expect(visibleChips([{ count: 0, active: false }])).toEqual([]);
  });
});

describe('statusChips', () => {
  it('keeps every status of a multi-status filter, at 0 too, and marks each active', () => {
    expect(
      statusChips(['Pending', 'Started', 'Completed'], { Completed: 4 }, ['Pending', 'Started']),
    ).toEqual([
      { status: 'Pending', count: 0, active: true },
      { status: 'Started', count: 0, active: true },
      { status: 'Completed', count: 4, active: false },
    ]);
    expect(statusChips(['Pending'], {}, [])).toEqual([]);
  });
});

describe('showAllChip', () => {
  it('hides All when one status chip already counts every row', () => {
    expect(showAllChip([{ count: 7, active: false }], 7)).toBe(false);
    expect(showAllChip([{ count: 5, active: true }], 5)).toBe(false);
  });

  it('keeps All when it adds a number, or when the total is unknown', () => {
    expect(
      showAllChip(
        [
          { count: 4, active: false },
          { count: 3, active: false },
        ],
        7,
      ),
    ).toBe(true);
    expect(showAllChip([{ count: 4, active: true }], 7)).toBe(true);
    expect(showAllChip([{ count: 4, active: false }], undefined)).toBe(true);
  });
});

describe('labels', () => {
  it('compares a title and a tab without case', () => {
    expect(isSameLabel('Total Inventory', 'Total inventory ')).toBe(true);
    expect(isSameLabel('Users', 'Roles')).toBe(false);
  });

  it('writes FedEx one way and leaves other codes alone', () => {
    expect(['FEDEX', 'Fedex', 'fedex'].map(carrierLabel)).toEqual(['FedEx', 'FedEx', 'FedEx']);
    expect(carrierLabel('UPS')).toBe('UPS');
  });
});

describe('isDefaultFilterOnly', () => {
  const defaults = [{ field: 'status', op: 'in' as const, values: ['Pending'] }];
  it("tells the opening filters from the viewer's own", () => {
    expect(isDefaultFilterOnly(defaults, defaults)).toBe(true);
    expect(isDefaultFilterOnly([], defaults)).toBe(false);
    expect(isDefaultFilterOnly([{ field: 'status', op: 'in', values: ['Done'] }], defaults)).toBe(false);
    expect(isDefaultFilterOnly([], undefined)).toBe(false);
  });
});

describe('exportTitleOf', () => {
  it('keeps the stored export name when the screen title changes', () => {
    expect(CHANNEL_SALES_DEF.title).toBe('Channel sales report');
    expect(exportTitleOf(CHANNEL_SALES_DEF)).toBe('Channel Sales Report');
    expect(exportTitleOf({ title: 'Plain' })).toBe('Plain');
  });

  it('keeps the file names of the renamed job lists', () => {
    expect(exportTitleOf({ title: 'Wave rules', exportTitle: WAVE_RULES_EXPORT_TITLE })).toBe(
      'Job wave rules',
    );
    expect(exportTitleOf({ title: 'Count task details', exportTitle: TASKS_EXPORT_TITLE })).toBe(
      'Task details',
    );
  });
});
