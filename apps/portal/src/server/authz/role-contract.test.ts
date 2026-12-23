// CFG-10 (CONFIGURATION_MATRIX.md section 4.1): the Portal rows of the role contract, through the
// real server check `portalAllows` (membership roles, Core grants, the capability gate), and the
// search sources each org role reaches. The rows are in `@kitstak/config-matrix/roles`. No database:
// with Core role tables off, the grants come from the role templates, and no feature is switched off.
import * as vitest from 'vitest';
import { MODULES } from '@kitstak/entitlements/modules';
import { PERMISSIONS } from '@kitstak/permissions';
import { describeRoleContract, PORTAL_SEARCH_CONTRACT, type RoleRow } from '@kitstak/config-matrix/roles';

vitest.vi.mock('./../db', () => ({ db: {} }));
vitest.vi.mock('@kitstak/entitlements', () => ({ disabledFeatures: async () => new Set<string>() }));

const { portalAllows } = await import('@/server/portal-permissions');
const { searchModules } = await import('@/lib/org-permissions');

const askable = PERMISSIONS.map((permission) => permission.id).filter((id) => /^(core|portal)\./.test(id));

function check(row: RoleRow) {
  const org = { id: 'org', roleString: row.subject.orgRole };
  return (permission: string) => portalAllows(org, 'user', permission);
}

describeRoleContract(vitest, { app: 'portal', askable, check });

vitest.describe('role contract: portal search sources (CONFIGURATION_MATRIX.md section 4.1)', () => {
  const everyApp = MODULES.map((module) => ({ module, entitled: true }));
  vitest.it.each(PORTAL_SEARCH_CONTRACT)('org role "$orgRole" searches $sources', ({ orgRole, sources }) => {
    vitest.expect(searchModules(orgRole, everyApp)).toEqual(sources);
  });
});
