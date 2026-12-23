// CFG-10 (CONFIGURATION_MATRIX.md section 4.1): the Crew rows of the role contract, through the path
// a request takes: the membership gate of the request context, Crew's role resolver, then the
// central check `crewAllows` the way `requireCrew` asks it. The rows are in
// `@kitstak/config-matrix/roles`.
import * as vitest from 'vitest';
import { activeOrgs } from '@kitstak/auth/request-context';
import { describeRoleContract, type RoleRow } from '@kitstak/config-matrix/roles';
import { crewForAction, resolveRole } from '@kitstak/crew-bridge';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { CREW_NAMES } from '@kitstak/crew-bridge/permissions';
import { parseOrgRole } from '@/lib/permissions';

const reader = { orgId: 'org', userId: 'user' };

/** Registry id to the names Crew asks by (`crew.people.manage` is `person:manage` and `requireManage`). */
const namesOf = new Map<string, string[]>();
for (const [name, id] of Object.entries(CREW_NAMES)) namesOf.set(id, [...(namesOf.get(id) ?? []), name]);

function check(row: RoleRow) {
  const { subject } = row;
  const membership = { id: reader.orgId, name: 'Org', slug: 'org', logo: null, role: subject.orgRole };
  // No active membership: the request has no workspace, so nothing is asked of Crew at all.
  const [org] = activeOrgs([membership], parseOrgRole);
  if (!org) return () => false;
  const access = resolveRole({
    explicit: subject.appRole ? { role: subject.appRole, siteIds: null } : null,
    orgRole: org.role,
    defaultMemberRole: subject.defaultMemberRole ?? null,
    linkedPersonId: subject.on?.includes('linked_person') ? 'person' : null,
  });
  return (permission: string) =>
    (namesOf.get(permission) ?? []).some((name) => crewAllows(reader, crewForAction(access, name), name));
}

describeRoleContract(vitest, { app: 'crew', askable: [...namesOf.keys()], check });
