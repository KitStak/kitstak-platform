/**
 * The starting point of flow 10 (SPEC 13 item 10, e2e/time-off.spec.ts), kept apart from the seeded
 * story. The phone clock test person (9909, linked to the e2e.clock login) gets two published shifts at
 * MLT1: yesterday and today (site time). They are written the way a publish writes them: the working
 * rows and the copy people were sent, in the same values. Nobody punches, so yesterday is a no call
 * no show once the day rollover works it (`db:rollover`, the same work the nightly tick does).
 * Everything the flow makes for this person (shifts, time off, balance rows, attendance events) is
 * removed before and after; the rollover mark of MLT1 is put back as it was.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Client } from 'pg';
import { CREW_DIR, e2eDbEnv, ORG_SLUG, SITE_CODE } from './env';
import { PHONE, withDb } from './db';

/** Marks the rows this flow makes, so cleanup never touches the seeded schedule. */
const NOTE = 'e2e flow 10: time off over a published shift';

export interface TimeOffStory {
  readonly orgId: string;
  readonly siteId: string;
  readonly siteName: string;
  readonly personId: string;
  readonly personName: string;
  readonly yesterday: string;
  readonly today: string;
  /** The schedule week (site week start) that holds today. */
  readonly weekStart: string;
  readonly ptoName: string;
  readonly lastRollover: string | null;
}

async function basics(client: Client): Promise<Omit<TimeOffStory, 'ptoName'>> {
  const { rows } = await client.query<{
    org_id: string;
    site_id: string;
    site_name: string;
    person_id: string;
    person_name: string;
    yesterday: string;
    today: string;
    week_start: string;
    last: string | null;
  }>(
    `select o.id as org_id, s.id as site_id, s.name as site_name, p.id as person_id, p.first_name || ' ' || p.last_name as person_name,
            ((now() at time zone s.timezone)::date - 1)::text as yesterday, (now() at time zone s.timezone)::date::text as today,
            ((now() at time zone s.timezone)::date - ((extract(dow from (now() at time zone s.timezone))::int - s.week_start + 7) % 7))::text as week_start,
            s.last_rollover_date::text as last
       from core.organization o
       join crew.sites s on s.org_id = o.id and upper(s.code) = $2 and s.deleted_at is null
       join crew.people p on p.org_id = o.id and p.number = $3 and p.deleted_at is null and p.user_id is not null
      where o.slug = $1`,
    [ORG_SLUG, SITE_CODE, PHONE.number],
  );
  const row = rows[0];
  if (!row)
    throw new Error(
      `No linked test person ${PHONE.number} at ${SITE_CODE}. The global setup makes it; is the seed loaded?`,
    );
  return {
    orgId: row.org_id,
    siteId: row.site_id,
    siteName: row.site_name,
    personId: row.person_id,
    personName: row.person_name,
    yesterday: row.yesterday,
    today: row.today,
    weekStart: row.week_start,
    lastRollover: row.last,
  };
}

/** Removes everything the flow made for the test person. */
async function clear(client: Client, orgId: string, personId: string): Promise<void> {
  const mine = `select id from crew.shifts where org_id = $1 and note = $2`;
  await client.query(`delete from crew.published_assignments where org_id = $1 and shift_id in (${mine})`, [
    orgId,
    NOTE,
  ]);
  await client.query(`delete from crew.published_shifts where org_id = $1 and shift_id in (${mine})`, [
    orgId,
    NOTE,
  ]);
  await client.query(`delete from crew.shift_assignments where org_id = $1 and shift_id in (${mine})`, [
    orgId,
    NOTE,
  ]);
  await client.query(`delete from crew.shifts where org_id = $1 and note = $2`, [orgId, NOTE]);
  await client.query(`delete from crew.time_off_ledger where org_id = $1 and person_id = $2`, [
    orgId,
    personId,
  ]);
  await client.query(`delete from crew.time_off_requests where org_id = $1 and person_id = $2`, [
    orgId,
    personId,
  ]);
  await client.query(`delete from crew.attendance_events where org_id = $1 and person_id = $2`, [
    orgId,
    personId,
  ]);
  // Approved time off writes its hours onto the time card days; the clock flows start from none.
  await client.query(`delete from crew.time_segments where org_id = $1 and person_id = $2`, [
    orgId,
    personId,
  ]);
  await client.query(`delete from crew.time_days where org_id = $1 and person_id = $2`, [orgId, personId]);
}

/** One shift for the test person, written to the working week and to the copy people were sent. */
async function publishedShift(
  client: Client,
  story: Omit<TimeOffStory, 'ptoName'>,
  workDate: string,
  start: string,
  end: string,
): Promise<void> {
  const weekStart = await client.query<{ week_start: string }>(
    `select ($1::date - ((extract(dow from $1::date)::int - s.week_start + 7) % 7))::text as week_start from crew.sites s where s.id = $2`,
    [workDate, story.siteId],
  );
  const week = weekStart.rows[0]!.week_start;
  await client.query(
    `insert into crew.schedule_weeks (org_id, site_id, week_start, status, published_at, publish_count) values ($1, $2, $3, 'published', now(), 1) on conflict do nothing`,
    [story.orgId, story.siteId, week],
  );
  const made = await client.query<{ id: string }>(
    `insert into crew.shifts (org_id, site_id, week_start, work_date, start_at, end_at, unpaid_break_minutes, headcount, status, note)
     select $1, s.id, $3, $4::date, ($4::date + $5::time) at time zone s.timezone, ($4::date + $6::time) at time zone s.timezone, 30, 1, 'active', $7
       from crew.sites s where s.id = $2
     returning id`,
    [story.orgId, story.siteId, week, workDate, start, end, NOTE],
  );
  const shiftId = made.rows[0]!.id;
  await client.query(
    `insert into crew.shift_assignments (org_id, shift_id, person_id, override_reason) values ($1, $2, $3, $4)`,
    [story.orgId, shiftId, story.personId, NOTE],
  );
  await client.query(
    `insert into crew.published_shifts (org_id, shift_id, site_id, week_start, area_id, template_id, work_date, start_at, end_at, unpaid_break_minutes, headcount, lead_person_id, status)
     select org_id, id, site_id, week_start, area_id, template_id, work_date, start_at, end_at, unpaid_break_minutes, headcount, lead_person_id, status from crew.shifts where id = $1`,
    [shiftId],
  );
  await client.query(
    `insert into crew.published_assignments (org_id, shift_id, person_id) values ($1, $2, $3)`,
    [story.orgId, shiftId, story.personId],
  );
}

/**
 * Sets the story up from scratch: yesterday 8:00 AM to 4:30 PM and today 2:00 PM to 10:30 PM, both
 * sent, a 40 hour PTO balance, and the rollover run again from yesterday, so the no call no show for
 * yesterday is on record before anyone asks for time off.
 */
export async function arrangeTimeOffStory(): Promise<TimeOffStory> {
  const story = await withDb(async (client) => {
    const found = await basics(client);
    await clear(client, found.orgId, found.personId);
    await publishedShift(client, found, found.yesterday, '08:00', '16:30');
    await publishedShift(client, found, found.today, '14:00', '22:30');
    const pto = await client.query<{ id: string; name: string }>(
      `select id, name from crew.time_off_types where org_id = $1 and upper(code) = 'PTO' and deleted_at is null`,
      [found.orgId],
    );
    if (!pto.rows[0]) throw new Error('The org has no PTO time off type. Run pnpm -F kitstak-crew db:seed.');
    await client.query(
      `insert into crew.time_off_ledger (org_id, person_id, type_id, entry_date, minutes, reason, note) values ($1, $2, $3, $4, 2400, 'set', $5)`,
      [found.orgId, found.personId, pto.rows[0].id, found.yesterday, NOTE],
    );
    return { ...found, ptoName: pto.rows[0].name };
  });
  runRollover(story.yesterday);
  return story;
}

/** Puts things back: the flow's rows are removed and the MLT1 rollover mark is what it was. */
export async function clearTimeOffStory(story: TimeOffStory): Promise<void> {
  await withDb(async (client) => {
    await clear(client, story.orgId, story.personId);
    await client.query(
      `update crew.sites set last_rollover_date = greatest(last_rollover_date, $2::date) where id = $1`,
      [story.siteId, story.lastRollover],
    );
  });
}

/** The live (not deleted) attendance events of the test person on a day. */
export async function liveEventsOn(
  story: TimeOffStory,
  workDate: string,
): Promise<{ readonly kind: string; readonly source: string }[]> {
  return withDb(async (client) => {
    const { rows } = await client.query<{ kind: string; source: string }>(
      `select kind, source from crew.attendance_events where org_id = $1 and person_id = $2 and work_date = $3 and deleted_at is null order by kind`,
      [story.orgId, story.personId, workDate],
    );
    return rows;
  });
}

/** Runs the MLT1 day rollover now from a date (`pnpm -F kitstak-crew db:rollover`). */
export function runRollover(from: string): { readonly added: number; readonly removed: number } {
  const tsx = createRequire(path.join(CREW_DIR, 'package.json')).resolve('tsx/cli');
  const result = spawnSync(
    process.execPath,
    [
      tsx,
      '--conditions=react-server',
      'src/server/db/seed/rollover.ts',
      `--site=${SITE_CODE}`,
      `--from=${from}`,
    ],
    {
      cwd: CREW_DIR,
      encoding: 'utf8',
      timeout: 120_000,
      env: e2eDbEnv(),
    },
  );
  if (result.status !== 0)
    throw new Error(
      `db:rollover failed: ${(result.stderr || result.stdout || String(result.error)).slice(-1500)}`,
    );
  const last = result.stdout.trim().split('\n').pop() ?? '{}';
  return JSON.parse(last) as { added: number; removed: number };
}
