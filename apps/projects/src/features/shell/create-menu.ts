/**
 * The create menu of the top bar, as data. One list says what can be created, which right it needs,
 * whether it needs a place the person can add to, which feature has to be on and whether a view only
 * plan still offers it; `createMenuFor` filters it. The top bar only draws the result, so a new
 * entry never carries its own inline check.
 */
import { newBuildLive, newProgramHref } from '@/features/programs/kit/live-pages';
import type { OrgAction } from '@/lib/permissions';
import { routes } from '@/lib/routes';

export type CreateTarget =
  /** Opens the quick add dialog; `build` opens it on the build form. */
  | { readonly kind: 'quick-add'; readonly mode?: 'build' }
  /** Goes to a page of this app. */
  | { readonly kind: 'page'; readonly href: string }
  /** Opens a KitStak Portal page in a new tab. */
  | { readonly kind: 'portal'; readonly path: string };

export type CreateItemId = 'task' | 'build' | 'project' | 'program' | 'form' | 'automation' | 'invite';

export interface CreateMenuItem {
  readonly id: CreateItemId;
  readonly label: string;
  readonly description: string;
  /** Items of one group sit together; a line separates groups. */
  readonly group: 'work' | 'containers' | 'intake' | 'people';
  readonly testId: string;
  readonly shortcut?: string;
  /** The org right the entry needs. None means anyone in the workspace. */
  readonly needs?: OrgAction;
  /**
   * The entry adds work to a project or a program, so it needs a place quick add can offer this
   * person: `task` for the task form, `build` for the build form. That right is per project
   * (`task:create`, `build:plan`), so no org right can stand in for it.
   */
  readonly needsPlace?: 'task' | 'build';
  /** A workspace feature that has to be on. */
  readonly feature?: 'automations';
  /**
   * `full` entries open a create page, so a view only plan hides them, as the sidebar and the
   * command palette do. `any` entries stay: quick add tells the person itself, and inviting people
   * happens in the Portal.
   */
  readonly plan: 'any' | 'full';
  readonly target: CreateTarget;
}

/** Built on call because New build and New program appear once their forms exist. */
export function createMenu(): readonly CreateMenuItem[] {
  const programHref = newProgramHref();
  const items: (CreateMenuItem | null)[] = [
    {
      id: 'task',
      label: 'New task',
      description: 'One thing to do, with an owner',
      group: 'work',
      testId: 'topbar-new-task',
      shortcut: 'C',
      needsPlace: 'task',
      plan: 'any',
      target: { kind: 'quick-add' },
    },
    newBuildLive()
      ? {
          id: 'build',
          label: 'New build',
          description: 'A batch of one kit for one day',
          group: 'work',
          testId: 'topbar-new-build',
          needsPlace: 'build',
          plan: 'any',
          target: { kind: 'quick-add', mode: 'build' },
        }
      : null,
    {
      id: 'project',
      label: 'New project',
      description: 'Work with a start and a finish',
      group: 'containers',
      testId: 'topbar-new-project',
      needs: 'project:create',
      plan: 'full',
      target: { kind: 'page', href: routes.newProject() },
    },
    programHref
      ? {
          id: 'program',
          label: 'New program',
          description: 'Repeat kitting for one client',
          group: 'containers',
          testId: 'topbar-new-program',
          needs: 'project:create',
          plan: 'full',
          target: { kind: 'page', href: programHref },
        }
      : null,
    {
      id: 'form',
      label: 'New form',
      description: 'Collect requests as tasks',
      group: 'intake',
      testId: 'topbar-new-form',
      needs: 'project:create',
      plan: 'full',
      target: { kind: 'page', href: `${routes.forms()}?new=1` },
    },
    {
      id: 'automation',
      label: 'New automation',
      description: 'Let routine steps run on their own',
      group: 'intake',
      testId: 'topbar-new-automation',
      needs: 'project:create',
      feature: 'automations',
      plan: 'full',
      target: { kind: 'page', href: `${routes.automations()}?new=1` },
    },
    {
      id: 'invite',
      label: 'Invite people',
      description: 'Add teammates in the KitStak Portal',
      group: 'people',
      testId: 'topbar-invite',
      needs: 'workspace:manage',
      plan: 'any',
      target: { kind: 'portal', path: '/settings/organization' },
    },
  ];
  return items.filter((item): item is CreateMenuItem => item !== null);
}

export interface CreateMenuViewer {
  readonly can: (action: OrgAction) => boolean;
  /** The plan is view only: the server refuses every change. */
  readonly readOnly: boolean;
  readonly automationsEnabled: boolean;
  /** Quick add has a project to offer this person for a task. */
  readonly canAddTask: boolean;
  /** Quick add has a program or a project to offer this person for a build. */
  readonly canAddBuild: boolean;
}

/** The part of a project the create menu reads. */
export interface CreateMenuProject {
  readonly role: string | null;
  readonly archivedAt?: unknown;
  readonly isTemplate?: boolean;
  readonly kind?: string;
}

/** The part of a program the create menu reads. */
export interface CreateMenuProgram {
  readonly archivedAt?: unknown;
  /** The person may plan builds in the program (`build:plan`). */
  readonly canPlan: boolean;
}

const editable = (project: CreateMenuProject) =>
  !project.archivedAt && (project.role === 'owner' || project.role === 'editor');

/**
 * True when the task form of quick add has a project to offer: an owner or an editor of a project
 * that is not archived (the filter of quick-add-dialog.tsx). `undefined` means the list has not
 * loaded yet; the entry stays until it has, so the menu does not lose a row and gain it back on
 * every page load.
 */
export function hasTaskPlace(projects: readonly CreateMenuProject[] | undefined): boolean {
  if (!projects) return true;
  return projects.some(editable);
}

/**
 * True when the build form of quick add has a place to offer: a program that is not archived and
 * that the person may plan builds in, or a project the person can add to that is neither a template
 * nor a program (the two lists of build-quick-add.tsx). A list that has not loaded yet keeps the entry, as in `hasTaskPlace`.
 */
export function hasBuildPlace(
  projects: readonly CreateMenuProject[] | undefined,
  programs: readonly CreateMenuProgram[] | undefined,
): boolean {
  if (!projects || !programs) return true;
  return (
    programs.some((program) => !program.archivedAt && program.canPlan) ||
    projects.some((project) => editable(project) && !project.isTemplate && project.kind !== 'program')
  );
}

/** The entries this person sees, in menu order. */
export function createMenuFor(
  viewer: CreateMenuViewer,
  items: readonly CreateMenuItem[] = createMenu(),
): readonly CreateMenuItem[] {
  return items.filter(
    (item) =>
      (!item.needs || viewer.can(item.needs)) &&
      (item.needsPlace !== 'task' || viewer.canAddTask) &&
      (item.needsPlace !== 'build' || viewer.canAddBuild) &&
      (item.feature !== 'automations' || viewer.automationsEnabled) &&
      (item.plan === 'any' || !viewer.readOnly),
  );
}
