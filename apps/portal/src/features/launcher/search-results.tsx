'use client';
import type { MouseEvent } from 'react';
import { CornerDownLeft, MessageCircleQuestion } from 'lucide-react';
import { AppIcon } from '@kitstak/ui/app-icon';
import { cn } from '@/components/ui';
import { APP_LABEL, whereLabel } from '@/lib/search/labels';
import type { SearchResult } from '@/lib/search/types';

export { APP_LABEL };

/** A row in another app leaves the Portal (in the same tab). A Portal page opens in the Portal. */
export function leavesPortal(result: SearchResult): boolean {
  return result.app !== 'portal';
}

export function optionId(listId: string, index: number): string {
  return `${listId}-option-${index}`;
}

export interface ResultSection {
  /** Index of the first row under this label. */
  readonly start: number;
  readonly heading: string;
}

export interface SearchResultsProps {
  readonly listId: string;
  readonly results: readonly SearchResult[];
  readonly activeIndex: number;
  /** Small labels inside the list, each above the row at `start`: "Recent", "Suggested" in the empty box. */
  readonly sections?: readonly ResultSection[];
  /** Set in the empty box: a quiet button under the rows that deletes what the search remembers. */
  readonly onClearHistory?: () => void;
  /** One sentence under the rows, or in their place: "Searching", "Nothing matches", an error. */
  readonly note: string | null;
  readonly noteTone: 'muted' | 'danger';
  /** Read out by a screen reader when the rows change: "5 results". */
  readonly announce: string;
  readonly onHover: (index: number) => void;
  readonly onPick: (result: SearchResult, index: number, event: MouseEvent<HTMLAnchorElement>) => void;
}

/**
 * The list under the home page search box. The input keeps the keyboard focus the whole time
 * (the combobox pattern): arrow keys move `activeIndex`, and this list only shows which row that is.
 */
export function SearchResults({
  listId,
  results,
  activeIndex,
  sections = [],
  onClearHistory,
  note,
  noteTone,
  announce,
  onHover,
  onPick,
}: SearchResultsProps) {
  return (
    <div
      data-testid="search-panel"
      // The input keeps the focus when the panel is pressed anywhere (padding, scrollbar, a row), so
      // the panel does not close under the pointer before the click lands. Safari needs this for rows.
      onMouseDown={(event) => event.preventDefault()}
      className="absolute top-full right-0 left-0 z-20 mt-2 overflow-hidden rounded-3xl border border-border-subtle bg-panel text-left shadow-md"
    >
      <ul
        id={listId}
        role="listbox"
        aria-label={
          sections.length > 0 ? sections.map((section) => section.heading).join(' and ') : 'Search results'
        }
        className={cn('max-h-[min(60vh,440px)] overflow-y-auto', results.length > 0 && 'p-2')}
      >
        {results.map((result, index) => {
          const active = index === activeIndex;
          const section = sections.find((candidate) => candidate.start === index);
          return (
            <li key={`${result.app}:${result.kind}:${result.id}:${result.href}`} role="presentation">
              {section ? (
                <p
                  data-testid="search-section"
                  className={cn(
                    'px-3 pb-1 text-2xs tracking-wider text-fg-muted/80 uppercase',
                    index === 0 ? 'pt-1' : 'mt-1 border-t border-border-subtle pt-3',
                  )}
                >
                  {section.heading}
                </p>
              ) : null}
              <a
                id={optionId(listId, index)}
                role="option"
                aria-selected={active}
                href={result.href}
                // The input keeps the focus; a row is reached with the arrow keys or the pointer.
                tabIndex={-1}
                data-testid="search-result"
                data-app={result.app}
                data-kind={result.kind}
                onMouseMove={() => onHover(index)}
                onClick={(event) => onPick(result, index, event)}
                className={cn(
                  'flex min-h-12 items-center gap-3 rounded-2xl px-3 py-2 pointer-coarse:min-h-14',
                  'transition-colors duration-[var(--duration-fast)]',
                  active ? 'bg-hover' : 'bg-transparent',
                )}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border-subtle bg-app">
                  {result.kind === 'question' ? (
                    <MessageCircleQuestion aria-hidden className="size-4 text-icon-strong" />
                  ) : (
                    <AppIcon app={result.app} size={20} />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-fg">{result.title}</span>
                  {result.subtitle ? (
                    <span className="block truncate text-xs text-fg-secondary">{result.subtitle}</span>
                  ) : null}
                </span>
                <span className="hidden shrink-0 text-xs text-fg-muted sm:block">{whereLabel(result)}</span>
                <span
                  aria-hidden
                  className={cn(
                    'flex size-5 shrink-0 items-center justify-center text-icon',
                    active ? 'opacity-100' : 'opacity-0',
                  )}
                >
                  <CornerDownLeft className="size-4" />
                </span>
              </a>
            </li>
          );
        })}
      </ul>
      {onClearHistory ? (
        <div className="flex justify-end px-2 pb-1.5">
          <button
            type="button"
            data-testid="clear-search-history"
            onClick={onClearHistory}
            className="rounded-full px-2.5 py-1 text-2xs text-fg-muted/80 transition-colors hover:bg-hover hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus pointer-coarse:min-h-11"
          >
            Clear search history
          </button>
        </div>
      ) : null}
      <p role="status" aria-live="polite" className="sr-only">
        {announce}
      </p>
      {note ? (
        <p
          data-testid="search-note"
          className={cn(
            'px-5 py-3 text-sm',
            results.length > 0 && 'border-t border-border-subtle',
            noteTone === 'danger' ? 'text-danger-text' : 'text-fg-secondary',
          )}
        >
          {note}
        </p>
      ) : null}
    </div>
  );
}
