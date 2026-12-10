/**
 * Time clock devices (docs/crew/SPEC.md 5.4, 6.1 `/settings/kiosks`): make a device link, choose how
 * people identify, photo, language and idle time, see last seen and clock skew, revoke. The link is
 * shown once; only its SHA-256 is kept. No expiry date **(choice: a door clock must not stop on a
 * Monday morning)**: instead a tablet not seen for 7 days is called out. Needs `kiosk:manage`.
 */
import 'server-only';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { kioskDevices, punches, settings, sites } from '@/server/db/schema';
import { invalid, notFound } from '@/server/errors';
import { loadSettings } from './settings';
import { logActivity } from './activity';
import { requireCrew } from './access';
import { assertVersion, cleanText, inTx, isUuid, type DomainContext } from './_shared';
import { newKioskKeyPair } from './kiosk-keys';
import { newLinkToken } from './pins';
import { loadSite } from './schedule-core';

/** Settings warns about a tablet not seen for this many days. */
export const DEVICE_QUIET_DAYS = 7;
export const IDENTIFY_MODES = ['number_pin', 'badge', 'badge_pin'] as const;
export type IdentifyMode = (typeof IDENTIFY_MODES)[number];

export interface DeviceDto {
  readonly id: string;
  readonly siteId: string;
  readonly siteName: string;
  readonly name: string;
  readonly tokenPrefix: string;
  readonly identifyMode: IdentifyMode;
  readonly photoOnPunch: boolean;
  readonly defaultLanguage: 'en' | 'es';
  readonly idleSeconds: number;
  readonly lastSeenAt: string | null;
  readonly clockSkewSeconds: number | null;
  readonly appVersion: string | null;
  readonly revokedAt: string | null;
  readonly punchesToday: number;
  /** Not seen for 7 days (or never), and not revoked. */
  readonly quiet: boolean;
  readonly version: number;
  readonly createdAt: string;
}

export const listDevices = scoped(async function listDevices(ctx: DomainContext): Promise<DeviceDto[]> {
  await requireCrew(ctx, 'kiosk:manage');
  const rows = await db
    .select({
      device: kioskDevices,
      siteName: sites.name,
      punchesToday: sql<number>`(select count(*)::int from crew.punches p where p.org_id = ${kioskDevices.orgId} and p.device_id = ${kioskDevices.id} and p.received_at > now() - interval '24 hours')`,
    })
    .from(kioskDevices)
    .innerJoin(sites, and(eq(sites.orgId, kioskDevices.orgId), eq(sites.id, kioskDevices.siteId)))
    .where(and(eq(kioskDevices.orgId, ctx.orgId), isNull(kioskDevices.deletedAt)))
    .orderBy(sql`${kioskDevices.revokedAt} is not null`, asc(sites.name), asc(kioskDevices.name));
  const quietBefore = Date.now() - DEVICE_QUIET_DAYS * 86_400_000;
  return rows.map(({ device, siteName, punchesToday }) => ({
    id: device.id,
    siteId: device.siteId,
    siteName,
    name: device.name,
    tokenPrefix: device.tokenPrefix,
    identifyMode: device.identifyMode as IdentifyMode,
    photoOnPunch: device.photoOnPunch,
    defaultLanguage: device.defaultLanguage as 'en' | 'es',
    idleSeconds: device.idleSeconds,
    lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
    clockSkewSeconds: device.clockSkewSeconds,
    appVersion: device.appVersion,
    revokedAt: device.revokedAt?.toISOString() ?? null,
    punchesToday,
    quiet:
      !device.revokedAt &&
      (!device.lastSeenAt || device.lastSeenAt.getTime() < quietBefore) &&
      device.createdAt.getTime() < quietBefore,
    version: device.version,
    createdAt: device.createdAt.toISOString(),
  }));
});

export interface DeviceInput {
  readonly siteId: string;
  readonly name: string;
  readonly identifyMode: IdentifyMode;
  readonly photoOnPunch: boolean;
  readonly defaultLanguage: 'en' | 'es';
  readonly idleSeconds: number;
}

function clean(input: DeviceInput) {
  return {
    name: cleanText(input.name)?.slice(0, 80) ?? 'Time clock',
    identifyMode: input.identifyMode,
    photoOnPunch: input.photoOnPunch,
    defaultLanguage: input.defaultLanguage,
    idleSeconds: Math.min(300, Math.max(5, Math.round(input.idleSeconds))),
  };
}

/** Makes a device link. The token comes back once, here, and is never shown again. */
export const createDevice = scoped(async function createDevice(
  ctx: DomainContext,
  input: DeviceInput,
): Promise<{ readonly id: string; readonly token: string }> {
  await requireCrew(ctx, 'kiosk:manage');
  return inTx(async (tx) => {
    await loadSite(tx, ctx.orgId, input.siteId);
    const link = newLinkToken();
    const keys = newKioskKeyPair();
    const [row] = await tx
      .insert(kioskDevices)
      .values({
        orgId: ctx.orgId,
        siteId: input.siteId,
        ...clean(input),
        tokenHash: link.hash,
        tokenPrefix: link.prefix,
        publicKey: keys.publicKey,
        privateKeyEnc: keys.privateKeyEnc,
        createdBy: ctx.userId,
      })
      .returning({ id: kioskDevices.id });
    await logActivity(tx, ctx, {
      verb: 'kiosk.created',
      entityType: 'kiosk_device',
      entityId: row!.id,
      after: { name: clean(input).name, siteId: input.siteId, identifyMode: input.identifyMode },
    });
    return { id: row!.id, token: link.token };
  });
});

async function loadDevice(tx: Executor, orgId: string, deviceId: string) {
  if (!isUuid(deviceId)) throw notFound('That time clock');
  const [row] = await tx
    .select()
    .from(kioskDevices)
    .where(and(eq(kioskDevices.orgId, orgId), eq(kioskDevices.id, deviceId), isNull(kioskDevices.deletedAt)))
    .for('update');
  if (!row) throw notFound('That time clock');
  return row;
}

export const updateDevice = scoped(async function updateDevice(
  ctx: DomainContext,
  deviceId: string,
  version: number,
  input: Omit<DeviceInput, 'siteId'>,
): Promise<void> {
  await requireCrew(ctx, 'kiosk:manage');
  await inTx(async (tx) => {
    const device = await loadDevice(tx, ctx.orgId, deviceId);
    assertVersion(device.version, version);
    const next = clean({ ...input, siteId: device.siteId });
    await tx
      .update(kioskDevices)
      .set({ ...next, version: device.version + 1 })
      .where(and(eq(kioskDevices.orgId, ctx.orgId), eq(kioskDevices.id, deviceId)));
    await logActivity(tx, ctx, {
      verb: 'kiosk.updated',
      entityType: 'kiosk_device',
      entityId: deviceId,
      before: {
        name: device.name,
        identifyMode: device.identifyMode,
        photoOnPunch: device.photoOnPunch,
        defaultLanguage: device.defaultLanguage,
        idleSeconds: device.idleSeconds,
      },
      after: next,
    });
  });
});

/** Stops a lost or retired tablet at once. Its punches stay. */
export const revokeDevice = scoped(async function revokeDevice(
  ctx: DomainContext,
  deviceId: string,
): Promise<void> {
  await requireCrew(ctx, 'kiosk:manage');
  await inTx(async (tx) => {
    const device = await loadDevice(tx, ctx.orgId, deviceId);
    if (device.revokedAt) return;
    await tx
      .update(kioskDevices)
      .set({ revokedAt: new Date(), version: device.version + 1 })
      .where(and(eq(kioskDevices.orgId, ctx.orgId), eq(kioskDevices.id, deviceId)));
    await logActivity(tx, ctx, {
      verb: 'kiosk.revoked',
      entityType: 'kiosk_device',
      entityId: deviceId,
      before: { name: device.name },
    });
  });
});

/**
 * A new link for the same tablet (the old link stops working) with a new key pair. Punches already
 * queued on the tablet under the old key come in unverified, so do this when the queue is empty.
 */
export const replaceDeviceLink = scoped(async function replaceDeviceLink(
  ctx: DomainContext,
  deviceId: string,
): Promise<{ readonly token: string }> {
  await requireCrew(ctx, 'kiosk:manage');
  return inTx(async (tx) => {
    const device = await loadDevice(tx, ctx.orgId, deviceId);
    const link = newLinkToken();
    const keys = newKioskKeyPair();
    await tx
      .update(kioskDevices)
      .set({
        tokenHash: link.hash,
        tokenPrefix: link.prefix,
        publicKey: keys.publicKey,
        privateKeyEnc: keys.privateKeyEnc,
        keyVersion: device.keyVersion + 1,
        revokedAt: null,
        version: device.version + 1,
      })
      .where(and(eq(kioskDevices.orgId, ctx.orgId), eq(kioskDevices.id, deviceId)));
    await logActivity(tx, ctx, {
      verb: 'kiosk.link_replaced',
      entityType: 'kiosk_device',
      entityId: deviceId,
      meta: { keyVersion: device.keyVersion + 1 },
    });
    return { token: link.token };
  });
});

/** Removes a revoked tablet from the list. A tablet with punches keeps its row (the punches point at it), hidden. */
export const removeDevice = scoped(async function removeDevice(
  ctx: DomainContext,
  deviceId: string,
): Promise<void> {
  await requireCrew(ctx, 'kiosk:manage');
  await inTx(async (tx) => {
    const device = await loadDevice(tx, ctx.orgId, deviceId);
    const [used] = await tx
      .select({ id: punches.id })
      .from(punches)
      .where(and(eq(punches.orgId, ctx.orgId), eq(punches.deviceId, deviceId)))
      .limit(1);
    if (used)
      await tx
        .update(kioskDevices)
        .set({ deletedAt: new Date(), revokedAt: device.revokedAt ?? new Date() })
        .where(and(eq(kioskDevices.orgId, ctx.orgId), eq(kioskDevices.id, deviceId)));
    else
      await tx
        .delete(kioskDevices)
        .where(and(eq(kioskDevices.orgId, ctx.orgId), eq(kioskDevices.id, deviceId)));
    await logActivity(tx, ctx, {
      verb: 'kiosk.removed',
      entityType: 'kiosk_device',
      entityId: deviceId,
      before: { name: device.name },
    });
  });
});

/* Phone clock and fence ----------------------------------------------------------------------- */

export interface PhoneClockSettings {
  readonly phoneClock: boolean;
  readonly fenceMode: 'off' | 'flag' | 'block';
  readonly sites: readonly {
    readonly id: string;
    readonly name: string;
    readonly lat: number | null;
    readonly lng: number | null;
    readonly radiusM: number;
    readonly version: number;
  }[];
}

export const readPhoneClockSettings = scoped(async function readPhoneClockSettings(
  ctx: DomainContext,
): Promise<PhoneClockSettings> {
  await requireCrew(ctx, 'kiosk:manage');
  const config = await loadSettings(ctx.orgId);
  const rows = await db
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), isNull(sites.archivedAt)))
    .orderBy(sql`${sites.isDefault} desc`, asc(sites.name));
  return {
    phoneClock: config.phoneClock,
    fenceMode: config.fenceMode as PhoneClockSettings['fenceMode'],
    sites: rows.map((site) => ({
      id: site.id,
      name: site.name,
      lat: site.geoLat === null ? null : Number(site.geoLat),
      lng: site.geoLng === null ? null : Number(site.geoLng),
      radiusM: site.fenceRadiusM,
      version: site.version,
    })),
  };
});

export const savePhoneClockSettings = scoped(async function savePhoneClockSettings(
  ctx: DomainContext,
  input: { readonly phoneClock: boolean; readonly fenceMode: 'off' | 'flag' | 'block' },
): Promise<void> {
  await requireCrew(ctx, 'kiosk:manage');
  await inTx(async (tx) => {
    const before = await loadSettings(ctx.orgId, tx);
    await tx
      .update(settings)
      .set({ phoneClock: input.phoneClock, fenceMode: input.fenceMode, updatedAt: new Date() })
      .where(eq(settings.orgId, ctx.orgId));
    await logActivity(tx, ctx, {
      verb: 'settings.phone_clock',
      entityType: 'settings',
      before: { phoneClock: before.phoneClock, fenceMode: before.fenceMode },
      after: input,
    });
  });
});

/** Puts a site's fence pin and radius (or clears it with null lat and lng). Only the distance of a punch is ever stored. */
export const saveSiteFence = scoped(async function saveSiteFence(
  ctx: DomainContext,
  input: {
    readonly siteId: string;
    readonly lat: number | null;
    readonly lng: number | null;
    readonly radiusM: number;
  },
): Promise<void> {
  await requireCrew(ctx, 'kiosk:manage');
  const both = input.lat !== null && input.lng !== null;
  if ((input.lat === null) !== (input.lng === null))
    throw invalid('Type both the latitude and the longitude, or clear both.');
  if (both && (Math.abs(input.lat!) > 90 || Math.abs(input.lng!) > 180))
    throw invalid('That is not a place on the map. Latitude is -90 to 90 and longitude -180 to 180.');
  if (!Number.isInteger(input.radiusM) || input.radiusM < 25 || input.radiusM > 5000)
    throw invalid('The radius must be 25 to 5000 meters.', { radiusM: '25 to 5000 meters.' });
  await inTx(async (tx) => {
    const site = await loadSite(tx, ctx.orgId, input.siteId);
    await tx
      .update(sites)
      .set({
        geoLat: both ? input.lat!.toFixed(6) : null,
        geoLng: both ? input.lng!.toFixed(6) : null,
        fenceRadiusM: input.radiusM,
        version: site.version + 1,
      })
      .where(and(eq(sites.orgId, ctx.orgId), eq(sites.id, site.id)));
    await logActivity(tx, ctx, {
      verb: 'site.fence',
      entityType: 'site',
      entityId: site.id,
      after: { hasFence: both, radiusM: input.radiusM },
    });
  });
});
