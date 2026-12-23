/**
 * The "Do something" rows of the command palette, as data (DYN-13). Each row names the right it
 * needs, and `paletteActionsFor` leaves out what the person may not do. The palette draws what
 * this returns, so a new action cannot be shown to someone who lacks its right.
 */
import type { CrewAction } from '@/lib/permissions';
import { routes } from '@/lib/routes';

export type PaletteActionId =
  | 'today'
  | 'add-person'
  | 'kiosk-link'
  | 'approve-week'
  | 'fix-time'
  | 'who-is-short'
  | 'payroll-export'
  | 'welcome';

export interface PaletteAction {
  readonly id: PaletteActionId;
  readonly label: string;
  readonly keywords: readonly string[];
  /** The right the action needs. Every action also needs `crew:read`, the right to open Crew at all. */
  readonly needs?: CrewAction;
  readonly href: string;
}

export const PALETTE_ACTIONS: readonly PaletteAction[] = [
  { id: 'today', label: 'Open today', keywords: ['board', 'floor'], href: routes.today() },
  {
    id: 'add-person',
    label: 'Add person',
    keywords: ['new person', 'employee', 'temp'],
    needs: 'person:manage',
    href: routes.newPerson(),
  },
  {
    id: 'kiosk-link',
    label: 'Make kiosk link',
    keywords: ['time clock', 'tablet', 'device'],
    needs: 'kiosk:manage',
    href: routes.settingsKiosks(),
  },
  {
    id: 'approve-week',
    label: 'Approve week',
    keywords: ['timesheet', 'hours', 'lock', 'payroll'],
    needs: 'hours:approve',
    href: routes.time(),
  },
  {
    id: 'fix-time',
    label: 'Fix time cards',
    keywords: ['needs a fix', 'missing clock out', 'punch'],
    needs: 'punch:edit',
    href: routes.timeFixes(),
  },
  {
    id: 'who-is-short',
    label: 'Who is short this week',
    keywords: ['labor plan', 'people short', 'fill the gap', 'temps', 'pace'],
    needs: 'plan:read',
    href: routes.plan(),
  },
  {
    id: 'payroll-export',
    label: 'Payroll export',
    keywords: ['export hours', 'csv', 'payroll file'],
    needs: 'export:payroll',
    href: routes.timeExport(),
  },
  {
    id: 'welcome',
    label: 'Getting started',
    keywords: ['welcome', 'setup', 'checklist'],
    href: routes.welcome(),
  },
];

/** The actions this person may take. Nobody without `crew:read` gets any. PURE. */
export function paletteActionsFor(can: (action: CrewAction) => boolean): readonly PaletteAction[] {
  if (!can('crew:read')) return [];
  return PALETTE_ACTIONS.filter((action) => !action.needs || can(action.needs));
}
