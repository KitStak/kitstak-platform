/**
 * `/settings/apps` Connected apps (docs/crew/SPEC.md 8.1, 6.1): each sibling app's state and last
 * sync, the site maps (Crew site to Pulse site and WMS warehouse) and the by-hand person to WMS user
 * link for people the email match could not pair. Every read here fails soft: an app that is not
 * there shows as not connected and the page still works.
 */
import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { people, sites } from '@/server/db/schema';
import { inTx, rows, type DomainContext } from '@/server/domain/_shared';
import { requireCrew } from '@/server/domain/access';
import { logActivity } from '@/server/domain/activity';
import { invalid, notFound } from '@/server/errors';
import { linkLabel } from '@/lib/labels';
import { readPulseSetup, readWmsSetup } from './readers';
import { ledgerState, siblingStates, SIBLING_APPS, type SiblingApp, type SiblingState } from './sibling';

export interface ConnectedAppDTO {
  readonly app: SiblingApp;
  readonly state: SiblingState['state'];
  readonly lastRunAt: string | null;
  readonly lastOkAt: string | null;
  readonly lastStatus: string | null;
  readonly lastError: string | null;
  readonly syncing: boolean;
}

export interface LinkOptionDTO {
  readonly value: string;
  readonly label: string;
}

export interface SiteLinkDTO {
  readonly siteId: string;
  readonly name: string;
  readonly code: string;
  readonly pulseSiteId: string | null;
  readonly wmsWarehouseId: string | null;
}

export interface PersonLinkDTO {
  readonly personId: string;
  readonly name: string;
  readonly number: string;
  readonly email: string | null;
  readonly wmsUserId: string | null;
}

export interface ConnectedAppsDTO {
  readonly apps: readonly ConnectedAppDTO[];
  /** Ledger reads approved agency hours from Crew to check agency bills (SPEC 8.6). Crew reads nothing from Ledger. */
  readonly ledger: SiblingState['state'];
  readonly sites: readonly SiteLinkDTO[];
  readonly pulseSites: readonly LinkOptionDTO[] | null;
  readonly wmsWarehouses: readonly LinkOptionDTO[] | null;
  readonly wmsUsers: readonly LinkOptionDTO[] | null;
  readonly people: readonly PersonLinkDTO[];
}

interface StateRow {
  source: SiblingApp;
  last_run_at: string | null;
  last_ok_at: string | null;
  last_status: string | null;
  last_error: string | null;
  syncing: boolean;
}

export const readConnectedApps = scoped(async function readConnectedApps(
  ctx: DomainContext,
): Promise<ConnectedAppsDTO> {
  await requireCrew(ctx, 'settings:manage');
  const [states, stateRows, siteRows, personRows, pulse, wms, ledger] = await Promise.all([
    siblingStates(ctx.orgId),
    rows<StateRow>(
      db,
      sql`select source, last_run_at::text, last_ok_at::text, last_status, last_error, coalesce(locked_until > now(), false) as syncing
            from crew.sync_state where org_id = ${ctx.orgId}`,
    ),
    db
      .select({
        siteId: sites.id,
        name: sites.name,
        code: sites.code,
        pulseSiteId: sites.pulseSiteId,
        wmsWarehouseId: sites.wmsWarehouseId,
      })
      .from(sites)
      .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), isNull(sites.archivedAt)))
      .orderBy(sites.code),
    db
      .select({
        personId: people.id,
        firstName: people.firstName,
        lastName: people.lastName,
        number: people.number,
        email: people.email,
        wmsUserId: people.wmsUserId,
      })
      .from(people)
      .where(
        and(
          eq(people.orgId, ctx.orgId),
          isNull(people.deletedAt),
          eq(people.status, 'active'),
          eq(people.kind, 'employee'),
        ),
      )
      .orderBy(people.lastName, people.firstName),
    readPulseSetup(ctx.orgId),
    readWmsSetup(ctx.orgId),
    ledgerState(ctx.orgId),
  ]);
  const byApp = new Map(stateRows.map((row) => [row.source, row]));
  return {
    apps: SIBLING_APPS.map((app) => {
      const row = byApp.get(app);
      return {
        app,
        state: states[app].state,
        lastRunAt: row?.last_run_at ?? null,
        lastOkAt: row?.last_ok_at ?? null,
        lastStatus: row?.last_status ?? null,
        lastError: row?.last_error ?? null,
        syncing: row?.syncing ?? false,
      };
    }),
    ledger,
    sites: siteRows,
    pulseSites: pulse.available
      ? pulse.sites.map((site) => ({ value: site.id, label: linkLabel(site.name, site.code) }))
      : null,
    wmsWarehouses: wms.available
      ? wms.warehouses.map((house) => ({ value: house.id, label: linkLabel(house.name, house.code) }))
      : null,
    wmsUsers: wms.available ? wms.users.map((user) => ({ value: user.id, label: user.email })) : null,
    people: personRows.map((row) => ({
      personId: row.personId,
      name: `${row.firstName} ${row.lastName}`,
      number: row.number,
      email: row.email,
      wmsUserId: row.wmsUserId,
    })),
  };
});

/** The site map: which Pulse site and WMS warehouse a Crew site is. Null clears a link. */
export const linkSite = scoped(async function linkSite(
  ctx: DomainContext,
  input: { siteId: string; pulseSiteId: string | null; wmsWarehouseId: string | null },
): Promise<void> {
  await requireCrew(ctx, 'settings:manage');
  const [pulse, wms] = await Promise.all([
    input.pulseSiteId ? readPulseSetup(ctx.orgId) : null,
    input.wmsWarehouseId ? readWmsSetup(ctx.orgId) : null,
  ]);
  if (input.pulseSiteId && !(pulse?.available && pulse.sites.some((site) => site.id === input.pulseSiteId))) {
    throw invalid('That Pulse site was not found. Sync Pulse and try again.', {
      pulseSiteId: 'Pick a Pulse site from the list',
    });
  }
  if (
    input.wmsWarehouseId &&
    !(wms?.available && wms.warehouses.some((house) => house.id === input.wmsWarehouseId))
  ) {
    throw invalid('That WMS warehouse was not found. Try again in a minute.', {
      wmsWarehouseId: 'Pick a warehouse from the list',
    });
  }
  await inTx(async (tx) => {
    const [before] = await tx
      .select({ pulseSiteId: sites.pulseSiteId, wmsWarehouseId: sites.wmsWarehouseId })
      .from(sites)
      .where(and(eq(sites.orgId, ctx.orgId), eq(sites.id, input.siteId), isNull(sites.deletedAt)));
    if (!before) throw notFound('That site');
    await tx
      .update(sites)
      .set({ pulseSiteId: input.pulseSiteId, wmsWarehouseId: input.wmsWarehouseId, updatedAt: new Date() })
      .where(and(eq(sites.orgId, ctx.orgId), eq(sites.id, input.siteId)));
    await logActivity(tx, ctx, {
      verb: 'site.linked',
      entityType: 'site',
      entityId: input.siteId,
      before,
      after: { pulseSiteId: input.pulseSiteId, wmsWarehouseId: input.wmsWarehouseId },
      meta: { via: 'hand' },
    });
  });
});

/** By hand: which WMS user a person is, for Labor Analytics names. Null clears it. */
export const linkPersonToWms = scoped(async function linkPersonToWms(
  ctx: DomainContext,
  input: { personId: string; wmsUserId: string | null },
): Promise<void> {
  await requireCrew(ctx, 'settings:manage');
  if (input.wmsUserId) {
    const wms = await readWmsSetup(ctx.orgId);
    if (!(wms.available && wms.users.some((user) => user.id === input.wmsUserId))) {
      throw invalid('That WMS user was not found. Try again in a minute.', {
        wmsUserId: 'Pick a WMS user from the list',
      });
    }
  }
  await inTx(async (tx) => {
    const [before] = await tx
      .select({ wmsUserId: people.wmsUserId })
      .from(people)
      .where(and(eq(people.orgId, ctx.orgId), eq(people.id, input.personId), isNull(people.deletedAt)));
    if (!before) throw notFound('That person');
    if (input.wmsUserId) {
      const [taken] = await tx
        .select({ id: people.id })
        .from(people)
        .where(
          and(eq(people.orgId, ctx.orgId), eq(people.wmsUserId, input.wmsUserId), isNull(people.deletedAt)),
        );
      if (taken && taken.id !== input.personId)
        throw invalid('That WMS user is already linked to someone else.', { wmsUserId: 'Already linked' });
    }
    await tx
      .update(people)
      .set({ wmsUserId: input.wmsUserId, updatedAt: new Date() })
      .where(and(eq(people.orgId, ctx.orgId), eq(people.id, input.personId)));
    await logActivity(tx, ctx, {
      verb: 'person.linked',
      entityType: 'person',
      entityId: input.personId,
      before,
      after: { wmsUserId: input.wmsUserId },
      meta: { via: 'wms', match: 'hand' },
    });
  });
});
