import { formatIsoDate } from '@/lib/dates';

/**
 * What a temp agency bill says about its hours in a workspace without Crew: the billed hours and
 * their week, nothing more. There is nothing to compare with, and the screen does not ask for
 * Crew (UX-08). Null when the bill carries no hours, so the row is left out. PURE.
 */
export function billedHoursLine(bill: {
  readonly billedHours: string | null;
  readonly agencyWeekStart: string | null;
}): string | null {
  if (!bill.billedHours) return null;
  const week = bill.agencyWeekStart ? ` for the week of ${formatIsoDate(bill.agencyWeekStart)}` : '';
  return `Billed ${bill.billedHours} hours${week}.`;
}
