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

/** The export to accounting answer (F-125): bills Ledger already holds are skipped, not failed. */
export interface ExportOutcome {
  readonly succeeded: readonly string[];
  readonly failed: readonly { readonly message: string }[];
  readonly skipped?: readonly { readonly message: string }[];
}

/**
 * The toast for an export to accounting: "2 of 4 bills exported to accounting · 1 skipped, already
 * in Ledger · 1 failed", then the first reasons (a single bill gets its reason alone).
 */
export function exportToast(result: ExportOutcome): {
  readonly tone: 'success' | 'warning' | 'error';
  readonly title: string;
  readonly message: string;
} {
  const ok = result.succeeded.length;
  const skipped = result.skipped ?? [];
  const all = ok + skipped.length + result.failed.length;
  const reasons = [...skipped, ...result.failed].map((x) => x.message);
  if (reasons.length === 0)
    return {
      tone: 'success',
      title: 'Success',
      message: `${ok} of ${all} ${all === 1 ? 'bill' : 'bills'} exported to accounting`,
    };
  const parts = [`${ok} of ${all} ${all === 1 ? 'bill' : 'bills'} exported to accounting`];
  if (skipped.length) parts.push(`${skipped.length} skipped, already in Ledger`);
  if (result.failed.length) parts.push(`${result.failed.length} failed`);
  const shown = reasons.slice(0, 3).join(' · ');
  const more = reasons.length > 3 ? ` (+${reasons.length - 3} more)` : '';
  const message = all === 1 ? reasons[0]! : `${parts.join(' · ')}. ${shown}${more}`;
  return ok === 0
    ? { tone: result.failed.length ? 'error' : 'warning', title: 'Nothing exported', message }
    : { tone: 'warning', title: 'Partly done', message };
}
