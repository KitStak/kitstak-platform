import { describe, expect, it } from 'vitest';
import type { ActivityDto } from '@/server/services/contracts/dto';
import type { WmsOrderActivityDto } from '@/server/services/wms-link-contracts';
import {
  NO_FILTER,
  groupByDay,
  matchesFilter,
  mergeWarehouseActivity,
  showsWarehouse,
  type ActivityLogRow,
} from './activity';

const change = (id: string, createdAt: string): ActivityDto => ({
  id,
  boardId: 'b',
  itemId: 'i',
  actorId: 'u1',
  actorName: 'Ana',
  actorImage: null,
  automationId: null,
  action: 'item.value_changed',
  columnKey: 'stage',
  before: null,
  after: null,
  createdAt,
});

const order = (id: string, at: string) => ({ id, at }) as unknown as WmsOrderActivityDto;

const ids = (rows: readonly ActivityLogRow[]) =>
  rows.map((row) => (row.type === 'activity' ? row.entry.id : row.order.id));

describe('warehouse orders in the item Activity log', () => {
  const entries = [change('won', '2026-12-04T12:00:00.000Z'), change('stage', '2026-12-01T12:00:00.000Z')];
  const orders = [
    order('so7', '2026-12-05T12:00:00.000Z'),
    order('so6', '2026-12-02T12:00:00.000Z'),
    order('so1', '2026-11-20T12:00:00.000Z'),
  ];

  it('weaves orders in by time', () => {
    expect(ids(mergeWarehouseActivity(entries, orders, false))).toEqual([
      'so7',
      'won',
      'so6',
      'stage',
      'so1',
    ]);
  });

  it('holds back orders older than the loaded changes while older pages remain', () => {
    expect(ids(mergeWarehouseActivity(entries, orders, true))).toEqual(['so7', 'won', 'so6', 'stage']);
  });

  it('shows orders alone when the record has no changes yet', () => {
    expect(ids(mergeWarehouseActivity([], orders, false))).toEqual(['so7', 'so6', 'so1']);
  });

  it('groups woven rows by day', () => {
    const days = groupByDay<ActivityLogRow>(mergeWarehouseActivity(entries, orders, false), (row) => row.at);
    expect(days).toHaveLength(5);
  });

  it('hides orders under a column or person filter, and the Warehouse filter shows only orders', () => {
    expect(showsWarehouse(NO_FILTER)).toBe(true);
    expect(showsWarehouse({ columnKey: 'stage', actorId: null })).toBe(false);
    expect(showsWarehouse({ columnKey: null, actorId: 'u1' })).toBe(false);
    expect(showsWarehouse({ columnKey: null, actorId: 'warehouse' })).toBe(true);
    expect(
      matchesFilter(change('x', '2026-12-01T00:00:00.000Z'), { columnKey: null, actorId: 'warehouse' }),
    ).toBe(false);
  });
});
