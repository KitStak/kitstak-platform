/**
 * Who is offered what in the command palette, as pure rules (UX-04). The palette only draws what
 * these return, so a command cannot carry its own inline check. Pages come from
 * features/shell/navigation.ts, the one list behind the sidebar, the palette and the G shortcuts.
 * Creating a project or a program follows `canCreateProject` (the `project:create` right and a plan
 * that is not view only), as in the sidebar; commands inside a program follow what the server says
 * the person may do there (`program.capabilities`).
 */
import {
  floorTodayHref,
  newBuildLive,
  newProgramHref,
  programPageLive,
} from '@/features/programs/kit/live-pages';
import type { ProgramCapabilities } from '@/lib/program-types';
import { PROJECT_TABS, type ProjectTab } from '@/lib/routes';

/** Whether the program picker can lead anywhere (both picks need the program page and its overlays). */
export function programPicksLive(): boolean {
  return programPageLive('workspace') && programPageLive('overlays');
}

export type ProgramCreateId = 'new-program' | 'new-build' | 'log-output' | 'plan-builds' | 'floor-today';

/**
 * The program rows of the Create group, in order. New program needs `canCreate`; the others need a
 * program to act on. Each row shows only once the page or form it opens exists (kit/live-pages.ts).
 */
export function programCreateEntries(canCreate: boolean, hasPrograms: boolean): readonly ProgramCreateId[] {
  const entries: ProgramCreateId[] = [];
  if (canCreate && newProgramHref() !== null) entries.push('new-program');
  if (hasPrograms) {
    if (newBuildLive()) entries.push('new-build');
    if (programPicksLive()) entries.push('log-output', 'plan-builds');
    if (floorTodayHref() !== null) entries.push('floor-today');
  }
  return entries;
}

export type ProgramActionId =
  | 'settings-tab'
  | 'log'
  | 'plan'
  | 'new-build'
  | 'add-variants'
  | 'new-version'
  | 'statement'
  | 'close'
  | 'import'
  | 'copy';

export interface ProgramPaletteViewer {
  readonly caps: Pick<ProgramCapabilities, 'canEdit' | 'canLog' | 'canPlan' | 'canPropose' | 'canClose'>;
  /** The person may not see money in this program. */
  readonly moneyHidden: boolean;
  /** May start a project or a program: the `project:create` right, on a plan that is not view only. */
  readonly canCreate: boolean;
  /** Text is in the palette input: the less common commands show only then. */
  readonly typing: boolean;
  /** Last month is already closed for this program. */
  readonly lastMonthClosed: boolean;
}

/** The actions of the "In {program}" group this person is offered. */
export function programWorkspaceActions(viewer: ProgramPaletteViewer): ReadonlySet<ProgramActionId> {
  const { caps, moneyHidden, canCreate, typing, lastMonthClosed } = viewer;
  const overlays = programPicksLive();
  const actions = new Set<ProgramActionId>();
  if (caps.canEdit) actions.add('settings-tab');
  if (caps.canLog && overlays) actions.add('log');
  if (caps.canPlan && overlays) actions.add('plan');
  if (caps.canPlan && newBuildLive()) actions.add('new-build');
  if (typing && caps.canEdit) actions.add('add-variants');
  if (typing && caps.canPropose && !moneyHidden) actions.add('new-version');
  if (typing && !moneyHidden) actions.add('statement');
  if (typing && caps.canClose && !lastMonthClosed) actions.add('close');
  if (typing && caps.canLog && overlays) actions.add('import');
  // Copying starts a new program, so it follows New program: the right and a plan that takes changes.
  if (typing && canCreate && newProgramHref() !== null) actions.add('copy');
  return actions;
}

/** The tabs of the "In {project}" group: Settings is for the people who may change the project. */
export function projectPaletteTabs(role: string | null | undefined): readonly ProjectTab[] {
  return PROJECT_TABS.filter((tab) => tab !== 'settings' || role === 'owner' || role === 'editor');
}
