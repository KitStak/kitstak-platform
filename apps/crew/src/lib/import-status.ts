/** How long a file may sit half sent before Crew calls it stopped (pure, server and client). */
export const STALE_SEND_MINUTES = 10;

/**
 * The state an import shows: a batch left `uploading` (its page closed mid send) with no new rows for
 * STALE_SEND_MINUTES shows as `stopped`, so it never reads "Sending" forever. It can be checked with
 * the rows that arrived, sent again, or discarded.
 */
export function shownBatchStatus(status: string, updatedAt: Date, now: Date = new Date()): string {
  if (status !== 'uploading') return status;
  return now.getTime() - updatedAt.getTime() >= STALE_SEND_MINUTES * 60_000 ? 'stopped' : status;
}
