/**
 * Which tabs a project shows. The ways of looking at tasks (Board, List, Table, Timeline, Calendar,
 * Workload) share one view switcher; the pages that are not task views (Overview, Cycles, Triage,
 * Files, Activity, Settings) keep their own tabs. Every view keeps its own URL (`/p/OPS/board`).
 * Pure, no React.
 */
import { VIEW_TYPES, type ViewType } from '@/lib/constants';

export type FrameTab = 'overview' | 'views' | 'cycles' | 'triage' | 'files' | 'activity' | 'settings';

export const VIEW_LABELS: Readonly<Record<ViewType, string>> = {
  board: 'Board',
  list: 'List',
  table: 'Table',
  timeline: 'Timeline',
  calendar: 'Calendar',
  workload: 'Workload',
};

/** The view a project opens on before anyone picks one. */
export const DEFAULT_VIEW: ViewType = 'board';

export function isViewType(value: unknown): value is ViewType {
  return typeof value === 'string' && (VIEW_TYPES as readonly string[]).includes(value);
}

/** The tab strip, in order. Settings needs the right to change the project. */
export function frameTabs(canUpdate: boolean): FrameTab[] {
  return [
    'overview',
    'views',
    'cycles',
    'triage',
    'files',
    'activity',
    ...(canUpdate ? (['settings'] as const) : []),
  ];
}

export interface FrameLocation {
  readonly tab: FrameTab | null;
  /** The task view on screen, when the page is one. */
  readonly view: ViewType | null;
}

/** Where a project page sits, from the first path segment after `/p/KEY` ('' is Overview). */
export function frameLocation(segment: string): FrameLocation {
  if (segment === '') return { tab: 'overview', view: null };
  if (isViewType(segment)) return { tab: 'views', view: segment };
  if (
    segment === 'cycles' ||
    segment === 'triage' ||
    segment === 'files' ||
    segment === 'activity' ||
    segment === 'settings'
  )
    return { tab: segment, view: null };
  return { tab: null, view: null };
}
