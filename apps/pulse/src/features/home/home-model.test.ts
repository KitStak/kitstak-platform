import { describe, expect, it } from 'vitest';
import { homeAttention, homeEmptyJobs } from './home-model';

const none = {
  losing: 0,
  atRisk: 0,
  headsUp: 0,
  noData: 0,
  openAlerts: 0,
  fixes: 0,
  missingHours: 0,
  notBilledCents: 0,
};

describe('homeAttention', () => {
  it('is all clear only when nothing is waiting', () => {
    expect(homeAttention(none)).toEqual({
      jobs: null,
      programs: null,
      alerts: null,
      calm: 'No job needs you right now.',
      allClear: true,
    });
  });

  it('never says all clear while an alert is open', () => {
    const words = homeAttention({ ...none, openAlerts: 1 });
    expect(words).toEqual({
      jobs: null,
      programs: null,
      alerts: '1 alert is open.',
      calm: 'No job is losing money or at risk.',
      allClear: false,
    });
    expect(homeEmptyJobs({ headsUp: 0, openAlerts: 1 }).title).not.toContain('on track');
  });

  it('counts the jobs the list shows: losing money, at risk and not enough data', () => {
    expect(homeAttention({ ...none, losing: 1, atRisk: 2, openAlerts: 4 })).toEqual({
      jobs: '3 jobs need you.',
      programs: null,
      alerts: '4 alerts are open.',
      calm: null,
      allClear: false,
    });
    expect(homeAttention({ ...none, noData: 1 })).toEqual({
      jobs: '1 job needs you.',
      programs: null,
      alerts: null,
      calm: null,
      allClear: false,
    });
  });

  it('is not all clear while anything on the page is waiting', () => {
    for (const waiting of [{ headsUp: 1 }, { fixes: 1 }, { missingHours: 0.5 }, { notBilledCents: 1 }]) {
      const words = homeAttention({ ...none, ...waiting });
      expect(words.allClear, JSON.stringify(waiting)).toBe(false);
      expect(words.calm).toBe('No job is losing money or at risk.');
    }
    // Hidden money is not a thing to do.
    expect(homeAttention({ ...none, notBilledCents: null }).allClear).toBe(true);
  });
});

describe('homeEmptyJobs', () => {
  it('says every job is on track only when no job has a heads up and no alert is open', () => {
    expect(homeEmptyJobs({ headsUp: 0, openAlerts: 0 }).title).toBe('Every open job is on track');
    expect(homeEmptyJobs({ headsUp: 2, openAlerts: 0 }).title).toBe('No job is in trouble');
  });
});
