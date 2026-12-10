import * as React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { todayLabel, useTodayLabel } from './today-label';

function DateLine({ timeZone }: { readonly timeZone?: string | null }) {
  const label = useTodayLabel(timeZone);
  return <span>{label ?? 'pending'}</span>;
}

describe('todayLabel (F-69)', () => {
  // About 7 PM in Chicago on Dec 1, 2026 is already Dec 2 in UTC.
  const evening = new Date('2026-12-02T01:00:00Z');

  it('reads the day in the given zone, not UTC', () => {
    expect(todayLabel(evening, 'America/Chicago')).toBe('Tuesday, December 1');
    expect(todayLabel(evening, 'UTC')).toBe('Wednesday, December 2');
  });

  it('falls back to the runtime zone for a missing or unknown zone', () => {
    const local = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).format(
      evening,
    );
    expect(todayLabel(evening, null)).toBe(local);
    expect(todayLabel(evening, 'Not/AZone')).toBe(local);
  });

  it('is never decided while the server renders', () => {
    expect(renderToString(<DateLine timeZone="America/Chicago" />)).toBe('<span>pending</span>');
  });
});
