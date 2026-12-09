/**
 * The answer to a profit question as one sentence. A fixed template filled with the numbers the
 * approved query returned: no model writes it, so it can only say what the numbers say.
 */
import { formatCents, formatMarginBp } from '@kitstak/pulse-bridge/format';
import { formatPeriod, type Period } from './period';

export interface ProfitFigures {
  /** The customer's name. null: the whole company. */
  readonly subject: string | null;
  readonly period: Period;
  readonly revenueCents: number;
  readonly costCents: number;
  readonly profitCents: number;
  readonly marginBp: number | null;
}

/** Whole dollars: "$12,346". */
export function moneyText(cents: number): string {
  return formatCents(cents);
}

/** "27.4%", or "n/a" when there is no revenue to measure against. */
export function marginText(marginBp: number | null): string {
  return marginBp === null ? 'n/a' : formatMarginBp(marginBp);
}

/** "from Jul 1 to Sep 30, 2026", or "on Dec 2, 2026" for one day. */
function when(period: Period): string {
  return `${period.from === period.to ? 'on' : 'from'} ${formatPeriod(period)}`;
}

export function profitSentence(figures: ProfitFigures): string {
  const { subject, period, revenueCents, costCents, profitCents, marginBp } = figures;
  const who = subject ?? 'You';
  if (revenueCents === 0 && costCents === 0)
    return `Nothing is logged in Pulse${subject ? ` for ${subject}` : ''} ${when(period)}.`;
  if (revenueCents <= 0) return `${who} had ${moneyText(costCents)} of cost and no revenue ${when(period)}.`;
  const result =
    profitCents < 0 ? `lost ${moneyText(-profitCents)}` : `made ${moneyText(profitCents)} profit`;
  const margin = marginBp === null ? '' : `, a ${marginText(marginBp)} margin,`;
  return `${who} ${result} on ${moneyText(revenueCents)} revenue${margin} ${when(period)}.`;
}
