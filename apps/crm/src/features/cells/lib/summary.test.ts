import { describe, expect, it } from 'vitest';
import type { ColumnDto, ItemDto } from '@/server/services/contracts/dto';
import { hasColumnSummary } from './summary';

function column(type: ColumnDto['type'], settings: unknown = {}): ColumnDto {
  return {
    id: 'c',
    boardId: 'b',
    key: 'col',
    title: 'Col',
    type,
    description: null,
    scope: 'item',
    settings: settings as ColumnDto['settings'],
    width: 140,
    position: 'a',
    hidden: false,
    required: false,
  };
}

function items(...values: readonly unknown[]): ItemDto[] {
  return values.map(
    (value, index) => ({ id: String(index), values: { col: value }, computed: {} }) as unknown as ItemDto,
  );
}

describe('hasColumnSummary', () => {
  it('is false with nothing to sum', () => {
    expect(hasColumnSummary(column('currency'), [])).toBe(false);
    expect(hasColumnSummary(column('currency'), items(null, undefined))).toBe(false);
    expect(
      hasColumnSummary(
        column('currency'),
        items({ amount: 0, currency: 'USD' }, { amount: 0, currency: 'USD' }),
      ),
    ).toBe(false);
    expect(hasColumnSummary(column('number'), items(0, 0))).toBe(false);
    expect(hasColumnSummary(column('checkbox'), items(false, null))).toBe(false);
    expect(hasColumnSummary(column('people'), items({ ids: [] }, null))).toBe(false);
    expect(hasColumnSummary(column('date'), items(null))).toBe(false);
  });

  it('is true when a column has something to say', () => {
    expect(hasColumnSummary(column('currency'), items({ amount: 5, currency: 'USD' }, null))).toBe(true);
    expect(hasColumnSummary(column('number'), items(3, 0))).toBe(true);
    expect(hasColumnSummary(column('checkbox'), items(true, false))).toBe(true);
    expect(hasColumnSummary(column('people'), items({ ids: ['u1'] }))).toBe(true);
    expect(hasColumnSummary(column('date'), items({ date: '2026-12-01' }))).toBe(true);
  });

  it('is false for a status column where every item is blank', () => {
    const settings = {
      labels: [
        { id: 'won', name: 'Won', color: 'green', position: 0 },
        { id: 'none', name: '', color: 'gray', position: 1, isDefault: true },
      ],
    };
    expect(hasColumnSummary(column('status', settings), items(null, null))).toBe(false);
    expect(hasColumnSummary(column('status', settings), items({ labelId: 'won' }, null))).toBe(true);
  });

  it('never sums text', () => {
    expect(hasColumnSummary(column('text'), items('hello'))).toBe(false);
  });
});
