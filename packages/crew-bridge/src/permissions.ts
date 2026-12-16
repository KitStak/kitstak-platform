/**
 * Crew roles through KitStak's central permissions (T-08, `@kitstak/permissions`). A Crew role is the
 * `crew.<role>` role template, granted with its site scope (PR-6: a supervisor tied to sites holds those sites,
 * everyone else `all`, written out instead of null); a login linked to a live person adds `crew.linked_person`
 * (the self rights). Pure and safe in client components: it reads Crew's templates only, never the whole
 * registry. The server check is `./authorize`.
 */
import { NAMES, TEMPLATES } from '@kitstak/permissions/apps/crew';
import { assignmentOf, effectivePermissions } from '@kitstak/permissions/effective';
import type { RoleAssignment } from '@kitstak/permissions/types';
import type { CrewAccess, CrewRole } from './types';

/** Today's Crew name (`punch:edit`) to its registry id (`crew.punches.edit`). */
export function crewPermission(name: string): string {
  const id = NAMES[name];
  if (!id) throw new Error('No Crew permission for ' + name);
  return id;
}

const template = (id: string, sites: 'all' | readonly string[]): RoleAssignment => {
  const found = TEMPLATES.find((t) => t.id === id);
  if (!found) throw new Error('Unknown Crew template ' + id);
  return assignmentOf(found, { site: sites });
};

/** The central role assignments of one person in Crew. */
export function crewAssignments(
  access: Pick<CrewAccess, 'role' | 'siteIds' | 'linkedPersonId'>,
): readonly RoleAssignment[] {
  const out: RoleAssignment[] = [];
  if (access.role !== 'none')
    out.push(
      template(
        'crew.' + access.role,
        access.role === 'supervisor' && access.siteIds ? access.siteIds : 'all',
      ),
    );
  if (access.linkedPersonId) out.push(template('crew.linked_person', 'all'));
  return out;
}

/** Whether a role holds one of today's Crew actions, read from the central template. */
export function crewRoleCan(role: CrewRole | null | undefined, action: string): boolean {
  if (!role || role === 'none') return false;
  return effectivePermissions(
    { assignments: crewAssignments({ role, siteIds: null, linkedPersonId: null }) },
    'crew',
  ).has(crewPermission(action));
}

export { minimumRoles } from '@kitstak/permissions/effective';
export { NAMES as CREW_NAMES, TEMPLATES as CREW_TEMPLATES };

export type CrewGrantView = { readonly role: CrewRole; readonly assignments?: readonly RoleAssignment[] };

export function grantsAction(view: CrewGrantView, action: string): boolean {
  return effectivePermissions({ assignments: view.assignments ?? [] }, 'crew').has(crewPermission(action));
}
