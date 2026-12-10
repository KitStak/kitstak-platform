/**
 * Phase 4 pure rules (docs/ledger/SPEC.md 3.3 "Approve vs pay", 4.7, 4.13, 14 `calc/agency`):
 * the approve vs pay rule with two approvers and with one, auto approve, line amounts, statuses,
 * the pay run grouping, AP aging at its bucket edges, the receipt match and the agency example.
 */
import { describe, expect, it } from 'vitest';
import {
  approvalRuleWords,
  approveRefusal,
  autoApproves,
  billLineAmount,
  billStatusFor,
  groupForPayRun,
  payDateOf,
  payRefusal,
  separationApplies,
} from './bills';
import { agePayables, billBalanceAsOf, vendorCreditLeftAsOf, type ApBill } from './ap-aging';
import { agencyCheck, receiptCheck, receiptLineWords } from './bill-checks';
import { addDays } from '@/lib/dates';

const B = (n: number | string) => BigInt(n);
const ENTERER = 'user-enter';
const APPROVER = 'user-approve';

describe('approve vs pay (SPEC 3.3)', () => {
  const two = { separateApproval: true, approverCount: 2, enteredBy: ENTERER, approvedBy: APPROVER };
  const one = { ...two, approverCount: 1 };

  it('with two approvers: the person who entered a bill cannot approve it, and the approver cannot pay it', () => {
    expect(separationApplies(two)).toBe(true);
    expect(approveRefusal(two, ENTERER)).toBe('own_bill');
    expect(approveRefusal(two, APPROVER)).toBeNull();
    expect(payRefusal(two, APPROVER)).toBe('approved_it');
    expect(payRefusal(two, ENTERER)).toBeNull();
  });

  it('with one approver the rule is off and the screen says so', () => {
    expect(separationApplies(one)).toBe(false);
    expect(approveRefusal(one, ENTERER)).toBeNull();
    expect(payRefusal(one, APPROVER)).toBeNull();
    expect(approvalRuleWords(one)).toBe('You are the only approver. Ledger lets you approve your own bills.');
  });

  it('with the switch off nobody is refused', () => {
    const off = { ...two, separateApproval: false };
    expect(approveRefusal(off, ENTERER)).toBeNull();
    expect(payRefusal(off, APPROVER)).toBeNull();
  });

  it('a bill made by an import or the system has no enterer to refuse', () => {
    expect(approveRefusal({ ...two, enteredBy: null }, ENTERER)).toBeNull();
    expect(payRefusal({ ...two, approvedBy: null }, APPROVER)).toBeNull();
  });
});

describe('auto approve (4.7.1)', () => {
  it('approves a bill under the limit from a trusted vendor only', () => {
    expect(
      autoApproves({ kind: 'bill', totalCents: B(9999), limitCents: B(10000), vendorAutoApprove: true }),
    ).toBe(true);
    expect(
      autoApproves({ kind: 'bill', totalCents: B(10000), limitCents: B(10000), vendorAutoApprove: true }),
    ).toBe(false);
    expect(
      autoApproves({ kind: 'bill', totalCents: B(100), limitCents: B(10000), vendorAutoApprove: false }),
    ).toBe(false);
    expect(
      autoApproves({ kind: 'bill', totalCents: B(100), limitCents: null, vendorAutoApprove: true }),
    ).toBe(false);
    expect(
      autoApproves({
        kind: 'vendor_credit',
        totalCents: B(100),
        limitCents: B(10000),
        vendorAutoApprove: true,
      }),
    ).toBe(false);
  });
});

describe('bill lines and status', () => {
  it('quantity times price with the 4.2 rounding, else the typed amount', () => {
    expect(billLineAmount({ quantity: '304', unitPrice: '3.78', amountCents: null })).toBe(B(114912));
    expect(billLineAmount({ quantity: '3', unitPrice: '0.3333', amountCents: null })).toBe(B(100));
    expect(billLineAmount({ quantity: null, unitPrice: null, amountCents: B(450000) })).toBe(B(450000));
    expect(billLineAmount({ quantity: '', unitPrice: '2', amountCents: null })).toBeNull();
  });

  it('a posted bill is paid at 0, scheduled with a pay date, else approved', () => {
    expect(billStatusFor({ status: 'approved', balanceCents: B(0), payOn: null })).toBe('paid');
    expect(billStatusFor({ status: 'approved', balanceCents: B(5), payOn: '2026-12-04' })).toBe('scheduled');
    expect(billStatusFor({ status: 'paid', balanceCents: B(5), payOn: null })).toBe('approved');
    expect(billStatusFor({ status: 'draft', balanceCents: B(0), payOn: null })).toBe('draft');
    expect(billStatusFor({ status: 'void', balanceCents: B(0), payOn: null })).toBe('void');
  });

  it('pay date, then due date, then bill date', () => {
    expect(payDateOf({ payOn: '2026-12-04', dueDate: '2026-12-10', billDate: '2026-11-10' })).toBe(
      '2026-12-04',
    );
    expect(payDateOf({ payOn: null, dueDate: '2026-12-10', billDate: '2026-11-10' })).toBe('2026-12-10');
    expect(payDateOf({ payOn: null, dueDate: null, billDate: '2026-11-10' })).toBe('2026-11-10');
  });

  it('a pay run makes one payment per vendor', () => {
    const groups = groupForPayRun([
      { vendorId: 'a', id: 1 },
      { vendorId: 'b', id: 2 },
      { vendorId: 'a', id: 3 },
    ]);
    expect(groups.map((group) => [group.vendorId, group.bills.map((bill) => bill.id)])).toEqual([
      ['a', [1, 3]],
      ['b', [2]],
    ]);
  });
});

describe('AP aging (4.13)', () => {
  const asOf = '2026-12-01';
  const bill = (
    id: string,
    daysPastDue: number,
    total: number,
    reductions: { date: string; cents: bigint }[] = [],
  ): ApBill => ({
    id,
    number: id,
    vendorId: 'v1',
    billDate: addDays(asOf, -daysPastDue - 30),
    dueDate: addDays(asOf, -daysPastDue),
    totalCents: B(total),
    reductions,
  });

  it('puts bills in their buckets at the edges (0, 1, 30, 31, 60, 61, 90, 91)', () => {
    const result = agePayables(
      [
        bill('a', 0, 100),
        bill('b', 1, 200),
        bill('c', 30, 300),
        bill('d', 31, 400),
        bill('e', 60, 500),
        bill('f', 61, 600),
        bill('g', 90, 700),
        bill('h', 91, 800),
      ],
      [],
      asOf,
    );
    expect(result.totals).toEqual({
      current: B(100),
      d1_30: B(500),
      d31_60: B(900),
      d61_90: B(1300),
      over90: B(800),
    });
    expect(result.pastDueCents).toBe(B(3500));
  });

  it('counts payments only on or before the as of date, and credits come off the total', () => {
    const paid = bill('p', 5, 1000, [
      { date: '2026-11-30', cents: B(400) },
      { date: '2026-12-02', cents: B(600) },
    ]);
    expect(billBalanceAsOf(paid, asOf)).toBe(B(600));
    expect(billBalanceAsOf(paid, '2026-12-02')).toBe(B(0));
    const credit = {
      id: 'vc',
      number: 'VC-1001',
      vendorId: 'v1',
      date: '2026-11-20',
      totalCents: B(250),
      reductions: [{ date: '2026-11-25', cents: B(50) }],
    };
    expect(vendorCreditLeftAsOf(credit, asOf)).toBe(B(200));
    const result = agePayables([paid], [credit], asOf);
    expect(result.openCents).toBe(B(600));
    expect(result.creditsCents).toBe(B(200));
    expect(result.totalCents).toBe(B(400));
    expect(agePayables([paid], [credit], '2026-10-01').vendors).toEqual([]);
  });
});

describe('receipt match (4.7.2)', () => {
  it('flags a line that bills 40 more units than were received', () => {
    const check = receiptCheck(
      [
        {
          lineId: 'l1',
          poCode: 'PO002211',
          billedQty: '304',
          billedUnitPrice: '3.78',
          receivedQty: 264,
          poUnitCostCents: B(378),
        },
      ],
      200,
    );
    expect(check.flagged).toBe(true);
    expect(check.lines[0]!.flags).toEqual(['over_received']);
    expect(check.lines[0]!.overQty).toBe('40');
    expect(receiptLineWords(check.lines[0]!)).toBe(
      'Bills 304 but the warehouse received 264 on PO002211, 40 more than arrived.',
    );
  });

  it('flags a price more than the tolerance above the purchase order, at the edge', () => {
    // 2% above $3.78 is $3.8556: 3.8556 is fine, 3.8557 is not.
    expect(
      receiptCheck(
        [
          {
            lineId: 'l',
            poCode: 'PO1',
            billedQty: '10',
            billedUnitPrice: '3.8556',
            receivedQty: 10,
            poUnitCostCents: B(378),
          },
        ],
        200,
      ).flagged,
    ).toBe(false);
    expect(
      receiptCheck(
        [
          {
            lineId: 'l',
            poCode: 'PO1',
            billedQty: '10',
            billedUnitPrice: '3.8557',
            receivedQty: 10,
            poUnitCostCents: B(378),
          },
        ],
        200,
      ).lines[0]!.flags,
    ).toEqual(['price_above_po']);
  });

  it('a matching line is not flagged, and a missing PO line is', () => {
    const ok = receiptCheck(
      [
        {
          lineId: 'l',
          poCode: 'PO1',
          billedQty: '264',
          billedUnitPrice: '3.78',
          receivedQty: 264,
          poUnitCostCents: B(378),
        },
      ],
      200,
    );
    expect(ok.flagged).toBe(false);
    expect(receiptLineWords(ok.lines[0]!)).toBe('Matches what the warehouse received on PO1.');
    expect(
      receiptCheck(
        [
          {
            lineId: 'l',
            poCode: 'PO1',
            billedQty: '1',
            billedUnitPrice: null,
            receivedQty: null,
            poUnitCostCents: null,
          },
        ],
        200,
      ).lines[0]!.flags,
    ).toEqual(['po_line_missing']);
  });
});

describe('agency hours (4.7.3)', () => {
  it('412 billed against 396 at $19.75 is 16.00 hours and $316.00 more', () => {
    const check = agencyCheck({
      billedHours: '412.00',
      crewHours: '396.00',
      rateCents: B(1975),
      toleranceHours: '0.50',
    });
    expect(check).toEqual({
      billedHours: '412',
      crewHours: '396',
      diffHours: '16',
      diffCents: '31600',
      flagged: true,
    });
  });

  it('the tolerance edge: 0.50 is fine, 0.51 is flagged, either way', () => {
    expect(
      agencyCheck({ billedHours: '40.50', crewHours: '40', rateCents: null, toleranceHours: '0.50' }).flagged,
    ).toBe(false);
    expect(
      agencyCheck({ billedHours: '40.51', crewHours: '40', rateCents: null, toleranceHours: '0.50' }).flagged,
    ).toBe(true);
    expect(
      agencyCheck({ billedHours: '39.49', crewHours: '40', rateCents: B(2000), toleranceHours: '0.50' }),
    ).toMatchObject({ diffHours: '-0.51', diffCents: '-1020', flagged: true });
  });
});
