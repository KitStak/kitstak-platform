/**
 * Reconcile to a statement (docs/ledger/SPEC.md 4.9). Two checks, both must be exactly $0.00 to finish:
 *
 * 1. Cleared: the starting balance (the last finished reconciliation's ending balance, or the
 *    account's starting balance) plus every line in this statement already dealt with (matched to a
 *    Ledger record, or marked not ours because the bank made it and it is on the statement all the
 *    same), against the statement's ending balance.
 * 2. Books vs bank: the account's balance in the books on the end date, less the Ledger records not
 *    cleared yet (checks not cashed, deposits not in the bank yet), plus the bank errors marked not
 *    ours, against the statement's ending balance. This is what ties the bank to the books: a month
 *    can not finish while the books and the bank disagree, even when every line is matched.
 * Pure.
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
  /** The books side, when the caller gave it (the domain always does). */
  readonly books: BooksFigures | null;
  readonly canFinish: boolean;
}

/** What the books say, for the books vs bank check. */
export interface BooksInput {
  /** The account's balance in the books on the end date (debits less credits; a card owes, so it is below 0). */
  readonly bookEndCents: Cents;
  /** Ledger records on this account after the starting balance date, through the end, not matched to a bank line yet. */
  readonly unclearedInCents: Cents;
  /** As above, money out (a positive number). */
  readonly unclearedOutCents: Cents;
  /** Bank lines marked not ours (bank errors), after the starting balance date through the end. */
  readonly notOursCents: Cents;
}

export interface BooksFigures extends BooksInput {
  /** The books as the bank should show them: book balance less what has not cleared, plus bank errors. */
  readonly adjustedCents: Cents;
  readonly differenceCents: Cents;
}

/** The books vs bank check alone. */
export function booksVsBank(books: BooksInput, endBalanceCents: Cents): BooksFigures {
  const adjustedCents =
    books.bookEndCents - books.unclearedInCents + books.unclearedOutCents + books.notOursCents;
  return { ...books, adjustedCents, differenceCents: endBalanceCents - adjustedCents };
}

/** Lines that count: after the starting balance date (when there is one) and on or before the end. */
export function inStatement(
  line: Pick<ReconcileLine, 'postedOn'>,
  endDate: string,
  openingDate: string | null,
): boolean {
  return line.postedOn <= endDate && (openingDate === null || line.postedOn > openingDate);
}

export function reconcile(input: {
  readonly openingCents: Cents;
  readonly openingDate: string | null;
  readonly endDate: string;
  readonly endBalanceCents: Cents;
  readonly lines: readonly ReconcileLine[];
  readonly books?: BooksInput | null;
}): ReconcileFigures {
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
  const books = input.books ? booksVsBank(input.books, input.endBalanceCents) : null;
  const canFinish = differenceCents === zero && (books === null || books.differenceCents === zero);
  return {
    openingCents: input.openingCents,
    clearedInCents: clearedIn,
    clearedOutCents: clearedOut,
    clearedCents,
    differenceCents,
    clearedLineIds: cleared,
    waiting,
    waitingCents,
    books,
    canFinish,
  };
}
