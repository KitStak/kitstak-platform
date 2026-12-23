/**
 * Where the build menu offers to move a build. A place is listed only when the person may add a
 * build there: a program needs `build:plan` (`canPlan`), a project needs the owner or editor role.
 * The same two rules as the build form of quick add (build-quick-add.tsx), so the menu never offers
 * a move the server would refuse.
 */
export interface MoveTargetProgram {
  readonly key: string;
  readonly archivedAt?: unknown;
  readonly status?: string;
  readonly canPlan: boolean;
}

export interface MoveTargetProject {
  readonly role: string | null;
  readonly archivedAt?: unknown;
  readonly isTemplate?: boolean;
  readonly kind?: string;
}

/** The other programs this person can move a build to. */
export function programsToMoveTo<T extends MoveTargetProgram>(
  programs: readonly T[] | undefined,
  currentKey: string,
): T[] {
  return (programs ?? []).filter(
    (entry) => entry.key !== currentKey && !entry.archivedAt && entry.status !== 'archived' && entry.canPlan,
  );
}

/** The projects this person can move a build to. */
export function projectsToMoveTo<T extends MoveTargetProject>(projects: readonly T[] | undefined): T[] {
  return (projects ?? []).filter(
    (entry) =>
      !entry.archivedAt &&
      !entry.isTemplate &&
      (entry.role === 'owner' || entry.role === 'editor') &&
      entry.kind !== 'program',
  );
}
