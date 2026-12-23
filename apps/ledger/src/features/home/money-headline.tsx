/**
 * The sentence at the top of Money home (docs/ledger/SPEC.md 6): what customers owe, and what you owe
 * for a person who may read bills. `youOweCents` is null for anyone else (`moneyHeadline` never reads
 * it for them), and then the sentence stops after the customers (DYN-14).
 */
import { formatCents } from '@/lib/money';

export function homeSubtitle(seesBills: boolean): string {
  return seesBills
    ? 'What customers owe you, what you owe, and what needs you.'
    : 'What customers owe you, and what needs you.';
}

export function MoneyHeadlineText({
  aging,
  youOweCents,
  dueSoonCents,
}: {
  readonly aging: {
    readonly openCents: string;
    readonly creditsCents: string;
    readonly totalCents: string;
    readonly pastDueCents: string;
  };
  readonly youOweCents: string | null;
  readonly dueSoonCents: string | null;
}) {
  return (
    <p className="text-lg text-fg" data-testid="money-headline">
      Customers owe you <strong className="tabular-nums">{formatCents(aging.openCents)}</strong> on open
      invoices.{' '}
      {BigInt(aging.creditsCents) > BigInt(0) ? (
        <>
          They also have <strong className="tabular-nums">{formatCents(aging.creditsCents)}</strong> in
          credits not used yet, so after credits it is{' '}
          <strong className="tabular-nums">{formatCents(aging.totalCents)}</strong>, the number Collections
          shows.{' '}
        </>
      ) : null}
      {BigInt(aging.pastDueCents) > BigInt(0) ? (
        <>
          <strong className="text-warning-text tabular-nums">{formatCents(aging.pastDueCents)}</strong> of it
          is past due.{' '}
        </>
      ) : null}
      {youOweCents !== null ? (
        <>
          You owe <strong className="tabular-nums">{formatCents(youOweCents)}</strong> in bills dated through
          today
          {dueSoonCents && BigInt(dueSoonCents) > BigInt(0) ? (
            <>
              , <strong className="tabular-nums">{formatCents(dueSoonCents)}</strong> due in the next 7 days
            </>
          ) : null}
          .
        </>
      ) : null}
    </p>
  );
}
