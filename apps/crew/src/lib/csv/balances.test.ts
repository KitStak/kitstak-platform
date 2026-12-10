import { describe, expect, it } from 'vitest';
import { BALANCE_TEMPLATE, readBalanceFile } from './balances';
import { parseCsv } from './parse';

describe('time off balance file (SPEC 7 time_off_balances.csv)', () => {
  it('reads a file in exactly the spec layout', () => {
    const file =
      'employee_number,time_off_code,balance_hours,as_of\r\n5009,PTO,40,2026-01-01\r\n5009,SICK,24.5,1/15/2026\r\n';
    const { rows, missing } = readBalanceFile(file);
    expect(missing).toEqual([]);
    expect(rows).toEqual([
      { number: '5009', type: 'PTO', hours: '40', asOf: '2026-01-01', mode: null, note: null },
      { number: '5009', type: 'SICK', hours: '24.5', asOf: '1/15/2026', mode: null, note: null },
    ]);
  });

  it('accepts starred spec headers and the optional mode and note columns', () => {
    const { rows, missing } = readBalanceFile(
      'Employee Number*,Time Off Code*,Balance Hours*,As Of*,Mode,Note\n1001,PTO,8,2026-02-01,add,Carried over\n,,,,,\n',
    );
    expect(missing).toEqual([]);
    expect(rows).toEqual([
      { number: '1001', type: 'PTO', hours: '8', asOf: '2026-02-01', mode: 'add', note: 'Carried over' },
    ]);
  });

  it('names every missing required column by its spec name', () => {
    expect(readBalanceFile('employee_number,type,hours\n1001,PTO,8\n').missing).toEqual(['as_of']);
    expect(readBalanceFile('name,amount\nAna,8\n').missing).toEqual([
      'employee_number',
      'time_off_code',
      'balance_hours',
      'as_of',
    ]);
  });

  it('keeps a blank as of cell blank so the server can say so', () => {
    expect(
      readBalanceFile('employee_number,time_off_code,balance_hours,as_of\n1001,PTO,8,\n').rows[0]!.asOf,
    ).toBe('');
  });

  it('the template uses the spec columns first and reads back clean', () => {
    expect(parseCsv(BALANCE_TEMPLATE).headers.slice(0, 4)).toEqual([
      'employee_number',
      'time_off_code',
      'balance_hours',
      'as_of',
    ]);
    const { rows, missing } = readBalanceFile(BALANCE_TEMPLATE);
    expect(missing).toEqual([]);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.asOf === '2026-01-01')).toBe(true);
  });
});
