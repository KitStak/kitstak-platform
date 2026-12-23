import 'server-only';
import { and, eq, inArray } from 'drizzle-orm';
import { canAccess } from '@kitstak/capabilities';
import { isAuditCursor, listAudit, type AuditSource } from '@kitstak/db/audit';
import { member, user } from '@kitstak/db/schema';
import type { Module } from '@kitstak/entitlements';
import { holds, unscopedAssignments } from '@kitstak/permissions';
import { launcherTiles } from '@/lib/launcher-access';
import { membershipRoles } from '@/lib/org-permissions';
import { launcherGrants, readLauncherAppRoles } from './app-access';
import { db } from './db';
import { getOrgPlan } from './entitlements';
import { resolveActiveOrg, type OrgSummary } from './orgs';
import { portalAssignments, portalGrant } from './portal-permissions';
import { requirePageSession } from './session';

export const auditPath = '/settings/organization/audit';

export async function canReadAudit(org: OrgSummary, userId: string) {
  if (!membershipRoles(org.roleString).some((role) => role === 'owner' || role === 'admin')) return false;
  const assignments = await portalAssignments(org, userId);
  if (!assignments.some((a) => (a.role === 'core.owner' || a.role === 'core.admin') && a.permissions.length))
    return false;
  const principal = { kind: 'session', orgId: org.id, userId, assignments } as const;
  const { disabled } = await getOrgPlan(org.id);
  return ['core.org.update', 'core.api_tokens.manage_all', 'core.members.read', 'core.billing.read'].every(
    (permission) => portalGrant(principal, org.id, disabled, permission),
  );
}

// Check the plan against a read. Where there is no audit permission, also
// require the administrative grant without asking the plan to allow a write.
const permission: Record<Module, { read: string; admin?: string }> = {
  crm: { read: 'crm.audit.read' },
  wms: { read: 'wms.roles.change_log' },
  projects: { read: 'projects.members.read', admin: 'projects.workspace.manage' },
  crew: { read: 'crew.workspace.read', admin: 'crew.roles.manage' },
  pulse: { read: 'pulse.workspace.read', admin: 'pulse.roles.manage' },
  ledger: { read: 'ledger.money.read', admin: 'ledger.roles.manage' },
};

async function visibleSources(org: OrgSummary, userId: string) {
  const orgId = org.id;
  const { modules, disabled } = await getOrgPlan(orgId);
  const offered = (app: Module) => modules.some((m) => m.module === app && m.entitled);
  const wmsViewOnly = modules.some((m) => m.module === 'wms' && m.plan.access === 'read_only');
  const [roles, grants] = await Promise.all([
    readLauncherAppRoles({ orgId, userId, roleString: org.roleString, wmsViewOnly }, offered),
    launcherGrants(orgId, userId, offered),
  ]);
  const tile = launcherTiles(offered, roles, grants, org.roleString);
  const sources: AuditSource[] = ['core', 'portal'];
  for (const { module: app, plan } of modules) {
    if (!tile(app).opens) continue;
    const assignments = unscopedAssignments(grants.get(app) ?? []);
    const { read, admin } = permission[app];
    if (admin && !holds({ assignments }, admin)) continue;
    const decision = canAccess(
      {
        orgId,
        entitlements: { [app]: plan.access === 'read_only' ? 'view_only' : plan.access },
        settings: Object.fromEntries([...disabled].map((id) => [id, false])),
      },
      { apps: [app], principal: { kind: 'session', userId, orgId, assignments } },
      { permission: read },
      { orgId },
    );
    if (decision.allow) sources.push(app);
  }
  return sources;
}

const actions = new Map(
  Object.entries({
    'auth.sign_in': 'Signed in',
    'auth.sign_in_failed': 'Sign-in failed',
    'auth.organization_switched': 'Switched organization',
    'auth.forbidden': 'Access denied',
    'api_token.created': 'API token created',
    'api_token.authenticated': 'API token authenticated',
    'api_token.revoked': 'API token revoked',
    'api_token.used': 'API token used',
    'api_token.denied': 'API token access denied',
    'api_token.failed': 'API token request failed',
    'security.recorded': 'Security event recorded',
    'billing.recorded': 'Billing event recorded',
    'activity.recorded': 'Activity recorded',
  }),
);
const subjects = new Map(
  Object.entries({
    organization: 'Organization',
    member: 'Membership',
    member_roles: 'Role assignment',
    roles: 'Role',
    role_permissions: 'Role permission',
    customer: 'Customer',
    project: 'Project',
    invoice: 'Invoice',
    task: 'Task',
    order: 'Order',
    employee: 'Employee',
    job: 'Job',
    account: 'Account',
    item: 'Item',
    vendor: 'Vendor',
    product: 'Product',
    contact: 'Contact',
    warehouse: 'Warehouse',
  }),
);
export function eventLabel(action: string, type: string) {
  const subject = subjects.get(type);
  const [table, operation, more] = action.split('.');
  if (more === undefined && table && operation) {
    if (
      table === 'activity' &&
      [
        'created',
        'updated',
        'deleted',
        'archived',
        'restored',
        'approved',
        'rejected',
        'sent',
        'linked',
        'unlinked',
      ].includes(operation)
    )
      return (subject ?? 'Record') + ' ' + operation;
    const verb = new Map([
      ['insert', 'created'],
      ['update', 'updated'],
      ['delete', 'deleted'],
    ]).get(operation);
    if (verb && subjects.has(table)) return subjects.get(table) + ' ' + verb;
  }
  return actions.get(action) ?? 'Activity recorded';
}

const fieldNames = new Map(
  Object.entries({
    name: 'Name',
    slug: 'URL',
    logo: 'Logo',
    role: 'Role',
    user_id: 'Member',
    app: 'App',
    label: 'Label',
    based_on: 'Base role',
    template: 'Template',
    role_id: 'Role',
    scopes: 'Scope',
    permission: 'Permission',
    effect: 'Effect',
  }),
);

export type HistoryParams = { source?: string | string[]; before?: string | string[] };
/** The person and their organization, or null when their role does not include the audit history. */
export async function auditReader() {
  const session = await requirePageSession(auditPath);
  const org = await resolveActiveOrg(session);
  const userId = session.user.id;
  if (
    !org ||
    (session.session.activeOrganizationId && session.session.activeOrganizationId !== org.id) ||
    !(await canReadAudit(org, userId))
  )
    return null;
  return { org, userId };
}

export async function readHistory({ source = 'core', before }: HistoryParams) {
  const reader = await auditReader();
  if (!reader) return null;
  const { org, userId } = reader;
  const sources = await visibleSources(org, userId);
  const selected = sources.find((s) => s === source);
  if (!selected || (before !== undefined && (typeof before !== 'string' || !isAuditCursor(before))))
    return null;
  const header = { organization: org.name, sources, selected };
  try {
    const { events, nextCursor } = await listAudit(db, {
      orgId: org.id,
      source: selected,
      before,
      limit: 25,
    });
    if (events.some((row) => row.orgId !== org.id || row.source !== selected)) return null;
    const ids = events.flatMap((e) => (e.actorId ? [e.actorId] : []));
    // Resolve names only for current members of this organization.
    const people = ids.length
      ? await db
          .select({ id: user.id, name: user.name })
          .from(member)
          .innerJoin(user, eq(member.userId, user.id))
          .where(and(eq(member.organizationId, org.id), inArray(member.userId, ids)))
      : [];
    const names = new Map(people.map((p) => [p.id, p.name]));
    return {
      ...header,
      page: {
        nextCursor,
        entries: events.map((e) => ({
          fields: e.changes
            .map((key) => fieldNames.get(key))
            .filter(Boolean)
            .join(' · '),
          at: e.at,
          action: eventLabel(e.action, e.entityType),
          actor: e.actorId ? (names.get(e.actorId) ?? 'Unknown user') : 'No actor recorded',
        })),
      },
    };
  } catch {
    return { ...header, page: null };
  }
}
