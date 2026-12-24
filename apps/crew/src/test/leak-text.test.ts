import { describe, expect, it } from 'vitest';
import { leakText } from './leak-text';

const WAGE_OR_PHONE = /1950|19\.50|555-01/;

describe('leakText', () => {
  it('ignores a value that only turns up inside an id or a time', () => {
    const row = {
      id: '3f1950aa-0c1e-4b7d-9a51-7d2e4c6b8f10',
      siteId: 'aaaaa555-01bc-4b7d-9a51-7d2e4c6b8f10',
      createdAt: '2026-12-23T10:11:19.503Z',
    };
    expect(JSON.stringify(row)).toMatch(WAGE_OR_PHONE);
    expect(leakText(row)).toBe('{"id":"(id)","siteId":"(id)","createdAt":"(time)"}');
    expect(leakText(`${row.id},Maria,${row.createdAt}`)).toBe('(id),Maria,(time)');
  });

  it('still finds the value anywhere else, also right beside an id or in a field nobody named', () => {
    const id = '3f2b10aa-0c1e-4b7d-9a51-7d2e4c6b8f10';
    for (const leak of [
      { wageCents: 1950 },
      { wages: [{ id, wageCents: 1950 }] },
      { note: `Wage of ${id} is $19.50` },
      { extra: { contact: '555-0101' } },
      { ref: `${id}:1950` },
      { day: '2026-12-23', cents: '1950' },
    ])
      expect(leakText(leak), JSON.stringify(leak)).toMatch(WAGE_OR_PHONE);
  });
});
