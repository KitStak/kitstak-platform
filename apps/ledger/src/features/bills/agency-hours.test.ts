import { describe, expect, it } from 'vitest';
import { formatIsoDate } from '@/lib/dates';
import { agencyWeekHint, billedHoursLine } from './agency-hours';

describe('a temp agency bill without Crew (UX-08)', () => {
  it('states the billed hours and their week', () => {
    expect(billedHoursLine({ billedHours: '176.00', agencyWeekStart: '2026-11-09' })).toBe(
      `Billed 176.00 hours for the week of ${formatIsoDate('2026-11-09')}.`,
    );
    expect(billedHoursLine({ billedHours: '40.00', agencyWeekStart: null })).toBe('Billed 40.00 hours.');
  });

  it('says nothing when the bill carries no hours', () => {
    expect(billedHoursLine({ billedHours: null, agencyWeekStart: '2026-11-09' })).toBeNull();
    expect(billedHoursLine({ billedHours: '', agencyWeekStart: null })).toBeNull();
  });

  it('never asks the workspace to add Crew', () => {
    expect(billedHoursLine({ billedHours: '176.00', agencyWeekStart: '2026-11-09' })).not.toMatch(/crew/i);
  });
});

describe('the week hint in the bill editor (UX-08)', () => {
  it('speaks of Crew only where Crew is in the workspace', () => {
    expect(agencyWeekHint(true)).toMatch(/against Crew/);
    expect(agencyWeekHint(false)).not.toMatch(/crew/i);
  });
});
