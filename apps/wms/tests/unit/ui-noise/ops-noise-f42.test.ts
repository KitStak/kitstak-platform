/**
 * F-42 (billing and End of Day): 0.00 fees fold behind one line, a draft bill drops the
 * "Exported to integration: No" row, and the End of Day header checkbox ticks open manifests only.
 */
import { describe, expect, it } from 'vitest';
import {
  exportedToIntegrationLabel,
  hasFoldedFees,
  shownFeeLines,
  zeroFeeNames,
} from '@/components/billing/bill-detail-view';
import { closeBlockReason, eodSelection } from '@/lib/grid-defs/shipping/end-of-day';

const lines = [
  { id: '1', feeName: 'Pick fee', adjustedPrice: 12.5 },
  { id: '2', feeName: 'Pick fee', adjustedPrice: 0 },
  { id: '3', feeName: 'Storage', adjustedPrice: 0 },
  { id: '4', feeName: 'Kitting', adjustedPrice: 0 },
];

describe('bill detail fees', () => {
  it('names the fees that came to 0', () => {
    expect(zeroFeeNames(lines)).toEqual(['Storage', 'Kitting']);
  });

  it('folds 0.00 fees away until asked, keeping every line of a billed fee', () => {
    expect(shownFeeLines(lines, false).map((l) => l.id)).toEqual(['1', '2']);
    expect(shownFeeLines(lines, true)).toHaveLength(4);
    expect(hasFoldedFees(lines)).toBe(true);
  });

  it('keeps every line when all fees came to 0, so the table has rows', () => {
    const zero = lines.slice(2);
    expect(shownFeeLines(zero, false)).toHaveLength(2);
    expect(hasFoldedFees(zero)).toBe(false);
  });
});

describe('exported to integration', () => {
  it('drops the row on a draft or cancelled bill that was never exported', () => {
    expect(exportedToIntegrationLabel(false, 'Draft')).toBeNull();
    expect(exportedToIntegrationLabel(false, 'Cancelled')).toBeNull();
  });

  it('shows it once the bill can be or was exported', () => {
    expect(exportedToIntegrationLabel(false, 'Approved')).toBe('No · ready to export');
    expect(exportedToIntegrationLabel(true, 'Approved')).toBe('Yes · lines Sent');
  });
});

describe('End of Day selection', () => {
  const rows = [
    { id: 'today', status: 'Open', totalPackages: 4, isPrinted: false },
    { id: 'late', status: 'Open', totalPackages: 2, isPrinted: false },
    { id: 'old1', status: 'Closed', totalPackages: 9, isPrinted: true },
    { id: 'old2', status: 'Closed', totalPackages: 3, isPrinted: true },
  ];
  const all = { today: true, late: true, old1: true, old2: true };

  it('header checkbox ticks the open manifests, so Close is not blocked', () => {
    const next = eodSelection({}, all, rows);
    expect(Object.keys(next)).toEqual(['today', 'late']);
    expect(closeBlockReason(rows.filter((r) => next[r.id]))).toBeNull();
  });

  it('still ticks a closed manifest one by one', () => {
    expect(eodSelection({ today: true }, { today: true, old1: true }, rows)).toEqual({
      today: true,
      old1: true,
    });
  });

  it('selects every closed manifest on a page with no open ones', () => {
    const closedOnly = rows.slice(2);
    expect(eodSelection({}, { old1: true, old2: true }, closedOnly)).toEqual({ old1: true, old2: true });
  });

  it('clears as asked', () => {
    expect(eodSelection({ today: true, late: true }, {}, rows)).toEqual({});
  });
});
