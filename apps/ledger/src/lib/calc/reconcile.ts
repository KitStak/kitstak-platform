/**
 * Reconcile to a statement (docs/ledger/SPEC.md 4.9): the cleared balance is the account's starting
 * statement balance plus every line already dealt with (matched, or marked not ours because the bank
 * made it and it is on the statement all the same) dated on or before the statement end. The
 * difference to the statement's ending balance must be exactly $0.00 to finish. Pure.
 */
import type { Cents } from '@/lib/money';

export interface ReconcileLine {
  readonly id: string;
  readonly postedOn: string;
  readonly amountCents: Cents;
  readonly status: 'unmatched' | 'matched' | 'not_ours';
}

export interface ReconcileFigures {
  readonly openingCents: Cents;
  readonly clearedInCents: Cents;
  readonly clearedOutCents: Cents;
  readonly clearedCents: Cents;
  readonly differenceCents: Cents;
  readonly clearedLineIds: readonly string[];
  /** Lines dated through the end that still wait for a match: what the difference usually is. */
  readonly waiting: readonly ReconcileLine[];
  readonly waitingCents: Cents;
  readonly canFinish: boolean;
}

/** Lines that count: after the starting balance date (when there is one) and on or before the end. */
export function inStatement(line: Pick<ReconcileLine, 'postedOn'>, endDate: string, openingDate: string | null): boolean {
  return line.postedOn <= endDate && (openingDate === null || line.postedOn > openingDate);
}

export function reconcile(input: { readonly openingCents: Cents; readonly openingDate: string | null; readonly endDate: string; readonly endBalanceCents: Cents; readonly lines: readonly ReconcileLine[] }): ReconcileFigures {
  const zero = BigInt(0);
  let clearedIn = zero;
  let clearedOut = zero;
  let waitingCents = zero;
  const cleared: string[] = [];
  const waiting: ReconcileLine[] = [];
  for (const line of input.lines) {
    if (!inStatement(line, input.endDate, input.openingDate)) continue;
    if (line.status === 'unmatched') {
      waiting.push(line);
      waitingCents += line.amountCents;
      continue;
    }
    cleared.push(line.id);
    if (line.amountCents > zero) clearedIn += line.amountCents;
    else clearedOut -= line.amountCents;
  }
  const clearedCents = input.openingCents + clearedIn - clearedOut;
  const differenceCents = input.endBalanceCents - clearedCents;
  return { openingCents: input.openingCents, clearedInCents: clearedIn, clearedOutCents: clearedOut, clearedCents, differenceCents, clearedLineIds: cleared, waiting, waitingCents, canFinish: differenceCents === zero };
}
