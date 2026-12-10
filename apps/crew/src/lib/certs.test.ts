import { describe, expect, it } from 'vitest';
import {
  bestCert,
  certNoticeDue,
  certStatus,
  clearanceCheck,
  daysLeft,
  endsText,
  expiresFrom,
  levelLabel,
  mergeNeeds,
  type NeededItem,
} from './certs';

const FORKLIFT: NeededItem = { kind: 'cert', typeId: 'fl', typeName: 'Forklift' };
const KIT: NeededItem = { kind: 'skill', skillId: 'k1', skillName: 'Kit A100', minLevel: 1 };

describe('certStatus: Good, Ending soon, Expired at the day edges in site time (SPEC 4.10)', () => {
  const today = '2026-12-02';
  it('is Expired only after the last valid day', () => {
    expect(certStatus('2026-12-01', today)).toBe('expired');
    expect(certStatus('2026-12-02', today)).toBe('ending');
  });
  it('is Ending soon up to and including today plus the warn days', () => {
    expect(certStatus('2027-01-01', today, 30)).toBe('ending');
    expect(certStatus('2027-01-02', today, 30)).toBe('good');
    expect(certStatus('2026-12-03', today, 0)).toBe('good');
    expect(certStatus('2026-12-02', today, 0)).toBe('ending');
  });
  it('never ends with no end date', () => {
    expect(certStatus(null, today)).toBe('good');
    expect(endsText(null, today)).toBe('Never ends');
  });
  it('reads the end in words', () => {
    expect(endsText('2026-12-10', today)).toBe('Ends Dec 10, 2026');
    expect(endsText('2026-11-30', today)).toBe('Ended Nov 30, 2026');
    expect(daysLeft('2026-12-10', today)).toBe(8);
    expect(daysLeft('2026-11-30', today)).toBe(-2);
  });
});

describe('expiresFrom: the last valid day from the months a type is good for', () => {
  it('ends the day before the same date, months later', () => {
    expect(expiresFrom('2026-01-15', 36)).toBe('2029-01-14');
    expect(expiresFrom('2026-12-01', 1)).toBe('2026-12-31');
  });
  it('clamps a month end', () => {
    expect(expiresFrom('2026-01-31', 1)).toBe('2026-02-27');
    expect(expiresFrom('2024-02-29', 12)).toBe('2025-02-27');
  });
});

describe('clearanceCheck: the warnings behind the schedule', () => {
  const base = { needs: [FORKLIFT], skills: new Map<string, number>(), today: '2026-12-02' };
  it('says the card ends before the shift (the spec sentence)', () => {
    const warnings = clearanceCheck({
      ...base,
      certs: [{ typeId: 'fl', earnedOn: '2023-12-11', expiresOn: '2026-12-10' }],
      shiftDate: '2026-12-12',
    });
    expect(warnings).toEqual([
      { kind: 'not_cleared', text: 'Forklift card ends Dec 10, before this shift on Dec 12.' },
    ]);
  });
  it('is clear when the card lasts through the shift day', () => {
    expect(
      clearanceCheck({
        ...base,
        certs: [{ typeId: 'fl', earnedOn: null, expiresOn: '2026-12-12' }],
        shiftDate: '2026-12-12',
      }),
    ).toEqual([]);
    expect(
      clearanceCheck({
        ...base,
        certs: [{ typeId: 'fl', earnedOn: null, expiresOn: null }],
        shiftDate: '2027-06-01',
      }),
    ).toEqual([]);
  });
  it('says a card is missing, expired or not earned yet', () => {
    expect(clearanceCheck({ ...base, certs: [], shiftDate: '2026-12-12' })[0]?.text).toBe(
      'No Forklift card on file.',
    );
    expect(
      clearanceCheck({
        ...base,
        certs: [{ typeId: 'fl', earnedOn: null, expiresOn: '2026-11-20' }],
        shiftDate: '2026-12-12',
      })[0]?.text,
    ).toBe('Forklift card ended Nov 20. It has expired.');
    expect(
      clearanceCheck({
        ...base,
        certs: [{ typeId: 'fl', earnedOn: '2026-12-15', expiresOn: null }],
        shiftDate: '2026-12-12',
      })[0]?.text,
    ).toBe('Forklift card starts Dec 15, after this shift on Dec 12.');
  });
  it('uses the card that lasts longest', () => {
    const certs = [
      { typeId: 'fl', earnedOn: '2023-01-01', expiresOn: '2025-12-31' },
      { typeId: 'fl', earnedOn: '2026-01-01', expiresOn: '2028-12-31' },
    ];
    expect(bestCert(certs, 'fl')?.expiresOn).toBe('2028-12-31');
    expect(clearanceCheck({ ...base, certs, shiftDate: '2026-12-12' })).toEqual([]);
  });
  it('says a skill is missing or below the level asked', () => {
    const needs = [KIT];
    expect(clearanceCheck({ ...base, needs, certs: [], shiftDate: '2026-12-12' })[0]?.text).toBe(
      'Not trained on Kit A100 yet. This shift needs Can do it.',
    );
    expect(
      clearanceCheck({ ...base, needs, certs: [], skills: new Map([['k1', 0]]), shiftDate: '2026-12-12' })[0]
        ?.text,
    ).toBe('Kit A100 is at In training. This shift needs Can do it.');
    expect(
      clearanceCheck({ ...base, needs, certs: [], skills: new Map([['k1', 2]]), shiftDate: '2026-12-12' }),
    ).toEqual([]);
  });
  it('joins needs from the area, template and shift: one card, the highest level', () => {
    const merged = mergeNeeds([FORKLIFT, KIT, FORKLIFT, { ...KIT, minLevel: 3 }]);
    expect(merged).toHaveLength(2);
    expect(merged.find((item) => item.kind === 'skill')).toMatchObject({ minLevel: 3 });
    expect(levelLabel(3)).toBe('Can train others');
  });
});

describe('certNoticeDue: once when ending soon, once when expired', () => {
  const card = { expiresOn: '2026-12-20', warnDays: 30, warnedSoonAt: null, warnedExpiredAt: null };
  it('tells once when it enters Ending soon', () => {
    expect(certNoticeDue({ ...card, expiresOn: '2027-03-01' }, '2026-12-02')).toBeNull();
    expect(certNoticeDue(card, '2026-12-02')).toBe('soon');
    expect(certNoticeDue({ ...card, warnedSoonAt: new Date() }, '2026-12-03')).toBeNull();
  });
  it('tells once when it expires, even when soon was told', () => {
    expect(certNoticeDue({ ...card, warnedSoonAt: new Date() }, '2026-12-21')).toBe('expired');
    expect(
      certNoticeDue({ ...card, warnedSoonAt: new Date(), warnedExpiredAt: new Date() }, '2026-12-22'),
    ).toBeNull();
  });
  it('a card first seen already expired gets only the expired notice', () => {
    expect(certNoticeDue(card, '2027-01-05')).toBe('expired');
  });
});
