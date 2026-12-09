import { describe, expect, test } from 'vitest';
import { pickByName, todayInZone } from './resolve';

const mahco = { id: '1', name: 'Mahco', code: 'MAH' };
const mahcoWest = { id: '2', name: 'Mahco West', code: 'MHW' };
const bolt = { id: '3', name: 'Bolt', code: null };

describe('pickByName', () => {
  test('nothing found is nothing', () => {
    expect(pickByName([], 'mahco')).toEqual({ kind: 'none' });
  });

  test('one match is the answer', () => {
    expect(pickByName([mahcoWest], 'mahco')).toEqual({ kind: 'one', row: mahcoWest });
  });

  test('a name typed in full wins over longer names that hold it', () => {
    expect(pickByName([mahcoWest, mahco], 'MAHCO')).toEqual({ kind: 'one', row: mahco });
  });

  test('a code typed in full wins too', () => {
    expect(pickByName([mahco, mahcoWest], 'mhw')).toEqual({ kind: 'one', row: mahcoWest });
  });

  test('several that fit and none exactly is a choice', () => {
    expect(pickByName([mahcoWest, { id: '4', name: 'Mahco East', code: null }], 'mahco')).toMatchObject({
      kind: 'many',
    });
  });

  test('two with the very same name is a choice', () => {
    const twin = { id: '9', name: 'bolt', code: null };
    expect(pickByName([bolt, twin], 'bolt')).toEqual({ kind: 'many', rows: [bolt, twin] });
  });
});

describe('todayInZone', () => {
  const lateEvening = new Date('2026-12-03T03:30:00Z');

  test('is the calendar day in that time zone', () => {
    expect(todayInZone('America/Chicago', lateEvening)).toEqual({ year: 2026, month: 12, day: 2 });
    expect(todayInZone('UTC', lateEvening)).toEqual({ year: 2026, month: 12, day: 3 });
  });

  test('is null for a zone that does not exist', () => {
    expect(todayInZone('Mars/Olympus', lateEvening)).toBeNull();
  });
});
