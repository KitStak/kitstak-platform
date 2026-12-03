/** Plain words for bank amounts (pure, safe in client components). */
import { formatCents } from '@/lib/money';

/** "Money in" or "Money out" for a line: status is never color only. */
export function directionWords(amountCents: string | bigint): string {
  return BigInt(amountCents) > BigInt(0) ? 'Money in' : 'Money out';
}

/** A line's amount without its sign, with the direction in words: "Money out $45.00". */
export function lineAmount(amountCents: string | bigint): string {
  const cents = BigInt(amountCents);
  return formatCents(cents < BigInt(0) ? -cents : cents);
}

/** A line's amount with its sign, as every bank list shows it: "+$6,108.00" in, "-$185.00" out. */
export function signedLineAmount(amountCents: string | bigint): string {
  return `${BigInt(amountCents) > BigInt(0) ? '+' : '-'}${lineAmount(amountCents)}`;
}

/** What a Ledger balance means: a card below zero is what you owe on it. */
export function balanceWords(kind: 'bank' | 'card', balanceCents: string): string {
  const cents = BigInt(balanceCents);
  if (kind === 'card')
    return cents < BigInt(0)
      ? `You owe ${formatCents(-cents)} on this card`
      : cents === BigInt(0)
        ? 'Nothing owed on this card'
        : 'The card owes you this';
  return cents < BigInt(0) ? 'Below zero in Ledger' : 'Cash in Ledger';
}
