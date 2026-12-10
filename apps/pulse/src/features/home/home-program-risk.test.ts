/**
 * F-10: a program job losing money lives under Programs, not in "Jobs that need you", but Home
 * must still say so. It never says "No job is losing money or at risk" while one is, and it is
 * never all clear while a program loses money.
 */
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

describe('Home with a losing program job (F-10)', () => {
  it('names the program instead of claiming no job is losing money', () => {
    const words = homeAttention({ ...none, openAlerts: 2, programsAtRisk: 1 });
    expect(words.calm).toBeNull();
    expect(words.programs).toBe('1 program is losing money or at risk.');
    expect(words.alerts).toBe('2 alerts are open.');
    expect(words.allClear).toBe(false);
  });

  it('is never all clear while a program loses money, even with no alert', () => {
    const words = homeAttention({ ...none, programsAtRisk: 2 });
    expect(words).toMatchObject({
      jobs: null,
      programs: '2 programs are losing money or at risk.',
      calm: null,
      allClear: false,
    });
  });

  it('keeps the old words when no program is at risk', () => {
    expect(homeAttention({ ...none, programsAtRisk: 0 }).calm).toBe('No job needs you right now.');
  });

  it('the empty Jobs that need you list points at Programs', () => {
    const empty = homeEmptyJobs({ headsUp: 0, openAlerts: 2, programsAtRisk: 1 });
    expect(empty.title).toBe('No job here, but a program needs you');
    expect(empty.detail).toContain('Programs');
  });
});

describe('Home and Programs use one rule for program risk (F-10 retest)', () => {
  it('counts the programs the Programs page calls Need a look', async () => {
    const { programsNeedingYou } = await import('./home-model');
    const list = [
      { health: 'at_risk' as const },
      { health: 'on_track' as const },
      { health: 'losing' as const },
      { health: 'heads_up' as const },
    ];
    // Job stats said no program job was at risk (J-1042 on_track), but MAHCO's alerts say at risk.
    expect(programsNeedingYou(list, 0)).toBe(2);
    expect(programsNeedingYou([{ health: 'on_track' }], 3)).toBe(0);
  });
  it('falls back to the program jobs’ stats without a program list', async () => {
    const { programsNeedingYou } = await import('./home-model');
    expect(programsNeedingYou(undefined, 1)).toBe(1);
    expect(programsNeedingYou(undefined, -1)).toBe(0);
  });
});
