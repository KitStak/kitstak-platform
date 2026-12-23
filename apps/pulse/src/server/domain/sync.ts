/**
 * Sibling sync (SPEC section 8): pull from CRM, the warehouse and Projects into Pulse rows, and
 * keep the copies on job links fresh. Every pull is safe to run again and never counts a thing
 * twice:
 *
 *  - Each pulled stream row carries a `source_ref` that names the thing it came from
 *    (`wms:built:<workOrderId>:<date>`, `wms:bill:<reportId>:<operation>`, `wms:billrev:<reportId>:<operation>`,
 *    `wms:vas:<recordId>`, `wms:shipped:<clientId>:<date>`, `wms:label:<clientId>:<date>`,
 *    `pm:<projectId>:<date>`). A run looks the ref up first and only adds
 *    what is missing.
 *  - Warehouse extra services and contract rates are in `wms-services.ts`.
 *  - A day a person already typed is adopted (it gets the ref), not added a second time.
 *  - A field a person changed on a pulled row is listed in `meta.locked_fields` and is left alone.
 *  - A project's time feeds one job only, even when two jobs link the same project.
 *  - Rows dated in a closed month are counted as skipped, never written and never an error.
 *  - One run per workspace and app at a time: a run takes a five minute lease on `sync_state`.
 *
 * Nothing here needs a sibling app. When an app is not on the plan, not installed, or cannot be
 * read, its sync is skipped quietly and Pulse keeps working.
 */
import { LEASE_MINUTES, withSyncHeartbeat } from './sync-heartbeat';
import 'server-only';
import { runUnitOfWork } from '@/server/db/unit-of-work';
import { runFeedPull } from '@kitstak/db/feed-pulls';
import { deliverSignal, deliverWorkflow } from '@kitstak/events';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { appUrls } from '@/server/env';
import { orgPulseAccess, orgModuleFlags, orgSiblingLevels } from '@/server/entitlements';
import { integrationAvailability, tableExists } from '@/server/integrations/detect';
import { getAccounts, getDeals, listWonDeals } from '@/server/integrations/crm';
import { readableLinks } from '@/server/integrations/crm-viewer';
import { getProjects, projectTimeByDay } from '@/server/integrations/projects';
import {
  listBilledRevenue,
  listBillWorkOrderLines,
  listShippedByDay,
  listWorkOrders,
  workOrderBuildsByDay,
} from '@/server/integrations/wms';
import { logSoftFail } from '@/server/integrations/log';
import { isDomainError } from '@/server/errors';
import type { LinkTargetType } from '@/lib/constants';
import type {
  AppConnectionDTO,
  ConnectedAppsDTO,
  LinkedJobDTO,
  SiblingApp,
  SyncResultDTO,
  SyncRunDTO,
} from '@/features/integrations/types';
import { inTx, monthStart, rows, uuidArray, type DomainContext } from './_shared';
import { mayPulse, requirePulse } from './access';
import { logActivity } from './activity';
import { deleteCost, deleteRevenue, saveCost, saveRevenue } from './entries';
import { recomputeJobs } from './job-stats';
import { requireLinkWrite, setJobStatus } from './jobs';
import { pullWmsUsage } from './ledger';
import { deleteProductionEntries, saveProductionEntry } from './production';
import {
  assertOpen,
  closedMonths,
  finishWrite,
  newTouched,
  restampFixedJob,
  restampProduction,
  touchDay,
  touchJob,
} from './recalc';
import { loadSettings } from './settings';
import { syncPrograms } from './sync-programs';
import { crewReady, crewSyncIfStale, runCrewSync } from './sync-crew';
import { ledgerReadiness, runLedgerSync, ledgerSyncIfStale } from './sync-ledger';
import { BILL_REVENUE_PREFIX, billRevenueRef } from './warehouse-bill';
import { applyWmsContractPrices, pullWmsServices } from './wms-services';

const SOURCES: readonly SiblingApp[] = ['crm', 'wms', 'projects'];
type Trigger = 'manual' | 'page' | 'event' | 'cron';

/** A sync older than this is refreshed in the background on a page load. */
export const SYNC_STALE_MINUTES = 10;

interface Tally {
  created: number;
  updated: number;
  skipped: number;
  skippedClosed: number;
  counts: Record<string, number>;
}

const newTally = (): Tally => ({ created: 0, updated: 0, skipped: 0, skippedClosed: 0, counts: {} });

/** The same person on the audit line, acting as the integration (treated as the workspace owner). */
const asIntegration = (ctx: DomainContext): DomainContext => ({ ...ctx, actorKind: 'integration' });

const isClosedMonth = (error: unknown): boolean => isDomainError(error) && /closed/i.test(error.message);

/* ------------------------------------------------------------------ links */

interface LinkRow {
  link_id: string;
  job_id: string;
  job_number: string;
  job_name: string;
  job_status: string;
  client_id: string | null;
  site_id: string;
  timezone: string;
  pricing_model: string;
  revenue_source: string;
  default_labor_class_id: string | null;
  wms_shortage: boolean;
  target_type: LinkTargetType;
  target_id: string;
  imports_time: boolean;
  cached_title: string | null;
  cached_status: string | null;
  cached_url: string | null;
  meta: Record<string, unknown> | null;
  created_at: string;
}

async function linkRows(ctx: DomainContext, types: readonly LinkTargetType[]): Promise<LinkRow[]> {
  return rows<LinkRow>(
    db,
    sql`SELECT l.id AS link_id, j.id AS job_id, j.number AS job_number, j.name AS job_name, j.status AS job_status, j.client_id, j.site_id, s.timezone,
               j.pricing_model, j.revenue_source, j.default_labor_class_id, j.wms_shortage, l.target_type, l.target_id, l.imports_time,
               l.cached_title, l.cached_status, l.cached_url, l.meta, l.created_at::text AS created_at
          FROM pulse.job_links l
          JOIN pulse.jobs j ON j.id = l.job_id AND j.deleted_at IS NULL
          JOIN pulse.sites s ON s.id = j.site_id
         WHERE l.org_id = ${ctx.orgId} AND l.target_type IN (${sql.join(
           types.map((type) => sql`${type}`),
           sql`, `,
         )})
         ORDER BY l.created_at`,
  );
}

/** Writes the fresh copy of a record onto its link when anything changed. Returns true when it did. */
async function refreshLink(
  ctx: DomainContext,
  link: LinkRow,
  fresh: { title: string | null; status: string | null; path: string | null; meta?: Record<string, unknown> },
): Promise<boolean> {
  const meta = { ...(link.meta ?? {}), ...(fresh.meta ?? {}) };
  const same =
    link.cached_title === fresh.title &&
    link.cached_status === fresh.status &&
    link.cached_url === fresh.path &&
    JSON.stringify(link.meta ?? {}) === JSON.stringify(meta);
  if (same) {
    await db.execute(
      sql`UPDATE pulse.job_links SET cached_at = now() WHERE id = ${link.link_id} AND org_id = ${ctx.orgId}`,
    );
    return false;
  }
  await db.execute(
    sql`UPDATE pulse.job_links SET cached_title = ${fresh.title}, cached_status = ${fresh.status}, cached_url = ${fresh.path}, meta = ${JSON.stringify(meta)}::jsonb, cached_at = now(), updated_at = now()
         WHERE id = ${link.link_id} AND org_id = ${ctx.orgId}`,
  );
  return true;
}

/* ------------------------------------------------------- pulled work rows */

interface EntryRow {
  id: string;
  job_id: string;
  site_id: string;
  work_date: string;
  units_good: string;
  hours: string;
  headcount: string | null;
  source: string;
  source_ref: string | null;
  meta: Record<string, unknown> | null;
}

const ENTRY_COLUMNS = sql`e.id, e.job_id, e.site_id, e.work_date::text AS work_date, e.units_good::text AS units_good, e.hours::text AS hours, e.headcount::text AS headcount, e.source, e.source_ref, e.meta`;

const lockedFields = (row: EntryRow): string[] =>
  Array.isArray(row.meta?.locked_fields) ? (row.meta?.locked_fields as string[]) : [];
const sameNumber = (a: string | null, b: string | null): boolean => Number(a ?? 0) === Number(b ?? 0);

/**
 * Changes a pulled work row in place (units, hours, people or its ref), then restamps it and
 * refreshes the rollups, like every other stream write. Does not mark the fields as changed by
 * a person, so the next pull may update them again.
 */
async function updatePulledEntry(
  ctx: DomainContext,
  link: LinkRow,
  row: EntryRow,
  patch: {
    unitsGood?: string;
    hours?: string;
    headcount?: string;
    sourceRef?: string;
    adoptedFrom?: SiblingApp;
  },
): Promise<void> {
  await inTx(async (tx) => {
    await assertOpen(tx, ctx.orgId, [row.work_date]);
    // Only the keys this write means to set, merged into the meta the row has now: the row was read
    // before this transaction, and another writer (Crew job labor, a person's locked fields) may
    // have changed its meta since.
    const metaPatch = patch.adoptedFrom ? { adopted_from: patch.adoptedFrom } : {};
    await tx.execute(
      sql`UPDATE pulse.production_entries
             SET units_good = COALESCE(${patch.unitsGood ?? null}::numeric, units_good),
                 hours = COALESCE(${patch.hours ?? null}::numeric, hours),
                 headcount = COALESCE(${patch.headcount ?? null}::numeric, headcount),
                 hours_confirmed = CASE WHEN ${patch.hours ?? null}::numeric IS NOT NULL THEN true ELSE hours_confirmed END,
                 source_ref = COALESCE(${patch.sourceRef ?? null}, source_ref),
                 meta = COALESCE(meta, '{}'::jsonb) || ${JSON.stringify(metaPatch)}::jsonb, version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
           WHERE id = ${row.id} AND org_id = ${ctx.orgId}`,
    );
    await logActivity(tx, ctx, {
      verb: patch.adoptedFrom ? 'sync.adopted' : 'sync.updated',
      entityType: 'production',
      entityId: row.id,
      jobId: row.job_id,
      clientId: link.client_id,
      before: { unitsGood: row.units_good, hours: row.hours, headcount: row.headcount },
      after: {
        unitsGood: patch.unitsGood ?? row.units_good,
        hours: patch.hours ?? row.hours,
        headcount: patch.headcount ?? row.headcount,
      },
      meta: { workDate: row.work_date, sourceRef: patch.sourceRef ?? row.source_ref },
    });
    await restampProduction(tx, ctx.orgId, sql`src.id = ${row.id}`);
    if (link.pricing_model === 'fixed') await restampFixedJob(tx, ctx, row.job_id);
    const touched = newTouched();
    touchDay(touched, row.site_id, row.work_date);
    touchJob(touched, row.job_id, link.client_id);
    await finishWrite(tx, ctx, touched);
  });
}

const BUILT_NOTE = 'Built in the warehouse. Add people and hours.';

/**
 * A line Crew job hours wrote (sync-crew.ts, `crew:job:` ref) on the very key a WMS build line would
 * take (job, day, shift `day`, the job's default class, no task): the two cannot both be live. The
 * build goes on that line and it becomes the shape of a filled WMS line, the one shape both syncs
 * already handle: source `wms` and the build ref (so the next WMS run finds it and writes units only),
 * `crew_job.filled` with the Crew ref (so the Crew sync keeps its labor up, or zeroes it and keeps the
 * line). The units (unless a person locked them) and the note (only when there is none) are all this
 * writes: never hours, overtime, people or setup, and no lock. A line a person changed stays theirs.
 * Returns whether a line was taken.
 */
async function adoptCrewJobLine(
  ctx: DomainContext,
  link: LinkRow,
  workDate: string,
  ref: string,
  units: string,
): Promise<boolean> {
  return inTx(async (tx) => {
    const [row] = await rows<{ id: string; site_id: string; units_good: string; source_ref: string }>(
      tx,
      sql`SELECT id, site_id, units_good::text AS units_good, source_ref FROM pulse.production_entries
           WHERE org_id = ${ctx.orgId} AND job_id = ${link.job_id} AND work_date = ${workDate}::date AND shift = 'day'
             AND labor_class_id IS NOT DISTINCT FROM ${link.default_labor_class_id}::uuid AND pm_task_id IS NULL
             AND deleted_at IS NULL AND source = 'crew' AND source_ref LIKE 'crew:job:%'
           FOR UPDATE`,
    );
    if (!row) return false;
    await assertOpen(tx, ctx.orgId, [workDate]);
    await tx.execute(
      sql`UPDATE pulse.production_entries
             SET source = 'wms', source_ref = ${ref},
                 units_good = CASE WHEN jsonb_exists(COALESCE(meta->'locked_fields', '[]'::jsonb), 'unitsGood') THEN units_good ELSE ${units}::numeric END,
                 note = COALESCE(NULLIF(note, ''), ${BUILT_NOTE}),
                 meta = COALESCE(meta, '{}'::jsonb)
                        || jsonb_build_object('adopted_from', 'wms',
                                              'crew_job', COALESCE(meta->'crew_job', '{}'::jsonb) || jsonb_build_object('filled', true, 'ref', source_ref)),
                 version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
           WHERE org_id = ${ctx.orgId} AND id = ${row.id}`,
    );
    await logActivity(tx, ctx, {
      verb: 'sync.adopted',
      entityType: 'production',
      entityId: row.id,
      jobId: link.job_id,
      clientId: link.client_id,
      before: { unitsGood: row.units_good },
      after: { unitsGood: units },
      meta: { workDate, sourceRef: ref, crewRef: row.source_ref },
    });
    await restampProduction(tx, ctx.orgId, sql`src.id = ${row.id}`);
    if (link.pricing_model === 'fixed') await restampFixedJob(tx, ctx, link.job_id);
    const touched = newTouched();
    touchDay(touched, row.site_id, workDate);
    touchJob(touched, link.job_id, link.client_id);
    await finishWrite(tx, ctx, touched);
    return true;
  });
}

async function entryByRef(ctx: DomainContext, ref: string): Promise<EntryRow | undefined> {
  const [row] = await rows<EntryRow>(
    db,
    sql`SELECT ${ENTRY_COLUMNS} FROM pulse.production_entries e WHERE e.org_id = ${ctx.orgId} AND e.source_ref = ${ref} AND e.deleted_at IS NULL LIMIT 1`,
  );
  return row;
}

/* -------------------------------------------------------------------- WMS */

async function syncWms(ctx: DomainContext, tally: Tally): Promise<void> {
  const settings = await loadSettings(ctx.orgId);
  const links = await linkRows(ctx, ['wms_work_order']);
  const orders = await listWorkOrders(ctx, { ids: links.map((link) => link.target_id) });
  const orderById = new Map(orders.map((order) => [order.id, order]));
  tally.counts.workOrders = (await listWorkOrders(ctx, { limit: 500 })).length;
  tally.counts.linkedWorkOrders = orders.length;
  const closed = await closedMonths(db, ctx.orgId);

  // 1. Fresh copies on the links, the shortage flag and "the warehouse finished it".
  for (const link of links) {
    const order = orderById.get(link.target_id);
    if (!order) continue;
    const title =
      `${order.code}${order.note ? ` ${order.note}` : order.kitName ? ` ${order.kitName}` : ''}`.slice(
        0,
        200,
      );
    if (
      await refreshLink(ctx, link, {
        title,
        status: order.status,
        path: order.path,
        meta: { requestedQty: order.requestedQty, finishedQty: order.finishedQty },
      })
    )
      tally.updated += 1;
    const shortage = order.status === 'Shortage';
    if (shortage !== link.wms_shortage) {
      await inTx(async (tx) => {
        await tx.execute(
          sql`UPDATE pulse.jobs SET wms_shortage = ${shortage}, updated_at = now() WHERE id = ${link.job_id} AND org_id = ${ctx.orgId}`,
        );
        await logActivity(tx, ctx, {
          verb: 'sync.updated',
          entityType: 'job',
          entityId: link.job_id,
          jobId: link.job_id,
          clientId: link.client_id,
          field: 'wmsShortage',
          before: link.wms_shortage,
          after: shortage,
        });
        await recomputeJobs(tx, ctx, [link.job_id]);
      });
      tally.updated += 1;
    }
    if (
      order.status === 'Completed' &&
      (link.job_status === 'active' || link.job_status === 'planned') &&
      !(order.actualFinish && closed.has(monthStart(order.actualFinish)))
    ) {
      try {
        await setJobStatus(ctx, link.job_id, 'completed', { completedDate: order.actualFinish });
        tally.updated += 1;
      } catch {
        tally.skipped += 1;
      }
    }
  }

  // 2. Kits built per day. A day a person already typed is adopted, never added a second time.
  const byZone = new Map<string, LinkRow[]>();
  for (const link of links)
    if (orderById.has(link.target_id))
      byZone.set(link.timezone, [...(byZone.get(link.timezone) ?? []), link]);
  let buildDays = 0;
  for (const [timezone, zoneLinks] of byZone) {
    const builds = await workOrderBuildsByDay(
      ctx,
      [...new Set(zoneLinks.map((link) => link.target_id))],
      timezone,
    );
    buildDays += builds.length;
    for (const build of builds) {
      // One work order feeds one job: the oldest link wins.
      const link = zoneLinks.find((item) => item.target_id === build.workOrderId);
      if (!link) continue;
      const ref = `wms:built:${build.workOrderId}:${build.workDate}`;
      const units = String(build.kits);
      if (closed.has(monthStart(build.workDate))) {
        if (!(await entryByRef(ctx, ref))) tally.skippedClosed += 1;
        continue;
      }
      try {
        const existing = await entryByRef(ctx, ref);
        if (existing) {
          if (
            !sameNumber(existing.units_good, units) &&
            existing.source === 'wms' &&
            !lockedFields(existing).includes('unitsGood')
          ) {
            await updatePulledEntry(ctx, link, existing, { unitsGood: units });
            tally.updated += 1;
          }
          continue;
        }
        const [typed] = await rows<EntryRow>(
          db,
          sql`SELECT ${ENTRY_COLUMNS} FROM pulse.production_entries e
               WHERE e.org_id = ${ctx.orgId} AND e.job_id = ${link.job_id} AND e.work_date = ${build.workDate}::date AND e.shift = 'day'
                 AND e.source_ref IS NULL AND e.deleted_at IS NULL
               ORDER BY e.created_at LIMIT 1`,
        );
        if (typed) {
          await updatePulledEntry(ctx, link, typed, {
            sourceRef: ref,
            adoptedFrom: 'wms',
            unitsGood: Number(typed.units_good) === 0 ? units : undefined,
          });
          tally.updated += 1;
          continue;
        }
        // Crew job hours got to this line key first: the build goes on that line, labor untouched.
        if (await adoptCrewJobLine(ctx, link, build.workDate, ref, units)) {
          tally.updated += 1;
          continue;
        }
        await saveProductionEntry(ctx, {
          jobId: link.job_id,
          workDate: build.workDate,
          shift: 'day',
          laborClassId: link.default_labor_class_id,
          unitsGood: units,
          hours: '0',
          hoursConfirmed: false,
          note: BUILT_NOTE,
          source: 'wms',
          sourceRef: ref,
        });
        tally.created += 1;
      } catch (error) {
        if (isClosedMonth(error)) tally.skippedClosed += 1;
        else tally.skipped += 1;
      }
    }
  }
  tally.counts.buildDays = buildDays;

  // 3. Parts used: the difference since the last pull, at the warehouse's cost for one part.
  if (settings.wmsSyncMaterials) {
    for (const link of links) {
      const order = orderById.get(link.target_id);
      if (!order || order.status === 'Cancelled' || link.job_status === 'cancelled') continue;
      try {
        const pulled = await pullWmsUsage(ctx, link.job_number);
        tally.created += pulled.added.length;
        tally.updated += pulled.updated + pulled.removed;
        tally.skippedClosed += pulled.skippedClosed;
      } catch (error) {
        if (isClosedMonth(error)) tally.skippedClosed += 1;
        else tally.skipped += 1;
      }
    }
  }

  // 4. Warehouse bills: "billed" memo rows per client, per bill and kind of work (never profit),
  //    and the revenue of jobs that earn from their client's warehouse bill (SPEC 4.8).
  await syncWarehouseBills(ctx, settings, closed, tally);

  // 5. The warehouse contract's work order rates set the price of each linked job, unless the
  //    workspace turned that off ("Let warehouse contract rates set job prices", Connected apps).
  try {
    const priced = settings.wmsContractPrices
      ? // A job that earns from the warehouse bill has no price of its own to set (SPEC 4.8).
        await applyWmsContractPrices(
          ctx,
          links.filter((link) => orderById.has(link.target_id) && link.revenue_source !== 'wms_bill'),
        )
      : { updated: 0, skipped: 0, skippedClosed: 0, jobs: 0, notApplied: 0, typed: 0, warehouseBill: 0 };
    tally.updated += priced.updated;
    tally.skipped += priced.skipped;
    tally.skippedClosed += priced.skippedClosed;
    tally.counts.contractJobs = priced.jobs;
    tally.counts.contractNotApplied = priced.notApplied;
    tally.counts.contractTyped = priced.typed;
    tally.counts.contractWarehouseBill = priced.warehouseBill;
  } catch (error) {
    tally.skipped += 1;
    logSoftFail(ctx.orgId, 'sync.contractPrices', error);
  }

  // 6. Extra services done in the warehouse become extra service entries, on the job or the client.
  try {
    const services = await pullWmsServices(ctx);
    if (services.read) {
      tally.created += services.created;
      tally.updated += services.updated + services.removed;
      tally.skipped += services.skipped;
      tally.skippedClosed += services.skippedClosed;
      tally.counts.vasRecords = services.records;
      tally.counts.vasInPulse = services.inPulse;
      tally.counts.vasNoPrice = services.noPrice;
      tally.counts.vasContractPriced = services.contractPriced;
      tally.counts.vasWarehouseBill = services.warehouseBill;
      tally.counts.vasNoClient = services.noClient;
    }
  } catch (error) {
    tally.skipped += 1;
    logSoftFail(ctx.orgId, 'sync.wmsServices', error);
  }

  // 7. Outbound orders shipped for each warehouse client with a job: units per day and label cost.
  try {
    await syncShipments(ctx, closed, tally);
  } catch (error) {
    tally.skipped += 1;
    logSoftFail(ctx.orgId, 'sync.wmsShipments', error);
  }
}

/** How far back the shipped orders are read on every sync. Older days sit in months that are usually closed. */
const SHIPPED_DAYS_BACK = 120;

/** Says the shipped units of this job and day come from the warehouse (`wms:shipped:<clientId>:<date>`). */
const shippedRef = (customerId: string, date: string): string => `wms:shipped:${customerId}:${date}`;
/** Says the carrier label cost of this job and day comes from the warehouse (`wms:label:<clientId>:<date>`). */
const labelRef = (customerId: string, date: string): string => `wms:label:${customerId}:${date}`;

/**
 * Step 7 of the warehouse sync (SPEC 8.3, fix F-65): what the warehouse shipped for each warehouse
 * client that has a job in Pulse (a `wms_client` link, any revenue source). One job per warehouse
 * client takes it: the job that earns from the bill, else the job with the oldest link.
 *
 *  - Units shipped per day become a production row (`source = 'wms'`, `wms:shipped:<clientId>:<date>`,
 *    hours to add), adopted from a row a person typed for that job and day like kit built rows. Left
 *    out for a job whose units come from a work order or a program, so units are never counted twice.
 *  - The carrier's charge for the labels the warehouse paid for becomes one job cost per day
 *    (`freight`, `wms:label:<clientId>:<date>`). Shipping the recipient or a third party pays for is
 *    not a cost here (`listShippedByDay`). A day whose cost went away is taken out again.
 *  - Closed months are skipped and counted. Nothing is written or removed after a failed read.
 */
async function syncShipments(ctx: DomainContext, closed: ReadonlySet<string>, tally: Tally): Promise<void> {
  const links = (await linkRows(ctx, ['wms_client'])).filter((link) =>
    ['planned', 'active', 'on_hold'].includes(link.job_status),
  );
  if (links.length === 0) return;
  const flags = await rows<{ id: string; program_job: boolean; work_order: boolean }>(
    db,
    sql`SELECT j.id, j.program_job, EXISTS (SELECT 1 FROM pulse.job_links w WHERE w.job_id = j.id AND w.target_type = 'wms_work_order') AS work_order
          FROM pulse.jobs j WHERE j.org_id = ${ctx.orgId} AND j.id = ANY(${uuidArray([...new Set(links.map((link) => link.job_id))])})`,
  );
  const flagOf = new Map(flags.map((row) => [row.id, row]));
  // One job per warehouse client: the bill job first, then the oldest link (links come oldest first).
  const jobOf = new Map<string, LinkRow>();
  for (const link of links) {
    const have = jobOf.get(link.target_id);
    if (!have || (have.revenue_source !== 'wms_bill' && link.revenue_source === 'wms_bill'))
      jobOf.set(link.target_id, link);
  }
  const from = new Date(Date.now() - SHIPPED_DAYS_BACK * 86_400_000).toISOString().slice(0, 10);
  const days = await listShippedByDay(ctx, [...jobOf.keys()], from);
  if (days === null) {
    tally.skipped += 1;
    return;
  }
  tally.counts.shippedDays = days.length;
  const seenCost = new Set<string>();
  for (const shipped of days) {
    const link = jobOf.get(shipped.clientId);
    if (!link) continue;
    const isClosed = closed.has(monthStart(shipped.workDate));
    const flag = flagOf.get(link.job_id);
    // Units: never for a job that takes its units from a work order or a program.
    if (
      Number(shipped.units) > 0 &&
      !flag?.work_order &&
      !(flag?.program_job && link.revenue_source !== 'wms_bill')
    ) {
      const ref = shippedRef(shipped.clientId, shipped.workDate);
      try {
        const existing = await entryByRef(ctx, ref);
        if (isClosed) {
          if (!existing || !sameNumber(existing.units_good, shipped.units)) tally.skippedClosed += 1;
        } else if (existing) {
          if (
            !sameNumber(existing.units_good, shipped.units) &&
            existing.source === 'wms' &&
            !lockedFields(existing).includes('unitsGood')
          ) {
            await updatePulledEntry(ctx, link, existing, { unitsGood: shipped.units });
            tally.updated += 1;
          }
        } else {
          const [typed] = await rows<EntryRow>(
            db,
            sql`SELECT ${ENTRY_COLUMNS} FROM pulse.production_entries e
                 WHERE e.org_id = ${ctx.orgId} AND e.job_id = ${link.job_id} AND e.work_date = ${shipped.workDate}::date AND e.shift = 'day'
                   AND e.source_ref IS NULL AND e.deleted_at IS NULL
                 ORDER BY e.created_at LIMIT 1`,
          );
          if (typed) {
            await updatePulledEntry(ctx, link, typed, {
              sourceRef: ref,
              adoptedFrom: 'wms',
              unitsGood: Number(typed.units_good) === 0 ? shipped.units : undefined,
            });
            tally.updated += 1;
          } else {
            await saveProductionEntry(ctx, {
              jobId: link.job_id,
              workDate: shipped.workDate,
              shift: 'day',
              laborClassId: link.default_labor_class_id,
              unitsGood: shipped.units,
              hours: '0',
              hoursConfirmed: false,
              note: 'Shipped from the warehouse. Add people and hours.',
              source: 'wms',
              sourceRef: ref,
            });
            tally.created += 1;
          }
        }
      } catch (error) {
        if (isClosedMonth(error)) tally.skippedClosed += 1;
        else tally.skipped += 1;
      }
    }
    // Carrier labels the warehouse paid for.
    if (shipped.labelCents > 0) {
      const ref = labelRef(shipped.clientId, shipped.workDate);
      seenCost.add(ref);
      const [have] = await rows<{
        id: string;
        job_id: string | null;
        amount_cents: string;
        cost_date: string;
      }>(
        db,
        sql`SELECT id, job_id, amount_cents::text AS amount_cents, cost_date::text AS cost_date FROM pulse.cost_entries
             WHERE org_id = ${ctx.orgId} AND source = 'wms' AND source_ref = ${ref} AND deleted_at IS NULL LIMIT 1`,
      );
      if (have && Number(have.amount_cents) === shipped.labelCents && have.job_id === link.job_id) continue;
      if (isClosed) {
        tally.skippedClosed += 1;
        continue;
      }
      try {
        await saveCost(ctx, {
          id: have?.id ?? null,
          jobId: link.job_id,
          costDate: shipped.workDate,
          category: 'freight',
          amountCents: shipped.labelCents,
          vendor: 'Carrier labels',
          reference: `${shipped.orders} ${shipped.orders === 1 ? 'order' : 'orders'} shipped`,
          note: 'Carrier labels the warehouse paid for, from the warehouse. Shipping the recipient or a third party pays for is left out.',
          source: 'wms',
          sourceRef: ref,
        });
        if (have) tally.updated += 1;
        else tally.created += 1;
      } catch (error) {
        if (isClosedMonth(error)) tally.skippedClosed += 1;
        else tally.skipped += 1;
      }
    }
  }
  tally.counts.labelCostDays = seenCost.size;
  // A label cost the warehouse no longer has (a voided label, a day read again) goes, in open months only.
  const gone = await rows<{ id: string; source_ref: string; cost_date: string }>(
    db,
    sql`SELECT id, source_ref, cost_date::text AS cost_date FROM pulse.cost_entries
         WHERE org_id = ${ctx.orgId} AND source = 'wms' AND source_ref LIKE 'wms:label:%' AND deleted_at IS NULL AND cost_date >= ${from}::date`,
  );
  for (const row of gone) {
    // Only for the warehouse clients read now: a client with no open job keeps what it had.
    if (
      seenCost.has(row.source_ref) ||
      !jobOf.has(row.source_ref.split(':')[2] ?? '') ||
      closed.has(monthStart(row.cost_date))
    )
      continue;
    try {
      await deleteCost(ctx, row.id);
      tally.updated += 1;
    } catch {
      tally.skipped += 1;
    }
  }
}

interface BillRow {
  id: string;
  source_ref: string;
  job_id: string | null;
  client_id: string;
  amount_cents: string;
  approved: boolean;
  revenue_date: string;
}

/** One warehouse bill row Pulse wants: a billed memo row (`invoice`) or a bill job's revenue (`fee`). */
interface WantBillRow {
  ref: string;
  kind: 'invoice' | 'fee';
  jobId: string | null;
  clientId: string;
  date: string;
  description: string;
  billNumber: string | null;
  operation: string;
  amountCents: number;
  approved: boolean;
}

/**
 * Step 4 of the warehouse sync. Never counts a bill twice:
 *
 *  - Memo rows (`kind = 'invoice'`, `wms:bill:<reportId>:<operation>`) are written per client
 *    while warehouse bills are the billed source (`wms_sync_billing`, and billing does not come
 *    from KitStak Ledger). They never count as profit.
 *  - A warehouse client with a `wms_bill` job (SPEC 4.8): each summary line of its bills is also a
 *    revenue row on that job (`kind = 'fee'`, `wms:billrev:<reportId>:<operation>`), approved and
 *    draft alike; a draft row is "Not approved yet" and changes with the bill. Its memo rows sit on
 *    the job, so billed and not billed yet are told per job, and they are written even when
 *    `wms_sync_billing` is off (an approved line is billed), unless Ledger is the billed source.
 *  - Work Order and VAS detail lines that name a work order another live Pulse job earns from (its
 *    own price) are left out of the bill job's revenue, and their memo goes to that job
 *    (`wms:bill:<reportId>:wo:<workOrderId>`), so that work earns once.
 *  - A line in a closed month is counted as skipped. Rows a bill no longer has are removed, in open
 *    months only, and only after the bills were read.
 */
async function syncWarehouseBills(
  ctx: DomainContext,
  settings: Awaited<ReturnType<typeof loadSettings>>,
  closed: ReadonlySet<string>,
  tally: Tally,
): Promise<void> {
  const memoAll = settings.wmsSyncBilling && settings.billedSource !== 'ledger';
  const memoBill = settings.billedSource !== 'ledger';
  const billJobs = await rows<{ job_id: string; client_id: string; customer: string }>(
    db,
    sql`SELECT j.id AS job_id, j.client_id, l.target_id AS customer
          FROM pulse.jobs j JOIN pulse.job_links l ON l.org_id = j.org_id AND l.job_id = j.id AND l.target_type = 'wms_client'
         WHERE j.org_id = ${ctx.orgId} AND j.revenue_source = 'wms_bill' AND j.deleted_at IS NULL
         ORDER BY j.created_at`,
  );
  tally.counts.billJobs = billJobs.length;
  if (!memoAll && billJobs.length === 0) return;
  const billByCustomer = new Map<string, { jobId: string; clientId: string }>();
  for (const row of billJobs)
    if (!billByCustomer.has(row.customer))
      billByCustomer.set(row.customer, { jobId: row.job_id, clientId: row.client_id });

  const lines = await listBilledRevenue(ctx);
  tally.counts.billLines = lines.length;
  // An empty answer may be a failed read: nothing is removed on it.
  if (lines.length === 0) return;

  // Work orders of a bill client that another live job earns from with its own price.
  const billClientIds = [...new Set(billJobs.map((row) => row.client_id))];
  const woLinks =
    billClientIds.length > 0
      ? await rows<{ target_id: string; job_id: string }>(
          db,
          sql`SELECT l.target_id, l.job_id FROM pulse.job_links l JOIN pulse.jobs j ON j.id = l.job_id
               WHERE l.org_id = ${ctx.orgId} AND l.target_type = 'wms_work_order' AND j.deleted_at IS NULL AND j.revenue_source = 'pulse'
                 AND j.client_id = ANY(${uuidArray(billClientIds)})
               ORDER BY l.created_at`,
        )
      : [];
  const jobByOrder = new Map<string, string>();
  for (const link of woLinks)
    if (!jobByOrder.has(link.target_id)) jobByOrder.set(link.target_id, link.job_id);
  const orders = jobByOrder.size > 0 ? await listWorkOrders(ctx, { ids: [...jobByOrder.keys()] }) : [];
  const orderByCode = new Map(
    orders.filter((order) => jobByOrder.has(order.id)).map((order) => [order.code, order]),
  );
  const billReports = [
    ...new Set(lines.filter((line) => billByCustomer.has(line.clientId)).map((line) => line.reportId)),
  ];
  const detail =
    orderByCode.size > 0 ? await listBillWorkOrderLines(ctx, billReports, [...orderByCode.keys()]) : [];
  // Without the detail lines (or the work orders: none found at all reads as a failed read) a bill
  // job could count a work order twice, so its rows wait for a good read.
  const billReadable = detail !== null && (jobByOrder.size === 0 || orders.length > 0);
  if (!billReadable) tally.skipped += 1;
  const detailByLine = new Map<string, { workOrderId: string; code: string; amountCents: number }[]>();
  for (const item of detail ?? []) {
    const order = orderByCode.get(item.code);
    if (!order || item.amountCents === 0) continue;
    const key = `${item.reportId}|${item.operation}`;
    detailByLine.set(key, [
      ...(detailByLine.get(key) ?? []),
      { workOrderId: order.id, code: order.code, amountCents: item.amountCents },
    ]);
  }

  const clients = await rows<{ id: string; core_customer_id: string }>(
    db,
    sql`SELECT id, core_customer_id::text AS core_customer_id FROM pulse.clients WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL AND core_customer_id IS NOT NULL`,
  );
  const clientByCustomer = new Map(clients.map((client) => [client.core_customer_id, client.id]));
  const want = new Map<string, WantBillRow>();
  const billClients = new Set<string>();
  for (const line of lines) {
    const billCustomer = billByCustomer.has(line.clientId);
    // A bill job's client waits for a good read of the detail lines: nothing of it is written now.
    if (billCustomer && !billReadable) continue;
    const bill = billByCustomer.get(line.clientId);
    const clientId = bill?.clientId ?? clientByCustomer.get(line.clientId);
    if (!clientId) {
      tally.skipped += 1;
      continue;
    }
    const words = `Warehouse bill${line.billNumber ? ` ${line.billNumber}` : ''}: ${line.operation}`;
    const base = {
      clientId,
      date: line.periodEnd,
      billNumber: line.billNumber,
      operation: line.operation,
      approved: line.approved,
    };
    if (!bill) {
      if (memoAll)
        want.set(line.ref, {
          ...base,
          ref: line.ref,
          kind: 'invoice',
          jobId: null,
          description: words,
          amountCents: line.amountCents,
        });
      continue;
    }
    billClients.add(clientId);
    const excluded = detailByLine.get(`${line.reportId}|${line.operation}`) ?? [];
    const rest = line.amountCents - excluded.reduce((sum, item) => sum + item.amountCents, 0);
    const revenueRef = billRevenueRef(line.reportId, line.operationSlug);
    want.set(revenueRef, {
      ...base,
      ref: revenueRef,
      kind: 'fee',
      jobId: bill.jobId,
      description: words,
      amountCents: rest,
    });
    if (!memoBill) continue;
    want.set(line.ref, {
      ...base,
      ref: line.ref,
      kind: 'invoice',
      jobId: bill.jobId,
      description: words,
      amountCents: rest,
    });
    for (const item of excluded) {
      const ref = `wms:bill:${line.reportId}:wo:${item.workOrderId}`;
      const have = want.get(ref);
      want.set(ref, {
        ...base,
        ref,
        kind: 'invoice',
        jobId: jobByOrder.get(item.workOrderId) ?? null,
        description: `Warehouse bill${line.billNumber ? ` ${line.billNumber}` : ''}: work order ${item.code}`,
        operation: 'Work Order',
        amountCents: (have?.amountCents ?? 0) + item.amountCents,
      });
    }
  }
  tally.counts.billRevenueLines = [...want.values()].filter((row) => row.kind === 'fee').length;

  const existing = await rows<BillRow>(
    db,
    sql`SELECT id, source_ref, job_id, client_id, amount_cents::text AS amount_cents, approved, revenue_date::text AS revenue_date FROM pulse.revenue_entries
         WHERE org_id = ${ctx.orgId} AND source = 'wms' AND (source_ref LIKE 'wms:bill:%' OR source_ref LIKE ${`${BILL_REVENUE_PREFIX}%`}) AND deleted_at IS NULL`,
  );
  const byRef = new Map(existing.map((row) => [row.source_ref, row]));
  for (const row of want.values()) {
    const have = byRef.get(row.ref);
    if (
      have &&
      Number(have.amount_cents) === row.amountCents &&
      have.approved === row.approved &&
      have.job_id === row.jobId &&
      have.client_id === row.clientId
    )
      continue;
    if (closed.has(monthStart(row.date)) || (have && closed.has(monthStart(have.revenue_date)))) {
      tally.skippedClosed += 1;
      continue;
    }
    try {
      await saveRevenue(ctx, {
        id: have?.id ?? null,
        jobId: row.jobId,
        clientId: row.jobId ? null : row.clientId,
        revenueDate: row.date,
        kind: row.kind,
        description: row.description,
        amountCents: row.amountCents,
        invoiceNumber: row.billNumber,
        serviceLabel: row.operation,
        approved: row.approved,
        note:
          row.kind === 'fee' && !row.approved
            ? 'Not approved yet: a draft line of the warehouse bill. It changes with the bill.'
            : null,
        source: 'wms',
        sourceRef: row.ref,
      });
      if (have) tally.updated += 1;
      else tally.created += 1;
    } catch (error) {
      if (isClosedMonth(error)) tally.skippedClosed += 1;
      else tally.skipped += 1;
    }
  }
  // A bill the warehouse canceled or recalculated away is taken out again (open months only). Memo
  // rows go only where this run wrote memo rows: every client, or the bill job clients.
  for (const row of existing) {
    if (want.has(row.source_ref) || closed.has(monthStart(row.revenue_date))) continue;
    const memo = !row.source_ref.startsWith(BILL_REVENUE_PREFIX);
    if (memo && !(memoAll || (memoBill && billClients.has(row.client_id)))) continue;
    if (!memo && !billReadable) continue;
    try {
      await deleteRevenue(ctx, row.id);
      tally.updated += 1;
    } catch {
      tally.skipped += 1;
    }
  }
}

/* -------------------------------------------------------------------- CRM */

async function syncCrm(ctx: DomainContext, tally: Tally): Promise<void> {
  const links = await linkRows(ctx, ['crm_deal', 'crm_account']);
  const [deals, accounts, won] = await Promise.all([
    getDeals(
      ctx,
      links.filter((link) => link.target_type === 'crm_deal').map((link) => link.target_id),
    ),
    getAccounts(
      ctx,
      links.filter((link) => link.target_type === 'crm_account').map((link) => link.target_id),
    ),
    listWonDeals(ctx, { limit: 500 }),
  ]);
  for (const link of links) {
    if (link.target_type === 'crm_deal') {
      const deal = deals.find((item) => item.id === link.target_id);
      if (!deal) continue;
      // The deal value rides on the link, so the job can say when CRM and the quote disagree.
      if (
        await refreshLink(ctx, link, {
          title: deal.name,
          status: deal.stage,
          path: deal.path,
          meta: {
            dealValueCents: deal.valueCents,
            currency: deal.currency,
            won: deal.won,
            closeDate: deal.closeDate,
          },
        })
      )
        tally.updated += 1;
    } else {
      const account = accounts.find((item) => item.id === link.target_id);
      if (
        account &&
        (await refreshLink(ctx, link, { title: account.name, status: account.health, path: account.path }))
      )
        tally.updated += 1;
    }
  }
  const linkedDeals = new Set(
    links.filter((link) => link.target_type === 'crm_deal').map((link) => link.target_id),
  );
  // A deal linked from the CRM to a job that already existed (`core.record_links`, F-11) has its job too.
  if (await tableExists('core.record_links')) {
    const edges = await rows<{ deal_id: string }>(
      db,
      sql`SELECT CASE WHEN r.from_type = 'crm_deal' THEN r.from_id ELSE r.to_id END AS deal_id
            FROM core.record_links r JOIN pulse.jobs j ON j.org_id = r.org_id AND j.deleted_at IS NULL
                 AND j.id = CASE WHEN r.from_type = 'crm_deal' THEN r.to_uuid ELSE r.from_uuid END
           WHERE r.org_id = ${ctx.orgId}
             AND ((r.from_type = 'crm_deal' AND r.to_type = 'pulse_job') OR (r.from_type = 'pulse_job' AND r.to_type = 'crm_deal'))`,
    );
    for (const edge of edges) linkedDeals.add(edge.deal_id);
  }
  tally.counts.wonDeals = won.length;
  tally.counts.wonDealsWithJob = won.filter((deal) => linkedDeals.has(deal.id)).length;
  tally.counts.wonDealsNoJob = won.filter((deal) => !linkedDeals.has(deal.id)).length;
  tally.counts.linkedDeals = linkedDeals.size;
}

/* --------------------------------------------------------------- Projects */

const PROJECT_HEALTH: Readonly<Record<string, string>> = {
  on_track: 'On track',
  at_risk: 'At risk',
  off_track: 'Off track',
};
const PROJECT_STATUS: Readonly<Record<string, string>> = {
  planning: 'Planning',
  active: 'Active',
  on_hold: 'On hold',
  completed: 'Completed',
  archived: 'Archived',
};

/** The Projects run: linked projects (copies and logged time), then programs (docs/programs/SPEC.md 6.1). */
async function syncProjects(
  ctx: DomainContext,
  tally: Tally,
  renewLease: () => Promise<void>,
): Promise<void> {
  await syncProjectLinks(ctx, tally);
  await syncPrograms(ctx, tally, { renewLease });
}

async function syncProjectLinks(ctx: DomainContext, tally: Tally): Promise<void> {
  const settings = await loadSettings(ctx.orgId);
  const links = await linkRows(ctx, ['pm_project']);
  const projects = await getProjects(
    ctx,
    links.map((link) => link.target_id),
  );
  const projectById = new Map(projects.map((project) => [project.id, project]));
  for (const link of links) {
    const project = projectById.get(link.target_id);
    if (!project) continue;
    const status =
      project.status === 'active'
        ? (PROJECT_HEALTH[project.health] ?? 'Active')
        : (PROJECT_STATUS[project.status] ?? project.status);
    if (
      await refreshLink(ctx, link, {
        title: project.name,
        status,
        path: project.path,
        meta: { key: project.key, percentDone: project.percentDone, dueDate: project.dueDate },
      })
    )
      tally.updated += 1;
  }
  tally.counts.linkedProjects = projectById.size;

  // Logged time as labor hours. A project's time feeds one job only: the oldest link that asks for it.
  const feeds = new Map<string, LinkRow>();
  for (const link of links) {
    if (!link.imports_time || !projectById.has(link.target_id) || link.job_status === 'cancelled') continue;
    if (feeds.has(link.target_id)) tally.skipped += 1;
    else feeds.set(link.target_id, link);
  }
  tally.counts.projectsWithTime = feeds.size;
  if (!settings.projectsTimeImport || feeds.size === 0) return;
  const closed = await closedMonths(db, ctx.orgId);
  const byZone = new Map<string, LinkRow[]>();
  for (const link of feeds.values()) byZone.set(link.timezone, [...(byZone.get(link.timezone) ?? []), link]);
  let days = 0;
  const seenRefs: string[] = [];
  for (const [timezone, zoneLinks] of byZone) {
    // Strict read: rows are taken away below when their time is gone, so a failed read must not look like "no time".
    const time = await projectTimeByDay(
      ctx,
      zoneLinks.map((link) => link.target_id),
      timezone,
      { throwOnError: true },
    );
    days += time.length;
    seenRefs.push(...time.map((day) => `pm:${day.projectId}:${day.workDate}`));
    for (const day of time) {
      const link = zoneLinks.find((item) => item.target_id === day.projectId);
      if (!link) continue;
      const ref = `pm:${day.projectId}:${day.workDate}`;
      // Hours are time, not money: minutes over 60, kept to two places like every hours column.
      const hours = (Math.round((day.minutes / 60) * 100) / 100).toFixed(2);
      const headcount = String(Math.max(day.people, 1));
      const existing = await entryByRef(ctx, ref);
      if (closed.has(monthStart(day.workDate))) {
        if (!existing || !sameNumber(existing.hours, hours)) tally.skippedClosed += 1;
        continue;
      }
      try {
        if (existing) {
          const locked = lockedFields(existing);
          const newHours =
            !sameNumber(existing.hours, hours) && !locked.includes('hours') ? hours : undefined;
          const newPeople =
            !sameNumber(existing.headcount, headcount) && !locked.includes('headcount')
              ? headcount
              : undefined;
          if (existing.source === 'projects' && (newHours || newPeople)) {
            await updatePulledEntry(ctx, link, existing, { hours: newHours, headcount: newPeople });
            tally.updated += 1;
          }
          continue;
        }
        // Its own shift keeps project time apart from the units a person types for the same day.
        await saveProductionEntry(ctx, {
          jobId: link.job_id,
          workDate: day.workDate,
          shift: 'projects',
          laborClassId: link.default_labor_class_id,
          unitsGood: '0',
          headcount,
          hours,
          hoursConfirmed: true,
          note: 'Time logged in KitStak Projects.',
          source: 'projects',
          sourceRef: ref,
        });
        tally.created += 1;
      } catch (error) {
        if (isClosedMonth(error)) tally.skippedClosed += 1;
        else tally.skipped += 1;
      }
    }
  }
  tally.counts.timeDays = days;
  await removeGoneProjectTime(ctx, [...feeds.keys()], new Set(seenRefs), closed, tally);
}

/**
 * A day whose time was deleted in Projects is taken out of Pulse on the next sync, so labor is
 * never counted for time nobody logged. Only rows the sync wrote (`source = 'projects'`) and only
 * in open months; a row a person changed the hours on is theirs and stays.
 */
async function removeGoneProjectTime(
  ctx: DomainContext,
  projectIds: readonly string[],
  seen: ReadonlySet<string>,
  closed: ReadonlySet<string>,
  tally: Tally,
): Promise<void> {
  if (projectIds.length === 0) return;
  const pulled = await rows<EntryRow>(
    db,
    sql`SELECT ${ENTRY_COLUMNS} FROM pulse.production_entries e
         WHERE e.org_id = ${ctx.orgId} AND e.source = 'projects' AND e.deleted_at IS NULL
           AND split_part(e.source_ref, ':', 1) = 'pm' AND split_part(e.source_ref, ':', 2) IN (${sql.join(
             projectIds.map((id) => sql`${id}`),
             sql`, `,
           )})`,
  );
  const gone = pulled.filter(
    (row) => row.source_ref && !seen.has(row.source_ref) && !lockedFields(row).includes('hours'),
  );
  const open = gone.filter((row) => !closed.has(monthStart(row.work_date)));
  tally.skippedClosed += gone.length - open.length;
  if (open.length === 0) return;
  try {
    await deleteProductionEntries(
      ctx,
      open.map((row) => row.id),
    );
    tally.updated += open.length;
  } catch (error) {
    if (isClosedMonth(error)) tally.skippedClosed += open.length;
    else tally.skipped += open.length;
  }
}

/* ------------------------------------------------------------ run and state */

const WORK: Readonly<
  Record<SiblingApp, (ctx: DomainContext, tally: Tally, renewLease: () => Promise<void>) => Promise<void>>
> = {
  crm: syncCrm,
  wms: syncWms,
  projects: syncProjects,
};

const APP_WORDS: Readonly<Record<SiblingApp, string>> = {
  crm: 'CRM',
  wms: 'the warehouse',
  projects: 'Projects',
};

function resultMessage(source: SiblingApp, tally: Tally): string {
  const parts: string[] = [];
  if (tally.created > 0) parts.push(`${tally.created} added`);
  if (tally.updated > 0) parts.push(`${tally.updated} updated`);
  if (tally.skippedClosed > 0) parts.push(`${tally.skippedClosed} left out because the month is closed`);
  if (tally.skipped > 0) parts.push(`${tally.skipped} skipped`);
  return parts.length === 0
    ? `Everything from ${APP_WORDS[source]} is already up to date.`
    : `Synced with ${APP_WORDS[source]}: ${parts.join(', ')}.`;
}

/**
 * One sync of one app. Takes the lease, records the run and never throws: a failure is stored
 * on the run and on `sync_state`, and comes back as `status: 'failed'` with a plain sentence.
 */
async function runOne(
  ctx: DomainContext,
  source: SiblingApp,
  trigger: Trigger,
  renewNotes?: () => Promise<void>,
): Promise<SyncResultDTO & { busy?: true }> {
  const none = { source, created: 0, updated: 0, skipped: 0, skippedClosed: 0 };
  const active = { until: '' };
  try {
    const available = await integrationAvailability(ctx);
    if (!available[source])
      return {
        ...none,
        status: 'skipped',
        message: `${APP_WORDS[source][0]?.toUpperCase()}${APP_WORDS[source].slice(1)} is not connected for this workspace.`,
      };
    const [lease] = await rows<{ lease_until: string }>(
      db,
      sql`INSERT INTO pulse.sync_state (org_id, source, locked_until) VALUES (${ctx.orgId}, ${source}, clock_timestamp() + make_interval(mins => ${LEASE_MINUTES}))
          ON CONFLICT (org_id, source) DO UPDATE SET locked_until = clock_timestamp() + make_interval(mins => ${LEASE_MINUTES}), updated_at = clock_timestamp()
            WHERE pulse.sync_state.locked_until IS NULL OR pulse.sync_state.locked_until <= clock_timestamp()
          RETURNING locked_until::text AS lease_until`,
    );
    if (!lease)
      return {
        ...none,
        status: 'skipped',
        busy: true,
        message: 'A sync is already running. Try again in a minute.',
      };
    active.until = lease.lease_until;
  } catch {
    return { ...none, status: 'skipped', message: 'Sync could not start. Try again in a minute.' };
  }
  const [run] = await rows<{ id: string }>(
    db,
    sql`INSERT INTO pulse.sync_runs (org_id, source, status, trigger) VALUES (${ctx.orgId}, ${source}, 'running', ${trigger}) RETURNING id`,
  );
  const tally = newTally();
  let failure: string | null = null;
  try {
    await withSyncHeartbeat(
      ctx,
      source,
      active,
      (renew) => WORK[source](asIntegration(ctx), tally, renew),
      renewNotes,
    );
  } catch (error) {
    failure = isDomainError(error)
      ? error.message
      : 'Something went wrong while reading the other app. Nothing was half written. Try again.';
    console.error('[pulse] sync failed', { orgId: ctx.orgId, source, error });
  }
  const status = failure ? 'failed' : 'ok';
  try {
    if (run) {
      await db.execute(
        sql`UPDATE pulse.sync_runs SET finished_at = now(), status = ${status}, created = ${tally.created}, updated = ${tally.updated}, skipped = ${tally.skipped},
                   skipped_closed = ${tally.skippedClosed}, error = ${failure}, updated_at = now() WHERE id = ${run.id}`,
      );
    }
    await db.execute(
      sql`UPDATE pulse.sync_state
             SET locked_until = NULL, last_run_at = now(), last_status = ${status}, last_error = ${failure},
                 last_ok_at = CASE WHEN ${status} = 'ok' THEN now() ELSE last_ok_at END,
                 counts = CASE WHEN ${status} = 'ok' THEN ${JSON.stringify(tally.counts)}::jsonb ELSE counts END, updated_at = now()
           WHERE org_id = ${ctx.orgId} AND source = ${source} AND locked_until = ${active.until}::timestamptz`,
    );
  } catch (error) {
    console.error('[pulse] sync state not saved', { orgId: ctx.orgId, source, error });
  }
  return {
    source,
    status,
    created: tally.created,
    updated: tally.updated,
    skipped: tally.skipped,
    skippedClosed: tally.skippedClosed,
    message: failure ?? resultMessage(source, tally),
  };
}

/** "Sync now": a manager pulls one app, or all the connected ones. */
export const runSync = scoped(async function runSync(
  ctx: DomainContext,
  source: SiblingApp | 'all',
): Promise<SyncResultDTO[]> {
  await requirePulse(ctx, 'job:manage');
  const results: SyncResultDTO[] = [];
  for (const app of source === 'all' ? SOURCES : [source]) results.push(await runOne(ctx, app, 'manual'));
  return results;
});

/**
 * Background refresh: pulls each connected app whose last sync is older than ten minutes, and
 * first answers any change notes the sibling apps left in `bridge_events`. Never throws. Call it
 * from `after()` on a page load, and from the cron tick.
 */
export const syncIfStale = scoped(async function syncIfStale(
  ctx: DomainContext,
  trigger: 'page' | 'cron' = 'page',
): Promise<void> {
  try {
    // A view-only page may schedule after() work. Check the receiving app
    // before taking a lease, acknowledging notes or refreshing local records.
    if ((await orgPulseAccess(ctx.orgId)) !== 'full') return;
    await drainSignals(ctx, trigger);
    const state = await rows<{ source: SiblingApp; stale: boolean }>(
      db,
      sql`SELECT source, (last_run_at IS NULL OR last_run_at < now() - make_interval(mins => ${SYNC_STALE_MINUTES})) AS stale FROM pulse.sync_state WHERE org_id = ${ctx.orgId}`,
    );
    const fresh = new Set(state.filter((row) => !row.stale).map((row) => row.source));
    const available = await integrationAvailability(ctx);
    const claimed = await claimBridgeEvents(ctx);
    await finishBridgeEvents(ctx, claimed.unknown, { outcome: 'failed', error: 'Unknown change note.' });
    const groups = [...claimed.bySource];
    for (const [index, [source, events]] of groups.entries()) {
      const pending = groups.slice(index).flatMap(([, notes]) => notes);
      const renewNotes = () => renewBridgeEvents(ctx, pending);
      if (index > 0) await renewNotes();
      const ready = source === 'ledger' ? await ledgerReadiness(ctx) : await signalReadiness(ctx, source);
      if (ready === null) {
        await finishBridgeEvents(ctx, events, { outcome: 'failed', error: 'Source availability unknown.' });
        continue;
      }
      if (!ready) {
        await finishBridgeEvents(ctx, events, { outcome: 'done' });
        continue;
      }
      const result =
        source === 'ledger'
          ? await runLedgerSync(ctx, trigger, renewNotes)
          : await runOne(ctx, source, 'event', renewNotes);
      if (result.status === 'ok') await finishBridgeEvents(ctx, events, { outcome: 'done' });
      else if (result.busy) await finishBridgeEvents(ctx, events, { outcome: 'busy' });
      else await finishBridgeEvents(ctx, events, { outcome: 'failed', error: result.message });
    }
    for (const source of SOURCES) {
      if (!available[source]) continue;
      if (source === 'wms' && (await orgPulseAccess(ctx.orgId)) === 'full') {
        const pulled = await runFeedPull(
          db,
          ctx.orgId,
          'pulse',
          source,
          async () => (await runOne(ctx, source, 'event')).status,
        );
        if (pulled) continue;
      }
      if (!claimed.bySource.has(source) && !fresh.has(source)) await runOne(ctx, source, trigger);
    }
    // Approved Crew hours (docs/crew/SPEC.md 8.2): its own lease and its own ten minutes.
    await crewSyncIfStale(ctx, trigger);
    // KitStak Ledger invoices, bills and expenses (docs/ledger/SPEC.md 9.4): its own lease and periodic pull.
    await ledgerSyncIfStale(ctx, trigger, claimed.bySource.has('ledger'));
  } catch (error) {
    console.error('[pulse] background sync skipped', {
      orgId: ctx.orgId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

// An unavailable UI card may indicate a failed table or entitlement lookup. Only an
// explicit opt-out permits acknowledging a refresh without running it.
async function signalReadiness(ctx: DomainContext, source: SiblingApp): Promise<boolean | null> {
  const levels = await orgSiblingLevels(ctx.orgId, [source], 'write', { recheck: true });
  if (levels[source] === 'off') return false;
  return (await integrationAvailability(ctx))[source] ? true : null;
}

// Pull current facts by external key. The body is a wake signal, never the financial source of truth.
// A busy lease must be retried because its holder may have read before this change committed.
async function drainSignals(ctx: DomainContext, trigger: 'page' | 'cron') {
  for (let i = 0; i < 10; i++) {
    const result = await deliverSignal(
      db,
      ctx.orgId,
      'pulse',
      async () => (await orgPulseAccess(ctx.orgId)) === 'full',
      (tx, event) =>
        runUnitOfWork(
          tx as typeof db,
          async () => {
            if (event.tenantId !== ctx.orgId) throw new Error('Wrong workspace');
            if (event.type === 'ledger_document.changed.v1') {
              const ready = await ledgerReadiness(ctx);
              if (ready === null) throw new Error('Ledger availability unknown');
              if (!ready) return;
              if ((await runLedgerSync(ctx, trigger)).status !== 'ok')
                throw new Error('Ledger refresh incomplete');
              return;
            }
            const source =
              event.type === 'work_order.changed.v1'
                ? 'wms'
                : event.type === 'deal.stage_changed.v1'
                  ? 'crm'
                  : event.type === 'project.time_logged.v1' || event.type === 'program.changed.v1'
                    ? 'projects'
                    : null;
            if (!source) throw new Error('Unexpected Pulse event');
            const ready = await signalReadiness(ctx, source);
            if (ready === null) throw new Error('Source availability unknown');
            if (ready && (await runOne(ctx, source, 'event')).status !== 'ok')
              throw new Error('Source refresh incomplete');
          },
          { dryRun: false, beforeCommit: async () => undefined },
        ),
    );
    if (result !== 'delivered') break;
  }
  await drainWorkflows(ctx);
}

// The brief's workflow events (EVT-06) that reach Pulse. Each maps to the app whose pull already
// stores the fact by its `source_ref`, so the event and the timed or feed pull converge on one row
// and never count a thing twice. The payload is not applied: money and units are reread from the
// owner. One reread answers every event of the kind that was waiting before it began.
type WorkflowPull = (ctx: DomainContext) => Promise<void>;

/** A sibling's pull: wait when its availability is unknown, pass when it is off for the workspace. */
const siblingPull =
  (source: SiblingApp): WorkflowPull =>
  async (ctx) => {
    const ready = await signalReadiness(ctx, source);
    if (ready === null) throw new Error('Source availability unknown');
    if (ready && (await runOne(ctx, source, 'event')).status !== 'ok')
      throw new Error('Source refresh incomplete');
  };

const WORKFLOW_PULLS = {
  'work_order.released.v1': siblingPull('wms'),
  'shipment.confirmed.v1': siblingPull('wms'),
  // Output logged in Projects: the program pull keys a build's day by build and date, so the
  // event, the program signal and the timer land on one production line.
  'production.completed.v1': siblingPull('projects'),
  // Approved hours: the Crew pull rereads every approved week and keys punches by person, day and
  // labor class, so the event, the feed pull and "Sync now" land on one row.
  'time_entry.approved.v1': async (ctx) => {
    if (!(await crewReady(ctx))) return;
    if ((await runCrewSync(ctx, 'cron')).status !== 'ok') throw new Error('Source refresh incomplete');
  },
  // Money received in Ledger: the Ledger pull keeps what each invoice collected by its id. A pull
  // someone else is running may have read before this payment, so a busy one is tried again.
  'invoice.paid.v1': async (ctx) => {
    const ready = await ledgerReadiness(ctx);
    if (ready === null) throw new Error('Ledger availability unknown');
    if (ready && (await runLedgerSync(ctx, 'event')).status !== 'ok')
      throw new Error('Ledger refresh incomplete');
  },
} as const satisfies { readonly [kind: string]: WorkflowPull };

async function drainWorkflows(ctx: DomainContext) {
  for (const [kind, pull] of Object.entries(WORKFLOW_PULLS) as [
    keyof typeof WORKFLOW_PULLS,
    WorkflowPull,
  ][]) {
    for (let i = 0; i < 10; i++) {
      const result = await deliverWorkflow(
        db,
        ctx.orgId,
        kind,
        'pulse',
        async () => (await orgPulseAccess(ctx.orgId)) === 'full',
        (tx, event) =>
          runUnitOfWork(
            tx as typeof db,
            async () => {
              if (event.tenantId !== ctx.orgId) throw new Error('Wrong workspace');
              await pull(ctx);
            },
            { dryRun: false, beforeCommit: async () => undefined },
          ),
        { fold: true },
      );
      if (result !== 'delivered') break;
    }
  }
}

type NoteSource = SiblingApp | 'ledger';
const EVENT_SOURCE: Readonly<Record<string, NoteSource>> = {
  ledger_doc_changed: 'ledger',
  wms_work_order_changed: 'wms',
  crm_deal_stage_changed: 'crm',
  pm_time_logged: 'projects',
  pm_program_changed: 'projects',
};

/** A note is tried this many times, then parked with its last error. */
export const BRIDGE_EVENT_MAX_ATTEMPTS = 5;
/** A claim older than this is treated as dropped (the request died) and can be taken again. */
const BRIDGE_CLAIM_MINUTES = 5;

// Keep PostgreSQL microseconds. JS Date truncation could let an old worker settle a fresh lease.
interface NoteClaim {
  readonly id: string;
  lease: string;
}

interface ClaimedEvents {
  readonly bySource: Map<NoteSource, NoteClaim[]>;
  readonly unknown: NoteClaim[];
}

/**
 * Takes the waiting change notes of this workspace (skipping ones another request holds): sets
 * `claimed_at` as a five minute lease and bumps `attempts`. `processed_at` is only set once the
 * note was handled (`finishBridgeEvents`). A claim older than five minutes that never finished
 * can be taken again. A note that already used its five tries is parked: `processed_at` is set
 * and `last_error` says why, so it stops blocking newer notes for the same record.
 */
export const claimBridgeEvents = scoped(async function claimBridgeEvents(
  ctx: DomainContext,
): Promise<ClaimedEvents> {
  const out: ClaimedEvents = { bySource: new Map(), unknown: [] };
  try {
    await db.execute(
      sql`UPDATE pulse.bridge_events SET processed_at = now(), last_error = COALESCE(last_error, ${`Gave up after ${BRIDGE_EVENT_MAX_ATTEMPTS} tries.`}), updated_at = now()
           WHERE org_id = ${ctx.orgId} AND processed_at IS NULL AND attempts >= ${BRIDGE_EVENT_MAX_ATTEMPTS}
             AND (claimed_at IS NULL OR claimed_at <= clock_timestamp() - make_interval(mins => ${BRIDGE_CLAIM_MINUTES}))`,
    );
    const claimed = await rows<NoteClaim & { kind: string }>(
      db,
      sql`UPDATE pulse.bridge_events SET claimed_at = clock_timestamp(), attempts = attempts + 1, updated_at = now()
           WHERE id IN (SELECT id FROM pulse.bridge_events
                         WHERE org_id = ${ctx.orgId} AND processed_at IS NULL AND attempts < ${BRIDGE_EVENT_MAX_ATTEMPTS}
                           AND (claimed_at IS NULL OR claimed_at <= clock_timestamp() - make_interval(mins => ${BRIDGE_CLAIM_MINUTES}))
                         ORDER BY created_at LIMIT 200 FOR UPDATE SKIP LOCKED)
       RETURNING id::text AS id, kind, claimed_at::text AS lease`,
    );
    for (const event of claimed) {
      const source = Object.hasOwn(EVENT_SOURCE, event.kind) ? EVENT_SOURCE[event.kind] : undefined;
      if (source) out.bySource.set(source, [...(out.bySource.get(source) ?? []), event]);
      else out.unknown.push(event);
    }
  } catch (error) {
    console.error('[pulse] change notes not claimed', {
      orgId: ctx.orgId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
  return out;
});

function heldNotes(ctx: DomainContext, claims: readonly NoteClaim[]) {
  return sql`org_id = ${ctx.orgId} AND processed_at IS NULL
      AND claimed_at > clock_timestamp() - make_interval(mins => ${BRIDGE_CLAIM_MINUTES})
      AND (id, claimed_at) IN (VALUES ${sql.join(
        claims.map(({ id, lease }) => sql`(${id}::uuid,${lease}::timestamptz)`),
        sql`, `,
      )})`;
}

// Rotate only live leases. A superseding change or another worker's claim cannot be renewed.
// The groups retain the same objects, so settlement uses the exact new PostgreSQL timestamps.
async function renewBridgeEvents(ctx: DomainContext, notes: NoteClaim[]) {
  if (notes.length === 0) return;
  const renewed = await rows<NoteClaim>(
    db,
    sql`UPDATE pulse.bridge_events SET claimed_at = clock_timestamp(), updated_at = now()
      WHERE ${heldNotes(ctx, notes)}
      RETURNING id::text AS id, claimed_at::text AS lease`,
  );
  const leases = new Map(renewed.map(({ id, lease }) => [id, lease]));
  for (const note of notes) {
    const lease = leases.get(note.id);
    if (lease) note.lease = lease;
  }
}

/**
 * Settles claimed notes. `done`: handled, `processed_at` set. `failed`: keeps the lease so the
 * next try waits five minutes, stores the error, and parks the note on its last try. `busy`:
 * another sync held the app, so the lease and the try are given back and the next page load
 * takes the note again.
 */
export const finishBridgeEvents = scoped(async function finishBridgeEvents(
  ctx: DomainContext,
  claims: readonly NoteClaim[],
  result: { outcome: 'done' | 'busy' } | { outcome: 'failed'; error: string },
): Promise<void> {
  if (claims.length === 0) return;
  const held = heldNotes(ctx, claims);
  try {
    if (result.outcome === 'done') {
      await db.execute(
        sql`UPDATE pulse.bridge_events SET processed_at = now(), last_error = NULL, updated_at = now() WHERE ${held}`,
      );
    } else if (result.outcome === 'busy') {
      await db.execute(
        sql`UPDATE pulse.bridge_events SET claimed_at = NULL, attempts = GREATEST(attempts - 1, 0), updated_at = now() WHERE ${held}`,
      );
    } else if (result.outcome === 'failed') {
      await db.execute(
        sql`UPDATE pulse.bridge_events SET last_error = ${result.error.slice(0, 500)},
                   processed_at = CASE WHEN attempts >= ${BRIDGE_EVENT_MAX_ATTEMPTS} THEN now() ELSE NULL END, updated_at = now()
             WHERE ${held}`,
      );
    }
  } catch (error) {
    console.error('[pulse] change notes not settled', {
      orgId: ctx.orgId,
      outcome: result.outcome,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

function toRun(row: Record<string, unknown>): SyncRunDTO {
  return {
    id: String(row.id),
    source: row.source as SiblingApp,
    startedAt: String(row.started_at),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
    status: String(row.status),
    created: Number(row.created) || 0,
    updated: Number(row.updated) || 0,
    skipped: Number(row.skipped) || 0,
    skippedClosed: Number(row.skipped_closed) || 0,
    error: row.error ? String(row.error) : null,
    trigger: String(row.trigger),
  };
}

/** The Connected apps page: each sibling app's state, when it last synced and what it saw. */
export const getConnectedApps = scoped(async function getConnectedApps(
  ctx: DomainContext,
): Promise<ConnectedAppsDTO> {
  const access = await requirePulse(ctx, 'pulse:read');
  // `available` (write) decides what syncs and links; `shown` (read) finds a view only app (CR-4).
  const [modules, available, shown, settings] = await Promise.all([
    orgModuleFlags(ctx.orgId),
    integrationAvailability(ctx),
    integrationAvailability(ctx, 'read'),
    loadSettings(ctx.orgId),
  ]);
  const [state, runs, linked] = await Promise.all([
    rows<{
      source: SiblingApp;
      last_ok_at: string | null;
      last_run_at: string | null;
      last_status: string | null;
      last_error: string | null;
      counts: Record<string, number> | null;
      running: boolean;
    }>(
      db,
      sql`SELECT source, to_char(last_ok_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_ok_at, to_char(last_run_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_run_at,
                 last_status, last_error, counts, (locked_until IS NOT NULL AND locked_until > clock_timestamp()) AS running
            FROM pulse.sync_state WHERE org_id = ${ctx.orgId}`,
    ),
    rows<Record<string, unknown>>(
      db,
      sql`SELECT DISTINCT ON (source) id, source, to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at,
                 to_char(finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS finished_at, status, created, updated, skipped, skipped_closed, error, trigger
            FROM pulse.sync_runs WHERE org_id = ${ctx.orgId} AND status <> 'running' ORDER BY source, started_at DESC`,
    ),
    rows<{ app: SiblingApp; n: number }>(
      db,
      sql`SELECT CASE WHEN l.target_type LIKE 'crm_%' THEN 'crm' WHEN l.target_type LIKE 'wms_%' THEN 'wms' ELSE 'projects' END AS app, count(DISTINCT l.job_id)::int AS n
            FROM pulse.job_links l JOIN pulse.jobs j ON j.id = l.job_id AND j.deleted_at IS NULL WHERE l.org_id = ${ctx.orgId} GROUP BY 1`,
    ),
  ]);
  const urls = appUrls();
  const apps: AppConnectionDTO[] = SOURCES.map((app) => {
    const row = state.find((item) => item.source === app);
    const run = runs.find((item) => item.source === app);
    return {
      app,
      state: available[app]
        ? 'connected'
        : shown.readOnly[app]
          ? 'view_only'
          : modules[app]
            ? 'not_set_up'
            : 'not_on_plan',
      url: urls[app],
      lastSyncedAt: row?.last_ok_at ?? null,
      lastStatus: row?.last_status ?? null,
      lastError: row?.last_status === 'failed' ? (row.last_error ?? null) : null,
      running: Boolean(row?.running),
      counts: row?.counts ?? {},
      linkedJobs: linked.find((item) => item.app === app)?.n ?? 0,
      lastRun: run ? toRun(run) : null,
    };
  });
  return {
    apps,
    canManage: mayPulse(ctx, access, 'job:manage'),
    switches: {
      wmsSyncMaterials: settings.wmsSyncMaterials,
      wmsSyncBilling: settings.wmsSyncBilling,
      wmsContractPrices: settings.wmsContractPrices,
      crmSuggestJobs: settings.crmSuggestJobs,
      projectsTimeImport: settings.projectsTimeImport,
    },
  };
});

/** Every link between a job and a sibling record, newest first. */
export const listLinkedJobs = scoped(async function listLinkedJobs(
  ctx: DomainContext,
  options: { limit?: number } = {},
): Promise<LinkedJobDTO[]> {
  await requirePulse(ctx, 'pulse:read');
  const limit = Math.min(options.limit ?? 200, 500);
  const readable: LinkedJobDTO[] = [];
  // Links this person may not read must not use up the limit, so it reads on until the list is full.
  for (let offset = 0; ; offset += limit) {
    const found = await rows<{
      link_id: string;
      job_id: string;
      number: string;
      name: string;
      target_type: LinkTargetType;
      target_id: string;
      imports_time: boolean;
      cached_title: string | null;
      cached_status: string | null;
      cached_url: string | null;
    }>(
      db,
      sql`SELECT l.id AS link_id, j.id AS job_id, j.number, j.name, l.target_type, l.target_id, l.imports_time, l.cached_title, l.cached_status, l.cached_url
            FROM pulse.job_links l JOIN pulse.jobs j ON j.id = l.job_id AND j.deleted_at IS NULL
           WHERE l.org_id = ${ctx.orgId}
           ORDER BY l.created_at DESC, l.id
           LIMIT ${limit} OFFSET ${offset}`,
    );
    const links = found.map((row) => ({
      linkId: row.link_id,
      jobId: row.job_id,
      jobNumber: row.number,
      jobName: row.name,
      targetType: row.target_type,
      targetId: row.target_id,
      importsTime: row.imports_time,
      title: row.cached_title,
      status: row.cached_status,
      path: row.cached_url,
    }));
    readable.push(...(await readableLinks(ctx, links)));
    if (readable.length >= limit || found.length < limit) return readable.slice(0, limit);
  }
});

/** Turns "count this project's time as labor hours" on or off for one link. */
export const setLinkImportsTime = scoped(async function setLinkImportsTime(
  ctx: DomainContext,
  linkId: string,
  importsTime: boolean,
): Promise<void> {
  await requirePulse(ctx, 'job:manage');
  // Which project's time counts on a job is a Projects link write: full access only (CR-4, F-127),
  // refused on the server as well as hidden on Connected apps.
  await requireLinkWrite(ctx, ['pm_project'], 'change');
  await inTx(async (tx) => {
    const [row] = await rows<{ id: string; job_id: string; imports_time: boolean }>(
      tx,
      sql`UPDATE pulse.job_links SET imports_time = ${importsTime}, updated_at = now() WHERE id = ${linkId} AND org_id = ${ctx.orgId} AND target_type = 'pm_project' RETURNING id, job_id, NOT imports_time AS imports_time`,
    );
    if (!row) return;
    await logActivity(tx, ctx, {
      verb: 'link.changed',
      entityType: 'link',
      entityId: row.id,
      jobId: row.job_id,
      field: 'importsTime',
      before: !importsTime,
      after: importsTime,
    });
  });
});
