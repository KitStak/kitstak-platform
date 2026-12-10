/**
 * Candidates for completing the home page box (lib/search/completion.ts), read from core.search_log.
 *
 * The person's own past searches come first. Only when they have none that fits, searches that at
 * least `ORG_MIN_PEOPLE` different people in the organization ran are offered: one person's search
 * is never shown to a teammate. Searches that found nothing are left out, so a typo is not offered.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { MIN_COMPLETION_LENGTH, pickCompletion, type CompletionCandidate } from '@/lib/search/completion';
import type { Database } from '@/server/db';
import { RETENTION_DAYS } from '@/server/search/picks';

/** A search shared by this many people is common to the organization, not anyone's own. */
export const ORG_MIN_PEOPLE = 3;
const CANDIDATES = 5;

type Row = { query: string; uses: number | string; last_used_at: Date | string } & Record<string, unknown>;

function toCandidates(rows: readonly Row[]): readonly CompletionCandidate[] {
  return rows.map((row) => ({
    query: row.query,
    uses: Number(row.uses),
    lastUsedAt: new Date(row.last_used_at),
  }));
}

/** The completion for `query`, from this person's searches, else the organization's common ones. */
export async function loadCompletion(
  db: Database,
  orgId: string,
  userId: string,
  query: string,
): Promise<string | null> {
  const typed = query.toLowerCase();
  if (typed.length < MIN_COMPLETION_LENGTH) return null;
  const fits = sql`org_id = ${orgId}::uuid
    and left(lower(query), ${typed.length}) = ${typed}
    and char_length(query) > ${typed.length}
    and result_count > 0
    and created_at > now() - make_interval(days => ${RETENTION_DAYS})`;

  const own = await db.execute<Row>(sql`
    select lower(query) as query, count(*) as uses, max(created_at) as last_used_at from core.search_log
    where ${fits} and user_id = ${userId}::uuid
    group by lower(query) order by uses desc, last_used_at desc limit ${CANDIDATES}`);
  const mine = pickCompletion(query, toCandidates(own.rows));
  if (mine !== null) return mine;

  const common = await db.execute<Row>(sql`
    select lower(query) as query, count(*) as uses, max(created_at) as last_used_at from core.search_log
    where ${fits}
    group by lower(query) having count(distinct user_id) >= ${ORG_MIN_PEOPLE}
    order by uses desc, last_used_at desc limit ${CANDIDATES}`);
  return pickCompletion(query, toCandidates(common.rows));
}
