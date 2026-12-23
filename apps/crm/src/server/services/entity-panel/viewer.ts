/**
 * Who opens an entity panel in the CRM, as the panel resolver reads them (UX-09, T-25): the organization's plan
 * and switches, and the person's roles in the CRM, Core and the account's other apps. Everything is read on the
 * server for this request; nothing comes from the browser. A sibling's roles come from that app's bridge, by
 * its own rule. An app whose roles cannot be read grants nothing, so its section does not show.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { Actor, Tenant } from '@kitstak/capabilities';
import { anyPlace, panelActor, panelSection, panelTenant } from '@kitstak/capabilities/entity-panel';
import { templateAssignment } from '@kitstak/db/member-roles';
import { wmsClientAssignments, type WmsClientReach } from '@kitstak/db/wms-client-access';
import { findWmsTenantSchema, wmsTable } from '@kitstak/db/wms-tenants';
import { disabledFeatures, type EntitlementsDb } from '@kitstak/entitlements';
import { resolveLedgerAccess, type BridgeExecutor } from '@kitstak/ledger-bridge';
import type { RoleAssignment } from '@kitstak/permissions';
import { assignmentOf } from '@kitstak/permissions/effective';
import { projectViewer } from '@kitstak/pm-bridge';
import { resolvePulseAccess } from '@kitstak/pulse-bridge';
import { orgModuleAccess } from '@/server/entitlements';
import { logger } from '@/server/logger';
import { roleTemplates } from '@/server/rbac/permissions';
import type { ServiceContext } from '../context';

export interface Reader {
  readonly orgId: string;
  readonly userId: string;
}

const bridgeDb = (ctx: ServiceContext) => ctx.db as unknown as BridgeExecutor;

export function panelReadFailed(what: string, error: unknown): void {
  logger.warn('crm.entity_panel_read_failed', {
    what,
    error: error instanceof Error ? error.message : String(error),
  });
}

/** The organization's plan level in every app and its capability switches. */
export async function panelOrg(ctx: ServiceContext): Promise<Tenant> {
  const [levels, off] = await Promise.all([
    orgModuleAccess(ctx.orgId),
    disabledFeatures(ctx.db as unknown as EntitlementsDb, ctx.orgId),
  ]);
  return panelTenant(
    ctx.orgId,
    levels,
    [...off].map((capability) => [capability, false] as const),
  );
}

/** The person's CRM and Core roles, as the request already resolved them. */
export function hostAssignments(ctx: Pick<ServiceContext, 'assignments' | 'roles'>): RoleAssignment[] {
  const held =
    ctx.assignments ?? ctx.roles.flatMap((role) => roleTemplates(role).map((t) => assignmentOf(t)));
  return held.filter((a) => a.app === 'crm' || a.app === 'core');
}

async function orNothing(what: string, read: () => Promise<readonly RoleAssignment[]>) {
  try {
    return await read();
  } catch (error) {
    panelReadFailed(what, error);
    return [];
  }
}

/** The person's Ledger roles, as Ledger itself decides them. */
export const ledgerRoles = (ctx: ServiceContext, who: Reader) =>
  orNothing('ledger roles', async () => (await resolveLedgerAccess(bridgeDb(ctx), who)).assignments);

/**
 * The person's right to read profit in Pulse. The bridge answers rights, not roles, so a custom Pulse role
 * counts like a template: one grant with exactly what the bridge allows.
 */
export const pulseRoles = (ctx: ServiceContext, who: Reader) =>
  orNothing('pulse roles', async () => {
    const access = await resolvePulseAccess(bridgeDb(ctx), who);
    if (access.canRead === false || !access.seesMoney) return [];
    return [
      {
        app: 'pulse',
        role: 'pulse.viewer',
        permissions: ['pulse.workspace.read', panelSection('pulse.customer.profit').permission],
      },
    ];
  });

/**
 * The person's Projects roles, and the section's own read on exactly the projects the bridge showed them, since
 * the bridge does not say which project role the person holds on each.
 */
export const projectsRoles = (ctx: ServiceContext, who: Reader, shown: readonly string[]) =>
  orNothing('projects roles', async () => {
    const viewer = await projectViewer(bridgeDb(ctx), who);
    if (!viewer) return [];
    const own = viewer.grants ?? [templateAssignment('projects', 'projects.' + viewer.role)];
    return [
      ...own.flatMap((role) => (role ? [role] : [])),
      ...(shown.length
        ? [
            {
              app: 'projects' as const,
              role: 'projects.project_viewer',
              permissions: [panelSection('projects.customer.projects').permission],
              scopes: { project: shown },
            },
          ]
        : []),
    ];
  });

export interface WarehouseClient extends WmsClientReach {
  readonly schema: string;
  readonly client: string;
}

/**
 * The account's client in the organization's own warehouse, and what the person may do for it there. The client
 * has the id of the shared customer. Null when there is no warehouse or no such client.
 */
export async function warehouseClient(
  ctx: ServiceContext,
  who: Reader,
  customerId: string,
): Promise<WarehouseClient | null> {
  try {
    const schema = await findWmsTenantSchema(ctx.db, ctx.orgId);
    if (!schema) return null;
    const found = await ctx.db.execute<{ id: string }>(
      sql`select id::text as id from ${wmsTable(schema, 'clients')} where id::text = ${customerId} limit 1`,
    );
    const client = found.rows[0]?.id;
    if (!client) return null;
    const reach = await wmsClientAssignments(ctx.db as never, who, schema, client, (error) =>
      panelReadFailed('warehouse roles', error),
    );
    return { ...reach, schema, client };
  } catch (error) {
    panelReadFailed('warehouse client', error);
    return null;
  }
}

/** A role never arrives under another app's name. */
const only = (app: RoleAssignment['app'], roles: readonly RoleAssignment[]) =>
  roles.filter((role) => role.app === app);

/** The signed in person for the resolver. */
export function panelUser(
  ctx: Pick<ServiceContext, 'assignments' | 'roles'>,
  who: Reader,
  read: {
    readonly ledger?: readonly RoleAssignment[];
    readonly pulse?: readonly RoleAssignment[];
    readonly projects?: readonly RoleAssignment[];
    readonly wms?: readonly RoleAssignment[];
  },
): Actor {
  return panelActor(who, [
    ...hostAssignments(ctx),
    ...only('ledger', read.ledger ?? []),
    ...only('pulse', read.pulse ?? []),
    ...only('projects', read.projects ?? []),
    // A client belongs to no warehouse, so a role limited to some warehouses counts.
    ...anyPlace(only('wms', read.wms ?? []), 'wms', ['warehouse']),
  ]);
}
