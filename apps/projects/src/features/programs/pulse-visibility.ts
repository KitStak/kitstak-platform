import type { ProgramPulseDTO } from '@/lib/hooks/use-programs';
import type { PulseParityDTO } from '@/lib/program-types';

/** Summary and detail refresh independently. Cached amounts must satisfy both responses. */
export function pulseVisibility(
  parity: PulseParityDTO | null | undefined,
  detail: { data?: ProgramPulseDTO; isError: boolean },
  summaryFailed: boolean,
) {
  const pulse = detail.data;
  const readable = !summaryFailed && !detail.isError && parity?.available && pulse?.available;
  const sameJob = Boolean(parity?.job && parity.job.id === pulse?.job?.id);
  const money = Boolean(readable && sameJob && !parity?.moneyHidden && pulse?.moneyHidden === false);
  // Some readers can see job money but cannot inspect sync gaps or amounts.
  const check =
    money && parity?.state !== 'hidden' && parity?.projectsCents != null && parity.pulseCents != null;
  // Related jobs can exist without a primary job. Their own report still redacts each amount.
  const relatedJobs =
    !summaryFailed && !detail.isError && parity?.available !== false && pulse?.available !== false;
  const relatedMoney = parity?.job ? money : relatedJobs && !parity?.moneyHidden && !pulse?.moneyHidden;
  return { money, check, relatedJobs, relatedMoney };
}
