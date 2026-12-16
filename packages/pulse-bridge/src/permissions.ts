/**
 * Pulse roles through KitStak's central permissions (T-08, `@kitstak/permissions`). A Pulse role is the
 * `pulse.<role>` role template; the per person "sees money" switch adds `pulse.sees_money`. Pure and safe in
 * client components: it reads Pulse's templates only, never the whole registry. The server check is
 * `./authorize`.
 */
import { NAMES, TEMPLATES } from '@kitstak/permissions/apps/pulse';
import {
  assignmentOf,
  effectivePermissions,
  fieldDenies,
  holds,
  unscopedAssignments,
} from '@kitstak/permissions/effective';
import type { RoleAssignment } from '@kitstak/permissions/types';
import { PULSE_ROLES, type PulseRole } from './types';

/** Today's Pulse name (`job:manage`, `canSeeMoney`) to its registry id. */
export function pulsePermission(name: string): string {
  const id = NAMES[name];
  if (!id) throw new Error('No Pulse permission for ' + name);
  return id;
}

const template = (id: string): RoleAssignment => {
  const found = TEMPLATES.find((t) => t.id === id);
  if (!found) throw new Error('Unknown Pulse template ' + id);
  return assignmentOf(found);
};

/** The central role assignments of one person in Pulse. */
export function pulseAssignments(
  role: PulseRole | null | undefined,
  seesMoneySwitch = false,
): readonly RoleAssignment[] {
  if (!role || role === 'none') return [];
  return seesMoneySwitch
    ? [template('pulse.' + role), template('pulse.sees_money')]
    : [template('pulse.' + role)];
}

/** Every registry permission the role (and switch) holds in Pulse. */
export function pulsePermissions(
  role: PulseRole | null | undefined,
  seesMoneySwitch = false,
): ReadonlySet<string> {
  return effectivePermissions({ assignments: pulseAssignments(role, seesMoneySwitch) }, 'pulse');
}

export { minimumRoles } from '@kitstak/permissions/effective';
export { NAMES as PULSE_NAMES, TEMPLATES as PULSE_TEMPLATES };

/** Identical field filtering for the app, sibling reads and exports. A deny on any grant wins. */
export function pulseGrants(rows: readonly RoleAssignment[]) {
  const assignments = unscopedAssignments(rows);
  const role =
    PULSE_ROLES.find((name) =>
      assignments.some((grant) => grant.role === 'pulse.' + name && grant.permissions.length > 0),
    ) ?? 'none';
  const denies = fieldDenies({ assignments }, 'pulse');
  return {
    assignments,
    role,
    seesMoneySwitch: assignments.some((a) => a.role === 'pulse.sees_money' && a.permissions.length > 0),
    seesMoney: holds({ assignments }, 'pulse.money.read') && !denies.includes('pulse.money'),
    seesWages: holds({ assignments }, 'pulse.wages.read') && !denies.includes('pulse.wages'),
  };
}

export type PulseGrantView = { readonly role: PulseRole; readonly assignments?: readonly RoleAssignment[] };

export function grantsAction(view: PulseGrantView, action: string): boolean {
  return effectivePermissions({ assignments: view.assignments ?? [] }, 'pulse').has(pulsePermission(action));
}

export { isSuspendedMembership } from '@kitstak/permissions/effective';
