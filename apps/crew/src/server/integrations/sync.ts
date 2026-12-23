/**
 * What Crew takes in from its sibling apps (docs/crew/SPEC.md 8.2 to 8.5), written into `crew.*` only.
 * One run per workspace and app at a time (the five minute lease on `crew.sync_state`), on "Sync now",
 * on a page load when the last run is older than 10 minutes, and on the cron tick. Running twice
 * changes nothing. An app that is not connected is skipped quietly: Crew works fully on its own.
 *
 *  - Pulse: Crew sites link to Pulse sites (same warehouse, then same code, then same name, then the
 *    only one of each); Pulse labor classes are mirrored into `crew.labor_classes` (`source = 'pulse'`),
 *    Crew's own rows mapped by code, then by name, so a class is never listed twice.
 *    A mirrored class whose Pulse class is gone is archived here.
 *  - Projects: each planned build in the plan window becomes a plan input (`pm_build:<task id>`) on its
 *    build date, at the Crew site of its Pulse job, else the default site. A finished build drops out.
 *    A build in the past that is not finished keeps its date and shows "Behind".
 *  - WMS: Crew sites link to warehouses by code, then name, then the only one of each; people link to WMS users by email; open work orders,
 *    expected receipts and orders due to ship become plan inputs at the linked site. Late work lands on
 *    today, because it still has to be done.
 *  - CRM: won deals starting in the next 120 days become new work coming (`plan_signals`). The people
 *    per day a supervisor typed are kept.
 */
import { runFeedPull } from '@kitstak/db/feed-pulls';
import { deliverWorkflow, type Executor as EventExecutor } from '@kitstak/events';
import 'server-only';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { jobMayRun } from '@kitstak/entitlements';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { runUnitOfWork } from '@/server/db/unit-of-work';
import { laborClasses, people, planInputs, planSignals, settings, sites } from '@/server/db/schema';
import { addDays } from '@/lib/dates';
import { inTx, rows, todayInZone, type DomainContext } from '@/server/domain/_shared';
import { requireCrew } from '@/server/domain/access';
import { logActivity } from '@/server/domain/activity';
import { orgCrewAccess, orgSiblingLevels } from '@/server/entitlements';
import { readPlannedBuilds, readPulseSetup, readWmsSetup, readWmsWork, readWonDeals } from './readers';
import { siblingRows, siblingStates, SIBLING_APPS, type SiblingApp } from './sibling';
import { pickSiteLink } from './site-link';

/** How far the plan reads ahead and back (matches the Plan page). */
export const SYNC_DAYS_AHEAD = 14;
export const SYNC_DAYS_BACK = 7;
export const SIGNAL_DAYS = 120;
const LEASE_MINUTES = 5;
export const STALE_MINUTES = 10;

export type SyncTrigger = 'manual' | 'page' | 'cron';

export interface SyncTally {
  created: number;
  updated: number;
  removed: number;
  skipped: number;
  notes: string[];
}

export interface SyncResult {
  readonly app: SiblingApp;
  readonly status: 'ok' | 'failed' | 'skipped';
  readonly created: number;
  readonly updated: number;
  readonly removed: number;
  readonly skipped: number;
  readonly message: string;
}

const APP_NAMES: Readonly<Record<SiblingApp, string>> = {
  pulse: 'Pulse',
  projects: 'Projects',
  wms: 'WMS',
  crm: 'CRM',
};

const actor = (ctx: DomainContext): string | null => (ctx.actorKind === 'user' ? ctx.userId : null);

interface SiteRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly timezone: string;
  readonly isDefault: boolean;
  readonly pulseSiteId: string | null;
  readonly wmsWarehouseId: string | null;
}

async function liveSites(executor: Executor, orgId: string): Promise<SiteRow[]> {
  return executor
    .select({
      id: sites.id,
      code: sites.code,
      name: sites.name,
      timezone: sites.timezone,
      isDefault: sites.isDefault,
      pulseSiteId: sites.pulseSiteId,
      wmsWarehouseId: sites.wmsWarehouseId,
    })
    .from(sites)
    .where(and(eq(sites.orgId, orgId), isNull(sites.deletedAt), isNull(sites.archivedAt)));
}

function orgToday(list: readonly SiteRow[]): string {
  const site = list.find((row) => row.isDefault) ?? list[0];
  return todayInZone(site?.timezone ?? 'America/New_York');
}

/* Plan inputs from another app: one upsert per source ref, and the stale ones in the window go. */

interface WantedInput {
  readonly ref: string;
  readonly siteId: string;
  readonly workDate: string;
  readonly label: string;
  readonly activity: 'kit_build' | 'receiving' | 'pick_pack' | 'other';
  readonly unitLabel: string | null;
  readonly units: string;
  readonly pulseJobId: string | null;
  readonly pmBuildId: string | null;
  readonly wmsRef: string | null;
  readonly note: string | null;
}

const LOCKED = ['label', 'units', 'work_date'];

async function upsertInputs(
  tx: Executor,
  ctx: DomainContext,
  source: 'projects' | 'wms',
  wanted: readonly WantedInput[],
  window: { from: string; to: string },
  tally: SyncTally,
): Promise<void> {
  const held = await tx
    .select()
    .from(planInputs)
    .where(and(eq(planInputs.orgId, ctx.orgId), eq(planInputs.source, source), isNull(planInputs.deletedAt)));
  const byRef = new Map(held.map((row) => [row.sourceRef ?? '', row]));
  const seen = new Set<string>();
  for (const want of wanted) {
    seen.add(want.ref);
    const have = byRef.get(want.ref);
    if (!have) {
      await tx.insert(planInputs).values({
        orgId: ctx.orgId,
        siteId: want.siteId,
        workDate: want.workDate,
        label: want.label,
        activity: want.activity,
        unitLabel: want.unitLabel,
        units: want.units,
        pulseJobId: want.pulseJobId,
        pmBuildId: want.pmBuildId,
        wmsRef: want.wmsRef,
        note: want.note,
        lockedFields: LOCKED,
        source,
        sourceRef: want.ref,
        createdBy: actor(ctx),
        updatedBy: actor(ctx),
      });
      tally.created += 1;
      continue;
    }
    const same =
      have.siteId === want.siteId &&
      have.workDate === want.workDate &&
      have.label === want.label &&
      Number(have.units) === Number(want.units) &&
      have.pulseJobId === want.pulseJobId &&
      (have.note ?? null) === want.note;
    if (same) continue;
    // The site, the pace, the setup hours and the note a supervisor typed are theirs; the rest follows the other app.
    await tx
      .update(planInputs)
      .set({
        siteId: want.siteId,
        workDate: want.workDate,
        label: want.label,
        units: want.units,
        pulseJobId: want.pulseJobId,
        note: want.note,
        updatedBy: actor(ctx),
        updatedAt: new Date(),
        version: sql`${planInputs.version} + 1`,
      })
      .where(and(eq(planInputs.orgId, ctx.orgId), eq(planInputs.id, have.id)));
    tally.updated += 1;
  }
  const gone = held.filter(
    (row) => !seen.has(row.sourceRef ?? '') && row.workDate >= window.from && row.workDate <= window.to,
  );
  if (gone.length > 0) {
    await tx
      .update(planInputs)
      .set({ deletedAt: new Date(), updatedBy: actor(ctx), updatedAt: new Date() })
      .where(
        and(
          eq(planInputs.orgId, ctx.orgId),
          inArray(
            planInputs.id,
            gone.map((row) => row.id),
          ),
        ),
      );
    tally.removed += gone.length;
  }
}

/* Pulse ----------------------------------------------------------------------------------------- */

async function syncPulse(ctx: DomainContext, tally: SyncTally): Promise<void> {
  const setup = await readPulseSetup(ctx.orgId);
  if (!setup.available) throw new Error('Pulse could not be read just now.');
  await inTx(async (tx) => {
    const list = await liveSites(tx, ctx.orgId);
    const taken = new Set(list.map((row) => row.pulseSiteId).filter((id): id is string => Boolean(id)));
    const unlinked = list.filter((row) => !row.pulseSiteId).length;
    for (const site of list) {
      if (site.pulseSiteId) continue;
      const match =
        (site.wmsWarehouseId
          ? setup.sites.find((row) => row.wmsWarehouseId === site.wmsWarehouseId && !taken.has(row.id))
          : undefined) ?? pickSiteLink(site, setup.sites, taken, unlinked);
      if (!match || taken.has(match.id)) continue;
      taken.add(match.id);
      await tx
        .update(sites)
        .set({ pulseSiteId: match.id, updatedAt: new Date() })
        .where(and(eq(sites.orgId, ctx.orgId), eq(sites.id, site.id)));
      await logActivity(tx, ctx, {
        verb: 'site.linked',
        entityType: 'site',
        entityId: site.id,
        after: { pulseSiteId: match.id },
        meta: { via: 'pulse' },
      });
      tally.updated += 1;
    }
    const classes = await tx
      .select()
      .from(laborClasses)
      .where(and(eq(laborClasses.orgId, ctx.orgId), isNull(laborClasses.deletedAt)));
    const live = setup.classes.filter((row) => !row.archived);
    const liveIds = new Set(live.map((row) => row.id));
    for (const pulse of live) {
      const mine =
        classes.find((row) => row.pulseLaborClassId === pulse.id) ??
        classes.find(
          (row) => row.pulseLaborClassId === null && row.code.toLowerCase() === pulse.code.toLowerCase(),
        ) ??
        classes.find(
          (row) =>
            row.pulseLaborClassId === null &&
            row.deletedAt === null &&
            row.name.trim().toLowerCase() === pulse.name.trim().toLowerCase(),
        );
      const kind = pulse.kind === 'temp_agency' ? 'temp_agency' : 'employee';
      if (!mine) {
        await tx.insert(laborClasses).values({
          orgId: ctx.orgId,
          code: pulse.code,
          name: pulse.name,
          kind,
          pulseLaborClassId: pulse.id,
          source: 'pulse',
          sourceRef: `pulse_class:${pulse.id}`,
          createdBy: actor(ctx),
          updatedBy: actor(ctx),
        });
        tally.created += 1;
        continue;
      }
      if (
        mine.pulseLaborClassId === pulse.id &&
        mine.name === pulse.name &&
        mine.code === pulse.code &&
        mine.kind === kind &&
        mine.archivedAt === null &&
        mine.source === 'pulse'
      )
        continue;
      await tx
        .update(laborClasses)
        .set({
          code: pulse.code,
          name: pulse.name,
          kind,
          pulseLaborClassId: pulse.id,
          source: 'pulse',
          sourceRef: `pulse_class:${pulse.id}`,
          archivedAt: null,
          updatedBy: actor(ctx),
          updatedAt: new Date(),
        })
        .where(and(eq(laborClasses.orgId, ctx.orgId), eq(laborClasses.id, mine.id)));
      tally.updated += 1;
    }
    tally.updated += await mergeSameNameClasses(tx, ctx);
    const orphans = classes.filter(
      (row) =>
        row.source === 'pulse' &&
        row.archivedAt === null &&
        (!row.pulseLaborClassId || !liveIds.has(row.pulseLaborClassId)),
    );
    for (const row of orphans) {
      await tx
        .update(laborClasses)
        .set({ archivedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(laborClasses.orgId, ctx.orgId), eq(laborClasses.id, row.id)));
      tally.removed += 1;
    }
  });
}

/**
 * A Crew-made class with the same name as a class Pulse already mirrors is folded into the Pulse one:
 * its people, the plan's temp class and the default flag move over, then the Crew copy is archived.
 * Returns how many classes were folded.
 */
async function mergeSameNameClasses(tx: Executor, ctx: DomainContext): Promise<number> {
  const open = await tx
    .select()
    .from(laborClasses)
    .where(
      and(eq(laborClasses.orgId, ctx.orgId), isNull(laborClasses.deletedAt), isNull(laborClasses.archivedAt)),
    );
  const key = (name: string): string => name.trim().toLowerCase();
  const pulseByName = new Map(
    open.filter((row) => row.pulseLaborClassId !== null).map((row) => [key(row.name), row]),
  );
  let folded = 0;
  for (const own of open.filter((row) => row.pulseLaborClassId === null)) {
    const target = pulseByName.get(key(own.name));
    if (!target) continue;
    await tx
      .update(people)
      .set({ laborClassId: target.id, updatedAt: new Date() })
      .where(and(eq(people.orgId, ctx.orgId), eq(people.laborClassId, own.id)));
    await tx
      .update(settings)
      .set({ planTempClassId: target.id })
      .where(and(eq(settings.orgId, ctx.orgId), eq(settings.planTempClassId, own.id)));
    await tx
      .update(laborClasses)
      .set({ archivedAt: new Date(), isDefault: false, updatedAt: new Date() })
      .where(and(eq(laborClasses.orgId, ctx.orgId), eq(laborClasses.id, own.id)));
    if (own.isDefault)
      await tx
        .update(laborClasses)
        .set({ isDefault: true, updatedAt: new Date() })
        .where(and(eq(laborClasses.orgId, ctx.orgId), eq(laborClasses.id, target.id)));
    await logActivity(tx, ctx, {
      verb: 'labor_class.merged',
      entityType: 'labor_class',
      entityId: own.id,
      after: { into: target.id },
      meta: { via: 'pulse' },
    });
    folded += 1;
  }
  return folded;
}

/* Projects -------------------------------------------------------------------------------------- */

async function syncProjects(ctx: DomainContext, tally: SyncTally): Promise<void> {
  const list = await liveSites(db, ctx.orgId);
  const today = orgToday(list);
  const window = { from: addDays(today, -SYNC_DAYS_BACK), to: addDays(today, SYNC_DAYS_AHEAD) };
  const builds = await readPlannedBuilds(ctx.orgId, window);
  if (!builds.available) throw new Error('Projects could not be read just now.');
  const fallback = list.find((row) => row.isDefault) ?? list[0];
  if (!fallback) {
    tally.notes.push('Add a site first, then builds can land on the plan.');
    return;
  }
  // The site of a build's Pulse job, through the Crew site linked to that Pulse site.
  const jobIds = [
    ...new Set(builds.rows.map((row) => row.pulseJobId).filter((id): id is string => Boolean(id))),
  ];
  const jobSites = new Map<string, string>();
  if (jobIds.length > 0) {
    const found = await siblingRows<{ id: string; site_id: string }>(
      sql`select id::text as id, site_id::text as site_id from pulse.jobs where org_id = ${ctx.orgId} and id in (${sql.join(
        jobIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
    ).catch(() => []);
    for (const row of found) jobSites.set(row.id, row.site_id);
  }
  const wanted: WantedInput[] = [];
  for (const build of builds.rows) {
    if (build.finished || Number(build.remainingQty) <= 0) continue;
    const pulseSite = build.pulseJobId ? jobSites.get(build.pulseJobId) : undefined;
    const site = (pulseSite ? list.find((row) => row.pulseSiteId === pulseSite) : undefined) ?? fallback;
    const behind = build.buildDate < today;
    wanted.push({
      ref: `pm_build:${build.taskId}`,
      siteId: site.id,
      workDate: build.buildDate,
      label: `${build.programName}${build.variantName ? ` ${build.variantName}` : ''} build`.slice(0, 120),
      activity: 'kit_build',
      unitLabel: 'kits',
      units: build.remainingQty,
      pulseJobId: build.pulseJobId,
      pmBuildId: null,
      wmsRef: null,
      note: behind
        ? `Behind: ${build.builtQty} of ${build.plannedQty} built. Not moved, so the plan shows it on its own day.`
        : null,
    });
  }
  await inTx((tx) => upsertInputs(tx, ctx, 'projects', wanted, window, tally));
}

/* WMS ------------------------------------------------------------------------------------------- */

const WMS_ACTIVITY = { work_order: 'kit_build', purchase_order: 'receiving', shipping: 'pick_pack' } as const;
const WMS_UNITS = { work_order: 'kits', purchase_order: 'units', shipping: 'lines' } as const;

async function syncWms(ctx: DomainContext, tally: SyncTally): Promise<void> {
  const setup = await readWmsSetup(ctx.orgId);
  if (!setup.available) throw new Error('WMS could not be read just now.');
  await inTx(async (tx) => {
    const list = await liveSites(tx, ctx.orgId);
    const taken = new Set(list.map((row) => row.wmsWarehouseId).filter((id): id is string => Boolean(id)));
    const unlinked = list.filter((row) => !row.wmsWarehouseId).length;
    for (const site of list) {
      if (site.wmsWarehouseId) continue;
      const match = pickSiteLink(site, setup.warehouses, taken, unlinked);
      if (!match || taken.has(match.id)) continue;
      taken.add(match.id);
      await tx
        .update(sites)
        .set({ wmsWarehouseId: match.id, updatedAt: new Date() })
        .where(and(eq(sites.orgId, ctx.orgId), eq(sites.id, site.id)));
      tally.updated += 1;
    }
    // People link to WMS users by email (SPEC 8.4). A user already linked to someone is left alone.
    const userByEmail = new Map(setup.users.map((row) => [row.email, row.id]));
    const everyone = await tx
      .select({ id: people.id, email: people.email, wmsUserId: people.wmsUserId })
      .from(people)
      .where(and(eq(people.orgId, ctx.orgId), isNull(people.deletedAt)));
    const linked = new Set(everyone.map((row) => row.wmsUserId).filter(Boolean));
    for (const person of everyone) {
      if (person.wmsUserId || !person.email) continue;
      const userId = userByEmail.get(person.email.trim().toLowerCase());
      if (!userId || linked.has(userId)) continue;
      linked.add(userId);
      await tx
        .update(people)
        .set({ wmsUserId: userId, updatedAt: new Date() })
        .where(and(eq(people.orgId, ctx.orgId), eq(people.id, person.id)));
      await logActivity(tx, ctx, {
        verb: 'person.linked',
        entityType: 'person',
        entityId: person.id,
        after: { wmsUserId: userId },
        meta: { via: 'wms', match: 'email' },
      });
      tally.updated += 1;
    }
  });
  const list = await liveSites(db, ctx.orgId);
  const today = orgToday(list);
  const window = { from: today, to: addDays(today, SYNC_DAYS_AHEAD) };
  const work = await readWmsWork(ctx.orgId, window);
  if (!work.available) throw new Error('WMS could not be read just now.');
  const wanted: WantedInput[] = [];
  let unmapped = 0;
  for (const item of work.rows) {
    const site = list.find((row) => row.wmsWarehouseId === item.warehouseId);
    if (!site) {
      unmapped += 1;
      continue;
    }
    const late = item.date < today;
    wanted.push({
      ref: item.ref,
      siteId: site.id,
      workDate: late ? today : item.date,
      label: item.label.slice(0, 120),
      activity: WMS_ACTIVITY[item.kind],
      unitLabel: WMS_UNITS[item.kind],
      units: String(item.units),
      pulseJobId: null,
      pmBuildId: null,
      wmsRef: item.ref,
      note: late ? `Late: it was due ${item.date} and is still open in WMS.` : null,
    });
  }
  tally.skipped += unmapped;
  if (unmapped > 0)
    tally.notes.push(
      `${unmapped} ${unmapped === 1 ? 'piece of work is' : 'pieces of work are'} at a warehouse no Crew site is linked to.`,
    );
  await inTx((tx) => upsertInputs(tx, ctx, 'wms', wanted, { from: window.from, to: window.to }, tally));
}

/* CRM ------------------------------------------------------------------------------------------- */

async function syncCrm(ctx: DomainContext, tally: SyncTally): Promise<void> {
  const list = await liveSites(db, ctx.orgId);
  const today = orgToday(list);
  const deals = await readWonDeals(ctx.orgId, { from: today, to: addDays(today, SIGNAL_DAYS) });
  if (!deals.available) throw new Error('CRM could not be read just now.');
  await inTx(async (tx) => {
    const held = await tx
      .select()
      .from(planSignals)
      .where(
        and(eq(planSignals.orgId, ctx.orgId), eq(planSignals.source, 'crm'), isNull(planSignals.deletedAt)),
      );
    const byRef = new Map(held.map((row) => [row.sourceRef ?? '', row]));
    const seen = new Set<string>();
    for (const deal of deals.rows) {
      const ref = `crm_deal:${deal.id}`;
      seen.add(ref);
      const title = deal.name.slice(0, 160);
      const have = byRef.get(ref);
      if (!have) {
        await tx.insert(planSignals).values({
          orgId: ctx.orgId,
          crmDealItemId: deal.id,
          title,
          startDate: deal.startDate,
          source: 'crm',
          sourceRef: ref,
          createdBy: actor(ctx),
          updatedBy: actor(ctx),
        });
        tally.created += 1;
      } else if (have.title !== title || have.startDate !== deal.startDate) {
        await tx
          .update(planSignals)
          .set({
            title,
            startDate: deal.startDate,
            updatedAt: new Date(),
            version: sql`${planSignals.version} + 1`,
          })
          .where(and(eq(planSignals.orgId, ctx.orgId), eq(planSignals.id, have.id)));
        tally.updated += 1;
      }
    }
    // A deal that is no longer won, or moved out of the next 120 days, leaves the list. Past starts stay as history.
    const gone = held.filter((row) => !seen.has(row.sourceRef ?? '') && row.startDate >= today);
    if (gone.length > 0) {
      await tx
        .update(planSignals)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(planSignals.orgId, ctx.orgId),
            inArray(
              planSignals.id,
              gone.map((row) => row.id),
            ),
          ),
        );
      tally.removed += gone.length;
    }
  });
}

const WORKERS: Readonly<Record<SiblingApp, (ctx: DomainContext, tally: SyncTally) => Promise<void>>> = {
  pulse: syncPulse,
  projects: syncProjects,
  wms: syncWms,
  crm: syncCrm,
};

function message(app: SiblingApp, tally: SyncTally): string {
  const parts: string[] = [];
  if (tally.created > 0) parts.push(`${tally.created} added`);
  if (tally.updated > 0) parts.push(`${tally.updated} updated`);
  if (tally.removed > 0) parts.push(`${tally.removed} taken out`);
  const head =
    parts.length === 0 ? `${APP_NAMES[app]}: nothing new.` : `${APP_NAMES[app]}: ${parts.join(', ')}.`;
  return [head, ...tally.notes].join(' ');
}

/** One app with the lease. Never throws: a failure is kept on `sync_state` and comes back as `failed`. */
export const runAppSync = scoped(async function runAppSync(
  ctx: DomainContext,
  app: SiblingApp,
  trigger: SyncTrigger,
): Promise<SyncResult> {
  const none = { created: 0, updated: 0, removed: 0, skipped: 0 };
  const states = await siblingStates(ctx.orgId);
  if (states[app].state !== 'connected')
    return {
      app,
      ...none,
      status: 'skipped',
      message: `${APP_NAMES[app]} is not connected to this workspace.`,
    };
  const [lease] = await rows<{ until: string }>(
    db,
    sql`insert into crew.sync_state (org_id, source, locked_until) values (${ctx.orgId}, ${app}, clock_timestamp() + make_interval(mins => ${LEASE_MINUTES}))
        on conflict (org_id, source) do update set locked_until = excluded.locked_until, updated_at = now()
          where crew.sync_state.locked_until is null or crew.sync_state.locked_until < now()
        returning locked_until::text as until`,
  );
  if (!lease)
    return {
      app,
      ...none,
      status: 'skipped',
      message: `${APP_NAMES[app]} is already syncing. Try again in a minute.`,
    };
  const [run] = await rows<{ id: string }>(
    db,
    sql`insert into crew.sync_runs (org_id, source, status, trigger) values (${ctx.orgId}, ${app}, 'running', ${trigger}) returning id`,
  );
  const tally: SyncTally = { created: 0, updated: 0, removed: 0, skipped: 0, notes: [] };
  let failure: string | null = null;
  try {
    await WORKERS[app]({ ...ctx, actorKind: trigger === 'manual' ? ctx.actorKind : 'integration' }, tally);
  } catch (error) {
    failure = `${APP_NAMES[app]} could not be read just now. Nothing was half written. Try again in a minute.`;
    console.error('[crew] sync failed', {
      orgId: ctx.orgId,
      app,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const status = failure ? 'failed' : 'ok';
  const counts = {
    created: tally.created,
    updated: tally.updated,
    removed: tally.removed,
    skipped: tally.skipped,
  };
  try {
    if (run)
      await db.execute(
        sql`update crew.sync_runs set finished_at = now(), status = ${status}, created = ${tally.created}, updated = ${tally.updated + tally.removed}, skipped = ${tally.skipped}, error = ${failure}, updated_at = now() where org_id = ${ctx.orgId} and id = ${run.id}`,
      );
    // Only the worker that still holds the lease gives it back (F-152). One that ran past its five
    // minutes leaves the lease and the result of the worker that took over alone.
    await db.execute(
      sql`update crew.sync_state set locked_until = null, last_run_at = now(), last_status = ${status}, last_error = ${failure},
                 last_ok_at = case when ${status} = 'ok' then now() else last_ok_at end,
                 counts = case when ${status} = 'ok' then ${JSON.stringify(counts)}::jsonb else counts end, updated_at = now()
           where org_id = ${ctx.orgId} and source = ${app} and locked_until = ${lease.until}::timestamptz`,
    );
  } catch (error) {
    console.error('[crew] sync state not saved', {
      orgId: ctx.orgId,
      app,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return { app, ...counts, status, message: failure ?? message(app, tally) };
});

/** "Sync now" on Connected apps: one app or all of them. Needs `settings:manage`. */
export const syncNow = scoped(async function syncNow(
  ctx: DomainContext,
  app: SiblingApp | 'all',
): Promise<SyncResult[]> {
  await requireCrew(ctx, 'settings:manage');
  const apps = app === 'all' ? SIBLING_APPS : [app];
  const out: SyncResult[] = [];
  // Pulse first: its sites and classes are what the other apps' rows land on.
  for (const item of apps) out.push(await runAppSync(ctx, item, 'manual'));
  return out;
});

/**
 * Workflow events addressed to Crew (EVT-06). `work_order.released.v1` is answered by the warehouse
 * pull, which stores a work order as one plan input by `wms_wo:<id>`, so the event, the feed pull and
 * the timed pull land on one row. The payload is not applied. One pull answers every release that
 * was waiting before it began.
 */
async function drainWorkflows(ctx: DomainContext, wmsHere: boolean, trigger: 'page' | 'cron') {
  // The state reader never throws and reads a failed check as "not here". The warehouse published
  // the event, so it exists: only a workspace whose plan does not let Crew use the warehouse closes
  // it. Anything else was a failed read and is tried again. Read before the delivery holds a
  // connection, so a pool of one connection is enough.
  const wmsOff = !wmsHere && (await orgSiblingLevels(ctx.orgId, ['wms'], 'write')).wms === 'off';
  for (let i = 0; i < 10; i += 1) {
    const result = await deliverWorkflow(
      db as unknown as EventExecutor,
      ctx.orgId,
      'work_order.released.v1',
      'crew',
      async () => (await orgCrewAccess({ id: ctx.orgId, slug: ctx.orgSlug })) === 'full',
      // The pull writes on the delivery's own connection, so its rows and the receipt commit together.
      (tx, event) =>
        runUnitOfWork(
          tx as unknown as Parameters<typeof runUnitOfWork>[0],
          async () => {
            if (event.tenantId !== ctx.orgId) throw new Error('Wrong workspace');
            if (!wmsHere) {
              if (wmsOff) return;
              throw new Error('Source availability unknown');
            }
            if ((await runAppSync(ctx, 'wms', trigger)).status !== 'ok')
              throw new Error('Source refresh incomplete');
          },
          { dryRun: false, beforeCommit: async () => undefined },
        ),
      { fold: true },
    );
    if (result !== 'delivered') break;
  }
}

/**
 * Background refresh (page load or cron): every connected app whose last run is older than 10 minutes.
 * Never throws. It writes, so it runs only while Crew is at full access for the workspace (LC-2).
 */
export const syncIfStale = scoped(async function syncIfStale(
  ctx: DomainContext,
  trigger: 'page' | 'cron' = 'page',
): Promise<void> {
  const mayRun = await jobMayRun({
    module: 'crew',
    orgId: ctx.orgId,
    job: 'connected apps sync',
    readAccess: () => orgCrewAccess({ id: ctx.orgId, slug: ctx.orgSlug }),
  });
  if (!mayRun) return;
  try {
    const states = await siblingStates(ctx.orgId);
    // Before the freshness read, so a pull an event just ran is not run again below.
    await drainWorkflows(ctx, states.wms.state === 'connected', trigger);
    const fresh = new Set(
      (
        await rows<{ source: string }>(
          db,
          sql`select source from crew.sync_state where org_id = ${ctx.orgId} and last_run_at > now() - make_interval(mins => ${STALE_MINUTES})`,
        )
      ).map((row) => row.source),
    );
    for (const app of SIBLING_APPS) {
      if (states[app].state !== 'connected') continue;
      if (
        await runFeedPull(
          db,
          ctx.orgId,
          'crew',
          app,
          async () => (await runAppSync(ctx, app, trigger)).status,
        )
      )
        continue;
      if (fresh.has(app)) continue;
      await runAppSync(ctx, app, trigger);
    }
  } catch (error) {
    console.error('[crew] background sync skipped', {
      orgId: ctx.orgId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
