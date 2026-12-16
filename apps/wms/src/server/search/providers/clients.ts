/**
 * Search provider "clients" (Clients). Matches client code and name inside the caller's
 * client scope; M11 may replace it with a repository-backed provider.
 */
import { master, customerJoin, displayName } from '@/server/repositories/customer-label';
import { and, inArray, or, type SQL } from 'drizzle-orm';
import { asc } from '@/server/db/order';
import { clients } from '@/server/db/schema';
import { COUNT_ALL, containsText, matchRank } from '../match';
import { hitRank, listSearchHref, type SearchContext, type SearchProvider } from '../types';

/** null when the caller can see no clients at all. */
function where({ auth, q }: Pick<SearchContext, 'auth' | 'q'>): SQL | null {
  const scope = auth.scope.clientIds;
  if (scope !== 'all' && scope.length === 0) return null;
  const parts: SQL[] = [or(containsText(clients.code, q), containsText(displayName, q)) as SQL];
  if (scope !== 'all') parts.push(inArray(clients.id, [...scope]));
  return and(...parts) as SQL;
}

export const provider: SearchProvider = {
  key: 'clients',
  label: 'Clients',
  singular: 'Client',
  owner: 'foundation',
  configured: true,
  permission: 'settings.clients.view',
  seeAllHref: (q) => listSearchHref('/clients', q),
  count: async (ctx) => {
    const w = where(ctx);
    return w
      ? ((
          await ctx.db
            .select({ n: COUNT_ALL })
            .from(clients)
            .leftJoin(master, customerJoin())
            .where(w)
            .limit(1)
        )[0]?.n ?? 0)
      : 0;
  },
  search: async (ctx) => {
    const w = where(ctx);
    if (!w) return [];
    return (
      await ctx.db
        .select({ id: clients.id, code: clients.code, name: displayName })
        .from(clients)
        .leftJoin(master, customerJoin())
        .where(w)
        .orderBy(matchRank(displayName, ctx.q), asc(displayName))
        .limit(ctx.limit)
    ).map((c) => ({
      id: c.id,
      title: c.name,
      subtitle: c.code,
      href: `/clients/${c.id}`,
      rank: hitRank(ctx.q, [c.code, c.name]),
    }));
  },
};
