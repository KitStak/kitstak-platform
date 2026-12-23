/**
 * The kiosk endpoints (docs/crew/SPEC.md 6.2, 8.8 `/api/v1/kiosk/*`). No login: the tablet's device
 * link token is the key. Finding the workspace from a token is cross workspace by design, so that one
 * lookup runs `asSystem`; everything after it runs inside the device's workspace. A revoked link, a
 * deleted site or a workspace without Crew in its plan answers "This link is not active." While Crew
 * is view only the device is paused (LC-7): every call answers `KIOSK_PAUSED`, and the tablet keeps
 * the punches already saved on it until Crew is back. Never any pay or private field: the roster is first name, last initial,
 * number, badge hash, language and today.
 */
import { kioskAllows } from '@kitstak/crew-bridge/authorize';
import 'server-only';
import { and, asc, eq, gte, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { organization } from '@kitstak/db/schema';
import { DocumentRefusedError, storeDocument } from '@kitstak/documents';
import { db, type Executor } from '@/server/db';
import { asSystem, withOrg } from '@/server/db/scope';
import {
  areas,
  kioskDevices,
  people,
  publishedAssignments,
  publishedShifts,
  punches,
  settings,
  sites,
} from '@/server/db/schema';
import { orgCrewAccess } from '@/server/entitlements';
import { DomainError, invalid } from '@/server/errors';
import { addDays } from '@/lib/dates';
import type { BreakKind } from '@/lib/time/presets';
import { allowedNext, currentRun, type ClockState, type PunchKind } from '@/lib/time/segments';
import { formatClock } from '@/lib/time/zone';
import { readFloorJobs } from '@/server/integrations/readers';
import { todayInZone } from './_shared';
import { crewFiles, fileOf, PHOTO_FILE } from './files';
import { openQueuedPin, readPersonToken, signPersonToken } from './kiosk-keys';
import { hashBadge, sha256, verifyPin } from './pins';
import {
  clockStatus,
  defaultArea,
  recordPunch,
  type ClockStatus,
  type PunchResult,
  type RefuseReason,
} from './punches';

export const KIOSK_NOT_ACTIVE = 'This link is not active.';
/** What every kiosk call answers while Crew is view only (LC-7). */
export const KIOSK_PAUSED =
  "Punches are paused because this workspace's Crew plan is not active. Punches already saved on this tablet are kept and sent when it is back.";
/** Wrong PINs before a person is locked out, and for how long (the Pulse rule). */
export const PIN_TRIES = 5;
export const PIN_LOCK_MINUTES = 5;
/** Queued punches older than this are kept and flagged `long_offline`. */
export const LONG_OFFLINE_HOURS = 72;
/** Clock skew over this many seconds flags `clock_skew`. */
export const SKEW_FLAG_SECONDS = 120;
/** Photos are small JPEGs. */
export const PHOTO_MAX_BYTES = 200_000;

export interface FoundDevice {
  readonly id: string;
  readonly orgId: string;
  readonly siteId: string;
  readonly siteName: string;
  readonly timezone: string;
  readonly name: string;
  readonly identifyMode: 'badge' | 'number_pin' | 'badge_pin';
  readonly photoOnPunch: boolean;
  readonly defaultLanguage: 'en' | 'es';
  readonly idleSeconds: number;
  readonly keyVersion: number;
  readonly publicKey: string;
  readonly privateKeyEnc: string;
  readonly clockSkewSeconds: number | null;
}

const notActive = (): DomainError => new DomainError('NOT_FOUND', KIOSK_NOT_ACTIVE);
const paused = (): DomainError => new DomainError('plan.read_only', KIOSK_PAUSED);

export interface DeviceLookup {
  readonly device: FoundDevice;
  /** Crew is view only for the device's workspace: the device answers `KIOSK_PAUSED`. */
  readonly paused: boolean;
}

/** The device of a token, or null when the link is unknown, revoked or its workspace lacks Crew. */
export async function lookupDevice(token: string): Promise<DeviceLookup | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  let linkWorkspace: string | undefined;
  if (/^postgres(?:ql)?:\/\/kitstak_/.test(process.env.DATABASE_URL ?? '')) {
    const hit = await asSystem('Resolve restricted public link workspace', () =>
      db.execute<{ org_id: string | null }>(
        sql`select core.link_workspace('kiosk', ${sha256(token)}) as org_id`,
      ),
    );
    if (!hit.rows[0]?.org_id) return null;
    linkWorkspace = hit.rows[0].org_id;
  }
  const [row] = await asSystem(
    'kiosk: find the workspace of a device token',
    () =>
      db
        .select({
          device: kioskDevices,
          orgSlug: organization.slug,
          siteName: sites.name,
          timezone: sites.timezone,
        })
        .from(kioskDevices)
        .innerJoin(organization, eq(organization.id, kioskDevices.orgId))
        .innerJoin(
          sites,
          and(
            eq(sites.orgId, kioskDevices.orgId),
            eq(sites.id, kioskDevices.siteId),
            isNull(sites.deletedAt),
            isNull(sites.archivedAt),
          ),
        )
        .where(
          and(
            eq(kioskDevices.tokenHash, sha256(token)),
            isNull(kioskDevices.revokedAt),
            isNull(kioskDevices.deletedAt),
          ),
        )
        .limit(1),
    linkWorkspace,
  );
  if (!row) return null;
  // A device works only while Crew is at full access (LC-7). Locked answers "not active"; view
  // only pauses the device, and the tablet keeps its queued punches until access is back.
  const access = await orgCrewAccess({ id: row.device.orgId, slug: row.orgSlug });
  if (access === 'locked') return null;
  const d = row.device;
  const device: FoundDevice = {
    id: d.id,
    orgId: d.orgId,
    siteId: d.siteId,
    siteName: row.siteName,
    timezone: row.timezone,
    name: d.name,
    identifyMode: d.identifyMode as FoundDevice['identifyMode'],
    photoOnPunch: d.photoOnPunch,
    defaultLanguage: d.defaultLanguage as 'en' | 'es',
    idleSeconds: d.idleSeconds,
    keyVersion: d.keyVersion,
    publicKey: d.publicKey,
    privateKeyEnc: d.privateKeyEnc,
    clockSkewSeconds: d.clockSkewSeconds,
  };
  return { device, paused: access !== 'full' };
}

/** The device of a token when it may take punches now (Crew at full access), else null. */
export async function findDevice(token: string): Promise<FoundDevice | null> {
  const found = await lookupDevice(token);
  return found && !found.paused ? found.device : null;
}

async function requireDevice(token: string, permission: string): Promise<FoundDevice> {
  const found = await lookupDevice(token);
  if (!found) throw notActive();
  if (found.paused) throw paused();
  if (!kioskAllows(found.device, permission))
    throw new DomainError('FORBIDDEN', 'This operation is not available on a kiosk.');
  return found.device;
}

/* State and roster --------------------------------------------------------------------------- */

export interface KioskShift {
  readonly start: string;
  readonly end: string;
  readonly startAt: string;
  readonly areaId: string | null;
}

export interface KioskPerson {
  readonly id: string;
  readonly number: string;
  /** First name and last initial. */
  readonly name: string;
  readonly firstName: string;
  readonly badgeHash: string | null;
  readonly language: 'en' | 'es';
  readonly state: ClockState;
  readonly since: string | null;
  readonly areaId: string | null;
  readonly breakKind: BreakKind | null;
  readonly usualAreaId: string | null;
  readonly today: KioskShift | null;
  readonly next: readonly { readonly date: string; readonly start: string; readonly end: string }[];
  readonly hasPin: boolean;
}

export interface KioskArea {
  readonly id: string;
  readonly name: string;
  readonly color: string | null;
}

export interface KioskState {
  readonly device: {
    readonly name: string;
    readonly siteName: string;
    readonly timezone: string;
    readonly identifyMode: FoundDevice['identifyMode'];
    readonly photoOnPunch: boolean;
    readonly defaultLanguage: 'en' | 'es';
    readonly idleSeconds: number;
    readonly keyVersion: number;
    readonly publicKey: string;
    readonly pinLength: number;
  };
  readonly serverTime: string;
  readonly skewSeconds: number | null;
  readonly roster: readonly KioskPerson[];
  readonly areas: readonly KioskArea[];
  /** Pulse jobs at the site's linked Pulse site to switch to (SPEC 8.2). Empty without Pulse or a link. */
  readonly jobs: readonly { readonly id: string; readonly name: string }[];
}

const shortName = (first: string, preferred: string | null, last: string) =>
  `${preferred?.trim() || first} ${last.trim().charAt(0)}.`.trim();

async function rosterOf(executor: Executor, device: FoundDevice, now: Date): Promise<KioskPerson[]> {
  const today = todayInZone(device.timezone, now);
  const until = addDays(today, 8);
  const scheduledHere = executor
    .select({ personId: publishedAssignments.personId })
    .from(publishedAssignments)
    .innerJoin(
      publishedShifts,
      and(
        eq(publishedShifts.orgId, publishedAssignments.orgId),
        eq(publishedShifts.shiftId, publishedAssignments.shiftId),
      ),
    )
    .where(
      and(
        eq(publishedAssignments.orgId, device.orgId),
        eq(publishedShifts.siteId, device.siteId),
        eq(publishedShifts.workDate, today),
        eq(publishedShifts.status, 'active'),
      ),
    );
  const rows = await executor
    .select({
      id: people.id,
      number: people.number,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
      badgeHash: people.badgeHash,
      language: people.language,
      usualAreaId: people.usualAreaId,
      pinHash: people.pinHash,
    })
    .from(people)
    .where(
      and(
        eq(people.orgId, device.orgId),
        isNull(people.deletedAt),
        ne(people.status, 'ended'),
        or(eq(people.homeSiteId, device.siteId), inArray(people.id, scheduledHere)),
      ),
    )
    .orderBy(asc(people.lastName), asc(people.firstName));
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const shiftRows = await executor
    .select({
      personId: publishedAssignments.personId,
      workDate: publishedShifts.workDate,
      startAt: publishedShifts.startAt,
      endAt: publishedShifts.endAt,
      areaId: publishedShifts.areaId,
      siteId: publishedShifts.siteId,
    })
    .from(publishedAssignments)
    .innerJoin(
      publishedShifts,
      and(
        eq(publishedShifts.orgId, publishedAssignments.orgId),
        eq(publishedShifts.shiftId, publishedAssignments.shiftId),
      ),
    )
    .where(
      and(
        eq(publishedAssignments.orgId, device.orgId),
        inArray(publishedAssignments.personId, ids),
        eq(publishedShifts.status, 'active'),
        gte(publishedShifts.workDate, today),
        lt(publishedShifts.workDate, until),
      ),
    )
    .orderBy(asc(publishedShifts.startAt));
  const statuses = await openRuns(executor, device.orgId, ids, now);
  return rows.map((row): KioskPerson => {
    const mine = shiftRows.filter((shift) => shift.personId === row.id);
    const todayShift =
      mine.find((shift) => shift.workDate === today && shift.siteId === device.siteId) ?? null;
    const status = statuses.get(row.id);
    return {
      id: row.id,
      number: row.number,
      name: shortName(row.firstName, row.preferredName, row.lastName),
      firstName: row.preferredName?.trim() || row.firstName,
      badgeHash: row.badgeHash,
      language: row.language === 'es' ? 'es' : 'en',
      state: status?.state ?? 'off',
      since: status?.since?.toISOString() ?? null,
      areaId: status?.areaId ?? null,
      breakKind: status?.breakKind ?? null,
      usualAreaId: row.usualAreaId,
      today: todayShift
        ? {
            start: formatClock(todayShift.startAt, device.timezone),
            end: formatClock(todayShift.endAt, device.timezone),
            startAt: todayShift.startAt.toISOString(),
            areaId: todayShift.areaId,
          }
        : null,
      next: mine
        .filter((shift) => shift.startAt.getTime() > now.getTime())
        .slice(0, 3)
        .map((shift) => ({
          date: shift.workDate,
          start: formatClock(shift.startAt, device.timezone),
          end: formatClock(shift.endAt, device.timezone),
        })),
      hasPin: Boolean(row.pinHash),
    };
  });
}

/** Clock status for many people at once (the open run of each, from the last 4 days). */
async function openRuns(
  executor: Executor,
  orgId: string,
  personIds: readonly string[],
  now: Date,
): Promise<Map<string, ClockStatus>> {
  const out = new Map<string, ClockStatus>();
  if (personIds.length === 0) return out;
  const rows = await executor
    .select({
      personId: punches.personId,
      kind: punches.kind,
      breakKind: punches.breakKind,
      at: punches.punchedAt,
      areaId: punches.areaId,
      workDate: punches.workDate,
    })
    .from(punches)
    .where(
      and(
        eq(punches.orgId, orgId),
        inArray(punches.personId, [...personIds]),
        isNull(punches.supersededAt),
        gte(punches.punchedAt, new Date(now.getTime() - 4 * 86_400_000)),
        sql`${punches.punchedAt} <= ${now}`,
      ),
    )
    .orderBy(asc(punches.punchedAt));
  const byPerson = new Map<string, typeof rows>();
  for (const row of rows) byPerson.set(row.personId, [...(byPerson.get(row.personId) ?? []), row]);
  for (const [personId, list] of byPerson) {
    const lastOut = list.map((row) => row.kind).lastIndexOf('out');
    // A forgotten clock out (over 16 hours open) is not someone on the floor.
    const run = currentRun(
      list.slice(lastOut + 1),
      now.getTime(),
      (row) => row.kind as PunchKind,
      (row) => row.at.getTime(),
    );
    let state: ClockState = 'off';
    let since: Date | null = null;
    let areaId: string | null = null;
    let breakKind: BreakKind | null = null;
    let workDate: string | null = null;
    for (const punch of run) {
      if (punch.kind === 'in' && state === 'off') {
        state = 'working';
        since = punch.at;
        areaId = punch.areaId;
        workDate = punch.workDate;
      } else if (punch.kind === 'switch' && state === 'working') areaId = punch.areaId ?? areaId;
      else if (punch.kind === 'break_start' && state === 'working') {
        state = 'on_break';
        breakKind = (punch.breakKind ?? 'meal') as BreakKind;
      } else if (punch.kind === 'break_end' && state === 'on_break') {
        state = 'working';
        breakKind = null;
      }
    }
    const lastBreak = [...run].reverse().find((punch) => punch.kind === 'break_start');
    const last = list.at(-1);
    out.set(personId, {
      state,
      since: state === 'on_break' ? (lastBreak?.at ?? since) : since,
      areaId: state === 'off' ? null : areaId,
      breakKind: state === 'on_break' ? breakKind : null,
      workDate: state === 'off' ? null : workDate,
      lastPunch: last ? { kind: last.kind as PunchKind, at: last.at } : null,
    });
  }
  return out;
}

export { openRuns as clockStatuses };

async function siteAreas(executor: Executor, device: FoundDevice): Promise<KioskArea[]> {
  return executor
    .select({ id: areas.id, name: areas.name, color: areas.color })
    .from(areas)
    .where(
      and(
        eq(areas.orgId, device.orgId),
        eq(areas.siteId, device.siteId),
        isNull(areas.deletedAt),
        isNull(areas.archivedAt),
      ),
    )
    .orderBy(asc(areas.position), asc(areas.name));
}

export async function kioskState(
  token: string,
  input: { readonly deviceTime?: string | null; readonly appVersion?: string | null } = {},
  permission = 'crew.self.clock',
): Promise<KioskState> {
  const device = await requireDevice(token, permission);
  return withOrg(device.orgId, async () => {
    const now = new Date();
    const deviceTime = input.deviceTime ? new Date(input.deviceTime) : null;
    const skew =
      deviceTime && !Number.isNaN(deviceTime.getTime())
        ? Math.round((now.getTime() - deviceTime.getTime()) / 1000)
        : null;
    await db
      .update(kioskDevices)
      .set({
        lastSeenAt: now,
        ...(skew !== null ? { clockSkewSeconds: skew } : {}),
        ...(input.appVersion ? { appVersion: input.appVersion.slice(0, 40) } : {}),
      })
      .where(and(eq(kioskDevices.orgId, device.orgId), eq(kioskDevices.id, device.id)));
    const [roster, areaRows, config, link] = await Promise.all([
      rosterOf(db, device, now),
      siteAreas(db, device),
      db.select({ pinLength: settings.pinLength }).from(settings).where(eq(settings.orgId, device.orgId)),
      db
        .select({ pulseSiteId: sites.pulseSiteId })
        .from(sites)
        .where(and(eq(sites.orgId, device.orgId), eq(sites.id, device.siteId))),
    ]);
    const floorJobs = await readFloorJobs(device.orgId, link[0]?.pulseSiteId ?? null);
    return {
      device: {
        name: device.name,
        siteName: device.siteName,
        timezone: device.timezone,
        identifyMode: device.identifyMode,
        photoOnPunch: device.photoOnPunch,
        defaultLanguage: device.defaultLanguage,
        idleSeconds: device.idleSeconds,
        keyVersion: device.keyVersion,
        publicKey: device.publicKey,
        pinLength: config[0]?.pinLength ?? 4,
      },
      serverTime: now.toISOString(),
      skewSeconds: skew,
      roster,
      areas: areaRows,
      jobs: floorJobs.map((job) => ({ id: job.id, name: `${job.number} ${job.name}` })),
    };
  });
}

/* Identify ------------------------------------------------------------------------------------ */

export interface IdentifyInput {
  readonly number?: string | null;
  readonly badge?: string | null;
  readonly pin?: string | null;
}

export type IdentifyResult =
  | {
      readonly ok: true;
      readonly personToken: string;
      readonly person: KioskPerson;
      readonly allowed: readonly PunchKind[];
      readonly defaultAreaId: string | null;
    }
  | {
      readonly ok: false;
      readonly reason: 'not_found' | 'wrong_pin' | 'locked' | 'no_pin';
      readonly triesLeft?: number;
      readonly lockedUntil?: string;
    };

async function findPerson(executor: Executor, device: FoundDevice, input: IdentifyInput) {
  const badgeHash = hashBadge(input.badge);
  const number = input.number?.trim();
  if (!badgeHash && !number) return null;
  const [row] = await executor
    .select()
    .from(people)
    .where(
      and(
        eq(people.orgId, device.orgId),
        isNull(people.deletedAt),
        ne(people.status, 'ended'),
        badgeHash ? eq(people.badgeHash, badgeHash) : sql`lower(${people.number}) = lower(${number ?? ''})`,
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function kioskIdentify(
  token: string,
  input: IdentifyInput,
  permission = 'crew.self.clock',
): Promise<IdentifyResult> {
  const device = await requireDevice(token, permission);
  // A number always needs the PIN (a badge left at home is no reason to skip it); a badge needs it in badge_pin mode.
  const byBadge = Boolean(input.badge?.trim()) && device.identifyMode !== 'number_pin';
  const needsPin = !byBadge || device.identifyMode === 'badge_pin';
  if (!input.badge?.trim() && !input.number?.trim())
    throw invalid(device.identifyMode === 'number_pin' ? 'Type your number.' : 'Scan your badge.');
  return withOrg(device.orgId, () =>
    db.transaction(async (tx) => {
      const person = await findPerson(
        tx,
        device,
        byBadge ? { badge: input.badge } : { number: input.number },
      );
      if (!person) return { ok: false, reason: 'not_found' } as const;
      const now = new Date();
      if (person.pinLockedUntil && person.pinLockedUntil.getTime() > now.getTime())
        return { ok: false, reason: 'locked', lockedUntil: person.pinLockedUntil.toISOString() } as const;
      if (needsPin) {
        if (!person.pinHash) return { ok: false, reason: 'no_pin' } as const;
        const good = await verifyPin(person.pinHash, input.pin ?? '');
        if (!good) {
          const fails =
            (person.pinLockedUntil && person.pinLockedUntil.getTime() <= now.getTime()
              ? 0
              : person.pinFails) + 1;
          const lock = fails >= PIN_TRIES ? new Date(now.getTime() + PIN_LOCK_MINUTES * 60_000) : null;
          await tx
            .update(people)
            .set({ pinFails: lock ? 0 : fails, pinLockedUntil: lock, updatedAt: person.updatedAt })
            .where(and(eq(people.orgId, device.orgId), eq(people.id, person.id)));
          if (lock) return { ok: false, reason: 'locked', lockedUntil: lock.toISOString() } as const;
          return { ok: false, reason: 'wrong_pin', triesLeft: PIN_TRIES - fails } as const;
        }
        if (person.pinFails > 0 || person.pinLockedUntil)
          await tx
            .update(people)
            .set({ pinFails: 0, pinLockedUntil: null, updatedAt: person.updatedAt })
            .where(and(eq(people.orgId, device.orgId), eq(people.id, person.id)));
      }
      const roster = await rosterOf(tx, device, now);
      const summary =
        roster.find((row) => row.id === person.id) ?? (await personSummary(tx, device, person.id, now));
      const today = todayInZone(device.timezone, now);
      return {
        ok: true,
        personToken: signPersonToken(device.id, person.id, now),
        person: summary,
        allowed: allowedNext(summary.state),
        defaultAreaId:
          summary.areaId ??
          summary.today?.areaId ??
          (await defaultArea(tx, device.orgId, person.id, device.siteId, today)),
      } as const;
    }),
  );
}

async function personSummary(
  executor: Executor,
  device: FoundDevice,
  personId: string,
  now: Date,
): Promise<KioskPerson> {
  const [row] = await executor
    .select()
    .from(people)
    .where(and(eq(people.orgId, device.orgId), eq(people.id, personId)));
  if (!row) throw notActive();
  const status = await clockStatus(executor, device.orgId, personId, now);
  return {
    id: row.id,
    number: row.number,
    name: shortName(row.firstName, row.preferredName, row.lastName),
    firstName: row.preferredName?.trim() || row.firstName,
    badgeHash: row.badgeHash,
    language: row.language === 'es' ? 'es' : 'en',
    state: status.state,
    since: status.since?.toISOString() ?? null,
    areaId: status.areaId,
    breakKind: status.breakKind,
    usualAreaId: row.usualAreaId,
    today: null,
    next: [],
    hasPin: Boolean(row.pinHash),
  };
}

/* Punch --------------------------------------------------------------------------------------- */

export interface KioskPunchInput {
  readonly clientRef: string;
  readonly kind: PunchKind;
  readonly breakKind?: BreakKind | null;
  readonly areaId?: string | null;
  readonly pulseJobId?: string | null;
  readonly deviceTime?: string | null;
  /** Online: the token from identify. */
  readonly personToken?: string | null;
  /** Queued: who, with the PIN sealed by the tablet (RSA OAEP) and the key version it used. */
  readonly queued?: {
    readonly personId: string;
    readonly via?: 'badge' | 'number' | null;
    readonly pinCipher?: string | null;
    readonly keyVersion?: number | null;
  } | null;
}

export type KioskPunchResult =
  | {
      readonly status: 'saved' | 'duplicate';
      readonly punchId: string;
      readonly at: string;
      readonly atText: string;
      readonly person: KioskPerson;
      readonly verified: boolean;
    }
  | { readonly status: 'already'; readonly person: KioskPerson }
  | {
      readonly status: 'refused';
      readonly reason: RefuseReason;
      readonly sinceText: string | null;
      readonly person: KioskPerson;
    };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function kioskPunch(
  token: string,
  input: KioskPunchInput,
  permission = 'crew.self.clock',
): Promise<KioskPunchResult> {
  const device = await requireDevice(token, permission);
  const now = new Date();
  let personId: string | null = null;
  let at = now;
  let verified = true;
  const flags: string[] = [];
  const deviceTime = input.deviceTime ? new Date(input.deviceTime) : null;
  if (deviceTime && Number.isNaN(deviceTime.getTime()))
    throw invalid('The tablet sent a time Crew cannot read.');
  if (input.personToken) {
    personId = readPersonToken(input.personToken, device.id, now);
    if (!personId) throw new DomainError('UNAUTHENTICATED', 'Type your PIN again.');
  } else if (input.queued) {
    if (!UUID_RE.test(input.queued.personId)) throw invalid('That person is not on this tablet.');
    personId = input.queued.personId;
    if (!deviceTime) throw invalid('A saved punch needs the time it was made.');
    // Queued: the device time, corrected by the last skew measured for this tablet.
    at = new Date(deviceTime.getTime() + (device.clockSkewSeconds ?? 0) * 1000);
    if (at.getTime() > now.getTime() + 60_000) at = now;
    if (Math.abs(device.clockSkewSeconds ?? 0) > SKEW_FLAG_SECONDS) flags.push('clock_skew');
    if (now.getTime() - at.getTime() > LONG_OFFLINE_HOURS * 3_600_000) flags.push('long_offline');
  } else throw invalid('Type your PIN first.');

  return withOrg(device.orgId, async () => {
    const [person] = await db
      .select({ id: people.id, pinHash: people.pinHash, status: people.status, endDate: people.endDate })
      .from(people)
      .where(and(eq(people.orgId, device.orgId), eq(people.id, personId!), isNull(people.deletedAt)));
    if (!person) throw invalid('That person is not on this tablet.');
    // The same rule as identify: an ended person does not punch, even inside the 2 minutes their
    // person token still verifies. A punch saved on the tablet is kept when its time is on or
    // before the end date, because that tap really happened (SPEC 6.2); one timed later is refused.
    if (person.status === 'ended') {
      const workedBeforeEnd =
        Boolean(input.queued) &&
        person.endDate !== null &&
        todayInZone(device.timezone, at) <= person.endDate;
      if (!workedBeforeEnd) throw invalid('That person is not on this tablet.');
    }
    const queuedNeedsPin = input.queued
      ? input.queued.via !== 'badge' || device.identifyMode === 'badge_pin'
      : false;
    if (input.queued && queuedNeedsPin) {
      const pin =
        input.queued.pinCipher && input.queued.keyVersion === device.keyVersion
          ? openQueuedPin(device.privateKeyEnc, input.queued.pinCipher)
          : null;
      verified = pin !== null && (await verifyPin(person.pinHash, pin));
    }
    // Offline tablets can still hold yesterday's job list. Always keep the time,
    // but only attach a job still offered at this device's linked site.
    let activeJobs: string[] = [];
    if ((input.kind === 'in' && input.pulseJobId) || input.kind === 'switch') {
      const [site] = await db
        .select({ pulseSiteId: sites.pulseSiteId })
        .from(sites)
        .where(and(eq(sites.orgId, device.orgId), eq(sites.id, device.siteId)));
      const jobs = await readFloorJobs(device.orgId, site?.pulseSiteId ?? null);
      activeJobs = jobs.map((job) => job.id);
    }
    const result: PunchResult = await db.transaction((tx) =>
      recordPunch(tx, device.orgId, {
        personId: person.id,
        siteId: device.siteId,
        kind: input.kind,
        breakKind: input.breakKind ?? null,
        at,
        areaId: input.areaId ?? null,
        pulseJobId: input.pulseJobId,
        activeJobs,
        source: 'kiosk',
        deviceId: device.id,
        clientRef: input.clientRef,
        deviceTime,
        queued: Boolean(input.queued),
        verified,
        flags,
      }),
    );
    if (input.queued)
      await db
        .update(kioskDevices)
        .set({ lastSeenAt: now })
        .where(and(eq(kioskDevices.orgId, device.orgId), eq(kioskDevices.id, device.id)));
    const summary =
      (await rosterOf(db, device, new Date())).find((row) => row.id === person.id) ??
      (await personSummary(db, device, person.id, new Date()));
    if (result.status === 'already') return { status: 'already', person: summary };
    if (result.status === 'refused')
      return {
        status: 'refused',
        reason: result.reason,
        sinceText: result.clock.since ? formatClock(result.clock.since, device.timezone) : null,
        person: summary,
      };
    return {
      status: result.status,
      punchId: result.punch.id,
      at: result.punch.punchedAt.toISOString(),
      atText: formatClock(result.punch.punchedAt, device.timezone),
      person: summary,
      verified: result.punch.verified,
    };
  });
}

/* Photo --------------------------------------------------------------------------------------- */

export async function kioskPhoto(
  token: string,
  input: { readonly clientRef: string; readonly jpegBase64: string },
  permission = 'crew.self.clock',
): Promise<{ readonly saved: boolean }> {
  const device = await requireDevice(token, permission);
  const bytes = Buffer.from(input.jpegBase64, 'base64');
  if (bytes.length === 0 || bytes.length > PHOTO_MAX_BYTES)
    throw invalid('The photo is too large. Try again.');
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw invalid('The photo must be a JPEG.');
  return withOrg(device.orgId, () =>
    db.transaction(async (tx) => {
      const [punch] = await tx
        .select({ id: punches.id, photoId: punches.photoId })
        .from(punches)
        .where(
          and(
            eq(punches.orgId, device.orgId),
            eq(punches.deviceId, device.id),
            eq(punches.clientRef, input.clientRef),
          ),
        );
      if (!punch) return { saved: false };
      if (punch.photoId) return { saved: true };
      const [settingsRow] = await tx
        .execute<{ days: number }>(
          sql`select photo_retention_days as days from crew.settings where org_id = ${device.orgId}`,
        )
        .then((result) => result.rows);
      const days = settingsRow?.days ?? 90;
      const file = await storeDocument(tx, crewFiles(device.orgId), {
        purpose: PHOTO_FILE,
        record: fileOf(PHOTO_FILE, punch.id),
        name: `punch-${punch.id}.jpg`,
        bytes,
        declaredType: 'image/jpeg',
        expiresAt: new Date(Date.now() + days * 86_400_000),
        policy: { maxBytes: PHOTO_MAX_BYTES, types: ['image/jpeg'] },
      }).catch((error: unknown) => {
        if (error instanceof DocumentRefusedError) throw invalid('The photo must be a JPEG.');
        throw error;
      });
      await tx
        .update(punches)
        .set({ photoId: file.id })
        .where(and(eq(punches.orgId, device.orgId), eq(punches.id, punch.id)));
      return { saved: true };
    }),
  );
}
