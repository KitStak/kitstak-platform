import { describe, expect, it } from 'vitest';
import { CREW_TILE_FALLBACK, crewTileTagline } from './crew-tile';

describe('crewTileTagline', () => {
  it('says how many people are on site and how many weeks wait', () => {
    expect(crewTileTagline({ onSiteNow: 12, weeksToApprove: 2 })).toBe(
      '12 people on site now, 2 weeks to approve',
    );
    expect(crewTileTagline({ onSiteNow: 1, weeksToApprove: 1 })).toBe(
      '1 person on site now, 1 week to approve',
    );
  });

  it('reads plainly when nothing is going on', () => {
    expect(crewTileTagline({ onSiteNow: 0, weeksToApprove: 0 })).toBe(
      'Nobody on site now, no weeks to approve',
    );
  });

  it('falls back to what Crew is when the counts cannot be read', () => {
    expect(crewTileTagline(null)).toBe(CREW_TILE_FALLBACK);
  });
});
