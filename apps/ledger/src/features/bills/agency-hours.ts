import { formatIsoDate } from '@/lib/dates';

/**
 * The hint under "Week the hours are for" in the bill editor. It speaks of the check against Crew only
 * where Crew can be read (UX-08). PURE.
 */
export function agencyWeekHint(crewConnected: boolean): string {
  return crewConnected
    ? 'Ledger checks the billed hours against Crew for this week.'
    : 'The week the agency billed for, as printed on the bill.';
}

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
