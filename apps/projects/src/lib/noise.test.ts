import { describe, expect, it } from 'vitest';
import { countOf, hasTrend, showsDirectoryToolbar, visibleChips } from './noise';

type V = 'all' | 'unread' | 'mentions' | 'due';
const chips = (counts: Partial<Record<V, number | null>>) =>
  (['all', 'unread', 'mentions', 'due'] as const).map((value) => ({ value, count: counts[value] ?? 0 }));
const values = (list: readonly { value: string }[]) => list.map((chip) => chip.value);

describe('visibleChips', () => {
  it('leaves out chips at zero and keeps All', () => {
    expect(values(visibleChips(chips({ all: 2, due: 2 }), 'all', 'all'))).toEqual(['all', 'due']);
  });

  it('keeps the active chip even at zero', () => {
    expect(values(visibleChips(chips({ all: 2, due: 2 }), 'mentions', 'all'))).toEqual([
      'all',
      'mentions',
      'due',
    ]);
  });

  it('draws nothing when every chip is at zero', () => {
    expect(visibleChips(chips({}), 'all', 'all')).toEqual([]);
  });

  it('keeps a chip whose count is not known', () => {
    expect(
      values(
        visibleChips(
          [
            { value: 'all', count: 0 },
            { value: 'due', count: null },
          ],
          'all',
          'all',
        ),
      ),
    ).toEqual(['all', 'due']);
  });
});

describe('hasTrend', () => {
  it('needs two points above zero', () => {
    expect(hasTrend([0, 0, 1])).toBe(false);
    expect(hasTrend([null, 3, null])).toBe(false);
    expect(hasTrend([2, 0, 1])).toBe(true);
  });
});

describe('countOf', () => {
  it('uses the right word', () => {
    expect(countOf(1, 'person', 'people')).toBe('1 person');
    expect(countOf(0, 'person', 'people')).toBe('0 people');
  });
});

describe('showsDirectoryToolbar', () => {
  const none = { active: 0, completed: 0, archived: 0, inUse: false };

  it('keeps the way to archived projects when nothing else is left', () => {
    expect(showsDirectoryToolbar({ ...none, archived: 1 })).toBe(true);
    expect(showsDirectoryToolbar({ ...none, completed: 1 })).toBe(true);
  });

  it('leaves the first empty state alone, unless it is in use', () => {
    expect(showsDirectoryToolbar(none)).toBe(false);
    expect(showsDirectoryToolbar({ ...none, inUse: true })).toBe(true);
  });
});
