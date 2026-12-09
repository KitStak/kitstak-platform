import { describe, expect, it } from 'vitest';
import { checkFence, distanceMeters } from './phone-clock';

const SITE = { lat: 40.7128, lng: -74.006, radiusM: 150 };

describe('phone clock fence (SPEC 6.3)', () => {
  it('measures distance in meters', () => {
    expect(distanceMeters({ lat: 40.7128, lng: -74.006 }, { lat: 40.7128, lng: -74.006 })).toBe(0);
    const km = distanceMeters({ lat: 40.7128, lng: -74.006 }, { lat: 40.7218, lng: -74.006 });
    expect(km).toBeGreaterThan(990);
    expect(km).toBeLessThan(1010);
  });

  it('inside the radius is inside; outside, or accuracy worse than the radius, is outside', () => {
    expect(checkFence(SITE, { lat: 40.7129, lng: -74.0061, accuracyM: 20 })).toMatchObject({ inside: true });
    expect(checkFence(SITE, { lat: 40.7306, lng: -73.9352, accuracyM: 20 }).inside).toBe(false);
    expect(checkFence(SITE, { lat: 40.7129, lng: -74.0061, accuracyM: 400 }).inside).toBe(false);
  });

  it('no reading counts as outside; a site with no pin has no fence', () => {
    expect(checkFence(SITE, null)).toEqual({ inside: false, distanceM: null });
    expect(checkFence({ lat: null, lng: null, radiusM: 150 }, { lat: 1, lng: 1, accuracyM: 1 })).toEqual({
      inside: null,
      distanceM: null,
    });
  });
});
