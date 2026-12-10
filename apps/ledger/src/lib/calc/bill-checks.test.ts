import { describe, expect, it } from 'vitest';
import { agencyCheck, agencyCheckWords } from './bill-checks';

const check = (billedHours: string, crewHours: string) =>
  agencyCheck({ billedHours, crewHours, rateCents: null, toleranceHours: '0.50' });

describe('agencyCheckWords', () => {
  it('says what the agency billed and what Crew recorded, and flags a gap over the tolerance', () => {
    const words = agencyCheckWords(check('412.00', '396.00'), '0.50');
    expect(words.headline).toBe('Agency billed 412 hours. Crew recorded 396.');
    expect(words.detail).toBe(
      'That is 16 hours more than Crew approved for this agency that week. This warns; it does not block approval.',
    );
    expect(words.flagged).toBe(true);
  });

  it('says fewer when the agency billed less', () => {
    const words = agencyCheckWords(check('390.50', '396.00'), '0.50');
    expect(words.headline).toBe('Agency billed 390.5 hours. Crew recorded 396.');
    expect(words.detail).toMatch(/^That is 5\.5 hours fewer than Crew approved/);
  });

  it('passes a match and a gap inside the tolerance', () => {
    expect(agencyCheckWords(check('396.00', '396.00'), '0.50')).toMatchObject({
      detail: 'The hours match.',
      flagged: false,
    });
    expect(agencyCheckWords(check('396.25', '396.00'), '0.50')).toMatchObject({
      detail: 'That is within 0.5 hours, so it passes.',
      flagged: false,
    });
  });

  it('warns that Crew may be low while weeks wait for approval', () => {
    expect(agencyCheckWords(check('412.00', '396.00'), '0.50', 1).detail).toMatch(
      /not approved in Crew yet, so Crew may be low\.$/,
    );
  });

  it('uses no dashes in its words', () => {
    for (const words of [
      agencyCheckWords(check('412.00', '396.00'), '0.50'),
      agencyCheckWords(check('390.00', '396.00'), '0.50'),
    ]) {
      expect(`${words.headline} ${words.detail}`).not.toMatch(/[-–—]/);
    }
  });
});
