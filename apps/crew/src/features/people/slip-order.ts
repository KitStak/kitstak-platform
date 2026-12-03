import type { PinSlip } from '@/server/domain/people';

/** Slips in the order a supervisor hands them out: by number as people count (T-2 before T-10), then name. */
export function slipOrder(slips: readonly PinSlip[]): PinSlip[] {
  const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
  return [...slips].sort((a, b) => natural(a.number, b.number) || natural(a.name, b.name));
}
