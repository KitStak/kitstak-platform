/**
 * The handle Crew reads sibling apps with (docs/crew/SPEC.md section 8): Pulse, Projects, CRM, the
 * org's own WMS schema and the shared `core` tables. Those schemas have no Crew policy, so the plain role
 * of the database guard cannot read them: a sibling read runs as the owner (`asSystem`) and every reader
 * keeps its own org filter. Never use it for a `crew` table.
 *
 * Feature detection: an app counts as connected for a workspace only when (1) the org may use it for
 * the use asked (CR-4: `write`, the default, needs full access; `read`, for display only, also takes a
 * view only app and marks it read only) and (2) its tables are in this database (`to_regclass`, cached 5 minutes). WMS is one schema per org
 * (`core.wms_tenants`): Crew reads only the request org's own schema and never another org's.
 * Everything here fails soft: an error reads as "not connected", never a thrown error.
 */
import { providerFor } from '@kitstak/capabilities/registry';
import 'server-only';
import { crmReady, wmsReady } from '@kitstak/db/sibling-readiness';
import { pmAvailability, resetAvailabilityCache as resetPm } from '@kitstak/pm-bridge';
import { ledgerAvailability, resetLedgerAvailability } from '@kitstak/ledger-bridge';
import { pulseAvailability, resetAvailabilityCache as resetPulse } from '@kitstak/pulse-bridge';

import { sql, type SQL } from 'drizzle-orm';
import type { SiblingUse } from '@kitstak/entitlements';
import { findWmsTenantSchema, isWmsSchemaName } from '@kitstak/db/wms-tenants';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';
import { orgSiblingLevels } from '@/server/entitlements';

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
  resetPm(siblingDb);
  resetPulse(siblingDb);
  resetLedgerAvailability(siblingDb);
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
      (await wmsReady(found, siblingTableExists)) &&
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
export const SIBLING_APPS: readonly SiblingApp[] = [
  providerFor('crew.jobs.from_pulse'),
  providerFor('crew.builds.from_projects'),
  providerFor('crew.sites.from_wms'),
  providerFor('crew.crm.won_deals'),
];

export interface SiblingState {
  /** `connected`: allowed for the use and installed here. `not_set_up`: allowed, nothing here yet. `not_on_plan`. */
  readonly state: 'connected' | 'not_set_up' | 'not_on_plan';
  /** True when the app is view only and the use was `read`: show its data, change nothing through it. */
  readonly readOnly: boolean;
  /** The org's WMS schema, for WMS only. */
  readonly wmsSchema: string | null;
}

const OFF: SiblingState = { state: 'not_on_plan', readOnly: false, wmsSchema: null };

/**
 * Each sibling app's state for this workspace, for `use` (CR-4). The default is `write`, full access
 * only: syncs, link pickers and the kiosk job list. Only display code passes `read`, which also
 * counts a view only app as connected, read only. Never throws.
 */
export async function siblingStates(
  orgId: string,
  use: SiblingUse = 'write',
): Promise<Readonly<Record<SiblingApp, SiblingState>>> {
  try {
    const levels = await orgSiblingLevels(orgId, SIBLING_APPS, use);
    const on = (app: SiblingApp): boolean => levels[app] !== 'off';
    const [pulse, projects, crm, wmsSchema] = await Promise.all([
      on('pulse')
        ? pulseAvailability(siblingDb).then((p) => p.installed && siblingTableExists('pulse.labor_classes'))
        : Promise.resolve(false),
      on('projects')
        ? pmAvailability(siblingDb).then((p) => p.installed && siblingTableExists('pm.builds'))
        : Promise.resolve(false),
      on('crm') ? crmReady(siblingTableExists) : Promise.resolve(false),
      on('wms') ? wmsTenantSchema(orgId) : Promise.resolve(null),
    ]);
    const state = (app: SiblingApp, here: boolean, schema: string | null = null): SiblingState => ({
      state: !on(app) ? 'not_on_plan' : here ? 'connected' : 'not_set_up',
      readOnly: here && levels[app] === 'read_only',
      wmsSchema: schema,
    });
    return {
      pulse: state('pulse', pulse),
      projects: state('projects', projects),
      crm: state('crm', crm),
      wms: state('wms', wmsSchema !== null, wmsSchema),
    };
  } catch (error) {
    logSoftFail(orgId, 'detect.siblingStates', error);
    return { pulse: OFF, projects: OFF, wms: OFF, crm: OFF };
  }
}

/**
 * Ledger reads Crew, not the other way round (SPEC 8.6: an agency bill is checked against the
 * approved hours of that agency). Crew only shows whether that check is live, so this is a display
 * read: `read` also answers `connected` for a view only Ledger, with `readOnly`. Never throws.
 */
export async function ledgerState(orgId: string, use: SiblingUse = 'write'): Promise<SiblingState> {
  try {
    const level = (await orgSiblingLevels(orgId, [providerFor('crew.ledger.agency_check')], use)).ledger;
    if (level === 'off') return OFF;
    const here =
      (await ledgerAvailability(siblingDb)).available && (await siblingTableExists('ledger.bills'));
    return {
      state: here ? 'connected' : 'not_set_up',
      readOnly: here && level === 'read_only',
      wmsSchema: null,
    };
  } catch (error) {
    logSoftFail(orgId, 'detect.ledgerState', error);
    return OFF;
  }
}
