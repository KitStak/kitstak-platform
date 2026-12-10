import { describe, expect, it } from 'vitest';
import { NAV } from '@/lib/nav';
import { badgeFor, badgeLabel, drawerBadgeFor, drawerBadgeLabel, onLogWork } from './nav-model';

const alerts = NAV.find((entry) => entry.id === 'alerts')!;
const jobs = NAV.find((entry) => entry.id === 'jobs')!;

describe('the Log work button', () => {
  it('is not drawn on the Log work pages, and is on every other page', () => {
    for (const path of ['/log', '/log/bulk', '/log/review', '/log/entries'])
      expect(onLogWork(path), path).toBe(true);
    for (const path of ['/', '/jobs', '/jobs/J-1001/work', '/login'])
      expect(onLogWork(path), path).toBe(false);
  });
});

describe('navigation badges', () => {
  it('the phone menu shows the open alerts count on Alerts, with words for screen readers', () => {
    expect(drawerBadgeFor(alerts, { jobsAtRisk: 8, openAlerts: 23 })).toBe(23);
    expect(drawerBadgeLabel(alerts, 23)).toBe('Alerts, 23 open alerts');
    expect(drawerBadgeLabel(alerts, 1)).toBe('Alerts, 1 open alert');
  });

  it('the phone menu keeps the Jobs count', () => {
    expect(drawerBadgeFor(jobs, { jobsAtRisk: 8, openAlerts: 23 })).toBe(8);
    expect(drawerBadgeLabel(jobs, 8)).toBe('Jobs, 8 jobs at risk or losing money');
  });

  it('the wide top nav leaves the alert count to the bell', () => {
    expect(badgeFor(alerts, { openAlerts: 23 })).toBe(0);
    expect(badgeLabel(alerts, 0)).toBeUndefined();
    expect(drawerBadgeFor(alerts, undefined)).toBe(0);
  });
});
