/**
 * Shares one person's approved Crew day out over the Pulse jobs they clocked onto (docs/crew/SPEC.md
 * 8.2, the "Put Crew job hours on Log work" switch). Pure: no database.
 *
 * Each bucket (regular, overtime, double time, in hundredths of an hour) is shared on its own, in
 * proportion to each job's paid segment minutes over all of the day's paid segment minutes. Minutes
 * on no job, or on a job Pulse does not accept, form one more part: "not on a job", which is never
 * written as a job line. Rounding is largest remainder: every part takes the whole hundredths of its
 * exact share, then the hundredths still left go one each to the parts with the largest leftover
 * fraction (ties: more minutes first, then job id, "not on a job" last). So the parts of a bucket
 * always add up to exactly the approved bucket.
 */

export interface CrewDayToSplit {
  /** Approved hundredths of an hour per bucket. */
  readonly regular100: number;
  readonly overtime100: number;
  readonly doubleTime100: number;
  /** Paid segment minutes of the day, on a job or not. */
  readonly segmentMinutes: number;
  /** Paid segment minutes per accepted job. Jobs left out here count as "not on a job". */
  readonly jobMinutes: readonly { readonly jobId: string; readonly minutes: number }[];
}

export interface CrewJobShare {
  readonly jobId: string;
  /** All hours on the job, in hundredths. */
  readonly hours100: number;
  /** Overtime plus double time on the job, in hundredths (Pulse has one overtime field). */
  readonly overtime100: number;
}

interface Part {
  readonly key: string | null;
  readonly minutes: number;
}

/** Splits `total` hundredths over `parts` by minutes, largest remainder. Answers one integer per part. */
export function shareByMinutes(total: number, parts: readonly Part[]): number[] {
  const base = parts.reduce((sum, part) => sum + part.minutes, 0);
  if (total <= 0 || base <= 0) return parts.map(() => 0);
  const shares = parts.map((part, index) => ({
    index,
    whole: Math.floor((total * part.minutes) / base),
    rest: (total * part.minutes) % base,
    part,
  }));
  let left = total - shares.reduce((sum, share) => sum + share.whole, 0);
  const order = [...shares].sort(
    (a, b) =>
      b.rest - a.rest ||
      b.part.minutes - a.part.minutes ||
      (a.part.key === null ? 1 : 0) - (b.part.key === null ? 1 : 0) ||
      (a.part.key ?? '').localeCompare(b.part.key ?? ''),
  );
  const out = shares.map((share) => share.whole);
  for (const share of order) {
    if (left <= 0) break;
    if (share.part.minutes <= 0) continue;
    out[share.index] = (out[share.index] ?? 0) + 1;
    left -= 1;
  }
  return out;
}

/** The job lines of one approved Crew day. Empty when no accepted job has minutes. */
export function splitCrewDay(day: CrewDayToSplit): CrewJobShare[] {
  const merged = new Map<string, number>();
  for (const item of day.jobMinutes) {
    const minutes = Math.max(0, Math.floor(item.minutes));
    if (minutes > 0) merged.set(item.jobId, (merged.get(item.jobId) ?? 0) + minutes);
  }
  if (merged.size === 0) return [];
  const jobs = [...merged].sort(([a], [b]) => a.localeCompare(b));
  const onJobs = jobs.reduce((sum, [, minutes]) => sum + minutes, 0);
  // Never less than the job minutes, so a short total cannot push a job above the approved hours.
  const notOnJob = Math.max(0, Math.floor(day.segmentMinutes) - onJobs);
  const parts: Part[] = [
    ...jobs.map(([key, minutes]) => ({ key, minutes })),
    { key: null, minutes: notOnJob },
  ];
  const regular = shareByMinutes(Math.max(0, day.regular100), parts);
  const overtime = shareByMinutes(Math.max(0, day.overtime100), parts);
  const doubleTime = shareByMinutes(Math.max(0, day.doubleTime100), parts);
  return jobs
    .map(([jobId], index) => {
      const ot = (overtime[index] ?? 0) + (doubleTime[index] ?? 0);
      return { jobId, hours100: (regular[index] ?? 0) + ot, overtime100: ot };
    })
    .filter((share) => share.hours100 > 0);
}

/** "8.50" to 850. Crew sends hundredths as text. */
export const toHundredths = (hours: string): number => Math.round(Number(hours) * 100);

/** 850 to "8.50". */
export const fromHundredths = (hundredths: number): string => (hundredths / 100).toFixed(2);
