/**
 * The create menu of the top bar, as data. One list says what can be created, which right it needs,
 * whether it needs a project the person can add to, which feature has to be on and whether a view only plan still offers it; `createMenuFor` filters
 * it. The top bar only draws the result, so a new entry never carries its own inline check.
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
   * The entry adds work to a project, so it needs a project this person can add to. That right is
   * per project (`task:create`, the editor role), so no org right can stand in for it.
   */
  readonly needsEditableProject?: true;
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
      needsEditableProject: true,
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
          needsEditableProject: true,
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
  /** There is a project or program this person can add a task or a build to. */
  readonly hasEditableProject: boolean;
}

/** The part of a project the create menu reads. */
export interface CreateMenuProject {
  readonly role: string | null;
  readonly archivedAt?: unknown;
}

/**
 * True when the person can add work to one of these projects: an owner or an editor of a project
 * that is not archived, which is the list the quick add dialog offers. `undefined` means the list
 * has not loaded yet; the entries stay until it has, so the menu does not lose rows and gain them
 * back on every page load.
 */
export function hasEditableProject(projects: readonly CreateMenuProject[] | undefined): boolean {
  if (!projects) return true;
  return projects.some(
    (project) => !project.archivedAt && (project.role === 'owner' || project.role === 'editor'),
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
      (!item.needsEditableProject || viewer.hasEditableProject) &&
      (item.feature !== 'automations' || viewer.automationsEnabled) &&
      (item.plan === 'any' || !viewer.readOnly),
  );
}
