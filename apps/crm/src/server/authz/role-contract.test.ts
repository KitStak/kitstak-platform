// CFG-10 (CONFIGURATION_MATRIX.md section 4.1): the CRM rows of the role contract, through the path
// `withApi` takes: the member role string parsed by `parseRoles`, then the central check `crmAllows`.
// The rows are in `@kitstak/config-matrix/roles`.
import * as vitest from 'vitest';
import { describeRoleContract, type RoleRow } from '@kitstak/config-matrix/roles';
import { crmAllows } from '@/server/rbac/authorize';
import { PERMISSIONS, parseRoles, permissionIds, type Permission } from '@/server/rbac/permissions';

const reader = { orgId: 'org', userId: 'user' };

/** Registry id to the CRM permissions that stand for it (`team:write` is three organization ids). */
const namesOf = new Map<string, Permission[]>();
for (const permission of PERMISSIONS)
  for (const id of permissionIds(permission)) namesOf.set(id, [...(namesOf.get(id) ?? []), permission]);

function check(row: RoleRow) {
  const roles = parseRoles(row.subject.orgRole);
  return (permission: string) =>
    (namesOf.get(permission) ?? []).some((name) => crmAllows(reader, roles, name));
}

describeRoleContract(vitest, { app: 'crm', askable: [...namesOf.keys()], check });
