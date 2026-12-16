// Additional T-08 §6.1–3 inputs. This module also runs unmodified in the pinned T10
// checkout. Keep decisions in the test, never in the snapshot capture.
import { membershipRoles, canSearch, orgAllows } from '../../../apps/portal/src/lib/org-permissions';
import { isTokenManager } from '../../../apps/portal/src/features/api-tokens/token-model';
import { billingAccessFor } from '../../billing/src/server/access';
import { parseRoles, permissionsFor } from '../../../apps/crm/src/server/rbac/permissions';
import * as pm from '../../../apps/projects/src/lib/permissions';
import { parseOrgRole as pmBridge } from '../../pm-bridge/src/permissions';
import { parseOrgRole as pulseApp } from '../../../apps/pulse/src/lib/permissions';
import { parseOrgRole as ledgerApp } from '../../../apps/ledger/src/lib/permissions';
import * as crew from '../../crew-bridge/src/access';
import { CREW_ROLES } from '../../crew-bridge/src/types';
import * as pulse from '../../pulse-bridge/src/access';
import { PULSE_ROLES } from '../../pulse-bridge/src/types';
import * as ledger from '../../ledger-bridge/src/access';
import { LEDGER_ROLES } from '../../ledger-bridge/src/types';
import { isWmsSetupRole } from '../../db/src/wms-access';
import { TEMPLATES } from '../src/apps/core';
import { OrgAction } from './project-actions.json';

const both = [false, true];
const core = [...new Set(TEMPLATES.flatMap((t) => t.permissions))].sort();
export function decisions(input: string | null | undefined) {
  // Non-nullable string APIs use the empty string for a missing membership.
  const raw = input ?? '';
  const project = pm.parseOrgRole(input);
  const crewRole = crew.parseOrgRole(input);
  const pulseRole = pulse.parseOrgRole(input);
  const ledgerRole = ledger.parseOrgRole(input);
  return {
    portal: {
      roles: membershipRoles(input),
      grants: core.filter((p) => orgAllows(raw, p)),
      tokens: isTokenManager(raw),
      search: canSearch(raw),
    },
    billing: both.map((manager) => billingAccessFor(raw, manager, null)),
    crm: permissionsFor(parseRoles(input)).sort(),
    projects: {
      role: project,
      bridge: pmBridge(input),
      actions: (OrgAction as pm.OrgAction[]).filter((key) => pm.canOrg(project, key)),
      money: both.map((isProjectOwner) =>
        pm.canReadMoney({ orgRole: project, memberRole: 'viewer', moneyMinRole: 'editor', isProjectOwner }),
      ),
    },
    crew: {
      role: crewRole,
      defaults: CREW_ROLES.map(
        (defaultMemberRole) =>
          crew.resolveRole({ orgRole: crewRole, defaultMemberRole, explicit: null }).role,
      ),
      scoped: [null, [], ['one']].map((siteIds) =>
        crew.resolveRole({
          orgRole: crewRole,
          defaultMemberRole: 'none',
          explicit: { role: 'supervisor', siteIds },
          linkedPersonId: 'self',
        }),
      ),
    },
    pulse: {
      role: pulseApp(input),
      bridge: pulseRole,
      defaults: PULSE_ROLES.map(
        (defaultMemberRole) =>
          pulse.resolveAccess({ orgRole: pulseRole, defaultMemberRole, explicit: null }).role,
      ),
      // The public reader checks membership before resolving an explicit role.
      explicit: both.map((seesMoney) =>
        pulseRole
          ? pulse.resolveAccess({
              orgRole: pulseRole,
              defaultMemberRole: 'none',
              explicit: { role: 'viewer', seesMoney },
            })
          : pulse.NO_ACCESS,
      ),
    },
    ledger: {
      role: ledgerApp(input),
      bridge: ledgerRole,
      defaults: LEDGER_ROLES.map(
        (defaultMemberRole) =>
          ledger.resolveAccess({ orgRole: ledgerRole, defaultMemberRole, explicit: null }).role,
      ),
      explicit: ['submitter', 'bookkeeper'].flatMap((role) =>
        both.flatMap((canApproveBills) =>
          both.map((seesBalances) => {
            const access = ledger.resolveAccess({
              orgRole: ledgerRole,
              defaultMemberRole: 'none',
              explicit: { role, canApproveBills, seesBalances },
            });
            return {
              role: access.role,
              rights: [...access.rights].sort(),
              seesBalances: access.seesBalances,
            };
          }),
        ),
      ),
    },
    wms: isWmsSetupRole(raw),
  };
}

export const inputs = [
  '',
  ' ',
  ',,',
  'unknown',
  'unknown, other',
  'ownerish',
  'ADMIN',
  'aDmIn, MEMBER',
  'owner',
  'admin',
  'member',
  'guest',
  'viewer',
  'billing',
  'warehouse',
  '  owner , , admin  ',
  'unknown,member,guest,member',
  'member,admin',
  'admin,member',
  'billing,member',
  'guest,viewer',
  'warehouse,admin',
  'billing,warehouse',
  'warehouse,billing',
  'viewer,billing,unknown',
  'guest, viewer, member, admin, owner',
  'deactivated:',
  'deactivated:owner',
  'deactivated:member,admin',
  'DEACTIVATED:member,admin',
  ' member , DeActivated:admin',
  'member, deactivated:admin',
  'admin,deactivated:owner,member',
  'owner,deactivated:admin',
  'billing, DEACTIVATED:member',
  'guest, DeAcTiVaTeD:member, owner',
  'warehouse,deactivated:guest',
  'constructor',
  'toString',
  '__proto__',
];

// Group identical results by app to keep the captured JSON reviewable.
export function capture() {
  const snapshots = inputs.map((input) => ({ input, access: decisions(input) }));
  return Object.fromEntries(
    (Object.keys(snapshots[0].access) as (keyof ReturnType<typeof decisions>)[]).map((app) => {
      const groups = new Map<string, string[]>();
      for (const { input, access } of snapshots) {
        const key = JSON.stringify(access[app]);
        const list = groups.get(key) ?? [];
        list.push(input);
        groups.set(key, list);
      }
      return [app, Array.from(groups, ([key, inputs]) => ({ inputs, access: JSON.parse(key) }))];
    }),
  );
}
