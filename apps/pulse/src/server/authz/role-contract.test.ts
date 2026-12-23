// CFG-10 (CONFIGURATION_MATRIX.md section 4.1): the Pulse rows of the role contract, through the
// path a request takes: the membership gate of the request context, Pulse's role resolver, then the
// central check `pulseAllows` the way `requirePulse` asks it. The rows are in
// `@kitstak/config-matrix/roles`.
import * as vitest from 'vitest';
import { activeOrgs } from '@kitstak/auth/request-context';
import { describeRoleContract, type RoleRow } from '@kitstak/config-matrix/roles';
import { pulseAllows } from '@kitstak/pulse-bridge/authorize';
import { PULSE_NAMES } from '@kitstak/pulse-bridge/permissions';
import { isPulseRole, parseOrgRole } from '@/lib/permissions';
import { resolveAccess } from '@/server/domain/access';

const reader = { orgId: 'org', userId: 'user' };

/** Registry id to the names Pulse asks by (`pulse.money.read` is `canSeeMoney`). */
const namesOf = new Map<string, string[]>();
for (const [name, id] of Object.entries(PULSE_NAMES)) namesOf.set(id, [...(namesOf.get(id) ?? []), name]);

function check(row: RoleRow) {
  const { subject } = row;
  const membership = { id: reader.orgId, name: 'Org', slug: 'org', logo: null, role: subject.orgRole };
  // No active membership: the request has no workspace, so nothing is asked of Pulse at all.
  const [org] = activeOrgs([membership], parseOrgRole);
  if (!org) return () => false;
  const fallback = subject.defaultMemberRole;
  const access = resolveAccess({
    explicit: subject.appRole
      ? { role: subject.appRole, seesMoney: Boolean(subject.on?.includes('sees_money')) }
      : null,
    orgRole: org.role,
    defaultMemberRole: isPulseRole(fallback) ? fallback : 'none',
  });
  return (permission: string) =>
    (namesOf.get(permission) ?? []).some((name) =>
      pulseAllows(reader, access.role, access.seesMoneySwitch, name),
    );
}

describeRoleContract(vitest, { app: 'pulse', askable: [...namesOf.keys()], check });
