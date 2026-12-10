import { describe, expect, it } from 'vitest';
import { agencySubtitle } from './subtitle';

const agency = (activePeople: number) => ({ activePeople }) as Parameters<typeof agencySubtitle>[0]['agency'];

describe('agencySubtitle', () => {
  it('shows the newest approved week', () => {
    expect(
      agencySubtitle({ agency: agency(14), lastApproved: { weekStart: '2026-11-22', hours: '176.68' } }),
    ).toBe('14 active people. 176.68 approved hours, week of Nov 22, 2026.');
  });
  it('says so when nothing is approved yet', () => {
    expect(agencySubtitle({ agency: agency(1), lastApproved: null })).toBe(
      '1 active person. No approved hours yet.',
    );
  });
});
