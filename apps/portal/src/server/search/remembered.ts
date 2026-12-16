import 'server-only';
import type { RememberedRow } from '@/lib/search/affinity';
import { pagesFor } from '@/lib/search/pages';
import { canSearch } from '@/lib/org-permissions';
import { getBillingContext } from '../billing/context';
import { portalAllows } from '../portal-permissions';
import { appUrls } from './app-urls';
import { getSearchDb, timeLimited } from './db';
import { SEARCH_SOURCES } from './run';
import type { OrgSummary } from '../orgs';

/**
 * A saved pick is a ranking hint, never evidence of current access. Resolve it against
 * today's source with the same session, scoped SQL and plan filter as a fresh search.
 * Only return the newly fetched fields. Renamed, missing and unavailable rows drop out.
 */
export async function visiblePicks(org: OrgSummary, userId: string, rows: readonly RememberedRow[]) {
  if (!rows.length || !canSearch(org.roleString)) return [];
  const db = getSearchDb();
  const appUrl = appUrls();
  const gates = new Set<string>();
  if (rows.some((row) => row.result.app === 'portal')) {
    if (await portalAllows(org, userId, 'core.invitations.create')) gates.add('invite');
    const billing = await getBillingContext();
    if (billing?.org.id === org.id && billing.session.user.id === userId && billing.access.canView)
      gates.add('billing');
  }
  const portal = pagesFor('portal', gates, (path) => path);
  const current = new Map<string, RememberedRow>();
  // Only one transaction per app at a time, with a bounded number of lookups.
  await Promise.all(
    [...new Set(rows.map((row) => row.result.app))].map(async (app) => {
      if (app !== 'portal' && !canSearch(org.roleString, app)) return;
      const candidates = rows.filter((row) => row.result.app === app).slice(0, 12);
      const pending = new Set(candidates.map((row) => row.result.href));
      for (const { result } of candidates) {
        if (!pending.has(result.href)) continue;
        const query = result.title.trim().slice(0, 120);
        if (!query) continue;
        const live =
          app === 'portal'
            ? portal
            : await timeLimited(
                db,
                SEARCH_SOURCES[app],
              )({
                db,
                orgId: org.id,
                orgSlug: org.slug,
                orgRoleRaw: org.roleString,
                userId,
                appUrl,
                query,
              }).catch(() => null);
        if (!live) break;
        for (const item of live) {
          const pick = candidates.find(
            (row) => row.result.href === item.href && row.result.kind === item.kind,
          );
          if (pick && item.app === app) {
            current.set(item.href, { result: item, stat: pick.stat });
            pending.delete(item.href);
          }
        }
        if (app === 'portal') break;
      }
    }),
  );
  return rows.flatMap((row) => current.get(row.result.href) ?? []);
}
