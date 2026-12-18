import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { rows, type DomainContext } from './_shared';

export const LEASE_MINUTES = 5;

/** A batch boundary and timer may coincide. Serialize them and join any pending renewal before settlement. */
export const withSyncHeartbeat = scoped(async function withSyncHeartbeat(
  ctx: DomainContext,
  source: string,
  lease: { until: string },
  work: (renew: () => Promise<void>) => Promise<void>,
  renewNotes?: () => Promise<void>,
): Promise<void> {
  // A delivery may run several batches in one transaction. now() is frozen at its start.
  const refresh = async () => {
    const [renewed] = await rows<{ lease_until: string }>(
      db,
      sql`UPDATE pulse.sync_state SET locked_until = clock_timestamp() + make_interval(mins => ${LEASE_MINUTES}), updated_at = clock_timestamp()
           WHERE org_id = ${ctx.orgId} AND source = ${source} AND locked_until = ${lease.until}::timestamptz
             AND locked_until > clock_timestamp() RETURNING locked_until::text AS lease_until`,
    );
    if (!renewed) throw new Error('Sync lease expired.');
    lease.until = renewed.lease_until;
    await renewNotes?.();
  };
  if (!renewNotes) return work(refresh);
  let pending: Promise<void> | undefined;
  let failed = false;
  const renew = () => {
    pending ??= refresh().finally(() => {
      pending = undefined;
    });
    return pending;
  };
  const timer = setInterval(() => {
    if (!failed)
      void renew().catch(() => {
        failed = true;
      });
  }, 60_000);
  try {
    await work(renew);
  } finally {
    clearInterval(timer);
    await pending;
  }
  if (failed) throw new Error('Sync heartbeat failed.');
});
