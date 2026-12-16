/**
 * Async picker search (BUILD_PLAN F7 `/api/pickers/*`): small, scoped `{ id, label,
 * sublabel }` lists for the shared entity pickers. Every picker filters by the caller's
 * view scope; `ids=a,b` resolves already-selected values (still scoped).
 */
import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { asc } from '@/server/db/order';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { AREA_TYPES, JOB_STATUSES, SO_STATUSES } from '@/lib/enums';
import type { AppDb } from '@/server/api/db';
import { validationError } from '@/server/api/errors';
import { hasClient, hasWarehouse, scopedWhere, type Scope } from '@/server/auth/scope';
import * as s from '@/server/db/schema';
import { companyName } from './vendor-company';
import { idSchema, likeEscape } from './platform-common';

export const PICKER_DEFAULT_LIMIT = 20;
export const PICKER_MAX_LIMIT = 50;
const MAX_IDS = 100;

const csv = <T extends z.ZodType<unknown, string>>(item: T) =>
  z
    .string()
    .max(4000)
    .transform((v) =>
      v
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    )
    .pipe(z.array(item).max(MAX_IDS));

export const pickerQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  mode: z.enum(['ct', 'sw']).default('ct'),
  limit: z.coerce.number().int().min(1).max(PICKER_MAX_LIMIT).default(PICKER_DEFAULT_LIMIT),
  ids: csv(idSchema).optional(),
  warehouseId: idSchema.optional(),
  clientId: idSchema.optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export type PickerQuery = z.output<typeof pickerQuerySchema>;

export interface PickerOption {
  readonly id: string;
  readonly label: string;
  readonly sublabel: string | null;
  readonly meta?: Readonly<Record<string, unknown>>;
}

interface PickerConfig {
  readonly table: PgTable;
  readonly id: PgColumn;
  readonly label: PgColumn | SQL;
  readonly sublabel: PgColumn | SQL | null;
  readonly search: readonly (PgColumn | SQL)[];
  readonly order: PgColumn | SQL;
  readonly scope?: SQL;
  readonly active?: PgColumn;
  readonly filters?: readonly (SQL | undefined)[];
  readonly meta?: Readonly<Record<string, PgColumn | SQL>>;
}

/** Narrows the view scope to an explicit warehouse/client filter (must be inside it). */
function narrow(scope: Scope, query: PickerQuery): Scope {
  if (query.warehouseId && !hasWarehouse(scope, query.warehouseId))
    throw validationError('Warehouse not found', { warehouseId: ['Warehouse not found'] });
  if (query.clientId && !hasClient(scope, query.clientId))
    throw validationError('Client not found', { clientId: ['Client not found'] });
  return {
    warehouseIds: query.warehouseId ? [query.warehouseId] : scope.warehouseIds,
    clientIds: query.clientId ? [query.clientId] : scope.clientIds,
  };
}

function searchWhere(cfg: PickerConfig, query: PickerQuery): SQL | undefined {
  if (query.ids) return inArray(cfg.id, query.ids.length ? query.ids : ['']);
  if (!query.q) return undefined;
  const pattern = likeEscape(query.q.toLowerCase(), query.mode === 'sw' ? 'startsWith' : 'contains');
  return or(...cfg.search.map((col) => sql`lower(${col}) ILIKE ${pattern} ESCAPE '\\'`));
}

/**
 * With a search, an exact match comes first, then a prefix match, so a short code such as "FG"
 * is never pushed past the limit by longer codes that merely contain it.
 */
export function matchRank(cfg: Pick<PickerConfig, 'search'>, query: PickerQuery): SQL[] {
  if (!query.q || query.ids) return [];
  const q = query.q.toLowerCase();
  const prefix = likeEscape(q, 'startsWith');
  const exact = or(...cfg.search.map((col) => sql`lower(${col}) = ${q}`));
  const starts = or(...cfg.search.map((col) => sql`lower(${col}) ILIKE ${prefix} ESCAPE '\\'`));
  return [sql`CASE WHEN ${exact} THEN 0 WHEN ${starts} THEN 1 ELSE 2 END`];
}

async function runPicker(db: AppDb, cfg: PickerConfig, query: PickerQuery): Promise<PickerOption[]> {
  const where = and(
    cfg.scope,
    searchWhere(cfg, query),
    cfg.active && !query.includeInactive && !query.ids ? eq(cfg.active, true) : undefined,
    ...(cfg.filters ?? []),
  );
  const metaCols = cfg.meta ?? {};
  const rows = (await db
    .select({ id: cfg.id, label: cfg.label, sublabel: cfg.sublabel ?? sql`NULL`, ...metaCols })
    .from(cfg.table)
    .where(where)
    .orderBy(...matchRank(cfg, query), asc(cfg.order))
    .limit(query.ids ? MAX_IDS : query.limit)) as Record<string, unknown>[];
  const metaKeys = Object.keys(metaCols);
  return rows.map((r) => ({
    id: String(r.id),
    label: String(r.label ?? ''),
    sublabel: r.sublabel === null || r.sublabel === undefined ? null : String(r.sublabel),
    ...(metaKeys.length ? { meta: Object.fromEntries(metaKeys.map((k) => [k, r[k]])) } : {}),
  }));
}

const extraSchemas = {
  // One area type or a comma list ("Loading,Shipment").
  locations: z.object({ areaType: csv(z.enum(AREA_TYPES)).optional() }),
  lps: z.object({ locationId: idSchema.optional() }),
  orders: z.object({ status: csv(z.enum(SO_STATUSES)).optional() }),
  jobs: z.object({ status: csv(z.enum(JOB_STATUSES)).optional(), jobTypeId: idSchema.optional() }),
  carrierServices: z.object({ connectionId: idSchema.optional() }),
} as const;

function extra<K extends keyof typeof extraSchemas>(
  key: K,
  raw: Readonly<Record<string, string>>,
): z.output<(typeof extraSchemas)[K]> {
  const parsed = extraSchemas[key].safeParse(raw);
  if (!parsed.success) throw validationError(parsed.error.issues[0]?.message ?? 'Invalid filter');
  return parsed.data as z.output<(typeof extraSchemas)[K]>;
}

type PickerFn = (
  db: AppDb,
  scope: Scope,
  query: PickerQuery,
  raw: Readonly<Record<string, string>>,
) => Promise<PickerOption[]>;

const locations: PickerFn = async (db, scope, query, raw) => {
  const f = extra('locations', raw);
  const t = s.locations;
  return await runPicker(
    db,
    {
      table: t,
      id: t.id,
      label: t.code,
      sublabel: t.areaType,
      search: [t.code, t.barcode],
      order: t.code,
      scope: scopedWhere(t, narrow(scope, query)),
      active: t.isActive,
      filters: [f.areaType && f.areaType.length > 0 ? inArray(t.areaType, [...f.areaType]) : undefined],
      meta: { warehouseId: t.warehouseId, areaType: t.areaType, zone: t.zone },
    },
    query,
  );
};

const lps: PickerFn = async (db, scope, query, raw) => {
  const f = extra('lps', raw);
  const t = s.licensePlates;
  return await runPicker(
    db,
    {
      table: t,
      id: t.id,
      label: t.number,
      sublabel: t.status,
      search: [t.number, t.alternateBarcode],
      order: t.number,
      scope: scopedWhere(t, narrow(scope, query)),
      filters: [f.locationId ? eq(t.locationId, f.locationId) : undefined],
      meta: { warehouseId: t.warehouseId, locationId: t.locationId, status: t.status },
    },
    query,
  );
};

const users: PickerFn = (db, scope, query) => userOptions(db, scope, query, false);
export async function userOptions(db: AppDb, scope: Scope, query: PickerQuery, showEmail: boolean) {
  const t = s.users;
  const { warehouseIds: wh, clientIds } = narrow(scope, query);
  if (!wh.length || clientIds.length === 0) return [];
  const sharedClient =
    clientIds === 'all'
      ? undefined
      : or(
          eq(t.allClients, true),
          inArray(
            t.id,
            db
              .select({ id: s.userClients.userId })
              .from(s.userClients)
              .where(inArray(s.userClients.clientId, [...clientIds])),
          ),
        );
  const linked = or(
    eq(t.role, 'admin'),
    inArray(
      t.id,
      db
        .select({ id: s.userWarehouses.userId })
        .from(s.userWarehouses)
        .where(inArray(s.userWarehouses.warehouseId, [...wh])),
    ),
  );
  return await runPicker(
    db,
    {
      table: t,
      id: t.id,
      label: t.name,
      sublabel: showEmail ? t.email : null,
      search: showEmail ? [t.name, t.email] : [t.name],
      order: t.name,
      active: t.isActive,
      filters: [linked, sharedClient, eq(t.isApiUser, false)],
    },
    query,
  );
}

const products: PickerFn = async (db, scope, query) => {
  const t = s.products;
  return await runPicker(
    db,
    {
      table: t,
      id: t.id,
      label: t.sku,
      sublabel: t.name,
      search: [t.sku, t.name, t.barcode],
      order: t.sku,
      scope: scopedWhere(t, narrow(scope, query)),
      meta: {
        clientId: t.clientId,
        name: t.name,
        uom: t.uom,
        imageUrl: t.imageUrl,
        isKit: t.isKit,
        // Available to promise in the picked warehouse (free, undamaged units); null without a warehouse.
        ...(query.warehouseId
          ? {
              atp: sql<number>`COALESCE((SELECT SUM(GREATEST(i.on_hand - i.allocated - i.damaged, 0)) FROM inventory i WHERE i.product_id = ${t.id} AND i.warehouse_id = ${query.warehouseId}), 0)`,
            }
          : {}),
      },
    },
    query,
  );
};

const customers: PickerFn = async (db, scope, query) => {
  const t = s.customers;
  const name = sql<string>`trim(${t.firstName} || ' ' || ${t.lastName})`;
  return await runPicker(
    db,
    {
      table: t,
      id: t.id,
      label: name,
      sublabel: t.email,
      search: [t.firstName, t.lastName, t.email],
      order: name,
      scope: scopedWhere(t, narrow(scope, query)),
      active: t.isActive,
      meta: { clientId: t.clientId },
    },
    query,
  );
};

const vendors: PickerFn = async (db, scope, query) => {
  const t = s.vendors;
  const company = await companyName(db);
  return await runPicker(
    db,
    {
      table: t,
      id: t.id,
      label: t.displayName,
      sublabel: company,
      search: [t.displayName, company],
      order: t.displayName,
      scope: scopedWhere(t, narrow(scope, query)),
      active: t.isActive,
      meta: { clientId: t.clientId },
    },
    query,
  );
};

const orders: PickerFn = async (db, scope, query, raw) => {
  const f = extra('orders', raw);
  const t = s.shipmentOrders;
  return await runPicker(
    db,
    {
      table: t,
      id: t.id,
      label: t.code,
      sublabel: t.customerName,
      search: [t.code, t.storeOrderNumber, t.customerName],
      order: t.code,
      scope: scopedWhere(t, narrow(scope, query)),
      filters: [sql`${t.deletedAt} IS NULL`, f.status?.length ? inArray(t.status, f.status) : undefined],
      meta: {
        status: t.status,
        warehouseId: t.warehouseId,
        clientId: t.clientId,
        storeOrderNumber: t.storeOrderNumber,
      },
    },
    query,
  );
};

const jobs: PickerFn = async (db, scope, query, raw) => {
  const f = extra('jobs', raw);
  const t = s.jobs;
  return await runPicker(
    db,
    {
      table: t,
      id: t.id,
      label: t.code,
      sublabel: t.jobType,
      search: [t.code],
      order: t.code,
      scope: scopedWhere(t, narrow(scope, query)),
      filters: [
        f.status?.length ? inArray(t.status, f.status) : undefined,
        f.jobTypeId ? eq(t.jobTypeId, f.jobTypeId) : undefined,
      ],
      meta: {
        status: t.status,
        warehouseId: t.warehouseId,
        assignedToUserId: t.assignedToUserId,
        unitCount: t.unitCount,
      },
    },
    query,
  );
};

const carrierServices: PickerFn = async (db, scope, query, raw) => {
  const f = extra('carrierServices', raw);
  const t = s.carrierServices;
  const conns = db
    .select({ id: s.carrierConnections.id })
    .from(s.carrierConnections)
    .where(
      and(scopedWhere(s.carrierConnections, narrow(scope, query)), eq(s.carrierConnections.isActive, true)),
    );
  return await runPicker(
    db,
    {
      table: t,
      id: t.id,
      label: t.name,
      sublabel: t.serviceCode,
      search: [t.name, t.serviceCode, t.carrierCode],
      order: t.name,
      scope: inArray(t.connectionId, conns),
      active: t.isActive,
      filters: [f.connectionId ? eq(t.connectionId, f.connectionId) : undefined],
      meta: {
        connectionId: t.connectionId,
        carrierCode: t.carrierCode,
        transitDays: t.transitDays,
        isInternational: t.isInternational,
      },
    },
    query,
  );
};

const shipmentPackages: PickerFn = async (db, scope, query) => {
  const t = s.shipmentPackages;
  return await runPicker(
    db,
    {
      table: t,
      id: t.id,
      label: t.code,
      sublabel: t.description,
      search: [t.code, t.description],
      order: t.code,
      scope: scopedWhere(t, narrow(scope, query)),
      active: t.isActive,
      meta: {
        warehouseId: t.warehouseId,
        length: t.length,
        width: t.width,
        height: t.height,
        emptyWeight: t.emptyWeight,
      },
    },
    query,
  );
};

export const PICKERS = {
  locations,
  lps,
  users,
  products,
  customers,
  vendors,
  orders,
  jobs,
  'carrier-services': carrierServices,
  'shipment-packages': shipmentPackages,
} as const satisfies Readonly<Record<string, PickerFn>>;

export type PickerKey = keyof typeof PICKERS;

export async function runNamedPicker(
  db: AppDb,
  key: PickerKey,
  scope: Scope,
  query: PickerQuery,
  raw: Readonly<Record<string, string>>,
): Promise<PickerOption[]> {
  return await PICKERS[key](db, scope, query, raw);
}
