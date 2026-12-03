import { formatDate } from '@/lib/dates';
import type { AgencyDetail } from '@/server/domain/agencies';


/** "14 active people. 176.68 approved hours, week of Nov 22, 2026." Uses the week Ledger checks bills against. */
export function agencySubtitle(detail: Pick<AgencyDetail, 'agency' | 'lastApproved'>): string {
  const count = detail.agency.activePeople;
  const people = `${count} active ${count === 1 ? 'person' : 'people'}.`;
  if (!detail.lastApproved) return `${people} No approved hours yet.`;
  return `${people} ${detail.lastApproved.hours} approved hours, week of ${formatDate(detail.lastApproved.weekStart)}.`;
}
