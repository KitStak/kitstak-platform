import { describe, expect, it } from 'vitest';
import { lineExtrasRefusal, raisedLineExtras } from './line-extras';

describe('line extras on a job a program feeds (F-27)', () => {
  it('names the refused fields in plain words', () => {
    expect(lineExtrasRefusal(['unitsScrap'])).toBe(
      'Scrap is not logged on this job. A program in Projects feeds it, so type hours and crew here.',
    );
    expect(lineExtrasRefusal(['overtimeHours', 'unitsScrap'])).toMatch(/^Scrap and Overtime are not logged/);
    expect(lineExtrasRefusal(['unitsRework', 'overtimeHours', 'unitsScrap'])).toMatch(
      /^Scrap, Rework and Overtime are not logged/,
    );
    expect(lineExtrasRefusal(['unitsScrap'])).not.toMatch(/[\u2013\u2014]|--/);
  });

  it('counts a value as raised only above what the line holds', () => {
    const zero = { unitsScrap: '0', unitsRework: '0', overtimeHours: '0' };
    expect(raisedLineExtras(zero, null)).toEqual([]);
    expect(raisedLineExtras({ ...zero, unitsScrap: '3', overtimeHours: '1.5' }, null)).toEqual([
      'unitsScrap',
      'overtimeHours',
    ]);
    const saved = { unitsScrap: '4', unitsRework: '2', overtimeHours: '1' };
    // The same, lower or cleared values are fine: nothing saved is lost or blocked.
    expect(raisedLineExtras(saved, saved)).toEqual([]);
    expect(raisedLineExtras({ unitsScrap: '1', unitsRework: '0', overtimeHours: '' }, saved)).toEqual([]);
    expect(raisedLineExtras({ ...saved, unitsRework: '5' }, saved)).toEqual(['unitsRework']);
  });
});
