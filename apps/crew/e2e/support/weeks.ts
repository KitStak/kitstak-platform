/**
 * The seeded weeks the approve and export flows (SPEC 13 items 7 and 8) start from, read from the local
 * database, and the reset that puts them back. The Phase 4 seed leaves, for org `kitstak`:
 *   - MLT1 last week waiting for approval, with one forgotten clock out (last Wednesday, Phase 3);
 *   - KS2 last week approved and sent to payroll once.
 * Flow 7 approves and reopens MLT1; the snapshot restore before each test (support/test.ts) puts it back.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Client } from 'pg';
import { CREW_DIR, e2eDbEnv, ORG_SLUG } from './env';
import { withDb } from './db';

export interface SiteWeek {
  readonly siteId: string;
  readonly siteName: string;
  readonly code: string;
  readonly weekStart: string;
}

export interface MissingOut extends SiteWeek {
  readonly personId: string;
  readonly personName: string;
  readonly workDate: string;
}

const iso = (date: Date) => date.toISOString().slice(0, 10);

/** The start of last week on the site's clock (`week_start` 0 = Sunday). */
function lastWeekStart(timezone: string, weekStartDay: number, now = new Date()): string {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const day = new Date(`${today}T12:00:00Z`);
  const back = (day.getUTCDay() - weekStartDay + 7) % 7;
  day.setUTCDate(day.getUTCDate() - back - 7);
  return iso(day);
}

async function siteWeek(client: Client, code: string): Promise<SiteWeek> {
  const { rows } = await client.query<{ id: string; name: string; timezone: string; week_start: number }>(
    `select s.id, s.name, s.timezone, s.week_start from crew.sites s join core.organization o on o.id = s.org_id
      where o.slug = $1 and upper(s.code) = $2 and s.deleted_at is null`,
    [ORG_SLUG, code],
  );
  const site = rows[0];
  if (!site) throw new Error(`No site ${code} in ${ORG_SLUG}. Run pnpm -F kitstak-crew db:seed.`);
  return {
    siteId: site.id,
    siteName: site.name,
    code,
    weekStart: lastWeekStart(site.timezone, site.week_start),
  };
}

export const lastWeekAt = (code: 'MLT1' | 'KS2'): Promise<SiteWeek> =>
  withDb((client) => siteWeek(client, code));

/** The seeded waiting week at MLT1 with its forgotten clock out, or null when a run already changed it. */
async function findWaiting(): Promise<MissingOut | null> {
  return withDb(async (client) => {
    const week = await siteWeek(client, 'MLT1');
    const approval = await client.query(
      `select 1 from crew.week_approvals where site_id = $1 and week_start = $2`,
      [week.siteId, week.weekStart],
    );
    if (approval.rows.length > 0) return null;
    const { rows } = await client.query<{
      person_id: string;
      name: string;
      work_date: string;
      edits: number;
    }>(
      `select d.person_id, p.first_name || ' ' || p.last_name as name, d.work_date::text as work_date,
              (select count(*)::int from crew.punch_edits e where e.org_id = d.org_id and e.person_id = d.person_id and e.work_date = d.work_date) as edits
         from crew.time_days d join crew.people p on p.org_id = d.org_id and p.id = d.person_id
        where d.site_id = $1 and d.week_start = $2 and 'missing_out' = any(d.exceptions)
        order by d.work_date`,
      [week.siteId, week.weekStart],
    );
    const row = rows.find((entry) => entry.edits === 0);
    return row ? { ...week, personId: row.person_id, personName: row.name, workDate: row.work_date } : null;
  });
}

/** How many times the seed runs before setup fails: on Windows it sometimes dies with 0xC0000409 and nothing on stderr. */
const SEED_TRIES = 2;

/**
 * Runs the Crew seed with `--reset-clock` (the clock story again, from scratch, with today's dates) on
 * the e2e database. Global setup runs it once a day (support/test.ts puts its rows back before each test).
 */
export function reseedClock(extra: readonly string[] = []): void {
  const tsx = createRequire(path.join(CREW_DIR, 'package.json')).resolve('tsx/cli');
  let last = '';
  for (let attempt = 1; attempt <= SEED_TRIES; attempt += 1) {
    const result = spawnSync(
      process.execPath,
      [tsx, '--conditions=react-server', 'src/server/db/seed/index.ts', '--reset-clock', ...extra],
      {
        cwd: CREW_DIR,
        encoding: 'utf8',
        timeout: 400_000,
        env: e2eDbEnv(),
      },
    );
    if (result.status === 0) return;
    const status =
      typeof result.status === 'number'
        ? `exit status ${result.status} (0x${(result.status >>> 0).toString(16).toUpperCase()})`
        : String(result.error ?? result.signal);
    last = `${status}
stderr:
${(result.stderr ?? '').slice(-1500)}
stdout:
${(result.stdout ?? '').slice(-1500)}`;
    process.stderr.write(`db:seed --reset-clock: try ${attempt} of ${SEED_TRIES} failed: ${last}
`);
  }
  throw new Error(`db:seed --reset-clock failed ${SEED_TRIES} times. Last output:
${last}`);
}

/** The waiting MLT1 week with a forgotten clock out. The snapshot always holds it (global setup). */
export async function ensureWaitingWeek(): Promise<MissingOut> {
  const found = await findWaiting();
  if (!found)
    throw new Error(
      'MLT1 last week has no forgotten clock out to fix in the seed snapshot. Run again with E2E_RESEED=1.',
    );
  return found;
}

export interface ClockTime {
  /** `HH:MM`, what the time box takes. */
  readonly value: string;
  /** `2:30 PM`, what the time card shows. */
  readonly text: string;
}

const clockOf = (minutes: number): ClockTime => {
  const hour = Math.floor(minutes / 60) % 24;
  const minute = minutes % 60;
  return {
    value: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    text: `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`,
  };
};

/** The end of the person's published shift that day on the site clock, and `later` minutes after it. */
export async function shiftEnd(person: MissingOut, later = 0): Promise<ClockTime> {
  return withDb(async (client) => {
    const { rows } = await client.query<{ minutes: number }>(
      `select (extract(hour from ps.end_at at time zone s.timezone) * 60 + extract(minute from ps.end_at at time zone s.timezone))::int as minutes
         from crew.published_assignments a
         join crew.published_shifts ps on ps.org_id = a.org_id and ps.shift_id = a.shift_id
         join crew.sites s on s.org_id = ps.org_id and s.id = ps.site_id
        where a.person_id = $1 and ps.work_date = $2 and ps.status = 'active'
        order by ps.end_at desc limit 1`,
      [person.personId, person.workDate],
    );
    if (!rows[0]) throw new Error(`${person.personName} has no shift on ${person.workDate}.`);
    // Stay on the same day (a night shift ending after midnight is not part of the seeded story).
    return clockOf(Math.min(rows[0].minutes + later, 23 * 60 + 55));
  });
}

/** The login's display name, as the time card history and the approval stamp show it. */
export async function userName(email: string): Promise<string> {
  return withDb(async (client) => {
    const { rows } = await client.query<{ name: string }>(`select name from core."user" where email = $1`, [
      email,
    ]);
    if (!rows[0]) throw new Error(`No login ${email}. Run the seeds first.`);
    return rows[0].name;
  });
}

/** Hours text like "1370.13" (or "1,370.13") as hundredths of an hour. */
export function hundredths(text: string): number {
  const match = /-?[\d,]+\.\d{2}/.exec(text);
  if (!match) throw new Error(`No hours in "${text}"`);
  return Math.round(Number(match[0].replace(/,/g, '')) * 100);
}

/** A small CSV reader (quoted cells, doubled quotes, CRLF), enough for the payroll files. */
export function parseCsv(text: string): {
  readonly header: readonly string[];
  readonly rows: readonly Record<string, string>[];
} {
  const records: string[][] = [];
  let cell = '';
  let row: string[] = [];
  let quoted = false;
  const body = text.replace(/^﻿/, '');
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && body[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((value) => value !== '')) records.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    records.push(row);
  }
  const [header = [], ...data] = records;
  return {
    header,
    rows: data.map((values) => Object.fromEntries(header.map((name, index) => [name, values[index] ?? '']))),
  };
}
