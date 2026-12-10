/**
 * Phase 3 seed (docs/crew/SPEC.md section 10, org `kitstak`): one time clock per site with a known
 * local dev link, the phone clock fence at MLT1, and punches for every published shift from the
 * start of last week up to now, through the real punch path (`recordPunch`), so time cards, the
 * today board and Home show real facts. The story it leaves:
 *   - last week: three people stayed until 4:00 PM every day, so they have overtime;
 *   - last Wednesday at MLT1: one person forgot to clock out, so MLT1 last week waits for a fix and approval;
 *   - yesterday: one person forgot to clock out (Needs a fix: no clock out);
 *   - two days ago: one person never ended their meal break (Needs a fix: break with no end);
 *   - today: the first shift is in on time (two on a meal break around 10:00), two people come in late (11 and 23
 *     minutes, so before then they show as "not here yet"), and one called in sick before the shift (called out).
 *   - the attendance story at MLT1 (attendance-story.ts): on the latest past days with shifts, three people come
 *     in late (17, 12 and 9 minutes), one leaves 45 minutes early, one never comes, and one stays home on time
 *     off that Phase 5 approves. Nobody else is late past the 5 minute grace. Phase 5's rollover finds the events.
 * Idempotent: every seeded punch has a fixed client_ref, so a second run stores nothing new. Run again on a
 * later day or hour (`db:demo-day`, or the dev server's demo day timer) it tops the story up to now: yesterday's
 * open shifts get their clock outs (except the story's one forgotten clock out) and today's floor fills in.
 * `topUpFrom` limits the punch writing to days from that date (the story itself is still read from two weeks).
 * Local dev only: the time clock links are derived from the org id and printed.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import { and, asc, eq, gte, isNull, lte } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  attendanceEvents,
  kioskDevices,
  people,
  publishedAssignments,
  publishedShifts,
  sites,
} from '@/server/db/schema';
import { inTx, todayInZone, type DomainContext } from '@/server/domain/_shared';
import { newKioskKeyPair } from '@/server/domain/kiosk-keys';
import { markCalledOut } from '@/server/domain/attendance';
import { recordPunch } from '@/server/domain/punches';
import { addDays } from '@/lib/dates';
import { weekStartOf } from '@/lib/time/zone';
import { attendanceStory, storyFor } from './attendance-story';

export interface Phase3Summary {
  readonly devices: number;
  readonly punches: number;
  readonly kioskLinks: readonly string[];
}

/** A stable local dev token per site (never used in production: the seed refuses to run there). */
export function seedKioskToken(orgId: string, siteCode: string): string {
  return createHash('sha256')
    .update(`kitstak-crew-seed-kiosk:${orgId}:${siteCode}`)
    .digest('base64url')
    .slice(0, 43);
}

/** The time clock at the door of a seeded site, with a link that stays the same between runs. */
export async function ensureSeedKiosk(
  ctx: DomainContext,
  site: { readonly id: string; readonly code: string },
  now: Date,
): Promise<{ readonly deviceId: string; readonly token: string }> {
  const token = seedKioskToken(ctx.orgId, site.code);
  const hash = createHash('sha256').update(token).digest('hex');
  const deviceId = await inTx(async (tx) => {
    const [found] = await tx
      .select({ id: kioskDevices.id })
      .from(kioskDevices)
      .where(
        and(
          eq(kioskDevices.orgId, ctx.orgId),
          eq(kioskDevices.siteId, site.id),
          eq(kioskDevices.name, 'Front door'),
        ),
      );
    if (found) {
      await tx
        .update(kioskDevices)
        .set({ tokenHash: hash, tokenPrefix: token.slice(0, 6), revokedAt: null, deletedAt: null })
        .where(and(eq(kioskDevices.orgId, ctx.orgId), eq(kioskDevices.id, found.id)));
      return found.id;
    }
    const keys = newKioskKeyPair();
    const [made] = await tx
      .insert(kioskDevices)
      .values({
        orgId: ctx.orgId,
        siteId: site.id,
        name: 'Front door',
        tokenHash: hash,
        tokenPrefix: token.slice(0, 6),
        identifyMode: 'number_pin',
        defaultLanguage: 'en',
        idleSeconds: 20,
        publicKey: keys.publicKey,
        privateKeyEnc: keys.privateKeyEnc,
        createdBy: ctx.userId,
        lastSeenAt: now,
        clockSkewSeconds: 1,
      })
      .returning({ id: kioskDevices.id });
    return made!.id;
  });
  return { deviceId, token };
}

const MINUTE = 60_000;

/** Small fixed jitter, the same on every run. */
const jitter = (a: number, b: number, spread: number, shift = 0) =>
  (((a * 7 + b * 3) % spread) - Math.floor(spread / 2) + shift) * MINUTE;

/** Today's floor: who comes in late (by position in the site's crew) and how late, and who called in sick. */
export const TODAY_LATE: Readonly<Record<number, number>> = { 7: 11, 17: 23 };
export const TODAY_SICK = 5;
const SICK_NOTE = 'Called the lead at 5:40 AM. Sick with the flu, back tomorrow.';

/** The person who called in sick today, marked through the real path once (it tells the supervisors). */
async function callInSick(ctx: DomainContext, personId: string, workDate: string): Promise<void> {
  const [has] = await db
    .select({ id: attendanceEvents.id })
    .from(attendanceEvents)
    .where(
      and(
        eq(attendanceEvents.orgId, ctx.orgId),
        eq(attendanceEvents.personId, personId),
        eq(attendanceEvents.workDate, workDate),
        eq(attendanceEvents.kind, 'called_out'),
        isNull(attendanceEvents.deletedAt),
      ),
    )
    .limit(1);
  if (has) return;
  await markCalledOut(ctx, { personId, workDate, note: SICK_NOTE });
}

export const seedPhase3 = scoped(async function seedPhase3(
  ctx: DomainContext,
  options: { readonly appUrl?: string; readonly topUpFrom?: string } = {},
): Promise<Phase3Summary> {
  if (process.env.NODE_ENV === 'production') throw new Error('The Crew seed never runs in production.');
  const siteRows = await db
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), eq(sites.isSample, false)))
    .orderBy(asc(sites.code));
  const links: string[] = [];
  let devices = 0;
  let saved = 0;
  const now = new Date();
  for (const site of siteRows.filter((row) => ['MLT1', 'KS2'].includes(row.code.toUpperCase()))) {
    const { deviceId, token } = await ensureSeedKiosk(ctx, site, now);
    devices += 1;
    links.push(
      `${site.code}: ${(options.appUrl ?? 'http://localhost:3800').replace(/\/+$/, '')}/kiosk/t/${token}`,
    );
    if (site.code.toUpperCase() === 'MLT1' && site.geoLat === null) {
      // A fence pin for the phone clock (a made up spot): 150 meters.
      await db
        .update(sites)
        .set({ geoLat: '40.712800', geoLng: '-74.006000', fenceRadiusM: 150 })
        .where(and(eq(sites.orgId, ctx.orgId), eq(sites.id, site.id)));
    }

    const today = todayInZone(site.timezone, now);
    const from = addDays(weekStartOf(today, site.weekStart), -7);
    const rows = await db
      .select({
        personId: publishedAssignments.personId,
        number: people.number,
        workDate: publishedShifts.workDate,
        startAt: publishedShifts.startAt,
        endAt: publishedShifts.endAt,
        areaId: publishedShifts.areaId,
      })
      .from(publishedAssignments)
      .innerJoin(
        publishedShifts,
        and(
          eq(publishedShifts.orgId, publishedAssignments.orgId),
          eq(publishedShifts.shiftId, publishedAssignments.shiftId),
        ),
      )
      .innerJoin(
        people,
        and(eq(people.orgId, publishedAssignments.orgId), eq(people.id, publishedAssignments.personId)),
      )
      .where(
        and(
          eq(publishedAssignments.orgId, ctx.orgId),
          eq(publishedShifts.siteId, site.id),
          eq(publishedShifts.status, 'active'),
          gte(publishedShifts.workDate, from),
          lte(publishedShifts.workDate, today),
          isNull(people.deletedAt),
        ),
      )
      .orderBy(asc(people.number), asc(publishedShifts.startAt));
    const order = [...new Set(rows.map((row) => row.personId))];
    const outRows = await db
      .select({ personId: attendanceEvents.personId, workDate: attendanceEvents.workDate })
      .from(attendanceEvents)
      .where(
        and(
          eq(attendanceEvents.orgId, ctx.orgId),
          eq(attendanceEvents.siteId, site.id),
          eq(attendanceEvents.kind, 'called_out'),
          gte(attendanceEvents.workDate, from),
          isNull(attendanceEvents.deletedAt),
          isNull(attendanceEvents.voidedAt),
        ),
      );
    const calledOut = new Set(outRows.map((row) => `${row.personId}|${row.workDate}`));
    const story = site.code.toUpperCase() === 'MLT1' ? attendanceStory(rows, today) : [];
    // The meal that never ended: the person's last shift at least two days ago.
    const breakDayOf = (personId: string) =>
      rows
        .filter((entry) => entry.personId === personId && entry.workDate <= addDays(today, -2))
        .map((entry) => entry.workDate)
        .sort()
        .at(-1) ?? null;
    for (const row of rows) {
      const i = order.indexOf(row.personId);
      const day = Math.round(
        (Date.parse(`${row.workDate}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
      );
      const isToday = row.workDate === today;
      const daysAgo = Math.round(
        (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${row.workDate}T00:00:00Z`)) / 86_400_000,
      );
      const lastWeek = day < 7;
      if (options.topUpFrom && row.workDate < options.topUpFrom) continue;
      const lateTodayMinutes = isToday ? (TODAY_LATE[i] ?? null) : null;
      if (isToday && i === TODAY_SICK && site.code.toUpperCase() === 'MLT1') {
        if (now.getTime() > row.startAt.getTime() - 60 * MINUTE)
          await callInSick(ctx, row.personId, row.workDate);
        continue;
      }
      // Whoever called out of a day stays home that day, also when a later run tops the story up.
      if (calledOut.has(`${row.personId}|${row.workDate}`)) continue;
      // The person who forgot to clock out yesterday is still open on the board today: a supervisor fixes it first.
      if (isToday && i === 2) continue;
      const pick = storyFor(story, row.personId, row.workDate);
      if (pick?.role === 'no_show' || pick?.role === 'time_off') continue; // Never came, or home on time off.
      const start = row.startAt.getTime();
      const end = row.endAt.getTime();
      const inAt =
        pick?.role === 'late'
          ? start + pick.minutes * MINUTE + 20_000
          : lateTodayMinutes !== null
            ? start + lateTodayMinutes * MINUTE + 20_000
            : start + jitter(i, day, 9, -2);
      const mealAt = start + 4 * 60 * MINUTE + jitter(i, day, 11);
      const mealMinutes = i % 13 === 4 ? 25 : 30;
      const stayLate = lastWeek && i < 3;
      const outAt =
        pick?.role === 'early_out'
          ? end - pick.minutes * MINUTE
          : (stayLate ? end + 90 * MINUTE : end) + jitter(i + 3, day, 7);
      // Last Wednesday at MLT1 the seventh person forgot to clock out: the fix a supervisor makes before approving that week.
      const forgotLastWeek =
        site.code.toUpperCase() === 'MLT1' && i === 6 && row.workDate === addDays(from, 3);
      const forgotOut = (daysAgo === 1 && i === 2) || forgotLastWeek;
      const noBreakEnd = i === 9 && row.workDate === breakDayOf(row.personId);
      const plan: { kind: 'in' | 'out' | 'break_start' | 'break_end'; at: number; breakKind?: 'meal' }[] = [
        { kind: 'in', at: inAt },
        { kind: 'break_start', at: mealAt, breakKind: 'meal' },
        ...(noBreakEnd ? [] : [{ kind: 'break_end' as const, at: mealAt + mealMinutes * MINUTE }]),
        ...(forgotOut ? [] : [{ kind: 'out' as const, at: outAt }]),
      ];
      for (const step of plan) {
        if (step.at > now.getTime()) break;
        const result = await db.transaction((tx) =>
          recordPunch(tx, ctx.orgId, {
            personId: row.personId,
            siteId: site.id,
            kind: step.kind,
            breakKind: step.breakKind ?? null,
            at: new Date(step.at),
            areaId: step.kind === 'in' ? row.areaId : null,
            source: 'kiosk',
            deviceId,
            clientRef: `seed-${row.number}-${row.workDate}-${step.kind}`.slice(0, 80),
            deviceTime: new Date(step.at),
            // The clock out after a meal that never ended came in out of order (stored and flagged, as a tablet would).
            queued: noBreakEnd && step.kind === 'out',
          }),
        );
        if (result.status === 'saved') saved += 1;
      }
    }
  }
  return { devices, punches: saved, kioskLinks: links };
});
