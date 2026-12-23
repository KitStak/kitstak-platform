/**
 * The "Do something" rows of the command palette, as data (DYN-13). Each row names the right it
 * needs, and `paletteActionsFor` leaves out what the person may not do. The palette draws what
 * this returns, so a new action cannot be shown to someone who lacks its right.
 */
import type { PulseAction } from '@/lib/permissions';
import { routes } from '@/lib/routes';

export type PaletteActionId =
  | 'log-work'
  | 'new-job'
  | 'log-bulk'
  | 'review-day'
  | 'import'
  | 'export'
  | 'wall'
  | 'close-month'
  | 'getting-started';

export interface PaletteAction {
  readonly id: PaletteActionId;
  readonly label: string;
  readonly keywords: readonly string[];
  /** The right the action needs. Every action also needs `pulse:read`, the right to open Pulse at all. */
  readonly needs?: PulseAction;
  readonly href: string;
  /** A second line under the label. */
  readonly meta?: string;
  /** The single key that does the same from any page. */
  readonly key?: string;
  /** A test id of its own, where browser tests press the row. */
  readonly testId?: string;
}

export const PALETTE_ACTIONS: readonly PaletteAction[] = [
  {
    id: 'log-work',
    label: 'Log work',
    keywords: ['log work', 'production', 'daily entry', 'units', 'hours', 'today'],
    needs: 'production:log',
    href: routes.log(),
    key: 'L',
    testId: 'palette-log-work',
  },
  {
    id: 'new-job',
    label: 'New job',
    keywords: ['new job', 'create', 'add', 'quote'],
    needs: 'job:manage',
    href: routes.newJob(),
    key: 'N',
    testId: 'palette-new-job',
  },
  {
    id: 'log-bulk',
    label: 'Log many days',
    keywords: ['log many days', 'bulk', 'catch up', 'paste days'],
    needs: 'production:log',
    href: routes.logBulk(),
    meta: 'One sheet for a run of days',
  },
  {
    id: 'review-day',
    label: 'Review the day',
    keywords: ['review the day', 'approve', 'send back', 'check entries'],
    needs: 'day:review',
    href: routes.logReview(),
    meta: 'Check the day, then approve it',
  },
  {
    id: 'import',
    label: 'Import a file',
    keywords: ['import', 'upload', 'csv', 'spreadsheet', 'excel'],
    needs: 'production:log',
    href: routes.newImport(),
    meta: 'Bring in a spreadsheet',
  },
  {
    id: 'export',
    label: 'Export data',
    keywords: ['export', 'download', 'csv', 'backup'],
    href: routes.exportCenter(),
    meta: 'Download your data as CSV files',
  },
  {
    id: 'wall',
    label: 'Open wall display',
    keywords: ['wall', 'tv', 'display', 'floor', 'screen'],
    href: routes.wall(),
    meta: 'Full screen goals and pace for the floor TV',
  },
  {
    id: 'close-month',
    label: 'Close a month',
    keywords: ['close month', 'month end', 'lock', 'period'],
    needs: 'period:close',
    href: routes.settingsClose(),
  },
  {
    id: 'getting-started',
    label: 'Getting started',
    keywords: ['getting started', 'welcome', 'setup', 'checklist', 'sample data'],
    href: routes.welcome(),
  },
];

/** The actions this person may take. Nobody without `pulse:read` gets any. PURE. */
export function paletteActionsFor(can: (action: PulseAction) => boolean): readonly PaletteAction[] {
  if (!can('pulse:read')) return [];
  return PALETTE_ACTIONS.filter((action) => !action.needs || can(action.needs));
}
