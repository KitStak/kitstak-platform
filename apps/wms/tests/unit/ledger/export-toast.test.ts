/**
 * F-125: the toast after Export to accounting counts the bills skipped because KitStak Ledger already
 * holds them apart from the ones that failed, and a single bill shows its own reason.
 */
import { describe, expect, it } from 'vitest';
import { exportToast } from '@/components/billing/bill-detail-view';

const held =
  'Bill 1 is already on a Ledger draft invoice, so it was not exported. Delete the Ledger draft first, or ask someone with Ledger access.';

describe('export to accounting toast (F-125)', () => {
  it('says how many went, how many Ledger holds and how many failed', () => {
    expect(exportToast({ succeeded: ['a', 'b'], failed: [], skipped: [] })).toEqual({
      tone: 'success',
      title: 'Success',
      message: '2 of 2 bills exported to accounting',
    });
    expect(
      exportToast({
        succeeded: ['a', 'b'],
        failed: [{ message: 'Try again.' }],
        skipped: [{ message: held }],
      }),
    ).toEqual({
      tone: 'warning',
      title: 'Partly done',
      message: `2 of 4 bills exported to accounting · 1 skipped, already in Ledger · 1 failed. ${held} · Try again.`,
    });
  });

  it('a single bill Ledger holds shows its reason; a failed read is an error', () => {
    expect(exportToast({ succeeded: [], failed: [], skipped: [{ message: held }] })).toEqual({
      tone: 'warning',
      title: 'Nothing exported',
      message: held,
    });
    expect(exportToast({ succeeded: [], failed: [{ message: 'Try again.' }] })).toEqual({
      tone: 'error',
      title: 'Nothing exported',
      message: 'Try again.',
    });
  });
});
