'use client';
import { useId, useMemo, useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus, Search } from 'lucide-react';
import { AppIcon, type AppIconId } from '@kitstak/ui/app-icon';
import { LogoMark } from '@kitstak/ui/logo';
import { withThemeParam } from '@kitstak/ui/theme-handoff';
import { filterApps, type SearchableApp } from '@/lib/app-search';
import { looksLikeQuestion, parseQuestion } from '@/lib/ask/parse';
import { normalizeQuery, recordQuery } from '@/lib/search/query';
import { rankResults } from '@/lib/search/rank';
import type { SearchResult } from '@/lib/search/types';
import { cn } from '@/components/ui';
import { AskAnswer } from './ask-answer';
import { reportSearch } from './search-log';
import { SearchHint } from './search-hint';
import { APP_LABEL, SearchResults, opensNewTab, optionId } from './search-results';
import { browserToday, useAsk } from './use-ask';
import { useRecordSearch } from './use-record-search';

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
  /** A quiet line of live numbers for the app (the Ledger tile), when there are any. Read out with the tile. */
  readonly stat?: string | null;
}

/** A money card under the app row (docs/ledger/SPEC.md 9.7): one Ledger number that opens its Ledger page. */
export interface LauncherMoneyTile {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly caption: string;
  readonly href: string;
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
    <a
      href={app.href}
      target="_blank"
      rel="noopener"
      data-testid={`tile-${app.module}`}
      title={app.stat ?? undefined}
      className={TILE_CLASS}
    >
      <IconWell icon={app.module} dot={app.planNote?.tone} />
      <span className="w-full truncate text-sm font-medium text-fg">{shortName(app.name)}</span>
      <span className="sr-only">
        {app.name}. {app.tagline}.{app.stat ? <span data-testid={`tile-stat-${app.module}`}> {app.stat}.</span> : null} (opens in a new tab)
      </span>
    </a>
  );
}

/** The Ledger money cards under the app row. Each opens its Ledger page in a new tab. */
function MoneyTiles({ tiles }: { readonly tiles: readonly LauncherMoneyTile[] }) {
  return (
    <section aria-label="Money" data-testid="home-money" className="mt-10 grid w-full max-w-[560px] gap-3 sm:grid-cols-2">
      {tiles.map((tile) => (
        <a
          key={tile.key}
          href={tile.href}
          target="_blank"
          rel="noopener"
          data-testid={`home-money-${tile.key}`}
          className={cn(
            'group flex flex-col rounded-2xl border border-border-subtle bg-panel px-5 py-4 text-left shadow-sm',
            'transition-[box-shadow,border-color] duration-[var(--duration-fast)] ease-out hover:border-border-default hover:shadow-md',
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
          )}
        >
          <span className="flex items-center gap-2 text-sm font-medium text-fg-secondary">
            <AppIcon app="ledger" size={16} />
            {tile.label}
          </span>
          <span className="mt-1.5 text-2xl font-semibold tabular-nums text-fg">{tile.value}</span>
          <span className="mt-0.5 text-xs text-fg-muted">{tile.caption}</span>
          <span className="sr-only">(opens KitStak Ledger in a new tab)</span>
        </a>
      ))}
    </section>
  );
}

/** "KitStak CRM" reads as "CRM" under its icon: the KitStak lettering is already above. */
function shortName(name: string): string {
  return name.replace(/^KitStak\s+/, '');
}

/** Rows the list under the box shows. The same number the server answers with. */
const MAX_ROWS = 10;

/** The link of the row that asks. It only marks the row: the box answers on this page. */
const ASK_HREF = '#ask';

/** The row that asks what is typed as a question, instead of looking for a record with that name. */
function askRow(question: string): SearchResult {
  return { id: 'ask', app: 'portal', kind: 'question', title: `Ask: ${question}`, subtitle: 'Answered here, from your own records', href: ASK_HREF };
}

/** An app as a row of the list, so "crm" finds the app itself next to its records. */
function appRow(app: LauncherApp): SearchResult {
  return { id: app.module, app: app.module, kind: 'app', title: app.name, subtitle: app.tagline, href: app.href, keywords: [app.module] };
}

/**
 * The home page: the KitStak mark, a greeting with the person's first name, one search box, quick
 * action pills, then a single row of app icons with their names. Typing opens a list under the box:
 * the apps, their pages and the organization's own records that match (customers, jobs, orders,
 * invoices, SKUs, people). Arrow keys move through it, Enter opens the row in its app, Esc clears
 * the box. Text that reads as a question gets an "Ask" row: picking it answers on this page, under
 * the box, by fixed rules on the server (src/server/ask). The empty box shows things to type. When
 * Ledger is open to this person, its money cards sit under the app row.
 */
export function AppLauncher({
  greeting,
  firstName,
  searchHints,
  apps,
  actions,
  shortcut,
  money = [],
}: {
  /** "Good morning". The page picks it on the server so it does not change after load. */
  readonly greeting: string;
  readonly firstName: string | null;
  /** The rotating placeholder examples, picked on the server. */
  readonly searchHints: readonly string[];
  readonly apps: readonly LauncherApp[];
  readonly actions: readonly LauncherAction[];
  readonly shortcut: LauncherShortcut | null;
  /** The Ledger money cards; empty when Ledger is not open to this person or has nothing to show. */
  readonly money?: readonly LauncherMoneyTile[];
}) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [panelOpen, setPanelOpen] = useState(false);
  /** The highlighted row, by its link. A row keeps the highlight when the list is ranked again. */
  const [activeHref, setActiveHref] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchId = useId();
  const listId = useId();
  /** The last answered query already written to the search log, so it is written once. */
  const loggedQuery = useRef<string | null>(null);
  const shown = filterApps(apps, query);
  const typed = query.trim();
  const searching = typed.length > 0;
  const notes = apps.filter((app) => app.planNote !== null);

  const search = useRecordSearch(query);
  const cleanQuery = normalizeQuery(query);
  const ask = useAsk();
  const rows = useMemo(() => {
    if (cleanQuery === null) return [];
    // Rows of an earlier answer stay only while they still match what is typed now.
    const found = rankResults([...apps.map(appRow), ...search.results], cleanQuery, MAX_ROWS);
    // A question the rules know goes first, so Enter asks it. Text that only reads like a question
    // goes last: it may still be a name, and the box does not guess.
    if (parseQuestion(typed, browserToday()) !== null) return [askRow(typed), ...found.slice(0, MAX_ROWS - 1)];
    if (looksLikeQuestion(typed)) return [...found.slice(0, MAX_ROWS - 1), askRow(typed)];
    return found;
  }, [apps, cleanQuery, search.results, typed]);
  /** Rows that are records, pages or apps: what the search itself found. */
  const foundCount = rows.filter((row) => row.kind !== 'question').length;
  const answered = search.status === 'done' && search.answeredQuery === recordQuery(query);
  const showPanel = panelOpen && searching;
  const active = Math.max(
    rows.findIndex((row) => row.href === activeHref),
    0,
  );
  const setActiveIndex = (index: number) => setActiveHref(rows[index]?.href ?? null);
  const failedApps = search.failed.map((app) => APP_LABEL[app]).join(', ');

  let note: string | null = null;
  if (search.status === 'error') note = search.error;
  else if (failedApps !== '') note = `Could not search ${failedApps} right now. Other apps are shown.`;
  else if (foundCount > 0) note = null;
  else if (rows.length > 0 && answered) note = null;
  else if (recordQuery(query) === null) note = 'Keep typing to search your records.';
  else if (answered) note = `Nothing matches “${typed}”.`;
  else note = 'Searching…';

  /** A search that was answered and then left without a pick is logged once, with what it found. */
  const logUnpicked = () => {
    // Only the answer to what is typed now counts, and not one with an app missing: that is not a miss.
    if (!answered || cleanQuery === null || search.failed.length > 0 || loggedQuery.current === cleanQuery) return;
    loggedQuery.current = cleanQuery;
    reportSearch({ q: cleanQuery, count: foundCount, picked: null });
  };

  const logPick = (result: SearchResult, index: number) => {
    if (cleanQuery === null) return;
    loggedQuery.current = cleanQuery;
    reportSearch({ q: cleanQuery, count: foundCount, picked: { app: result.app, kind: result.kind, position: index } });
  };

  const open = (result: SearchResult, index: number) => {
    logPick(result, index);
    if (result.kind === 'question') {
      // The answer shows under the box, so the list gets out of its way.
      setPanelOpen(false);
      // Enter again on a question that is already answered below asks nothing new.
      const shownAlready = ask.state.question === typed && ask.state.status !== 'idle' && ask.state.response?.ok !== false;
      if (!shownAlready) ask.ask(typed);
      return;
    }
    if (opensNewTab(result)) window.open(withThemeParam(result.href), '_blank', 'noopener');
    else router.push(result.href);
  };

  const clear = () => {
    logUnpicked();
    // The same text typed again later is a new search.
    loggedQuery.current = null;
    setQuery('');
    setActiveHref(null);
    ask.clear();
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const row = rows[active];
    if (searching && row) open(row, active);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      // The browser's own Esc on a search input clears it too; this keeps the two in step.
      event.preventDefault();
      clear();
      return;
    }
    if (!showPanel || rows.length === 0) {
      if (event.key === 'ArrowDown' && searching) setPanelOpen(true);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((active + 1) % rows.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((active - 1 + rows.length) % rows.length);
    }
  };

  const onPick = (result: SearchResult, index: number, event: MouseEvent<HTMLAnchorElement>) => {
    // Ctrl, Cmd, Shift or the middle button: the browser opens the link its own way. It is still a pick.
    if (result.kind !== 'question' && (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)) {
      logPick(result, index);
      return;
    }
    event.preventDefault();
    open(result, index);
  };

  const onBlur = (event: FocusEvent<HTMLFormElement>) => {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    // The whole window lost the focus (another tab or app): the box is still the active field.
    if (event.relatedTarget === null && document.activeElement === inputRef.current) return;
    setPanelOpen(false);
    logUnpicked();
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

      <form role="search" onSubmit={onSubmit} onFocus={() => setPanelOpen(true)} onBlur={onBlur} className="relative z-10 mt-10 w-full max-w-[760px]">
        <label htmlFor={searchId} className="sr-only">
          Search apps and records
        </label>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-5 size-5 -translate-y-1/2 text-icon" />
        <input
          id={searchId}
          ref={inputRef}
          type="search"
          value={query}
          role="combobox"
          aria-expanded={showPanel}
          aria-controls={showPanel ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={showPanel && rows.length > 0 ? optionId(listId, active) : undefined}
          data-testid="launcher-search"
          onChange={(event) => {
            if (event.target.value.trim() === '') logUnpicked();
            setQuery(event.target.value);
            setActiveHref(null);
            setPanelOpen(true);
          }}
          onKeyDown={onKeyDown}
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
        {showPanel ? (
          <SearchResults
            listId={listId}
            results={rows}
            activeIndex={active}
            note={note}
            noteTone={search.status === 'error' ? 'danger' : 'muted'}
            announce={rows.length === 0 ? '' : rows.length === 1 ? '1 result' : `${rows.length} results`}
            onHover={setActiveIndex}
            onPick={onPick}
          />
        ) : null}
      </form>

      <AskAnswer state={ask.state} onAsk={ask.ask} onClose={ask.clear} />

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

      {money.length > 0 && !searching ? <MoneyTiles tiles={money} /> : null}

      {searching && shown.length === 0 && !showPanel && ask.state.status === 'idle' ? (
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
