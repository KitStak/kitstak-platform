/**
 * Feature detection for sibling apps. Integration UI is shown only when (1) the org is entitled
 * to the module and (2) the sibling's tables exist in this database.
 *
 * WMS is one separate warehouse per organization: each org's WMS data lives in its own Postgres
 * schema (core.wms_tenants: the platform org keeps `wms`, every other org `wms_<org hex>`). WMS
 * reads always go through the request org's own schema (`wmsSchemaFor`); an org without an
 * active warehouse is treated as "WMS not installed" and never falls back to another org's data.
 * Every read here fails soft: on any error the integration reports "unavailable", never throws.
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { crmReady, wmsReady } from '@kitstak/db/sibling-readiness';
import { sql } from 'drizzle-orm';
import { findWmsTenantSchema, isWmsSchemaName } from '@kitstak/db/wms-tenants';
import { db } from '@/server/db';
import { orgSiblingLevel } from '@/server/entitlements';
import type { SiblingUse } from '@kitstak/entitlements';
import type { DomainContext } from '@/server/domain/_shared';

const TABLE_TTL_MS = 5 * 60_000;
const tableCache = new Map<string, { exists: boolean; at: number }>();

export async function tableExists(qualified: string): Promise<boolean> {
  const cached = tableCache.get(qualified);
  if (cached && Date.now() - cached.at < TABLE_TTL_MS) return cached.exists;
  try {
    const result = await db.execute<{ exists: boolean }>(
      sql`select to_regclass(${qualified}) is not null as exists`,
    );
    const exists = Boolean(result.rows[0]?.exists);
    tableCache.set(qualified, { exists, at: Date.now() });
    return exists;
  } catch {
    return false;
  }
}

/** Bare WMS table names are code constants; anything else is refused before it reaches SQL. */
const WMS_TABLE_RE = /^[a-z][a-z0-9_]*$/;

/**
 * Whether `<schema>.<table>` exists. The schema must be a validated WMS schema name and the table
 * a plain lowercase identifier; the qualified name is sent as a bound parameter to to_regclass.
 */
export async function wmsTableExists(schemaName: string, table: string): Promise<boolean> {
  if (!isWmsSchemaName(schemaName) || !WMS_TABLE_RE.test(table)) return false;
  return tableExists(`"${schemaName}"."${table}"`);
}

const SCHEMA_TTL_MS = 60_000;
const schemaCache = new Map<string, { schema: string | null; at: number }>();

/**
 * The org's own ACTIVE WMS schema (validated), or null when it has no warehouse. Ignores module
 * entitlement (use `wmsSchemaFor` for integration reads). Fails soft.
 */
export async function wmsTenantSchemaFor(orgId: string): Promise<string | null> {
  const cached = schemaCache.get(orgId);
  if (cached && Date.now() - cached.at < SCHEMA_TTL_MS) return cached.schema;
  try {
    const found = await findWmsTenantSchema(db, orgId);
    // Only a usable warehouse counts: provisioned and migrated far enough to hold orders.
    const schema = found && (await wmsReady(found, tableExists)) ? found : null;
    if (schemaCache.size > 5000) schemaCache.clear();
    schemaCache.set(orgId, { schema, at: Date.now() });
    return schema;
  } catch {
    return null;
  }
}

/**
 * The WMS schema Projects may use for this request's org: WMS allows the use (CR-4: `read` at full
 * or view only, `write` at full only) AND the org has an active warehouse. Null means "WMS not
 * installed" for this org (never the platform schema). The default is `write`, the stricter use.
 */
export async function wmsSchemaFor(ctx: DomainContext, use: SiblingUse = 'write'): Promise<string | null> {
  try {
    const level = await orgSiblingLevel(ctx.orgId, ...integration('projects.inventory.availability', use));
    return level !== 'off' ? await wmsTenantSchemaFor(ctx.orgId) : null;
  } catch {
    return null;
  }
}

export interface IntegrationAvailability {
  readonly crm: boolean;
  readonly wms: boolean;
  /** True when the app is shown read only: view only, so `read` is on and every write is off. */
  readonly readOnly: { readonly crm: boolean; readonly wms: boolean };
}

const NOT_AVAILABLE: IntegrationAvailability = {
  crm: false,
  wms: false,
  readOnly: { crm: false, wms: false },
};

/**
 * Which siblings Projects may use for this org, for `use` (CR-4). The default is `write`, full
 * access only, for link pickers, prefill and jobs; reads pass `read` and also show a view only app.
 */
export async function integrationAvailability(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<IntegrationAvailability> {
  try {
    const [crmLevel, wmsLevel] = await Promise.all([
      orgSiblingLevel(ctx.orgId, ...integration('projects.crm.deals', use)),
      orgSiblingLevel(ctx.orgId, ...integration('projects.inventory.availability', use)),
    ]);
    const [crmTables, wmsSchema] = await Promise.all([
      crmLevel !== 'off' ? crmReady(tableExists) : Promise.resolve(false),
      wmsLevel !== 'off' ? wmsTenantSchemaFor(ctx.orgId) : Promise.resolve(null),
    ]);
    const crm = crmTables;
    const wms = wmsSchema !== null;
    return {
      crm,
      wms,
      readOnly: { crm: crm && crmLevel === 'read_only', wms: wms && wmsLevel === 'read_only' },
    };
  } catch {
    return NOT_AVAILABLE;
  }
}
