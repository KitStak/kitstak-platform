// Reads today's role tables through the same public entry points as `effective.ts`.
import * as crm from '../../../apps/crm/src/server/rbac/permissions';
import * as crew from '../../../apps/crew/src/lib/permissions';
import * as pulse from '../../../apps/pulse/src/lib/permissions';
import * as pm from '../../../apps/projects/src/lib/permissions';
import * as ledger from '../../ledger-bridge/src/rights';
import { LEDGER_ROLES, LEDGER_ROLE_LABELS } from '../../ledger-bridge/src/types';
import { DEFAULT_ROLE_KEYS } from '../../db/src/wms-permission-catalog';
import { wmsEffectivePermissions } from '../../db/src/wms-access';
import { billingAccessFor } from '../../billing/src/server/access';
import { orgRoles } from '../../auth/src/access-control';
import { isTokenManager } from '../../../apps/portal/src/features/api-tokens/token-model';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fromToday, idFor } from '../src/registry';
import type { RoleTemplate } from '../src/types';

const ids = (model: string, keys: Iterable<string>) =>
  [...new Set([...keys].map((k) => idFor(model, k)))].sort();
const projectActions = (name: 'OrgAction' | 'ProjectAction') =>
  JSON.parse(readFileSync(resolve('test/project-actions.json'), 'utf8'))[name] as string[];

const WMS_LABELS: Record<string, string> = {
  admin: 'WMS Admin',
  manager: 'WMS Supervisor',
  operator: 'WMS Clerk',
  viewer: 'WMS Viewer',
};

export function templatesFromToday(): RoleTemplate[] {
  const out: RoleTemplate[] = [];
  for (const role of LEDGER_ROLES) {
    if (role === 'none') continue;
    const rights = ledger.rightsFor(role, false);
    const permissions = ids('ledger', rights);
    // `seesBalances` is `money:read` or the switch (ledger-bridge access.ts).
    if (rights.includes('money:read')) permissions.push(idFor('ledger', 'seesBalances'));
    out.push({
      id: 'ledger.' + role,
      app: 'ledger',
      label: 'Ledger ' + LEDGER_ROLE_LABELS[role],
      today: role,
      permissions: permissions.sort(),
    });
  }
  out.push({
    id: 'ledger.approves_bills',
    app: 'ledger',
    label: 'Approves bills',
    today: 'can_approve_bills',
    addOn: true,
    permissions: [idFor('ledger', 'bill:approve')],
  });
  out.push({
    id: 'ledger.sees_balances',
    app: 'ledger',
    label: 'Sees balances',
    today: 'sees_balances',
    addOn: true,
    permissions: [idFor('ledger', 'seesBalances')],
  });

  const crewActions = Object.keys(crew.CREW_ACTION_MIN) as crew.CrewAction[];
  for (const role of crew.CREW_ROLES) {
    if (role === 'none') continue;
    out.push({
      id: 'crew.' + role,
      app: 'crew',
      label: 'Crew ' + crew.CREW_ROLE_LABELS[role],
      today: role,
      permissions: ids(
        'crew',
        crewActions.filter((a) => crew.canCrew(role, a)),
      ),
    });
  }
  out.push({
    id: 'crew.linked_person',
    app: 'crew',
    label: 'Linked person',
    today: 'canSelf',
    addOn: true,
    permissions: ids('crew', ['self:clock', 'self:read', 'self:request']),
  });

  const pulseActions = Object.keys(pulse.PULSE_ACTION_MIN) as pulse.PulseAction[];
  for (const role of pulse.PULSE_ROLES) {
    if (role === 'none') continue;
    const permissions = ids(
      'pulse',
      pulseActions.filter((a) => pulse.canPulse(role, a)),
    );
    if (pulse.canImportStream(role, pulse.SUPERVISOR_IMPORT_STREAMS[0]))
      permissions.push(idFor('pulse', 'canImportStream'));
    if (pulse.canSeeMoney(role, false)) permissions.push(idFor('pulse', 'canSeeMoney'));
    if (pulse.canSeeWages(role)) permissions.push(idFor('pulse', 'canSeeWages'));
    out.push({
      id: 'pulse.' + role,
      app: 'pulse',
      label: 'Pulse ' + pulse.PULSE_ROLE_LABELS[role],
      today: role,
      permissions: [...new Set(permissions)].sort(),
    });
  }
  out.push({
    id: 'pulse.sees_money',
    app: 'pulse',
    label: 'Sees money',
    today: 'sees_money',
    addOn: true,
    permissions: [idFor('pulse', 'canSeeMoney')],
  });

  const org = projectActions('OrgAction') as pm.OrgAction[];
  for (const role of pm.ORG_ROLES)
    out.push({
      id: 'projects.' + role,
      app: 'projects',
      label: 'Projects ' + role[0]!.toUpperCase() + role.slice(1),
      today: role,
      permissions: ids(
        'projects',
        org.filter((a) => pm.canOrg(role, a)),
      ),
    });
  const project = projectActions('ProjectAction') as pm.ProjectAction[];
  for (const role of ['owner', 'editor', 'commenter', 'viewer'] as const)
    out.push({
      id: 'projects.project_' + role,
      app: 'projects',
      label: 'Project ' + role[0]!.toUpperCase() + role.slice(1),
      today: 'project ' + role,
      relation: 'project',
      permissions: ids(
        'projects',
        project.filter((a) => pm.canProject(role, a)),
      ),
    });

  for (const role of DEFAULT_ROLE_KEYS)
    out.push({
      id: 'wms.' + role,
      app: 'wms',
      label: WMS_LABELS[role]!,
      today: role,
      permissions: ids(
        'wms',
        wmsEffectivePermissions({ legacyRole: role, hasProfile: true, granted: [], roleCount: 0 }),
      ),
    });
  // Organization (T-20 section 4.2): what Better Auth grants, the organization checks CRM makes under the org role,
  // billing, token management and the Portal setup guide, for each org role string.
  const coreRoles = ['owner', 'admin', 'member', 'viewer', 'guest', 'billing', 'warehouse'] as const;
  for (const role of coreRoles) {
    const statements = orgRoles[role].statements as Readonly<Record<string, readonly string[]>>;
    const held = new Set<string>(
      Object.entries(statements).flatMap(([resource, actions]) =>
        actions.flatMap((action) => fromToday('better_auth', resource + ':' + action)),
      ),
    );
    if (crm.isOrgRole(role))
      for (const key of crm.permissionsFor([role]))
        for (const id of fromToday('crm', key)) if (id.startsWith('core.')) held.add(id);
    const billing = billingAccessFor(role, false, null);
    if (billing.canView) held.add(idFor('fn', 'canView'));
    if (billing.canManage) held.add(idFor('fn', 'canManage'));
    if (billing.canStartTrial) held.add(idFor('fn', 'canStartTrial'));
    if (billing.canAssignManagers) held.add(idFor('fn', 'canAssignManagers'));
    if (isTokenManager(role)) held.add(idFor('fn', 'isTokenManager'));
    // Any member may make a token for themselves (AF-25); owners and admins run the setup guide (MANAGER_ROLES).
    held.add('core.api_tokens.create');
    if (role === 'owner' || role === 'admin') held.add(idFor('fn', 'requireManager'));
    out.push({
      id: 'core.' + role,
      app: 'core',
      label: role[0]!.toUpperCase() + role.slice(1),
      today: role,
      permissions: [...held].sort(),
    });
  }

  // CRM (section 4.3): CRM's own permissions of each org role; its organization ones are in the core templates.
  for (const role of crm.ORG_ROLES) {
    const held = new Set(
      crm
        .permissionsFor([role])
        .flatMap((key) => fromToday('crm', key))
        .filter((id) => id.startsWith('crm.')),
    );
    // The owner and admin bypasses in CRM's services, named (section 3.4).
    if (role === 'owner' || role === 'admin')
      for (const id of ['crm.boards.read_all', 'crm.api_tokens.read_all', 'crm.trash.purge']) held.add(id);
    out.push({
      id: 'crm.' + role,
      app: 'crm',
      label: 'CRM ' + role[0]!.toUpperCase() + role.slice(1),
      today: role,
      permissions: [...held].sort(),
    });
  }
  return out;
}
