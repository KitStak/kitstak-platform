/**
 * Replenish now (F-24): the result shape of `POST /api/replenishment/run` and the toast line the
 * Locations screens show for it. Shared by the server and the client. PURE.
 */

export const NOT_A_PICK_FACE = 'Not a pick face. Set a product min and max on this location first.';
export const NOTHING_NEEDED = 'Nothing to replenish. Every product here is at or above its min.';

export interface ReplenishLocationOutcome {
  readonly locationId: string;
  readonly code: string;
  readonly taskCount: number;
  /** Why no task was made for this location (or for some of its products). Empty when all went well. */
  readonly reasons: readonly string[];
}

export interface ReplenishNowResult {
  readonly jobId: string | null;
  readonly jobCode: string | null;
  readonly jobTypeCode: string;
  readonly taskCount: number;
  readonly locations: readonly ReplenishLocationOutcome[];
}

const tasks = (n: number) => `${n} replenishment ${n === 1 ? 'task' : 'tasks'}`;

/** Toast title and line: "3 replenishment tasks in job J-0012 · P01, P02 · 1 skipped (P03: ...)". */
export function replenishNowSummary(result: ReplenishNowResult): {
  readonly title: string;
  readonly message: string;
} {
  const made = result.locations.filter((l) => l.taskCount > 0);
  const none = result.locations.filter((l) => l.taskCount === 0);
  // Skipped faces grouped by reason: "A-01-01-1, A-01-01-2: Nothing to replenish. ..." (at most 3 codes each).
  const byReason = new Map<string, string[]>();
  for (const l of none) {
    const reason = l.reasons[0] ?? NOTHING_NEEDED;
    byReason.set(reason, [...(byReason.get(reason) ?? []), l.code]);
  }
  const codes = (list: readonly string[]) =>
    list.length > 3 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more` : list.join(', ');
  const skipped =
    none.length > 0
      ? [
          `${none.length} skipped`,
          ...[...byReason].map(([reason, list]) => `${codes(list)}: ${reason}`),
        ].join(' · ')
      : '';
  if (result.taskCount === 0) return { title: 'No replenishment needed', message: skipped };
  const job = result.jobCode ? ` in job ${result.jobCode}` : '';
  return {
    title: 'Replenishment started',
    message: [`${tasks(result.taskCount)}${job}`, made.map((l) => l.code).join(', '), skipped]
      .filter(Boolean)
      .join(' · '),
  };
}
