/**
 * The phone clock (docs/crew/SPEC.md 6.3): `/clock` for a signed in user linked to a live person,
 * with the same buttons as the kiosk. When the site has a fence and `fence_mode` is not `off`, the
 * browser location is read once per punch: inside the radius punches normally; outside, `flag` keeps
 * the punch with `outside_fence` and `block` refuses it. Accuracy worse than the radius counts as
 * outside. Only the distance is stored, never where the person is **(choice, privacy)**. No offline
 * queue on the phone **(choice)**.
 */
import 'server-only';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { areas, people, sites } from '@/server/db/schema';
import { DomainError, invalid } from '@/server/errors';
import type { BreakKind } from '@/lib/time/presets';
import { allowedNext, type ClockState, type PunchKind } from '@/lib/time/segments';
import { formatClock } from '@/lib/time/zone';
import { requireSelf } from './access';
import { todayInZone, type DomainContext } from './_shared';
import { loadSettings } from './settings';
import { personName } from './schedule-dto';
import { clockStatus, defaultArea, recordPunch, type RefuseReason } from './punches';
import { publishedPersonShifts } from './schedule-core';
import { addDays } from '@/lib/dates';

export type FenceMode = 'off' | 'flag' | 'block';

export interface PhoneClockDto {
  readonly person: {
    readonly id: string;
    readonly name: string;
    readonly firstName: string;
    readonly number: string;
    readonly language: 'en' | 'es';
  };
  readonly site: {
    readonly id: string;
    readonly name: string;
    readonly timezone: string;
    readonly hasFence: boolean;
    readonly radiusM: number;
  };
  readonly enabled: boolean;
  readonly fenceMode: FenceMode;
  readonly state: ClockState;
  readonly sinceText: string | null;
  readonly since: string | null;
  readonly areaId: string | null;
  readonly breakKind: BreakKind | null;
  readonly allowed: readonly PunchKind[];
  readonly areas: readonly { readonly id: string; readonly name: string; readonly color: string | null }[];
  readonly defaultAreaId: string | null;
  readonly today: { readonly start: string; readonly end: string } | null;
}

/** Meters between two points (haversine). */
export function distanceMeters(
  a: { readonly lat: number; readonly lng: number },
  b: { readonly lat: number; readonly lng: number },
): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

export interface FenceCheck {
  readonly inside: boolean | null;
  readonly distanceM: number | null;
}

/** Inside the fence? Accuracy worse than the radius counts as outside; no reading counts as outside. Pure. */
export function checkFence(
  site: { readonly lat: number | null; readonly lng: number | null; readonly radiusM: number },
  location: { readonly lat: number; readonly lng: number; readonly accuracyM: number } | null,
): FenceCheck {
  if (site.lat === null || site.lng === null) return { inside: null, distanceM: null };
  if (!location) return { inside: false, distanceM: null };
  const distanceM = distanceMeters({ lat: site.lat, lng: site.lng }, location);
  return { inside: distanceM <= site.radiusM && location.accuracyM <= site.radiusM, distanceM };
}

async function myBasics(ctx: DomainContext) {
  const access = await requireSelf(ctx);
  const [row] = await db
    .select({ person: people, site: sites })
    .from(people)
    .innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId)))
    .where(and(eq(people.orgId, ctx.orgId), eq(people.id, access.linkedPersonId), isNull(people.deletedAt)));
  if (!row || row.person.status === 'ended')
    throw new DomainError(
      'FORBIDDEN',
      'Your login is not linked to a working person in Crew. Ask your supervisor.',
    );
  const config = await loadSettings(ctx.orgId);
  return { person: row.person, site: row.site, config };
}

export const readPhoneClock = scoped(async function readPhoneClock(
  ctx: DomainContext,
): Promise<PhoneClockDto> {
  const { person, site, config } = await myBasics(ctx);
  const now = new Date();
  const today = todayInZone(site.timezone, now);
  const [status, areaRows, shifts] = await Promise.all([
    clockStatus(db, ctx.orgId, person.id, now),
    db
      .select({ id: areas.id, name: areas.name, color: areas.color })
      .from(areas)
      .where(
        and(
          eq(areas.orgId, ctx.orgId),
          eq(areas.siteId, site.id),
          isNull(areas.deletedAt),
          isNull(areas.archivedAt),
        ),
      )
      .orderBy(asc(areas.position), asc(areas.name)),
    publishedPersonShifts(db, ctx.orgId, [person.id], today, addDays(today, 1)),
  ]);
  const shift = shifts.find((row) => row.siteId === site.id) ?? null;
  return {
    person: {
      id: person.id,
      name: personName(person),
      firstName: person.preferredName?.trim() || person.firstName,
      number: person.number,
      language: person.language === 'es' ? 'es' : 'en',
    },
    site: {
      id: site.id,
      name: site.name,
      timezone: site.timezone,
      hasFence: site.geoLat !== null && site.geoLng !== null,
      radiusM: site.fenceRadiusM,
    },
    enabled: config.phoneClock,
    fenceMode: config.fenceMode as FenceMode,
    state: status.state,
    since: status.since?.toISOString() ?? null,
    sinceText: status.since ? formatClock(status.since, site.timezone) : null,
    areaId: status.areaId,
    breakKind: status.breakKind,
    allowed: allowedNext(status.state),
    areas: areaRows,
    defaultAreaId: status.areaId ?? (await defaultArea(db, ctx.orgId, person.id, site.id, today)),
    today: shift
      ? { start: formatClock(shift.startAt, site.timezone), end: formatClock(shift.endAt, site.timezone) }
      : null,
  };
});

export interface PhonePunchInput {
  readonly kind: PunchKind;
  readonly breakKind?: BreakKind | null;
  readonly areaId?: string | null;
  readonly clientRef: string;
  readonly location?: { readonly lat: number; readonly lng: number; readonly accuracyM: number } | null;
}

export type PhonePunchResult =
  | {
      readonly status: 'saved' | 'duplicate';
      readonly atText: string;
      readonly outsideFence: boolean;
      readonly distanceM: number | null;
      readonly clock: PhoneClockDto;
    }
  | { readonly status: 'already'; readonly clock: PhoneClockDto }
  | {
      readonly status: 'refused';
      readonly reason: RefuseReason | 'outside_fence' | 'off';
      readonly sinceText: string | null;
      readonly distanceM: number | null;
      readonly clock: PhoneClockDto;
    };

export const phonePunch = scoped(async function phonePunch(
  ctx: DomainContext,
  input: PhonePunchInput,
): Promise<PhonePunchResult> {
  const { person, site, config } = await myBasics(ctx);
  if (!config.phoneClock)
    return {
      status: 'refused',
      reason: 'off',
      sinceText: null,
      distanceM: null,
      clock: await readPhoneClock(ctx),
    };
  if (
    input.location &&
    (Math.abs(input.location.lat) > 90 ||
      Math.abs(input.location.lng) > 180 ||
      !(input.location.accuracyM >= 0))
  )
    throw invalid('Your phone sent a location Crew cannot read.');
  const mode = config.fenceMode as FenceMode;
  const fence =
    mode === 'off'
      ? { inside: null, distanceM: null }
      : checkFence(
          {
            lat: site.geoLat === null ? null : Number(site.geoLat),
            lng: site.geoLng === null ? null : Number(site.geoLng),
            radiusM: site.fenceRadiusM,
          },
          input.location ?? null,
        );
  if (mode === 'block' && fence.inside === false)
    return {
      status: 'refused',
      reason: 'outside_fence',
      sinceText: null,
      distanceM: fence.distanceM,
      clock: await readPhoneClock(ctx),
    };
  const result = await db.transaction((tx) =>
    recordPunch(tx, ctx.orgId, {
      personId: person.id,
      siteId: site.id,
      kind: input.kind,
      breakKind: input.breakKind ?? null,
      at: new Date(),
      areaId: input.areaId ?? null,
      source: 'phone',
      clientRef: input.clientRef,
      fenceDistanceM: fence.distanceM,
      insideFence: fence.inside,
      createdBy: ctx.userId,
    }),
  );
  const clock = await readPhoneClock(ctx);
  if (result.status === 'already') return { status: 'already', clock };
  if (result.status === 'refused')
    return {
      status: 'refused',
      reason: result.reason,
      sinceText: result.clock.since ? formatClock(result.clock.since, site.timezone) : null,
      distanceM: null,
      clock,
    };
  return {
    status: result.status,
    atText: formatClock(result.punch.punchedAt, site.timezone),
    outsideFence: result.punch.insideFence === false,
    distanceM: result.punch.fenceDistanceM,
    clock,
  };
});
