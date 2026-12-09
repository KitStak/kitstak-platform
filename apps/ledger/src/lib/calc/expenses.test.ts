import { describe, expect, it } from 'vitest';
import { formatCents } from '@/lib/money';
import {
  DEFAULT_RECEIPT_LIMIT_CENTS,
  expenseApproveRefusal,
  expenseRuleWords,
  expenseShown,
  payeesOf,
  receiptNeeded,
  receiptRuleWords,
  reimbursementTotal,
  splitEvenly,
  splitLeft,
} from './expenses';

const B = (n: number) => BigInt(n);

describe('receipt rule (SPEC 4.8: needed unless the amount is under receipt_required_above_cents, default 2500)', () => {
  it('needs a receipt from $25.00 up and not below', () => {
    expect(DEFAULT_RECEIPT_LIMIT_CENTS).toBe(B(2500));
    expect(receiptNeeded(B(2499))).toBe(false);
    expect(receiptNeeded(B(2500))).toBe(true);
    expect(receiptNeeded(B(8640))).toBe(true);
    expect(receiptNeeded(B(0))).toBe(false);
  });
  it('follows the workspace limit, and a limit of zero needs one for everything', () => {
    expect(receiptNeeded(B(7500), B(10000))).toBe(false);
    expect(receiptNeeded(B(10000), B(10000))).toBe(true);
    expect(receiptNeeded(B(1), B(0))).toBe(true);
  });
  it('says the rule in plain words', () => {
    expect(receiptRuleWords(B(2500), formatCents)).toBe('A receipt is needed for $25.00 or more.');
    expect(receiptRuleWords(B(0), formatCents)).toBe('Every expense needs a photo of its receipt.');
  });
});

describe('splitting one receipt', () => {
  it('worked example: an $86.40 receipt split across two clients, then three', () => {
    expect(splitEvenly(B(8640), 2)).toEqual([B(4320), B(4320)]);
    expect(splitEvenly(B(8640), 3)).toEqual([B(2880), B(2880), B(2880)]);
  });
  it('gives the extra cents to the first lines, so the parts add up exactly', () => {
    const parts = splitEvenly(B(10000), 3);
    expect(parts).toEqual([B(3334), B(3333), B(3333)]);
    expect(parts.reduce((a, b) => a + b, B(0))).toBe(B(10000));
    expect(splitEvenly(B(-101), 2)).toEqual([B(-51), B(-50)]);
  });
  it('refuses zero parts', () => {
    expect(() => splitEvenly(B(100), 0)).toThrow();
  });
  it('says what is left to put on a line, and goes negative when the lines are over', () => {
    expect(splitLeft(B(8640), [B(5000), null])).toBe(B(3640));
    expect(splitLeft(B(8640), [B(5000), B(3640)])).toBe(B(0));
    expect(splitLeft(B(8640), [B(9000)])).toBe(B(-360));
  });
});

describe('separate approval for expenses (SPEC 3.3)', () => {
  const facts = { separateApproval: true, approverCount: 2, submittedBy: 'u1' };
  it('nobody approves their own when two or more can approve', () => {
    expect(expenseApproveRefusal(facts, 'u1')).toBe('own_expense');
    expect(expenseApproveRefusal(facts, 'u2')).toBeNull();
  });
  it('is off with one approver, or with the switch off', () => {
    expect(expenseApproveRefusal({ ...facts, approverCount: 1 }, 'u1')).toBeNull();
    expect(expenseApproveRefusal({ ...facts, separateApproval: false }, 'u1')).toBeNull();
  });
  it('words the rule for the form', () => {
    expect(expenseRuleWords({ separateApproval: true, approverCount: 1 })).toBe(
      'You are the only approver. Ledger lets you approve your own expenses.',
    );
    expect(expenseRuleWords({ separateApproval: true, approverCount: 3 })).toBe(
      'Nobody approves their own expense. Pick someone else.',
    );
    expect(expenseRuleWords({ separateApproval: false, approverCount: 3 })).toBe(
      'Anyone who can approve expenses may approve their own.',
    );
  });
});

describe('what a person reads', () => {
  it('a card expense is done when approved; a reimbursement waits to be paid back', () => {
    expect(expenseShown('card', 'approved')).toBe('approved');
    expect(expenseShown('reimbursement', 'approved')).toBe('to_pay_back');
    expect(expenseShown('reimbursement', 'paid')).toBe('paid_back');
    expect(expenseShown('card', 'submitted')).toBe('waiting');
    expect(expenseShown('card', 'rejected')).toBe('rejected');
    expect(expenseShown('card', 'void')).toBe('void');
  });
});

describe('paying people back in one payment', () => {
  it('worked example: $86.40 and $42.15 for Jordan plus $14.50 for Sam make one payment of $143.05', () => {
    const picked = [
      { personId: 'jordan', personName: 'Jordan', amountCents: B(8640) },
      { personId: 'sam', personName: 'Sam', amountCents: B(1450) },
      { personId: 'jordan', personName: 'Jordan', amountCents: B(4215) },
    ];
    expect(reimbursementTotal(picked.map((row) => row.amountCents))).toBe(B(14305));
    expect(payeesOf(picked)).toEqual([
      { personId: 'jordan', personName: 'Jordan', count: 2, totalCents: B(12855) },
      { personId: 'sam', personName: 'Sam', count: 1, totalCents: B(1450) },
    ]);
  });
  it('refuses an empty pick or an amount of zero', () => {
    expect(() => reimbursementTotal([])).toThrow();
    expect(() => reimbursementTotal([B(0)])).toThrow();
  });
});
