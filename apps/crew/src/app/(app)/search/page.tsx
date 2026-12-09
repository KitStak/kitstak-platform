import type { Metadata } from 'next';
import Link from 'next/link';
import { Search, UserRound } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import { Badge } from '@/components/ui';
import { NAV_ICONS } from '@/features/shell/nav-icons';
import { PAGE_ICONS } from '@/features/phase/page-icons';
import { navFor } from '@/lib/nav';
import { CREW_PAGES } from '@/lib/pages';
import { routes } from '@/lib/routes';
import { KIND_LABELS, STATUS_LABELS, STATUS_TONE } from '@/features/people/labels';
import { findPeople, PEOPLE_SEARCH_LIMIT, type PersonHitDto } from '@/server/domain/people-search';
import { canCrew } from '@/lib/permissions';
import { pageFor } from '@/server/page';

export const metadata: Metadata = { title: 'Search' };

const matches = (q: string, ...texts: readonly string[]): boolean =>
  q === '' || texts.some((text) => text.toLowerCase().includes(q));

/** `/search` (SPEC 6.1): people by name or number, and every page the person may open, filtered by `?q=`. */
export default async function SearchPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const q = (typeof params.q === 'string' ? params.q : '').trim().toLowerCase();
  const { access, locked, ctx } = await pageFor(q ? `/search?q=${encodeURIComponent(q)}` : '/search');
  if (locked) return null;
  const found: PersonHitDto[] = q && canCrew(access.role, 'crew:read') ? await findPeople(ctx, q) : [];
  const nav = navFor(access.role).filter((entry) =>
    matches(q, entry.label, entry.description, ...entry.keywords),
  );
  const pages = CREW_PAGES.filter(
    (page) =>
      !page.path.includes('[') &&
      page.needs !== 'self' &&
      canCrew(access.role, page.needs) &&
      !nav.some((entry) => entry.href === page.path) &&
      matches(q, page.title, page.why),
  );
  return (
    <Page
      title="Search"
      subtitle="Find a person by name or number, or any Crew page you can open. Press Ctrl K anywhere to jump straight there."
    >
      <form
        action="/search"
        className="mb-4 flex max-w-xl items-center gap-2 rounded-md border border-border-input bg-panel px-3"
      >
        <Search aria-hidden className="size-4 text-icon" />
        <label htmlFor="search-q" className="sr-only">
          Search people and pages
        </label>
        <input
          id="search-q"
          name="q"
          defaultValue={q}
          placeholder="Name, number or page"
          className="h-10 min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-placeholder"
        />
      </form>
      {found.length > 0 ? (
        <Panel
          title={found.length >= PEOPLE_SEARCH_LIMIT ? `People (first ${PEOPLE_SEARCH_LIMIT})` : 'People'}
          bodyClassName="p-0"
          className="mb-4"
        >
          <ul className="divide-y divide-border-subtle" data-testid="search-people">
            {found.map((hit) => (
              <li key={hit.id}>
                <Link
                  href={routes.person(hit.id)}
                  className="flex items-center gap-3 px-4 py-3 hover:bg-hover"
                  data-testid="search-person"
                >
                  <UserRound aria-hidden className="size-4 text-icon" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm font-medium text-fg">{hit.name}</span>
                    <span className="truncate text-sm text-fg-muted">
                      {[
                        hit.number,
                        KIND_LABELS[hit.kind] ?? hit.kind,
                        hit.siteName,
                        hit.agencyName ? `from ${hit.agencyName}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  {hit.status !== 'active' ? (
                    <Badge tone={STATUS_TONE[hit.status] ?? 'neutral'}>
                      {STATUS_LABELS[hit.status] ?? hit.status}
                    </Badge>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
      {nav.length === 0 && pages.length === 0 ? (
        found.length > 0 ? null : (
          <Panel>
            <Teach
              icon={Search}
              title="Nothing matches that"
              why="Try part of a first or last name, a Crew number, or a page name like Schedule."
              size="sm"
            />
          </Panel>
        )
      ) : (
        <Panel title={found.length > 0 ? 'Pages' : undefined} bodyClassName="p-0">
          <ul className="divide-y divide-border-subtle" data-testid="search-results">
            {nav.map((entry) => {
              const Icon = NAV_ICONS[entry.id];
              return (
                <li key={entry.id}>
                  <Link href={entry.href} className="flex items-center gap-3 px-4 py-3 hover:bg-hover">
                    <Icon aria-hidden className="size-4 text-icon" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-sm font-medium text-fg">{entry.label}</span>
                      <span className="truncate text-sm text-fg-muted">{entry.description}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
            {pages.map((page) => {
              const Icon = PAGE_ICONS[page.icon];
              return (
                <li key={page.id}>
                  <Link href={page.path} className="flex items-center gap-3 px-4 py-3 hover:bg-hover">
                    <Icon aria-hidden className="size-4 text-icon" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-sm font-medium text-fg">{page.title}</span>
                      <span className="truncate text-sm text-fg-muted">{page.why}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Panel>
      )}
    </Page>
  );
}
