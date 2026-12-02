'use client';
import { useId, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Plus, Search } from 'lucide-react';
import { AppIcon, type AppIconId } from '@kitstak/ui/app-icon';
import { LogoMark } from '@kitstak/ui/logo';
import { filterApps, type SearchableApp } from '@/lib/app-search';
import { cn } from '@/components/ui';
import { SearchHint } from './search-hint';

/**
 * One quiet line about the plan state of an app: days left in a free trial, a payment that is past
 * due (the app still opens), or view only. The page writes the words from the plan.
 */
export interface LauncherPlanNote {
  readonly text: string;
  readonly tone: 'muted' | 'warning' | 'danger';
}

export interface LauncherApp extends SearchableApp {
  readonly href: string;
  /** null: the app is on and there is nothing to say. */
  readonly planNote: LauncherPlanNote | null;
}

/** A pill under the search box: a one click way to a common Portal task. */
export interface LauncherAction {
  readonly id: string;
  readonly label: string;
  readonly href: string;
}

/** The last tile in the row: a (+) that leads to adding more apps. */
export interface LauncherShortcut {
  readonly label: string;
  readonly href: string;
}

const NOTE_TONE: Readonly<Record<LauncherPlanNote['tone'], string>> = {
  muted: 'text-fg-muted',
  warning: 'font-medium text-warning-text',
  danger: 'font-medium text-danger-text',
};

const DOT_TONE: Readonly<Record<LauncherPlanNote['tone'], string>> = {
  muted: 'bg-fg-muted',
  warning: 'bg-warning-text',
  danger: 'bg-danger-text',
};

const TILE_CLASS = cn(
  'group flex w-[104px] flex-col items-center gap-2.5 rounded-2xl px-1 py-3 text-center',
  'transition-colors duration-[var(--duration-fast)] ease-out hover:bg-hover',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
);

/** The round icon well every tile shares. */
function IconWell({ icon, dot }: { readonly icon: AppIconId | 'add'; readonly dot?: LauncherPlanNote['tone'] }) {
  return (
    <span
      className={cn(
        'relative flex size-16 items-center justify-center rounded-full border border-border-subtle bg-panel shadow-sm',
        'transition-[box-shadow,transform] duration-[var(--duration-fast)] ease-out group-hover:-translate-y-0.5 group-hover:shadow-md',
      )}
    >
      {icon === 'add' ? <Plus aria-hidden className="size-7 text-icon group-hover:text-fg" /> : <AppIcon app={icon} size={44} />}
      {dot && dot !== 'muted' ? (
        <span aria-hidden className={cn('absolute top-0.5 right-0.5 size-3 rounded-full ring-2 ring-app', DOT_TONE[dot])} />
      ) : null}
    </span>
  );
}

/** One app: its icon and short name. Opens the app in a new tab. */
function AppTile({ app }: { readonly app: LauncherApp }) {
  return (
    <a href={app.href} target="_blank" rel="noopener" data-testid={`tile-${app.module}`} className={TILE_CLASS}>
      <IconWell icon={app.module} dot={app.planNote?.tone} />
      <span className="w-full truncate text-sm font-medium text-fg">{shortName(app.name)}</span>
      <span className="sr-only">
        {app.name}. {app.tagline}. (opens in a new tab)
      </span>
    </a>
  );
}

/** "KitStak CRM" reads as "CRM" under its icon: the KitStak lettering is already above. */
function shortName(name: string): string {
  return name.replace(/^KitStak\s+/, '');
}

/**
 * The home page: the KitStak mark, a greeting with the person's first name, one search box, quick
 * action pills, then a single row of app icons with their names. Typing filters the row; Enter
 * opens the first app that matches. The empty box shows questions about the team's own work, one at
 * a time (they only hint at the search to come: nothing runs them yet).
 */
export function AppLauncher({
  greeting,
  firstName,
  searchHints,
  apps,
  actions,
  shortcut,
}: {
  /** "Good morning". The page picks it on the server so it does not change after load. */
  readonly greeting: string;
  readonly firstName: string | null;
  /** The rotating placeholder questions, picked on the server. */
  readonly searchHints: readonly string[];
  readonly apps: readonly LauncherApp[];
  readonly actions: readonly LauncherAction[];
  readonly shortcut: LauncherShortcut | null;
}) {
  const [query, setQuery] = useState('');
  const searchId = useId();
  const shown = filterApps(apps, query);
  const searching = query.trim().length > 0;
  const notes = apps.filter((app) => app.planNote !== null);

  const openFirst = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const first = shown[0];
    if (searching && first) window.open(first.href, '_blank', 'noopener');
  };

  return (
    <div className="flex flex-col items-center pt-[6vh] sm:pt-[10vh]">
      <h1 className="sr-only">Your apps</h1>
      <LogoMark size={56} />
      <p data-testid="launcher-greeting" className="mt-8 text-center text-4xl leading-tight font-semibold tracking-[-0.02em] text-balance text-fg sm:text-5xl">
        {firstName ? (
          <>
            <span className="block text-fg-secondary">{greeting},</span>
            <span className="block">{firstName}</span>
          </>
        ) : (
          greeting
        )}
      </p>

      <form role="search" onSubmit={openFirst} className="relative mt-10 w-full max-w-[760px]">
        <label htmlFor={searchId} className="sr-only">
          Search apps
        </label>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-5 size-5 -translate-y-1/2 text-icon" />
        <input
          id={searchId}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          // The rotating hint below stands in for a placeholder.
          placeholder=""
          autoComplete="off"
          // The page is the search box: it takes the cursor as soon as it loads.
          autoFocus
          className={cn(
            'h-14 w-full rounded-full border border-border-input bg-panel pr-6 pl-14 text-md text-fg shadow-sm placeholder:text-fg-muted',
            'transition-shadow duration-[var(--duration-fast)] hover:border-border-input-hover hover:shadow-md',
            'focus-visible:border-border-strong focus-visible:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
          )}
        />
        <SearchHint hints={searchHints} hidden={query.length > 0} />
      </form>

      {actions.length > 0 ? (
        <nav aria-label="Quick actions" className="mt-5 flex max-w-[760px] flex-wrap justify-center gap-2.5">
          {actions.map((action) => (
            <Link
              key={action.id}
              href={action.href}
              data-testid={`action-${action.id}`}
              className={cn(
                'inline-flex h-9 items-center rounded-full border border-border-default bg-panel px-4 text-sm font-medium text-fg-secondary',
                'transition-colors duration-[var(--duration-fast)] hover:border-border-strong hover:text-fg',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus pointer-coarse:h-11',
              )}
            >
              {action.label}
            </Link>
          ))}
        </nav>
      ) : null}

      <section aria-label="Your apps" className="mt-14 flex w-full max-w-[820px] flex-wrap justify-center gap-x-2 gap-y-4">
        {shown.map((app) => (
          <AppTile key={app.module} app={app} />
        ))}
        {shortcut && !searching ? (
          <Link href={shortcut.href} data-testid="tile-add-more" className={TILE_CLASS}>
            <IconWell icon="add" />
            <span className="w-full truncate text-sm font-medium text-fg">{shortcut.label}</span>
          </Link>
        ) : null}
      </section>

      {searching && shown.length === 0 ? (
        <p role="status" className="mt-2 text-md text-fg-secondary">
          No apps match “{query.trim()}”.
        </p>
      ) : null}

      {notes.length > 0 ? (
        <ul aria-label="Plan notes" className="mt-8 flex flex-col items-center gap-1 text-center text-xs">
          {notes.map((app) => (
            <li key={app.module} className="text-fg-muted">
              {shortName(app.name)} ·{' '}
              {app.planNote ? (
                <span data-testid={`tile-plan-${app.module}`} data-tone={app.planNote.tone} className={NOTE_TONE[app.planNote.tone]}>
                  {app.planNote.text}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
