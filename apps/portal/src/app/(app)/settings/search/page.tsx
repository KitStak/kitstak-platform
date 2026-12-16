import { visiblePicks } from '@/server/search/remembered';
import type { Metadata } from 'next';
import { Card, Eyebrow, Notice } from '@/components/ui';
import { whereLabel } from '@/lib/search/labels';
import { db } from '@/server/db';
import { getOrgPlan } from '@/server/entitlements';
import { resolveActiveOrg } from '@/server/orgs';
import { RETENTION_DAYS, rememberedRows } from '@/server/search/picks';
import { requirePageSession } from '@/server/session';
import { ClearHistoryButton } from './clear-history-button';

export const metadata: Metadata = { title: 'Search history' };

/** Rows listed on the page: the last ones opened. The ranking reads the same rows. */
const ROWS_SHOWN = 50;

const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/**
 * Settings, Search history (docs/search/MASTER-SEARCH-PLAN.md, personal ranking): what the home page
 * search remembers about the person in the session, and the one button that deletes all of it. It
 * is theirs only: no teammate, owner or admin can see it.
 */
export default async function SearchHistoryPage() {
  const session = await requirePageSession('/settings/search');
  const org = await resolveActiveOrg(session);
  const rows = org
    ? await visiblePicks(
        org,
        session.user.id,
        await rememberedRows(db, {
          orgId: org.id,
          userId: session.user.id,
          entitled: (await getOrgPlan(org.id)).modules
            .filter((state) => state.entitled)
            .map((state) => state.module),
          limit: ROWS_SHOWN,
        }),
      )
    : [];

  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6" data-testid="search-history-page">
      <header>
        <h1 className="text-2xl font-semibold tracking-[-0.02em] text-fg">Search history</h1>
        <p className="mt-1 text-md text-fg-secondary">
          The home page search puts what you open often at the top and lists it when the box is empty. Only
          you can see this. Anything you have not opened for {RETENTION_DAYS} days is deleted.
        </p>
      </header>

      <Card className="p-5 sm:p-6">
        <Eyebrow>What you opened{org ? ` in ${org.name}` : ''}</Eyebrow>
        {rows.length === 0 ? (
          <p className="mt-3 text-sm text-fg-secondary" data-testid="search-history-empty">
            Nothing yet. Records you open from the home page search show up here.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-border-subtle" data-testid="search-history-list">
            {rows.map(({ result, stat }) => (
              <li key={result.href} className="flex items-center gap-3 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-fg">{result.title}</span>
                  <span className="block truncate text-xs text-fg-secondary">{whereLabel(result)}</span>
                </span>
                <span className="shrink-0 text-right text-xs text-fg-muted">
                  {stat.pickCount === 1 ? 'Opened once' : `Opened ${stat.pickCount} times`}
                  <span className="block">Last {DATE.format(stat.lastPickedAt)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="p-5 sm:p-6">
        <Eyebrow>Clear it</Eyebrow>
        <p className="mt-3 mb-4 text-sm text-fg-secondary">
          Deletes what you opened, what you searched for and the questions you asked, in every organization
          you belong to. The search goes back to ranking by the text alone.
        </p>
        <ClearHistoryButton />
      </Card>

      {!org ? <Notice tone="info">Join an organization to use the search.</Notice> : null}
    </div>
  );
}
