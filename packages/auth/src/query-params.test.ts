import { it, expect } from 'vitest';
import { queryParams } from './query-params';

class FilterError extends Error {}
const params = queryParams((message, fields) => Object.assign(new FilterError(message), { fields }));
it('rejects impossible calendar days and reversed ranges with the caller error', () => {
  expect(params.dateParam(new URLSearchParams('day=2024-02-29'), 'day')).toBe('2024-02-29');
  for (const day of ['2026-02-29', '2026-04-31', '2026-12-32', '2026-13-12', '2026-01-01T00:00']) {
    expect(() => params.dateParam(new URLSearchParams({ day }), 'day')).toThrow(FilterError);
  }
  expect(() => params.rangeParams(new URLSearchParams('from=2026-01-03&to=2026-01-02'))).toThrow(FilterError);
});
it('keeps list validation, integer bounds, flags and defaults', () => {
  const sp = new URLSearchParams('list=a,b&limit=100&active=1');
  expect(params.intParam(sp, 'limit', 5, 30)).toBe(30);
  expect(params.intParam(sp, 'missing', 5, 30)).toBe(5);
  expect(params.flag(sp, 'active')).toBe(true);
  expect(params.listOf(sp, 'list', ['a', 'b'])).toEqual(['a', 'b']);
  expect(() => params.listOf(sp, 'list', ['a'])).toThrow(FilterError);
  expect(() => params.uuidParam(sp, 'list')).toThrow(FilterError);
});
