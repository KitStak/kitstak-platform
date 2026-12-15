import 'server-only';
import { readerUrl, scopedRead } from '@kitstak/db/workspace-reader';
import { drizzle } from 'drizzle-orm/node-postgres';
import { db, schema, type Executor } from '@/server/db';
import { currentUnitOfWork } from '@/server/db/unit-of-work';
import type { DomainContext } from './_shared';

/** A directory query must use the same client for visibility, counts and personal flags. */
export function readDirectory<T>(
  ctx: DomainContext,
  source: 'projects' | 'spaces',
  read: (executor: Executor) => Promise<T>,
) {
  // The legacy project list credential has no space privileges.
  if (source === 'spaces' && process.env.VERCEL_GIT_COMMIT_REF !== 'preview/guarded-workflows')
    return read(db);
  const url = readerUrl('pm', process.env);
  if (!url) return read(db);
  if (currentUnitOfWork()) throw new Error('Cannot leave the current transaction');
  return scopedRead('pm', ctx.orgId, url, (client) => read(drizzle(client, { schema })), ctx.userId);
}
