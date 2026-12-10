/**
 * F-69: at about 7 PM CT the CRM home page showed "Wednesday, December 2", the UTC date. The date
 * was formatted while the UTC server rendered, and `suppressHydrationWarning` kept the server's
 * text in the browser. The line now comes from `useTodayLabel`, which is decided in the browser
 * only, in the zone saved on the account (or the browser's own zone).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { todayLabel } from '@kitstak/ui/text';

const HOME = readFileSync(path.resolve(__dirname, '../../../src/features/home/home-page.tsx'), 'utf8');
const LAYOUT = readFileSync(path.resolve(__dirname, '../../../src/app/(app)/[orgSlug]/layout.tsx'), 'utf8');

describe('CRM home date line (F-69)', () => {
  it('is decided in the browser in the account zone, not formatted while the server renders', () => {
    expect(HOME).toContain('useTodayLabel(user.timeZone)');
    expect(HOME).not.toContain('toLocaleDateString');
    expect(HOME).not.toMatch(/suppressHydrationWarning>\s*\{dateLine\}/);
  });

  it('the shell passes the saved account zone to the page', () => {
    expect(LAYOUT).toContain('timeZone: session.user.timezone ?? null');
  });

  it('7 PM in Chicago on Dec 1 reads as Tuesday, December 1', () => {
    expect(todayLabel(new Date('2026-12-02T01:00:00Z'), 'America/Chicago')).toBe('Tuesday, December 1');
  });
});
