// Import the public app entry points so these cases exercise the same checks after each cutover.
import * as crm from '../../../apps/crm/src/server/rbac/permissions';
import * as crew from '../../../apps/crew/src/lib/permissions';
import * as pulse from '../../../apps/pulse/src/lib/permissions';
import * as pm from '../../../apps/projects/src/lib/permissions';
import * as ledger from '../../ledger-bridge/src/rights';
import { LEDGER_ROLES } from '../../ledger-bridge/src/types';
import * as la from '../../ledger-bridge/src/access';
import * as ca from '../../crew-bridge/src/access';
import * as pa from '../../pulse-bridge/src/access';
import { DEFAULT_ROLE_KEYS, PERMISSION_KEYS } from '../../db/src/wms-permission-catalog';
import { wmsEffectivePermissions } from '../../db/src/wms-access';
import { billingAccessFor } from '../../billing/src/server/access';
import { orgRoles } from '../../auth/src/access-control';
import { isTokenManager } from '../../../apps/portal/src/features/api-tokens/token-model';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rawRoles = [
  '',
  'unknown',
  'owner',
  'admin',
  'member',
  'viewer',
  'guest',
  'billing',
  'warehouse',
  'member,admin',
  'admin,member',
  'billing,member',
  'guest,viewer',
  'warehouse,admin',
  'deactivated:owner',
];
const both = [true, false];
const by = <T extends string>(keys: readonly T[], fn: (key: T) => unknown) =>
  Object.fromEntries(keys.map((key) => [key, fn(key)]));
const keys = <T extends string>(map: Record<T, unknown>) => Object.keys(map) as T[];
// Freeze the original action names separately from the new registry.
function projectActions(name: 'OrgAction' | 'ProjectAction') {
  const src = readFileSync(fileURLToPath(new URL('../test/project-actions.json', import.meta.url)), 'utf8');
  return JSON.parse(src)[name];
}
export function effective() {
  const org = projectActions('OrgAction') as pm.OrgAction[];
  const project = projectActions('ProjectAction') as pm.ProjectAction[];
  const projectRoles = ['owner', 'editor', 'commenter', 'viewer'] as const;
  return {
    core: {
      statements: by(keys(orgRoles), (r) => orgRoles[r].statements),
      access: by(rawRoles, (r) => [isTokenManager(r), ...both.map((m) => billingAccessFor(r, m, null))]),
    },
    crm: by(rawRoles, (r) => crm.permissionsFor(crm.parseRoles(r))),
    projects: {
      org: by(rawRoles, (r) => org.filter((k) => pm.canOrg(pm.parseOrgRole(r), k))),
      project: by(projectRoles, (r) => project.filter((k) => pm.canProject(r, k))),
      money: by(rawRoles, (r) =>
        [...projectRoles, null].flatMap((memberRole) =>
          both.flatMap((isProjectOwner) =>
            projectRoles.map((moneyMinRole) =>
              pm.canReadMoney({ orgRole: pm.parseOrgRole(r), memberRole, isProjectOwner, moneyMinRole }),
            ),
          ),
        ),
      ),
    },
    crew: {
      roles: by(crew.CREW_ROLES, (r) => keys(crew.CREW_ACTION_MIN).filter((k) => crew.canCrew(r, k))),
      defaults: by(rawRoles, (r) =>
        crew.CREW_ROLES.map(
          (defaultMemberRole) =>
            ca.resolveRole({ explicit: null, orgRole: ca.parseOrgRole(r), defaultMemberRole }).role,
        ),
      ),
    },
    pulse: {
      roles: by(pulse.PULSE_ROLES, (r) => [
        keys(pulse.PULSE_ACTION_MIN).filter((k) => pulse.canPulse(r, k)),
        pulse.canSeeWages(r),
        ...both.map((b) => pulse.canSeeMoney(r, b)),
      ]),
      defaults: by(rawRoles, (r) =>
        pulse.PULSE_ROLES.map(
          (defaultMemberRole) =>
            pa.resolveAccess({
              explicit: null,
              orgRole: pa.parseOrgRole(r),
              defaultMemberRole,
              wmsRole: null,
              wmsAccess: 'locked',
            }).role,
        ),
      ),
    },
    ledger: {
      roles: by(LEDGER_ROLES, (r) => both.map((b) => ledger.rightsFor(r, b))),
      defaults: by(rawRoles, (r) =>
        LEDGER_ROLES.map(
          (defaultMemberRole) =>
            la.resolveAccess({ explicit: null, orgRole: la.parseOrgRole(r), defaultMemberRole }).role,
        ),
      ),
    },
    wms: by([...DEFAULT_ROLE_KEYS, 'unknown'], (legacyRole) =>
      both.flatMap((hasProfile) =>
        [[], [PERMISSION_KEYS[0], null, 'unknown']].map((granted) =>
          [...wmsEffectivePermissions({ legacyRole, hasProfile, granted, roleCount: granted.length })].sort(),
        ),
      ),
    ),
  };
}
