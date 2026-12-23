/**
 * The doors to quick add that name no project: the C shortcut, the command palette and the New task
 * buttons of Home and My work. Each asks here first, so a person with no project to add to is told
 * why instead of getting a form with an empty project list (DYN-16). The create menu of the top bar
 * reads the same two answers (create-menu.ts).
 */
import { useProjects } from '@/lib/hooks/use-data';
import { usePrograms } from '@/lib/hooks/use-programs';
import { hasBuildPlace, hasTaskPlace } from './create-menu';

/** What a person with no place for a task is told. */
export const NO_TASK_PLACE = {
  title: 'No project to add a task to',
  detail: 'Start a project, or ask the owner of one to make you an editor.',
} as const;

export interface QuickAddPlaces {
  /** Quick add has a project to offer this person for a task. */
  readonly task: boolean;
  /** Quick add has a program or a project to offer this person for a build. */
  readonly build: boolean;
}

/**
 * Whether quick add has a place to offer. The lists are the cache entries of the sidebar and the top
 * bar. Until they load both answers are yes, as in the create menu.
 */
export function useQuickAddPlaces(opts: { readonly enabled?: boolean } = {}): QuickAddPlaces {
  const enabled = opts.enabled ?? true;
  const projects = useProjects({}, { enabled });
  const programs = usePrograms({}, { enabled, staleTime: 60_000 });
  return {
    task: hasTaskPlace(projects.data),
    build: hasBuildPlace(projects.data, programs.data),
  };
}

/**
 * Opens the task form of quick add, or tells the person why not. Returns whether it opened, so a
 * shortcut knows if the next letters belong to the new task's name.
 */
export function requestTaskQuickAdd(
  canAddTask: boolean,
  open: () => void,
  tell: (title: string, detail: string) => void,
): boolean {
  if (!canAddTask) {
    tell(NO_TASK_PLACE.title, NO_TASK_PLACE.detail);
    return false;
  }
  open();
  return true;
}
