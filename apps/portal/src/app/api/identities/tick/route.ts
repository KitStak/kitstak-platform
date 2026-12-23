import { reconcileWorkspaceSignals } from './signal-access';
import { bindOrg, runRequest } from '@kitstak/db/request-pool';
import { isPreviewTarget } from './preview-target';
import {
  consumeFeeds,
  expireQuotesSql,
  expireBillsSql,
  expireRecoveriesSql,
  expireParkedSql,
} from '@kitstak/db/delivery-operations';
import { completeProgramCustomers } from '@kitstak/db/program-customers';
import { portalErrorResponse } from '@/server/api-error';
import { getPool } from '@/server/db';
import { inboxes } from '@/server/delivery-retry';
import { env } from '@/server/env';
import { authorizeTick } from '../../billing/jobs/tick/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  const auth = authorizeTick({
    cronSecret: env.CRON_SECRET,
    nodeEnv: 'production',
    authorization: request.headers.get('authorization'),
  });
  const headers = { 'Cache-Control': 'no-store' };
  if (!auth.ok) return portalErrorResponse(auth.status);
  if (process.env.VERCEL_ENV === 'preview' && !isPreviewTarget(env.DATABASE_URL)) {
    return portalErrorResponse(503, 'This Preview does not point at the Preview database.', {
      code: 'preview_target_mismatch',
    });
  }
  const restricted = new URL(env.DATABASE_URL).username.split('.')[0] === 'kitstak_portal';
  const pool = getPool();
  // Keep the queue untouched until Core has installed the owner index and
  // projection guards. An older graph function alone does not enforce uniqueness.
  const graph = await pool.query<{ ready: boolean }>(`select
    to_regclass('core.link_owners') is not null and
    to_regprocedure('core.link_graph(uuid)') is not null and
    to_regprocedure('core.prune_dead_links(uuid)') is not null and
    to_regprocedure('core.reject_link_truncate()') is not null as ready`);
  if (graph.rows[0]?.ready !== true) {
    return portalErrorResponse(503, 'The link graph is not installed yet. Nothing was processed.', {
      code: 'link_graph_unavailable',
    });
  }
  let linksRemoved = 0,
    programsLinked = 0,
    added = 0,
    failed = 0,
    processed = 0;
  let retentionFailures = 0;
  const expired = { bills: 0, quotes: 0, recoveries: 0 };
  let parkedClosed = 0,
    parkedFailures = 0;
  const until = Date.now() + 40000;
  // A failed tenant goes to the end of the queue. A retry never changes a verified binding.
  const batch = await pool.query<{ id: string }>(
    restricted
      ? 'select id from core.identity_workspaces()'
      : `select o.id from core.organization o
 left join core.identity_sync_runs r on r.org_id=o.id
 order by r.attempted_at nulls first,o.id limit 100`,
  );
  for (const { id } of batch.rows) {
    if (Date.now() >= until) break;
    await runRequest(async () => {
      bindOrg(id);
      // A conflicting dependency rolls back the entire org. Never publish a partial identity graph.
      let client: import('pg').PoolClient | undefined;
      let discard = false;
      try {
        await pool.query(
          `insert into core.identity_sync_runs(org_id,attempted_at) values($1,now())
 on conflict(org_id) do update set attempted_at=excluded.attempted_at`,
          [id],
        );
        client = await pool.connect();
        await client.query('begin isolation level repeatable read');
        await client.query("set local statement_timeout='10s'");
        await client.query("set local lock_timeout='2s'");
        const result = await client.query<{ n: number }>('select core.reconcile_identities($1::uuid) n', [
          id,
        ]);
        await client.query('select core.complete_extension_links($1::uuid)', [id]);
        const pruned = await client.query<{ removed: number }>(
          restricted
            ? 'select core.prune_workspace_links($1::uuid) removed'
            : 'select core.prune_dead_links($1::uuid) removed',
          [id],
        );
        const linked = await completeProgramCustomers(client, id);
        await consumeFeeds(client, id);
        await reconcileWorkspaceSignals(client, id);
        await client.query('update core.identity_sync_runs set succeeded_at=now() where org_id=$1', [id]);
        await client.query('commit');
        added += result.rows[0]!.n;
        linksRemoved += pruned.rows[0]!.removed;
        programsLinked += linked;
        processed++;
        if (process.env.KITSTAK_BILL_RETENTION === '1' && Date.now() < until) {
          try {
            await client.query('begin');
            await client.query("set local statement_timeout='3s'");
            await client.query("set local lock_timeout='1s'");
            const bills = await client.query(expireBillsSql, [id]);
            const quotes =
              process.env.KITSTAK_QUOTE_RETENTION === '1' ? await client.query(expireQuotesSql, [id]) : null;
            const recoveries = await client.query(expireRecoveriesSql, [id]);
            await client.query('commit');
            expired.bills += bills.rowCount ?? 0;
            expired.quotes += quotes?.rowCount ?? 0;
            expired.recoveries += recoveries.rowCount ?? 0;
          } catch {
            retentionFailures++;
            try {
              await client.query('rollback');
            } catch {
              discard = true;
            }
          }
        }
        // The 30 day limit on parked deliveries (D9). Off until the owner turns it on. Each table
        // closes in its own transaction, so one that fails does not hold back the others.
        if (process.env.KITSTAK_PARKED_LIMIT === '1') {
          const tenant = client;
          const closes = [
            async () => (await tenant.query(expireParkedSql, [id])).rowCount ?? 0,
            ...inboxes.map((inbox) => () => inbox.expire(tenant, id)),
          ];
          for (const close of closes) {
            if (discard || Date.now() >= until) break;
            try {
              await client.query('begin');
              await client.query("set local statement_timeout='3s'");
              await client.query("set local lock_timeout='1s'");
              const closed = await close();
              await client.query('commit');
              parkedClosed += closed;
            } catch {
              parkedFailures++;
              try {
                await client.query('rollback');
              } catch {
                discard = true;
              }
            }
          }
        }
      } catch (error) {
        failed++;
        const code =
          error &&
          typeof error === 'object' &&
          'code' in error &&
          typeof error.code === 'string' &&
          /^[A-Z0-9]{5}$/.test(error.code)
            ? error.code
            : 'unknown';
        console.error('[portal] Identity reconciliation failed', { organization: id, code });
        try {
          await client?.query('rollback');
        } catch {
          discard = true;
        }
      } finally {
        client?.release(discard);
      }
    })();
  }
  return Response.json(
    {
      ok: failed === 0 && !retentionFailures && !parkedFailures,
      processed,
      failed,
      added,
      programsLinked,
      linksRemoved,
      ...(process.env.KITSTAK_BILL_RETENTION === '1' ? { expired } : {}),
      ...(retentionFailures ? { retentionFailures } : {}),
      ...(process.env.KITSTAK_PARKED_LIMIT === '1' ? { parkedClosed } : {}),
      ...(parkedFailures ? { parkedFailures } : {}),
    },
    { status: failed || retentionFailures || parkedFailures ? 500 : 200, headers },
  );
}
