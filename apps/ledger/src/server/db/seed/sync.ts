/**
 * Seed step 9 (docs/ledger/SPEC.md 11 "QuickBooks: not connected"): the seed never connects an
 * accounting tool, because a connection needs someone from the shop to sign in to a real QuickBooks
 * company. This step proves the seed's books are ready for one: nothing waits in the outbox while
 * nothing is connected (the posting hook fails soft), no record carries a QuickBooks id, and the close
 * step reads "No accounting tool is connected".
 */
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';

export interface SyncSeedResult {
  readonly connected: boolean;
  readonly queued: number;
  readonly remoteIds: number;
  readonly checks: Readonly<Record<string, boolean>>;
}

export async function seedSync(owner: DomainContext): Promise<SyncSeedResult> {
  return withOrg(owner.orgId, async () => {
    const found = await db.execute<{ connected: boolean; queued: number; remote_ids: number; refs: number }>(
      sql`select exists (select 1 from ledger.sync_connections where org_id = ${owner.orgId}::uuid and status <> 'disconnected') as connected,
                 (select count(*)::int from ledger.sync_queue where org_id = ${owner.orgId}::uuid) as queued,
                 (select count(*)::int from ledger.sync_objects where org_id = ${owner.orgId}::uuid) as remote_ids,
                 (select count(*)::int from ledger.customer_profiles where org_id = ${owner.orgId}::uuid and external_refs ? 'qbo_customer_id') as refs`,
    );
    const row = found.rows[0]!;
    return {
      connected: row.connected,
      queued: row.queued,
      remoteIds: row.remote_ids,
      checks: {
        notConnected: !row.connected,
        outboxEmpty: row.queued === 0,
        noRemoteIds: row.remote_ids === 0 && row.refs === 0,
      },
    };
  });
}
