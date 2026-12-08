/**
 * What the bill detail page draws (docs/design/UI-NOISE.md): fees with no billable activity
 * fold away behind one line, and the export status shows once a bill can be exported. Pure.
 */

interface FeeLine {
  readonly feeName: string;
  readonly adjustedPrice: number;
}

/** Fees whose every consolidated line came to 0: nothing billable happened in the period. */
export function zeroFeeNames(lines: readonly FeeLine[]): string[] {
  const names = [...new Set(lines.map((l) => l.feeName))];
  return names.filter((name) => lines.filter((l) => l.feeName === name).every((l) => l.adjustedPrice === 0));
}

/**
 * The consolidated lines to draw: the 0.00 fees only when asked for. When every fee came to 0
 * they all stay, so the table never draws without rows.
 */
export function shownFeeLines<T extends FeeLine>(lines: readonly T[], showZero: boolean): readonly T[] {
  if (showZero) return lines;
  const zero = new Set(zeroFeeNames(lines));
  const billed = lines.filter((l) => !zero.has(l.feeName));
  return billed.length ? billed : lines;
}

/** True when some 0.00 fees are folded away (so the page offers to show them). */
export function hasFoldedFees(lines: readonly FeeLine[]): boolean {
  return shownFeeLines(lines, false).length < lines.length;
}

/**
 * "Exported to integration" value, or null on a draft or cancelled bill that was never
 * exported: it cannot be exported yet, so the row would only say "No".
 */
export function exportedToIntegrationLabel(exported: boolean, billStatus: string): string | null {
  if (exported) return 'Yes · lines Sent';
  return billStatus === 'Approved' ? 'No · ready to export' : null;
}
