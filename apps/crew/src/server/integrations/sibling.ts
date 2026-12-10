/**
 * The handle Crew reads sibling apps with (docs/crew/SPEC.md section 8): Pulse, Projects, CRM, the
 * org's own WMS schema and the shared `core` tables. Those schemas have no Crew policy, so the plain role
 * of the database guard cannot read them: a sibling read runs as the owner (`asSystem`) and every reader
 * keeps its own org filter. Never use it for a `crew` table.
 *
 * Feature detection: an app counts as connected for a workspace only when (1) the org may use it and
 * (2) its tables are in this database (`to_regclass`, cached 5 minutes). WMS is one schema per org
 * (`core.wms_tenants`): Crew reads only the request org's own schema and never another org's.
 * Everything here fails soft: an error reads as "not connected", never a thrown error.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { findWmsTenantSchema, isWmsSchemaName } from '@kitstak/db/wms-tenants';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';
import { orgSiblingFlags } from '@/server/entitlements';

/** A Drizzle shaped executor for the bridges: reads only, as the owner, outside any Crew transaction. */
export interface SiblingExecutor {
  execute(query: SQL): Promise<unknown>;
  transaction<T>(fn: (tx: SiblingExecutor) => Promise<T>): Promise<T>;
}

export const siblingDb: SiblingExecutor = {
  execute: (query: SQL) =>
    asSystem('sibling read (pulse, pm, crm, wms and core tables have no Crew policy)', () =>
      db.execute(query),
    ),
  transaction<T>(fn: (tx: SiblingExecutor) => Promise<T>): Promise<T> {
    return fn(siblingDb);
  },
};

/** Rows of a sibling read. */
export async function siblingRows<T>(query: SQL): Promise<T[]> {
  const result = (await siblingDb.execute(query)) as { rows?: T[] } | T[];
  return Array.isArray(result) ? result : (result.rows ?? []);
}

/** One structured line for a read that failed soft, so a broken query shows in the server log. */
export function logSoftFail(orgId: string | null, reader: string, error: unknown): void {
  try {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : null;
    console.error('[crew] sibling read failed', {
      orgId,
      reader,
      message: (cause ?? (error instanceof Error ? error.message : String(error))).slice(0, 500),
    });
  } catch {
    // Logging must never break a read.
  }
}

const TABLE_TTL_MS = 5 * 60_000;
const tableCache = new Map<string, { exists: boolean; at: number }>();

/** Whether `schema.table` exists (cached 5 minutes). Never throws. */
export async function siblingTableExists(qualified: string): Promise<boolean> {
  const cached = tableCache.get(qualified);
  if (cached && Date.now() - cached.at < TABLE_TTL_MS) return cached.exists;
  try {
    const [row] = await siblingRows<{ exists: boolean }>(
      sql`select to_regclass(${qualified}) is not null as exists`,
    );
    const exists = row?.exists === true;
    tableCache.set(qualified, { exists, at: Date.now() });
    return exists;
  } catch (error) {
    logSoftFail(null, 'detect.tableExists', error);
    return false;
  }
}

/** Test hook: forget what was cached. */
export function resetSiblingCache(): void {
  tableCache.clear();
  schemaCache.clear();
}

const schemaCache = new Map<string, { schema: string | null; at: number }>();

/** The org's own active WMS schema (validated), or null when it has none. Ignores the plan. */
export async function wmsTenantSchema(orgId: string): Promise<string | null> {
  const cached = schemaCache.get(orgId);
  if (cached && Date.now() - cached.at < 60_000) return cached.schema;
  try {
    const found = await asSystem(
      'sibling read: the warehouse schema of this workspace (core.wms_tenants)',
      () => findWmsTenantSchema(db, orgId),
    );
    const schema =
      found &&
      isWmsSchemaName(found) &&
      (await siblingTableExists(`"${found}"."warehouses"`)) &&
      (await siblingTableExists(`"${found}"."users"`))
        ? found
        : null;
    if (schemaCache.size > 5000) schemaCache.clear();
    schemaCache.set(orgId, { schema, at: Date.now() });
    return schema;
  } catch (error) {
    logSoftFail(orgId, 'detect.wmsTenantSchema', error);
    return null;
  }
}

/** A table in a validated WMS schema, as SQL. */
export function wmsTableSql(schema: string, table: string): SQL {
  if (!isWmsSchemaName(schema) || !/^[a-z][a-z0-9_]*$/.test(table)) throw new Error('Not a WMS table.');
  return sql.raw(`"${schema}"."${table}"`);
}

export type SiblingApp = 'pulse' | 'projects' | 'wms' | 'crm';
export const SIBLING_APPS: readonly SiblingApp[] = ['pulse', 'projects', 'wms', 'crm'];

export interface SiblingState {
  /** `connected`: on the plan and installed here. `not_set_up`: on the plan, nothing here yet. `not_on_plan`. */
  readonly state: 'connected' | 'not_set_up' | 'not_on_plan';
  /** The org's WMS schema, for WMS only. */
  readonly wmsSchema: string | null;
}

/** Each sibling app's state for this workspace. Never throws. */
export async function siblingStates(orgId: string): Promise<Readonly<Record<SiblingApp, SiblingState>>> {
  const off: SiblingState = { state: 'not_on_plan', wmsSchema: null };
  try {
    const flags = await orgSiblingFlags(orgId);
    const [pulse, projects, crm, wmsSchema] = await Promise.all([
      flags.pulse ? siblingTableExists('pulse.labor_classes') : Promise.resolve(false),
      flags.projects ? siblingTableExists('pm.builds') : Promise.resolve(false),
      flags.crm ? siblingTableExists('crm.items') : Promise.resolve(false),
      flags.wms ? wmsTenantSchema(orgId) : Promise.resolve(null),
    ]);
    const state = (on: boolean, here: boolean): SiblingState['state'] =>
      !on ? 'not_on_plan' : here ? 'connected' : 'not_set_up';
    return {
      pulse: { state: state(flags.pulse, pulse), wmsSchema: null },
      projects: { state: state(flags.projects, projects), wmsSchema: null },
      crm: { state: state(flags.crm, crm), wmsSchema: null },
      wms: { state: state(flags.wms, wmsSchema !== null), wmsSchema },
    };
  } catch (error) {
    logSoftFail(orgId, 'detect.siblingStates', error);
    return { pulse: off, projects: off, wms: off, crm: off };
  }
}

/**
 * Ledger reads Crew, not the other way round (SPEC 8.6: an agency bill is checked against the
 * approved hours of that agency). Crew only shows whether that check is live. Never throws.
 */
export async function ledgerState(orgId: string): Promise<SiblingState['state']> {
  try {
    const flags = await orgSiblingFlags(orgId);
    if (!flags.ledger) return 'not_on_plan';
    return (await siblingTableExists('ledger.bills')) ? 'connected' : 'not_set_up';
  } catch (error) {
    logSoftFail(orgId, 'detect.ledgerState', error);
    return 'not_on_plan';
  }
}
