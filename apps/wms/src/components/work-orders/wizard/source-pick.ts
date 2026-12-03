/**
 * Pure state of the component source dialog (unit-tested): which stock rows are chosen, how many
 * units each gives, and whether together they cover the work order. A component may draw from
 * several rows (lots / bins) when no single one holds enough.
 */
import { fefoOrder, planSources } from '@/lib/grid-defs/work-orders/source-suggest';
import type { StockBucket } from '../wo-client';
import type { SourceForm, SourceLineForm } from './wo-form';

/** A chosen row, tied to the stock bucket it was picked from. */
export interface PickedLine extends SourceLineForm {
  readonly bucketId: string;
}

export const sameRow = (
  b: Pick<StockBucket, 'locationId' | 'lpId' | 'lotNumber' | 'expiryDate'>,
  v: Pick<SourceForm, 'locationId' | 'lpId' | 'lotNumber' | 'expiryDate'>,
): boolean =>
  b.locationId === v.locationId &&
  (b.lpId ?? null) === (v.lpId ?? null) &&
  (b.lotNumber ?? null) === (v.lotNumber ?? null) &&
  (b.expiryDate ?? null) === (v.expiryDate ?? null);

export function lineOf(b: StockBucket, qty: number): PickedLine {
  return {
    bucketId: b.id,
    locationId: b.locationId,
    locationCode: b.locationCode,
    lpId: b.lpId,
    lpNumber: b.lpNumber,
    lotNumber: b.lotNumber,
    expiryDate: b.expiryDate,
    productionDate: b.productionDate,
    qty,
    freeQty: b.freeQty,
  };
}

/** The row as the form keeps it (without the bucket it was picked from). */
export function toSourceLine(line: PickedLine): SourceLineForm {
  return {
    locationId: line.locationId,
    locationCode: line.locationCode,
    lpId: line.lpId,
    lpNumber: line.lpNumber,
    lotNumber: line.lotNumber,
    expiryDate: line.expiryDate,
    productionDate: line.productionDate,
    qty: line.qty,
    freeQty: line.freeQty,
  };
}

/** FEFO/FIFO plan across rows: one row when it covers `need`, else several. */
export function suggestedLines(buckets: readonly StockBucket[], need: number): PickedLine[] {
  return planSources(buckets, need).lines.map((l) => lineOf(l.bucket, l.qty));
}

/**
 * The rows a saved source names, matched to today's buckets. A source saved without units (one
 * row) gives the whole need. Rows that no longer hold stock are dropped: they can't be chosen.
 */
export function linesFromValue(
  value: SourceForm,
  buckets: readonly StockBucket[],
  need: number,
): PickedLine[] {
  const saved: readonly (Pick<SourceForm, 'locationId' | 'lpId' | 'lotNumber' | 'expiryDate'> & {
    readonly qty: number;
  })[] = value.lines?.length ? value.lines : value.locationId ? [{ ...value, qty: need }] : [];
  return saved.flatMap((s) => {
    const b = buckets.find((x) => sameRow(x, s));
    return b ? [lineOf(b, s.qty)] : [];
  });
}

export const chosenQty = (lines: readonly Pick<SourceLineForm, 'qty'>[]): number =>
  lines.reduce((s, l) => s + l.qty, 0);

/** Check or uncheck a row; a newly checked row offers what is still missing (up to its free stock). */
export function toggleLine(lines: readonly PickedLine[], b: StockBucket, need: number): PickedLine[] {
  if (lines.some((l) => l.bucketId === b.id)) return lines.filter((l) => l.bucketId !== b.id);
  const missing = Math.max(0, need - chosenQty(lines));
  const qty = Math.max(1, Math.min(b.freeQty, missing || b.freeQty));
  return [...lines, lineOf(b, qty)];
}

export function setLineQty(lines: readonly PickedLine[], bucketId: string, qty: number | null): PickedLine[] {
  return lines.map((l) => (l.bucketId === bucketId ? { ...l, qty: qty ?? 0 } : l));
}

/** Why a row's units are not acceptable, or null. */
export function lineProblem(line: PickedLine, b: StockBucket | undefined): string | null {
  if (!b) return `${line.locationCode ?? 'This row'} no longer has free stock`;
  if (b.lockedBy) return `${b.locationCode} is locked by count plan ${b.lockedBy}`;
  if (!Number.isInteger(line.qty) || line.qty < 1) return `Enter the units to take from ${b.locationCode}`;
  if (line.qty > b.freeQty) return `${b.locationCode} has only ${b.freeQty} free`;
  return null;
}

/** Chosen rows in the order Create Kit consumes them: first expiring / first received first. */
export function orderedLines(lines: readonly PickedLine[], buckets: readonly StockBucket[]): PickedLine[] {
  const rank = new Map(fefoOrder(buckets).map((b, i) => [b.id, i]));
  return [...lines].sort(
    (a, b) =>
      (rank.get(a.bucketId) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.bucketId) ?? Number.MAX_SAFE_INTEGER),
  );
}

export interface Coverage {
  readonly chosen: number;
  readonly need: number;
  /** Units still missing (0 when covered). */
  readonly short: number;
  /** Units chosen beyond the need. */
  readonly extra: number;
}

export function coverage(lines: readonly Pick<SourceLineForm, 'qty'>[], need: number): Coverage {
  const chosen = chosenQty(lines);
  return { chosen, need, short: Math.max(0, need - chosen), extra: Math.max(0, chosen - need) };
}
