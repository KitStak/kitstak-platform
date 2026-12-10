/**
 * F-69: at about 7 PM CT the Projects home page showed "Wednesday, December 2", the UTC date. A
 * module level formatter with no time zone ran while the UTC server rendered. The line now comes
 * from `useTodayLabel`, decided in the browser only, in the account's saved zone or the browser's.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { todayLabel } from '@kitstak/ui/text';

const VIEW = readFileSync(path.resolve(__dirname, 'home-view.tsx'), 'utf8');
const PAGE = readFileSync(path.resolve(__dirname, 'home-page.tsx'), 'utf8');

describe('Projects home date line (F-69)', () => {
  it('has no server-side date formatter and reads the date in the browser', () => {
    expect(VIEW).not.toMatch(/new Intl\.DateTimeFormat\('en-US', \{ weekday: 'long'/);
    expect(VIEW).toContain('useTodayLabel(timeZone)');
  });

  it('passes the zone saved on the account', () => {
    expect(PAGE).toContain('timeZone={context.session?.user.timezone ?? null}');
  });

  it('7 PM in Chicago on Dec 1 reads as Tuesday, December 1', () => {
    expect(todayLabel(new Date('2026-12-02T01:00:00Z'), 'America/Chicago')).toBe('Tuesday, December 1');
  });
});
