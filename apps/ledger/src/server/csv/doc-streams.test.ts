/** Phase 10 document and opening streams (docs/ledger/SPEC.md 7.2, 7.3): reading cells, row rules and grouping. */
import { describe, expect, it } from 'vitest';
import {
  accountNumberIn,
  DOC_STREAM_DEFS,
  DOC_STREAMS,
  fileDateOrder,
  groupDocRows,
  isDocStream,
  isOpeningStream,
  readDocRow,
  readExpenseKind,
  rowsGap,
  sumColumn,
} from './doc-streams';

describe('the stream list', () => {
  it('has a definition, a file name and a right for every stream', () => {
    expect(DOC_STREAMS).toHaveLength(8);
    for (const stream of DOC_STREAMS) {
      expect(DOC_STREAM_DEFS[stream].id).toBe(stream);
      expect(DOC_STREAM_DEFS[stream].file).toBe(`${stream}.csv`);
      expect(DOC_STREAM_DEFS[stream].right).toMatch(/:/);
    }
    expect(isDocStream('open_bills')).toBe(true);
    expect(isDocStream('customers')).toBe(false);
    expect(isOpeningStream('open_invoices')).toBe(true);
    expect(isOpeningStream('invoices')).toBe(false);
  });
  it('keeps its words plain: no dashes and no word billing', () => {
    for (const stream of DOC_STREAMS) {
      const def = DOC_STREAM_DEFS[stream];
      for (const words of [def.title, def.does, def.match, ...def.columns.map((column) => column.label)]) {
        expect(words.toLowerCase()).not.toContain('billing');
        expect(words).not.toMatch(/[–—]| - /);
      }
    }
  });
});

describe('opening balances', () => {
  it('reads QuickBooks money and dates into cents and ISO dates', () => {
    const row = readDocRow('opening_balances', 2, {
      account_number: '1000',
      debit: '$12,500.00',
      credit: '',
      as_of: '12/31/2026',
    });
    expect(row.issues).toEqual([]);
    expect(row.values).toMatchObject({ account_number: '1000', debit: '1250000', as_of: '2026-12-31' });
  });
  it('refuses a row with both a debit and a credit, and a negative amount', () => {
    expect(
      readDocRow('opening_balances', 2, {
        account_number: '1000',
        debit: '5.00',
        credit: '5.00',
        as_of: '2026-12-31',
      }).issues[0]!.message,
    ).toBe('A row has a debit or a credit, not both.');
    expect(
      readDocRow('opening_balances', 3, {
        account_number: '1000',
        debit: '(5.00)',
        credit: '',
        as_of: '2026-12-31',
      }).issues[0]!.column,
    ).toBe('debit');
  });
  it('finds the gap of a file that does not balance', () => {
    const rows = [
      readDocRow('opening_balances', 2, { account_number: '1000', debit: '1000.00', as_of: '2026-12-31' }),
      readDocRow('opening_balances', 3, { account_number: '3000', credit: '999.99', as_of: '2026-12-31' }),
    ];
    expect(rowsGap(rows)).toBe(BigInt(1));
  });
});

describe('open invoices', () => {
  const base = {
    invoice_number: '1042',
    customer_code: 'Harbor Roast',
    issue_date: '2026-11-01',
    due_date: '2026-12-01',
    total: '1500.00',
    balance: '400.00',
  };
  it('keeps the still owed balance and sums it against the old books', () => {
    const rows = [
      readDocRow('open_invoices', 2, base),
      readDocRow('open_invoices', 3, { ...base, invoice_number: '1043', balance: '250.50' }),
    ];
    expect(rows.every((row) => row.issues.length === 0)).toBe(true);
    expect(sumColumn(rows, 'balance')).toBe(BigInt(65050));
  });
  it('refuses a paid invoice, a balance above the total and a due date before the date', () => {
    expect(
      readDocRow('open_invoices', 2, { ...base, balance: '0' }).issues.map((issue) => issue.column),
    ).toEqual(['balance']);
    expect(readDocRow('open_invoices', 2, { ...base, balance: '1600.00' }).issues[0]!.message).toBe(
      'The balance is more than the total.',
    );
    expect(readDocRow('open_invoices', 2, { ...base, due_date: '2026-10-01' }).issues[0]!.column).toBe(
      'due_date',
    );
  });
  it('names a missing required cell', () => {
    expect(readDocRow('open_invoices', 2, { ...base, invoice_number: '' }).issues[0]).toEqual({
      column: 'invoice_number',
      message: 'Invoice number is needed.',
    });
  });
});

describe('dates and grouping', () => {
  it('reads a whole file day first when any date says so', () => {
    expect(
      fileDateOrder('open_invoices', [
        { cells: { issue_date: '11/05/2026' } },
        { cells: { issue_date: '25/11/2026' } },
      ]),
    ).toBe('dmy');
    expect(fileDateOrder('open_invoices', [{ cells: { issue_date: '11/05/2026' } }])).toBe('mdy');
  });
  it('groups invoice lines by their ref, ignoring case, and keeps blank refs apart', () => {
    const line = (n: number, ref: string) =>
      readDocRow('invoices', n, {
        invoice_ref: ref,
        customer_code: 'HARB',
        issue_date: '2026-11-01',
        description: 'Kitting',
        quantity: '1',
        unit_price: '10.00',
      });
    const groups = groupDocRows('invoices', [line(2, 'A1'), line(3, 'a1'), line(4, ''), line(5, 'B2')]);
    expect(groups.map((group) => [group.key, group.rows.length])).toEqual([
      ['A1', 2],
      ['row 4', 1],
      ['B2', 1],
    ]);
  });
});

describe('small readers', () => {
  it('finds the account number in a QuickBooks account cell', () => {
    expect(accountNumberIn('1000 Checking')).toBe('1000');
    expect(accountNumberIn('Checking (1000)')).toBe('1000');
    expect(accountNumberIn('Checking')).toBeNull();
  });
  it('reads card and pay me back expenses', () => {
    expect(readExpenseKind('Company card')).toBe('card');
    expect(readExpenseKind('out of pocket')).toBe('reimbursement');
    expect(readExpenseKind('cash')).toBeNull();
  });
});
