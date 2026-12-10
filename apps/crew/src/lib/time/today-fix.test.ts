import { describe, expect, it } from 'vitest';
import { CREW_ROLES } from '@/lib/permissions';
import { canOverrideToday, todayFixFor, type TodayInPunch } from './today-fix';

const inPunch: TodayInPunch = {
  id: 'p1',
  workDate: '2026-12-03',
  clock24: '22:05',
  time: '10:05 PM',
  areaId: null,
  nextDay: false,
};
const base = {
  readerPersonId: null,
  personId: 'person-1',
  today: '2026-12-04',
  nowClock24: '08:12',
  inPunch: null,
} as const;

describe('today board override: who sees it', () => {
  it('only supervisor, payroll, admin and owner may override', () => {
    const allowed = CREW_ROLES.filter((role) => canOverrideToday(role));
    expect(allowed.sort()).toEqual(['admin', 'owner', 'payroll', 'supervisor']);
    expect(canOverrideToday(null)).toBe(false);
  });

  it('a lead, a viewer and no role get no button', () => {
    for (const role of ['lead', 'viewer', 'none'] as const)
      expect(todayFixFor({ ...base, role, kind: 'notHere' }), role).toBeNull();
  });

  it('a supervisor gets no button on their own row, an owner does', () => {
    expect(
      todayFixFor({ ...base, role: 'supervisor', readerPersonId: 'person-1', kind: 'notHere' }),
    ).toBeNull();
    expect(
      todayFixFor({ ...base, role: 'owner', readerPersonId: 'person-1', kind: 'notHere' }),
    ).not.toBeNull();
  });
});

describe('today board override: which fix', () => {
  it('someone not here yet gets a clock in today, at now', () => {
    expect(todayFixFor({ ...base, role: 'supervisor', kind: 'notHere' })).toEqual({
      action: 'add',
      workDate: '2026-12-04',
      suggestedTime: '08:12',
    });
  });

  it('someone on the floor gets their clock in to correct, on its own work date', () => {
    expect(todayFixFor({ ...base, role: 'admin', kind: 'here', inPunch })).toEqual({
      action: 'change',
      workDate: '2026-12-03',
      punch: inPunch,
    });
  });

  it('nothing to fix when the clock in is unknown, they went home, or they are out', () => {
    expect(todayFixFor({ ...base, role: 'owner', kind: 'here' })).toBeNull();
    expect(todayFixFor({ ...base, role: 'owner', kind: 'done' })).toBeNull();
    expect(todayFixFor({ ...base, role: 'owner', kind: 'out' })).toBeNull();
  });
});
