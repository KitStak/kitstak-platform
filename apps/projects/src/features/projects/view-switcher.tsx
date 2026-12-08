'use client';
/**
 * One tab for every way of looking at a project's tasks. The label opens the view on screen (or the
 * last one used); the arrow lists Board, List, Table, Timeline, Calendar and Workload.
 */
import { useEffect, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { CalendarDays, ChevronDown, GanttChart, KanbanSquare, List, Table2, Users } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  cn,
} from '@/components/ui';
import { VIEW_TYPES, type ViewType } from '@/lib/constants';
import { routes } from '@/lib/routes';
import { DEFAULT_VIEW, VIEW_LABELS, isViewType } from './project-tabs-model';

export const VIEW_ICONS: Readonly<
  Record<ViewType, React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>>
> = {
  board: KanbanSquare,
  list: List,
  table: Table2,
  timeline: GanttChart,
  calendar: CalendarDays,
  workload: Users,
};

export const tabClass =
  'relative flex h-10 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium whitespace-nowrap outline-none';

const storageKey = (projectKey: string) => `pm:project-view:${projectKey}`;

function readStored(projectKey: string): ViewType {
  try {
    const stored = window.localStorage.getItem(storageKey(projectKey));
    return isViewType(stored) ? stored : DEFAULT_VIEW;
  } catch {
    return DEFAULT_VIEW;
  }
}

const subscribe = (onChange: () => void) => {
  window.addEventListener('storage', onChange);
  return () => window.removeEventListener('storage', onChange);
};

/** The view this project was last looked at in, kept in this browser. Board until one is picked. */
export function useLastView(projectKey: string, active: ViewType | null): ViewType {
  const stored = useSyncExternalStore(
    subscribe,
    () => readStored(projectKey),
    () => DEFAULT_VIEW,
  );
  useEffect(() => {
    if (!active) return;
    try {
      window.localStorage.setItem(storageKey(projectKey), active);
    } catch {
      // Private mode or a full store: the switcher still works, it just forgets.
    }
  }, [projectKey, active]);
  return active ?? stored;
}

export interface ViewSwitcherProps {
  readonly projectKey: string;
  /** The view on screen, or `null` on a page that is not a task view. */
  readonly active: ViewType | null;
  /** The view the label opens: the active one, else the last one used. */
  readonly view: ViewType;
  readonly onPick: (view: ViewType) => void;
}

export function ViewSwitcher({ projectKey, active, view, onPick }: ViewSwitcherProps) {
  const Icon = VIEW_ICONS[view];
  const isActive = active !== null;
  return (
    <div className="relative flex shrink-0 items-center" data-testid="project-tab-views">
      <Link
        href={routes.projectTab(projectKey, view)}
        prefetch
        aria-current={isActive ? 'page' : undefined}
        data-testid="project-view-current"
        className={cn(
          tabClass,
          'pr-1 focus-visible:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
          isActive ? 'text-fg' : 'text-fg-secondary hover:text-fg',
        )}
      >
        <Icon aria-hidden className="size-4" />
        {VIEW_LABELS[view]}
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Change view"
            data-testid="project-view-menu"
            className={cn(
              'flex h-10 items-center rounded-md px-1 outline-none focus-visible:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus data-[state=open]:text-fg',
              isActive ? 'text-fg' : 'text-fg-secondary hover:text-fg',
            )}
          >
            <ChevronDown aria-hidden className="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <DropdownMenuRadioGroup
            value={active ?? ''}
            onValueChange={(value) => (isViewType(value) ? onPick(value) : undefined)}
          >
            {VIEW_TYPES.map((item) => {
              const ItemIcon = VIEW_ICONS[item];
              return (
                <DropdownMenuRadioItem
                  key={item}
                  value={item}
                  icon={<ItemIcon aria-hidden className="size-4" />}
                  data-testid={`project-tab-${item}`}
                >
                  {VIEW_LABELS[item]}
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <span
        aria-hidden
        className={cn(
          'absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-primary transition-opacity',
          isActive ? 'opacity-100' : 'opacity-0',
        )}
      />
    </div>
  );
}
