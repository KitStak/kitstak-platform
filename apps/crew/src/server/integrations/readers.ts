/**
 * What Crew reads from its sibling apps (docs/crew/SPEC.md 8.2 to 8.5). Read only and fail soft:
 * every reader answers `{ available: false, reason }` when the app is not connected for this workspace
 * or anything goes wrong, so Crew keeps working on its own. Writes into Crew happen in `sync.ts`.
 *
 * Every reader takes the sibling use (CR-4, F-127). The default is `write`, full access only: the
 * syncs, the link pickers and the kiosk job list. Display code passes `read`, which also reads a view
 * only app (its data shows, nothing changes through it). `sibling-read-sites.test.ts` lists those.
 *
 *  - Pulse: sites and labor classes (to map and mirror), target paces, the jobs on the floor, the
 *    loaded rate of an hour (money, for a person who may see wages in Pulse) and the share of paid time
 *    not on a job. Through `@kitstak/pulse-bridge`.
 *  - Projects: planned builds through `@kitstak/pm-bridge`.
 *  - WMS: warehouses, users (to link people by email), and the work coming: open work orders, purchase
 *    orders expected and orders due to ship, from the org's own tenant schema.
 *  - CRM: won deals with a start date ahead, read like Pulse's CRM reader (the board's own won stage).
 */
import { crmRead } from '@kitstak/db/crm-read';
import 'server-only';
import { sql } from 'drizzle-orm';
import type { SiblingUse } from '@kitstak/entitlements';
import { listPlannedBuilds, type PlannedBuild } from '@kitstak/pm-bridge';
import {
  getIndirectShare,
  getLoadedRate,
  getTargetPace,
  listFloorJobs,
  listLaborClasses,
  type BridgeExecutor,
  type PulseFloorJob,
  type PulseIndirectShare,
  type PulseLaborClassRef,
  type PulseLoadedRate,
  type PulseTargetPace,
} from '@kitstak/pulse-bridge';
import type { BridgeExecutor as PmExecutor } from '@kitstak/pm-bridge';
import {
  logSoftFail,
  siblingDb,
  siblingRows,
  siblingStates,
  siblingTableExists,
  wmsTableSql,
  type SiblingApp,
} from './sibling';

export type Unavailable = { readonly available: false; readonly reason: 'not_connected' | 'failed' };
export type Read<T> = ({ readonly available: true } & T) | Unavailable;

const NOT_CONNECTED: Unavailable = { available: false, reason: 'not_connected' };
const FAILED: Unavailable = { available: false, reason: 'failed' };
const pulseDb = (): BridgeExecutor => siblingDb as unknown as BridgeExecutor;
const pmDb = (): PmExecutor => siblingDb as unknown as PmExecutor;

async function connected(orgId: string, app: SiblingApp, use: SiblingUse): Promise<boolean> {
  return (await siblingStates(orgId, use))[app].state === 'connected';
}

/** Is a sibling app connected for this workspace? Never throws: any failure reads as not connected. */
export async function isAppConnected(
  orgId: string,
  app: SiblingApp,
  use: SiblingUse = 'write',
): Promise<boolean> {
  try {
    return await connected(orgId, app, use);
  } catch (error) {
    logSoftFail(orgId, `${app}.state`, error);
    return false;
  }
}

/* Pulse ------------------------------------------------------------------------------------------ */

export interface PulseSiteRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly wmsWarehouseId: string | null;
}

export async function readPulseSetup(
  orgId: string,
  use: SiblingUse = 'write',
): Promise<
  Read<{ readonly sites: readonly PulseSiteRef[]; readonly classes: readonly PulseLaborClassRef[] }>
> {
  if (!(await connected(orgId, 'pulse', use))) return NOT_CONNECTED;
  try {
    const classes = await listLaborClasses(pulseDb(), { orgId });
    if (!classes.available) return NOT_CONNECTED;
    const sites = await siblingRows<{
      id: string;
      code: string;
      name: string;
      wms_warehouse_id: string | null;
    }>(
      sql`select id::text as id, code, name, wms_warehouse_id from pulse.sites where org_id = ${orgId} and deleted_at is null and archived_at is null order by is_default desc, code`,
    );
    return {
      available: true,
      sites: sites.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        wmsWarehouseId: row.wms_warehouse_id,
      })),
      classes: classes.rows,
    };
  } catch (error) {
    logSoftFail(orgId, 'pulse.setup', error);
    return FAILED;
  }
}

export async function readPulsePaces(
  orgId: string,
  pulseJobIds: readonly string[],
  use: SiblingUse = 'write',
): Promise<ReadonlyMap<string, PulseTargetPace>> {
  if (pulseJobIds.length === 0 || !(await connected(orgId, 'pulse', use))) return new Map();
  try {
    const answer = await getTargetPace(pulseDb(), { orgId, pulseJobIds });
    return answer.available ? new Map(answer.rows.map((row) => [row.jobId, row])) : new Map();
  } catch (error) {
    logSoftFail(orgId, 'pulse.targetPace', error);
    return new Map();
  }
}

/** The kiosk's job list. Picking one links a punch to the Pulse job, so it is a `write` use: full access only. */
export async function readFloorJobs(
  orgId: string,
  pulseSiteId: string | null,
): Promise<readonly PulseFloorJob[]> {
  if (!pulseSiteId || !(await connected(orgId, 'pulse', 'write'))) return [];
  try {
    const answer = await listFloorJobs(pulseDb(), { orgId, pulseSiteId });
    return answer.available ? answer.rows : [];
  } catch (error) {
    logSoftFail(orgId, 'pulse.floorJobs', error);
    return [];
  }
}

export async function readLoadedRate(
  who: { orgId: string; userId: string },
  input: { laborClassId: string | null; pulseSiteId: string | null; date: string },
  use: SiblingUse = 'write',
): Promise<Read<PulseLoadedRate>> {
  if (!(await connected(who.orgId, 'pulse', use))) return NOT_CONNECTED;
  try {
    const answer = await getLoadedRate(pulseDb(), who, input);
    return answer.available ? answer : FAILED;
  } catch (error) {
    logSoftFail(who.orgId, 'pulse.loadedRate', error);
    return FAILED;
  }
}

export async function readIndirectShare(
  orgId: string,
  input: { from: string; to: string; pulseSiteId: string | null },
): Promise<Read<PulseIndirectShare>> {
  if (!(await connected(orgId, 'pulse', 'write'))) return NOT_CONNECTED;
  try {
    const answer = await getIndirectShare(pulseDb(), { orgId, ...input });
    return answer.available ? answer : FAILED;
  } catch (error) {
    logSoftFail(orgId, 'pulse.indirectShare', error);
    return FAILED;
  }
}

/* Projects --------------------------------------------------------------------------------------- */

export async function readPlannedBuilds(
  orgId: string,
  range: { from: string; to: string },
): Promise<Read<{ readonly rows: readonly PlannedBuild[] }>> {
  if (!(await connected(orgId, 'projects', 'write'))) return NOT_CONNECTED;
  try {
    const answer = await listPlannedBuilds(pmDb(), { orgId, ...range });
    if (answer.available) return answer;
    return answer.reason === 'not_installed' ? NOT_CONNECTED : FAILED;
  } catch (error) {
    logSoftFail(orgId, 'projects.plannedBuilds', error);
    return FAILED;
  }
}

/* WMS -------------------------------------------------------------------------------------------- */

export interface WmsWarehouseRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly timezone: string | null;
}

export interface WmsUserRef {
  readonly id: string;
  readonly email: string;
}

/** Work coming in the warehouse: one row per work order, purchase order, or warehouse and ship day. */
export interface WmsWork {
  readonly ref: string;
  readonly kind: 'work_order' | 'purchase_order' | 'shipping';
  readonly warehouseId: string;
  readonly date: string;
  readonly label: string;
  readonly units: number;
  readonly code: string;
}

async function wmsSchema(orgId: string, use: SiblingUse): Promise<string | null> {
  const states = await siblingStates(orgId, use);
  return states.wms.state === 'connected' ? states.wms.wmsSchema : null;
}

export async function readWmsSetup(
  orgId: string,
  use: SiblingUse = 'write',
): Promise<Read<{ readonly warehouses: readonly WmsWarehouseRef[]; readonly users: readonly WmsUserRef[] }>> {
  const schema = await wmsSchema(orgId, use);
  if (!schema) return NOT_CONNECTED;
  try {
    const warehouses = await siblingRows<{ id: string; code: string; name: string; timezone: string | null }>(
      sql`select id, code, name, timezone from ${wmsTableSql(schema, 'warehouses')} where coalesce(is_active, true) order by code`,
    );
    const users = await siblingRows<{ id: string; email: string }>(
      sql`select id, lower(email) as email from ${wmsTableSql(schema, 'users')} where coalesce(is_active, true) and coalesce(is_api_user, false) = false and email is not null`,
    );
    return { available: true, warehouses, users };
  } catch (error) {
    logSoftFail(orgId, 'wms.setup', error);
    return FAILED;
  }
}

const OPEN_WO = sql`status not in ('Completed', 'Cancelled', 'Closed')`;
const OPEN_PO = sql`status not in ('Completed', 'Cancelled', 'Closed', 'Received')`;
const OPEN_SHIP = sql`status not in ('Shipped', 'Delivered', 'Cancelled', 'Closed') and deleted_at is null`;

/**
 * Work due on or before `to` that is still open. A date before `from` is late work: it is returned
 * with its own date, and the sync places it on the first day of the plan (it still has to be done).
 */
export async function readWmsWork(
  orgId: string,
  range: { from: string; to: string },
): Promise<Read<{ readonly rows: readonly WmsWork[] }>> {
  const schema = await wmsSchema(orgId, 'write');
  if (!schema) return NOT_CONNECTED;
  try {
    const out: WmsWork[] = [];
    const orders = await siblingRows<{
      id: string;
      code: string;
      warehouse_id: string;
      due: string | null;
      left_qty: number;
    }>(
      sql`select id, code, warehouse_id, left(coalesce(planned_finish_at, planned_start_at), 10) as due, greatest(coalesce(requested_qty, 0) - coalesce(processed_qty, 0), 0) as left_qty
            from ${wmsTableSql(schema, 'work_orders')} where ${OPEN_WO} and left(coalesce(planned_finish_at, planned_start_at), 10) <= ${range.to}`,
    );
    for (const row of orders) {
      if (!row.due || !/^\d{4}-\d{2}-\d{2}$/.test(row.due) || Number(row.left_qty) <= 0) continue;
      out.push({
        ref: `wms_wo:${row.id}`,
        kind: 'work_order',
        warehouseId: row.warehouse_id,
        date: row.due,
        label: `Work order ${row.code}`,
        units: Number(row.left_qty),
        code: row.code,
      });
    }
    if (await siblingTableExists(`"${schema}"."purchase_orders"`)) {
      const pos = await siblingRows<{
        id: string;
        code: string;
        warehouse_id: string;
        due: string | null;
        left_qty: number;
        vendor: string | null;
      }>(
        sql`select id, code, warehouse_id, left(coalesce(planned_arrival_date, planned_receiving_date, expected_date), 10) as due,
                   greatest(coalesce(total_quantity, 0) - coalesce(received_quantity, 0), 0) as left_qty, vendor_name as vendor
              from ${wmsTableSql(schema, 'purchase_orders')} where ${OPEN_PO} and left(coalesce(planned_arrival_date, planned_receiving_date, expected_date), 10) <= ${range.to}`,
      );
      for (const row of pos) {
        if (!row.due || !/^\d{4}-\d{2}-\d{2}$/.test(row.due) || Number(row.left_qty) <= 0) continue;
        out.push({
          ref: `wms_po:${row.id}`,
          kind: 'purchase_order',
          warehouseId: row.warehouse_id,
          date: row.due,
          label: `Receiving ${row.code}${row.vendor ? ` from ${row.vendor}` : ''}`,
          units: Number(row.left_qty),
          code: row.code,
        });
      }
    }
    const lines = (await siblingTableExists(`"${schema}"."order_lines"`))
      ? sql`(select count(*) from ${wmsTableSql(schema, 'order_lines')} l where l.order_id = o.id)`
      : sql`1`;
    const ship = await siblingRows<{
      warehouse_id: string;
      due: string;
      lines: number | string;
      orders: number | string;
    }>(
      sql`select o.warehouse_id, left(o.expected_ship_date, 10) as due, sum(${lines})::int as lines, count(*)::int as orders
            from ${wmsTableSql(schema, 'shipment_orders')} o where ${OPEN_SHIP} and o.expected_ship_date is not null and left(o.expected_ship_date, 10) <= ${range.to}
           group by o.warehouse_id, left(o.expected_ship_date, 10)`,
    );
    for (const row of ship) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.due) || Number(row.lines) <= 0) continue;
      out.push({
        ref: `wms_ship:${row.warehouse_id}:${row.due}`,
        kind: 'shipping',
        warehouseId: row.warehouse_id,
        date: row.due,
        label: `Orders to ship (${Number(row.orders)} orders)`,
        units: Number(row.lines),
        code: row.due,
      });
    }
    return { available: true, rows: out };
  } catch (error) {
    logSoftFail(orgId, 'wms.work', error);
    return FAILED;
  }
}

/* CRM -------------------------------------------------------------------------------------------- */

export interface CrmWonDeal {
  readonly id: string;
  readonly name: string;
  readonly boardId: string;
  readonly startDate: string;
}

/** The stage label of deal `i` on its own board (the CRM rule Pulse reads too). */
const STAGE_LABEL = (orgId: string) => sql`(select l from ${crmRead.columns(orgId)} c,
    jsonb_array_elements(case when jsonb_typeof(c.settings -> 'labels') = 'array' then c.settings -> 'labels' else '[]'::jsonb end) l
   where c.board_id = i.board_id and c.key = 'stage' and c.deleted_at is null and l ->> 'id' = i.values #>> '{stage,labelId}' limit 1)`;

/**
 * Won deals whose work starts in `[from, to]`. **Choice (owner can change):** the start is a date
 * column named "start_date" when the board has one, else the end of the deal's timeline, else its
 * close date: the day the new work is expected to begin.
 */
export async function readWonDeals(
  orgId: string,
  range: { from: string; to: string },
): Promise<Read<{ readonly rows: readonly CrmWonDeal[] }>> {
  if (
    !(await connected(orgId, 'crm', 'write')) ||
    !(await siblingTableExists('crm.columns')) ||
    !(await siblingTableExists('crm.boards'))
  )
    return NOT_CONNECTED;
  try {
    const found = await siblingRows<{ id: string; name: string; board_id: string; start: string | null }>(
      sql`select d.id, d.name, d.board_id, d.start from (
            select i.id::text as id, i.name, i.board_id::text as board_id,
                   left(coalesce(nullif(i.values #>> '{start_date,date}', ''), nullif(i.values #>> '{timeline,to}', ''), nullif(i.values #>> '{close_date,date}', '')), 10) as start,
                   coalesce(${STAGE_LABEL(orgId)} ->> 'isDone', 'false') = 'true' as won
              from ${crmRead.items(orgId)} i join ${crmRead.boards(orgId)} b on b.id = i.board_id
             where i.org_id = ${orgId} and b.kind::text = 'deals' and b.deleted_at is null and b.archived_at is null
               and i.deleted_at is null and i.archived_at is null and i.parent_item_id is null
          ) d
         where d.won and d.start ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and d.start between ${range.from} and ${range.to}
         order by d.start, d.name limit 200`,
    );
    return {
      available: true,
      rows: found.map((row) => ({
        id: row.id,
        name: row.name,
        boardId: row.board_id,
        startDate: row.start!,
      })),
    };
  } catch (error) {
    logSoftFail(orgId, 'crm.wonDeals', error);
    return FAILED;
  }
}
