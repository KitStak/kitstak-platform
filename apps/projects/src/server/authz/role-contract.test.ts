// CFG-10 (CONFIGURATION_MATRIX.md section 4.1): the Projects rows of the role contract, through the
// path a request takes: the membership gate of the request context, the project role rule
// (`effectiveProjectRole`), then the central checks `orgAllows` and `projectAllows`. The rows are in
// `@kitstak/config-matrix/roles`.
import * as vitest from 'vitest';
import { activeOrgs } from '@kitstak/auth/request-context';
import { describeRoleContract, type RoleRow } from '@kitstak/config-matrix/roles';
import { NAMES } from '@kitstak/permissions/apps/projects';
import {
  effectiveProjectRole,
  ORG_ACTION_MIN,
  parseOrgRole,
  PROJECT_ACTION_MIN,
  type OrgAction,
  type ProjectAction,
} from '@/lib/permissions';
import { PROJECT_ROLES, type ProjectRole } from '@/lib/constants';
import { orgAllows, projectAllows } from '@/server/domain/authz';

const reader = { orgId: 'org', userId: 'user' };
const PROJECT = 'project-1';

const orgActions = Object.keys(ORG_ACTION_MIN) as OrgAction[];
// Money on a program is not a role permission (`canReadMoney`); it is asked here to pin that no role holds it.
const projectActions: ProjectAction[] = [
  ...(Object.keys(PROJECT_ACTION_MIN) as ProjectAction[]),
  'money:read',
];
const idsOf = (actions: readonly string[]) => actions.map((action) => NAMES[action]!);
const memberRole = (value: string | undefined): ProjectRole | null =>
  PROJECT_ROLES.find((role) => role === value) ?? null;

function check(row: RoleRow) {
  const { subject } = row;
  const membership = { id: reader.orgId, name: 'Org', slug: 'org', logo: null, role: subject.orgRole };
  // No active membership: the request has no workspace, so nothing is asked of Projects at all.
  const [org] = activeOrgs([membership], parseOrgRole);
  if (!org) return () => false;
  if (row.level !== 'project')
    return (permission: string) =>
      orgActions.some((action) => NAMES[action] === permission && orgAllows(reader, org.role, action));
  const on = subject.on ?? [];
  const role = effectiveProjectRole({
    orgRole: org.role,
    memberRole: memberRole(subject.appRole),
    visibility: on.includes('private_project') ? 'private' : 'org',
    isProjectOwner: on.includes('project_owner'),
  });
  return (permission: string) =>
    projectActions.some(
      (action) => NAMES[action] === permission && projectAllows(reader, PROJECT, role, action),
    );
}

describeRoleContract(vitest, {
  app: 'projects',
  askable: (row) => idsOf(row.level === 'project' ? projectActions : orgActions),
  check,
});
