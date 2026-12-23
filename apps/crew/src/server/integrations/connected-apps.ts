/**
 * `/settings/apps` Connected apps (docs/crew/SPEC.md 8.1, 6.1): each sibling app's state and last
 * sync, the site maps (Crew site to Pulse site and WMS warehouse) and the by-hand person to WMS user
 * link for people the email match could not pair. Every read here fails soft: an app that is not
 * there shows as not connected and the page still works.
 *
 * The sibling rule (CR-4, F-127): the page is a display read, so a view only app shows as `view_only`
 * with its current links, read only. Sync and every new link need the app at full access; clearing a
 * link only changes Crew's own row, so it is always allowed.
 */
import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { parkedDeliveries } from '@kitstak/db/delivery-operations';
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

/** `view_only`: on the plan in view only (trial over, payment late, paused). Shown, never synced or linked. */
export type ConnectedAppState = SiblingState['state'] | 'view_only';

export interface ConnectedAppDTO {
  readonly app: SiblingApp;
  readonly state: ConnectedAppState;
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
  readonly ledger: ConnectedAppState;
  readonly sites: readonly SiteLinkDTO[];
  readonly pulseSites: readonly LinkOptionDTO[] | null;
  readonly wmsWarehouses: readonly LinkOptionDTO[] | null;
  readonly wmsUsers: readonly LinkOptionDTO[] | null;
  /** The Pulse or WMS links show, but cannot change: that app is view only. */
  readonly pulseReadOnly: boolean;
  readonly wmsReadOnly: boolean;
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
  const [states, shown, stateRows, siteRows, personRows, pulse, wms, ledger, ledgerShown] = await Promise.all(
    [
      siblingStates(ctx.orgId),
      siblingStates(ctx.orgId, 'read'),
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
      readPulseSetup(ctx.orgId, 'read'),
      readWmsSetup(ctx.orgId, 'read'),
      ledgerState(ctx.orgId),
      ledgerState(ctx.orgId, 'read'),
    ],
  );
  const stateOf = (write: SiblingState, read: SiblingState): ConnectedAppState =>
    write.state === 'connected' ? 'connected' : read.readOnly ? 'view_only' : write.state;
  const byApp = new Map(stateRows.map((row) => [row.source, row]));
  return {
    apps: SIBLING_APPS.map((app) => {
      const row = byApp.get(app);
      return {
        app,
        state: stateOf(states[app], shown[app]),
        lastRunAt: row?.last_run_at ?? null,
        lastOkAt: row?.last_ok_at ?? null,
        lastStatus: row?.last_status ?? null,
        lastError: row?.last_error ?? null,
        syncing: row?.syncing ?? false,
      };
    }),
    ledger: stateOf(ledger, ledgerShown),
    sites: siteRows,
    pulseSites: pulse.available
      ? pulse.sites.map((site) => ({ value: site.id, label: linkLabel(site.name, site.code) }))
      : null,
    wmsWarehouses: wms.available
      ? wms.warehouses.map((house) => ({ value: house.id, label: linkLabel(house.name, house.code) }))
      : null,
    wmsUsers: wms.available ? wms.users.map((user) => ({ value: user.id, label: user.email })) : null,
    pulseReadOnly: states.pulse.state !== 'connected' && shown.pulse.readOnly,
    wmsReadOnly: states.wms.state !== 'connected' && shown.wms.readOnly,
    people: personRows.map((row) => ({
      personId: row.personId,
      name: `${row.firstName} ${row.lastName}`,
      number: row.number,
      email: row.email,
      wmsUserId: row.wmsUserId,
    })),
  };
});

/** Updates for Crew that stopped after their tries (OR-31). Null when the list cannot be read. */
export const parkedForCrew = scoped(async function parkedForCrew(ctx: DomainContext) {
  await requireCrew(ctx, 'settings:manage');
  return parkedDeliveries(db, ctx.orgId, 'crew').catch((error: unknown) => {
    console.error('[crew] parked list failed', error instanceof Error ? error.message : error);
    return null;
  });
});

/** The refusal when a link would change while its app is view only (CR-4: links need full access). */
function viewOnly(app: 'Pulse' | 'WMS', field: string): Error {
  return invalid(
    `KitStak ${app} is view only right now, so this link can be cleared but not changed. Pick a plan in the Portal to change it.`,
    { [field]: `${app} is view only` },
  );
}

/** True when `app` is view only for this workspace: shown read only, never linked through. */
async function isViewOnly(orgId: string, app: 'pulse' | 'wms'): Promise<boolean> {
  return (await siblingStates(orgId, 'read'))[app].readOnly;
}

/**
 * The site map: which Pulse site and WMS warehouse a Crew site is. Null clears a link. Only the side
 * that changes is checked against its app, at full access (CR-4 `write`): a view only Pulse keeps
 * its link while the WMS one changes, and clearing a link never needs the app.
 */
export const linkSite = scoped(async function linkSite(
  ctx: DomainContext,
  input: { siteId: string; pulseSiteId: string | null; wmsWarehouseId: string | null },
): Promise<void> {
  await requireCrew(ctx, 'settings:manage');
  // The sibling reader may share Crew's pool. Resolve every non-null candidate before
  // reserving a connection, then decide what actually changed against the locked row.
  const [pulse, wms] = await Promise.all([
    input.pulseSiteId !== null ? readPulseSetup(ctx.orgId) : null,
    input.wmsWarehouseId !== null ? readWmsSetup(ctx.orgId) : null,
  ]);
  const validPulse = pulse?.available && pulse.sites.some((site) => site.id === input.pulseSiteId);
  const validWms = wms?.available && wms.warehouses.some((house) => house.id === input.wmsWarehouseId);
  const states = (pulse && !validPulse) || (wms && !validWms) ? await siblingStates(ctx.orgId, 'read') : null;
  await inTx(async (tx) => {
    const [before] = await tx
      .select({ pulseSiteId: sites.pulseSiteId, wmsWarehouseId: sites.wmsWarehouseId })
      .from(sites)
      .where(and(eq(sites.orgId, ctx.orgId), eq(sites.id, input.siteId), isNull(sites.deletedAt)))
      .for('update');
    if (!before) throw notFound('That site');
    const newPulse = input.pulseSiteId !== null && input.pulseSiteId !== before.pulseSiteId;
    const newWms = input.wmsWarehouseId !== null && input.wmsWarehouseId !== before.wmsWarehouseId;
    if (newPulse && !validPulse) {
      if (states?.pulse.readOnly) throw viewOnly('Pulse', 'pulseSiteId');
      throw invalid('That Pulse site was not found. Sync Pulse and try again.', {
        pulseSiteId: 'Pick a Pulse site from the list',
      });
    }
    if (newWms && !validWms) {
      if (states?.wms.readOnly) throw viewOnly('WMS', 'wmsWarehouseId');
      throw invalid('That WMS warehouse was not found. Try again in a minute.', {
        wmsWarehouseId: 'Pick a warehouse from the list',
      });
    }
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
      if (await isViewOnly(ctx.orgId, 'wms')) throw viewOnly('WMS', 'wmsUserId');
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
