import { expect, it, vi } from 'vitest';
import { queryParams } from './query-params';

class LocalError extends Error {
  constructor(
    message: string,
    readonly fields: Record<string, string>,
  ) {
    super(message);
  }
}
const q = queryParams((message, fields) => new LocalError(message, fields));
it('trims filters, caps page sizes and preserves the flag wire format', () => {
  const sp = new URLSearchParams('n=100&blank=+&state=+open+&ok=true&off=True');
  expect(q.str(sp, 'blank')).toBeNull();
  expect(q.intParam(sp, 'n', 2, 50)).toBe(50);
  expect(q.intParam(sp, 'missing', 2, 50)).toBe(2);
  expect(q.oneOf(sp, 'state', ['open', 'closed'])).toBe('open');
  expect(q.flag(sp, 'ok')).toBe(true);
  expect(q.flag(sp, 'off')).toBe(false);
  expect(q.flag(sp, 'missing')).toBe(false);
});
it('keeps comma order and validates every part', () => {
  expect(q.listOf(new URLSearchParams('a=a,,+b'), 'a', ['a', 'b'])).toEqual(['a', 'b']);
  expect(() => q.listOf(new URLSearchParams('a=a,x'), 'a', ['a'])).toThrow(LocalError);
});
it('keeps local validation errors and field hints', () => {
  const sp = new URLSearchParams('id=x&n=-1&from=2026-12-31&to=2026-12-01');
  expect(() => q.uuidParam(sp, 'id')).toThrow(LocalError);
  expect(() => q.intParam(sp, 'n', 1, 4)).toThrow(LocalError);
  expect(() => q.rangeParams(sp)).toThrow(
    expect.objectContaining({ fields: { to: 'Must be on or after the start day.' } }),
  );
});
it('refuses a day that is not in the calendar (F-247)', () => {
  for (const day of ['2026-02-30', '2026-02-29', '2026-13-01', '2026-11-31', '26-11-17'])
    expect(() => q.dateParam(new URLSearchParams({ day }), 'day'), day).toThrow(
      expect.objectContaining({ fields: { day: 'Must be a date like 2026-11-17.' } }),
    );
  expect(q.dateParam(new URLSearchParams('day=2028-02-29'), 'day')).toBe('2028-02-29');
});
it('uses UTC for both range defaults', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-11-30T19:30:00-06:00'));
    expect(q.rangeParams(new URLSearchParams())).toEqual({ from: '2026-12-01', to: '2026-12-01' });
  } finally {
    vi.useRealTimers();
  }
});
