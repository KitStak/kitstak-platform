'use client';
/**
 * Shared cross-app launcher (BLUEPRINT.md §6): the module-grid button in each app's top bar opens a
 * window in the middle of the screen that works like the Portal home page. A search box sits on
 * top; under it are the apps this person can open, as icon tiles. Typing lists the matching apps and
 * the organization's own records (the Portal search), and Enter opens the highlighted row. Every app
 * and record opens in this tab.
 *
 * Apps the plan does not hold are not shown at all, and nothing here talks about plans: Billing in
 * the Portal is where apps are added. Styling uses tokens.css custom properties only, so the window
 * takes the host app's light or dark theme. Focus trap, Escape and focus return come from the Radix
 * dialog.
 */
import * as React from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { AppIcon } from '../app-icon';
import { HandoffScreen, useHandoff } from '../handoff';
import {
  SWITCHER_APP_LABEL,
  cleanQuery,
  matchApps,
  resultHref,
  switcherApps,
  type AppSwitcherAccess,
  type AppSwitcherAppId,
  type SwitcherApp,
} from './model';
import { useSwitcherSearch } from './use-switcher-search';
import './app-switcher.css';

export {
  canOpenApp,
  switcherApps,
  type AppSwitcherAppId,
  type AppSwitcherBilledAppId,
  type AppSwitcherEntitled,
  type AppSwitcherPlanBadge,
  type AppSwitcherUrls,
  type SwitcherApp,
} from './model';

export type AppSwitcherProps = AppSwitcherAccess;

/** The line a person who only manages billing reads under the Home tile. */
export const APP_SWITCHER_BILLING_ONLY = 'Billing only. Ask an owner for access.';

/** Rows the list under the box shows, as on the Portal home page. */
const MAX_ROWS = 10;
const TILE_ICON = 40;
const ROW_ICON = 20;

/** A row in the list while typing: an app, or a record the Portal search found. */
interface Row {
  readonly key: string;
  readonly app: AppSwitcherAppId;
  readonly title: string;
  readonly subtitle: string | null;
  readonly where: string;
  readonly href: string;
  readonly current: boolean;
  readonly handoffTitle: string;
}

function appRow(app: SwitcherApp): Row {
  return {
    key: `app:${app.id}`,
    app: app.id,
    title: app.name,
    subtitle: app.descriptor,
    where: 'App',
    href: app.href,
    current: app.current,
    handoffTitle: `Opening ${app.name}`,
  };
}

function optionId(listId: string, index: number): string {
  return `${listId}-option-${index}`;
}

/** A plain left click: the browser opens other clicks (new tab, new window) its own way. */
function isPlainClick(event: React.MouseEvent): boolean {
  return !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0);
}

function GridIcon() {
  return (
    <svg aria-hidden width="18" height="18" viewBox="0 0 18 18" fill="currentColor">
      {[1, 7.25, 13.5].flatMap((y) =>
        [1, 7.25, 13.5].map((x) => <rect key={`${x}-${y}`} x={x} y={y} width="3.5" height="3.5" rx="1" />),
      )}
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg
      aria-hidden
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    >
      <circle cx="8.75" cy="8.75" r="5.75" />
      <path d="m13.25 13.25 4 4" />
    </svg>
  );
}

function EnterIcon() {
  return (
    <svg
      aria-hidden
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12.5 3.5v4a2 2 0 0 1-2 2h-7" />
      <path d="m6 6.5-3 3 3 3" />
    </svg>
  );
}

interface TileProps {
  readonly app: SwitcherApp;
  readonly onOpen: (event: React.MouseEvent<HTMLAnchorElement>, title: string, current: boolean) => void;
}

/** One app: its round icon and short name, as on the Portal home page. */
function AppTile({ app, onOpen }: TileProps) {
  return (
    <li>
      <a
        href={app.href}
        aria-current={app.current ? 'true' : undefined}
        data-testid={`app-switcher-${app.id}`}
        className="ks-appswitcher-tile"
        onClick={(event) => onOpen(event, `Opening ${app.name}`, app.current)}
      >
        <span className="ks-appswitcher-well">
          <AppIcon app={app.id} size={TILE_ICON} />
        </span>
        <span className="ks-appswitcher-label">{app.label}</span>
        <span className="ks-appswitcher-sr">
          {app.name}. {app.descriptor}.{app.current ? ' Current app.' : ''}
        </span>
      </a>
    </li>
  );
}

interface ResultsProps {
  readonly listId: string;
  readonly rows: readonly Row[];
  readonly active: number;
  readonly note: string | null;
  readonly noteTone: 'muted' | 'danger';
  readonly onHover: (index: number) => void;
  readonly onOpen: (event: React.MouseEvent<HTMLAnchorElement>, title: string, current: boolean) => void;
}

/** The list while typing. The input keeps the focus (combobox pattern); arrows move `active`. */
function Results({ listId, rows, active, note, noteTone, onHover, onOpen }: ResultsProps) {
  return (
    <div className="ks-appswitcher-results" data-testid="app-switcher-results">
      {rows.length > 0 ? (
        <ul id={listId} role="listbox" aria-label="Search results" className="ks-appswitcher-list">
          {rows.map((row, index) => (
            <li key={row.key} role="presentation">
              <a
                id={optionId(listId, index)}
                role="option"
                aria-selected={index === active}
                href={row.href}
                tabIndex={-1}
                data-testid="app-switcher-result"
                data-app={row.app}
                className="ks-appswitcher-row"
                onMouseMove={() => onHover(index)}
                onClick={(event) => onOpen(event, row.handoffTitle, row.current)}
              >
                <span className="ks-appswitcher-mark">
                  <AppIcon app={row.app} size={ROW_ICON} />
                </span>
                <span className="ks-appswitcher-text">
                  <span className="ks-appswitcher-name">{row.title}</span>
                  {row.subtitle ? <span className="ks-appswitcher-desc">{row.subtitle}</span> : null}
                </span>
                <span className="ks-appswitcher-where">{row.where}</span>
                <span aria-hidden className="ks-appswitcher-enter">
                  <EnterIcon />
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {note ? (
        <p className="ks-appswitcher-note" data-tone={noteTone} data-testid="app-switcher-note">
          {note}
        </p>
      ) : null}
    </div>
  );
}

/** The note under the rows: what the search is doing, or why there is nothing. */
function searchNote(
  typed: string,
  rowCount: number,
  status: 'idle' | 'loading' | 'done' | 'error',
  error: string | null,
): string | null {
  if (status === 'error') return error;
  if (rowCount > 0) return null;
  if (status === 'idle') return typed.length < 3 ? 'Keep typing to search your records.' : null;
  if (status === 'loading') return 'Searching…';
  return `Nothing matches “${typed}”.`;
}

/** Module-grid button that opens the KitStak apps window. */
export function AppSwitcher(props: AppSwitcherProps) {
  const { urls, billingOnly = false } = props;
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [activeKey, setActiveKey] = React.useState<string | null>(null);
  const [handoff, startHandoff] = useHandoff();
  const [handoffTitle, setHandoffTitle] = React.useState('');
  const listId = React.useId();
  const inputId = React.useId();

  const apps = switcherApps(props);
  const typed = cleanQuery(query);
  const searching = typed.length > 0;
  const search = useSwitcherSearch(urls.portal, query, open && !billingOnly);
  const records: readonly Row[] = searching
    ? search.results.map((result): Row => ({
        key: `${result.app}:${result.kind}:${result.id}`,
        app: result.app,
        title: result.title,
        subtitle: result.subtitle,
        where: SWITCHER_APP_LABEL[result.app],
        href: resultHref(result.href, urls.portal),
        current: false,
        handoffTitle: `Opening ${SWITCHER_APP_LABEL[result.app]}`,
      }))
    : [];
  const rows: readonly Row[] = searching
    ? [...matchApps(apps, typed).map(appRow), ...records].slice(0, MAX_ROWS)
    : [];
  const active = Math.max(
    rows.findIndex((row) => row.key === activeKey),
    0,
  );
  const note = searching ? searchNote(typed, rows.length, search.status, search.error) : null;

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setQuery('');
      setActiveKey(null);
    }
  };

  /** Leaves for another app in this tab, with the KitStak handoff screen until it paints. */
  const navigate = (href: string, title: string, stays: boolean) => {
    onOpenChange(false);
    if (stays) return;
    setHandoffTitle(title);
    startHandoff();
    window.location.assign(href);
  };

  const onOpen = (event: React.MouseEvent<HTMLAnchorElement>, title: string, isCurrent: boolean) => {
    if (!isPlainClick(event)) return;
    event.preventDefault();
    navigate(event.currentTarget.href, title, isCurrent && !searching);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && query !== '') {
      // Esc with text typed clears it; the next Esc closes the window.
      event.preventDefault();
      event.stopPropagation();
      setQuery('');
      setActiveKey(null);
      return;
    }
    if (rows.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveKey(rows[(active + 1) % rows.length]?.key ?? null);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveKey(rows[(active - 1 + rows.length) % rows.length]?.key ?? null);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const row = rows[active];
      if (row) navigate(row.href, row.handoffTitle, false);
    }
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Trigger
        type="button"
        aria-label="Switch app"
        data-testid="app-switcher"
        className="ks-appswitcher-trigger"
      >
        <GridIcon />
      </DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="ks-appswitcher-overlay" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          data-testid="app-switcher-menu"
          className="ks-appswitcher-menu"
          onOpenAutoFocus={(event) => {
            // The search box takes the cursor, as on the Portal home page. A billing only person has no box.
            if (billingOnly) return;
            event.preventDefault();
            document.getElementById(inputId)?.focus();
          }}
        >
          <DialogPrimitive.Title className="ks-appswitcher-sr">KitStak apps</DialogPrimitive.Title>
          {billingOnly ? null : (
            <form
              role="search"
              className="ks-appswitcher-search"
              onSubmit={(event) => event.preventDefault()}
            >
              <label htmlFor={inputId} className="ks-appswitcher-sr">
                Search apps and records
              </label>
              <span className="ks-appswitcher-search-icon">
                <SearchIcon />
              </span>
              <input
                id={inputId}
                type="search"
                role="combobox"
                value={query}
                placeholder="Search apps, customers, orders, jobs…"
                autoComplete="off"
                spellCheck={false}
                aria-expanded={searching && rows.length > 0}
                aria-controls={searching && rows.length > 0 ? listId : undefined}
                aria-autocomplete="list"
                aria-activedescendant={searching && rows.length > 0 ? optionId(listId, active) : undefined}
                data-testid="app-switcher-search"
                className="ks-appswitcher-input"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveKey(null);
                }}
                onKeyDown={onKeyDown}
              />
            </form>
          )}

          {searching ? (
            <Results
              listId={listId}
              rows={rows}
              active={active}
              note={note}
              noteTone={search.status === 'error' ? 'danger' : 'muted'}
              onHover={(index) => setActiveKey(rows[index]?.key ?? null)}
              onOpen={onOpen}
            />
          ) : (
            <section aria-label="Your apps" className="ks-appswitcher-apps">
              <ul className="ks-appswitcher-grid" data-testid="app-switcher-apps">
                {apps.map((app) => (
                  <AppTile key={app.id} app={app} onOpen={onOpen} />
                ))}
              </ul>
              {billingOnly ? (
                <p className="ks-appswitcher-note" data-testid="app-switcher-billing-only">
                  {APP_SWITCHER_BILLING_ONLY}
                </p>
              ) : null}
            </section>
          )}

          <p aria-hidden className="ks-appswitcher-keys">
            <span>
              <kbd>↑</kbd> <kbd>↓</kbd> to move
            </span>
            <span>
              <kbd>Enter</kbd> to open
            </span>
            <span>
              <kbd>Esc</kbd> to close
            </span>
          </p>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
      {handoff ? (
        <HandoffScreen title={handoffTitle} detail="Taking you there with the same account" />
      ) : null}
    </DialogPrimitive.Root>
  );
}
