import { needsALook, type ProgramHealth } from '@/lib/program-types';

/**
 * How many programs need you on Home. With the program list loaded it uses the same rule as the
 * Programs page (its health dot, from the program's alerts), so Home and Programs agree (F-10).
 * Without it (programs off, or the list still loading) it falls back to the program jobs' stats.
 */
export function programsNeedingYou(
  programs: readonly { readonly health: ProgramHealth }[] | undefined,
  fromJobStats: number,
): number {
  if (programs === undefined) return Math.max(0, fromJobStats);
  return programs.filter((row) => needsALook(row.health)).length;
}

/**
 * The words under the two line answer on Home. They agree with the alerts: Home never says that
 * nothing needs you while an alert is open.
 */
export interface HomeAttentionInput {
  readonly losing: number;
  readonly atRisk: number;
  readonly headsUp: number;
  readonly noData: number;
  readonly openAlerts: number;
  /**
   * Program jobs losing money or at risk. They live under Programs, so they are not in the jobs
   * count, but Home must still say so (F-10). Leave out or 0 when programs are not shown apart.
   */
  readonly programsAtRisk?: number;
  /** Rows under "Things to fix". */
  readonly fixes: number;
  /** Paid hours nobody logged, for the days shown. */
  readonly missingHours: number;
  /** Money earned and not billed yet. Null when money is hidden. */
  readonly notBilledCents: number | null;
}

export interface HomeAttentionWords {
  /** "3 jobs need you.": the jobs in the list below it (losing money, at risk or not enough data). Null with none. */
  readonly jobs: string | null;
  /** "1 program is losing money or at risk.": program jobs, which live under Programs. Null with none. */
  readonly programs: string | null;
  /** "1 alert is open.", the one place on Home that counts the alerts. Null with none open. */
  readonly alerts: string | null;
  /** The line when no job needs you, or null when one does. */
  readonly calm: string | null;
  /** True when nothing on the page is waiting for anyone: the line gets its check mark. */
  readonly allClear: boolean;
}

export function homeAttention(input: HomeAttentionInput): HomeAttentionWords {
  const needYou = input.losing + input.atRisk + input.noData;
  const programs = Math.max(0, input.programsAtRisk ?? 0);
  const waiting = [
    needYou,
    programs,
    input.headsUp,
    input.openAlerts,
    input.fixes,
    input.missingHours,
    input.notBilledCents ?? 0,
  ];
  const allClear = waiting.every((count) => count <= 0);
  const calm = allClear ? 'No job needs you right now.' : 'No job is losing money or at risk.';
  return {
    jobs: needYou > 0 ? `${needYou} ${needYou === 1 ? 'job needs' : 'jobs need'} you.` : null,
    programs:
      programs > 0
        ? `${programs} ${programs === 1 ? 'program is' : 'programs are'} losing money or at risk.`
        : null,
    alerts:
      input.openAlerts > 0
        ? `${input.openAlerts} ${input.openAlerts === 1 ? 'alert is' : 'alerts are'} open.`
        : null,
    // A program job losing money is a job losing money: never say none is while one is.
    calm: needYou > 0 || programs > 0 ? null : calm,
    allClear,
  };
}

const WHEN_LISTED =
  'Jobs show up here when they are losing money, far under your target margin or missing data.';

/** The empty "Jobs that need you" list, in words that agree with the alerts and the heads ups. */
export function homeEmptyJobs(input: {
  readonly headsUp: number;
  readonly openAlerts: number;
  readonly programsAtRisk?: number;
}): { readonly title: string; readonly detail: string } {
  if ((input.programsAtRisk ?? 0) > 0)
    return {
      title: 'No job here, but a program needs you',
      detail: `Program jobs are under Programs, not here. See Programs this month. ${WHEN_LISTED}`,
    };
  if (input.openAlerts > 0)
    return {
      title: 'Nothing here, but look at your alerts',
      detail: `An alert rule can ask for more than your target margin does. ${WHEN_LISTED}`,
    };
  if (input.headsUp > 0)
    return {
      title: 'No job is in trouble',
      detail: `Some jobs have a heads up. They are under All open jobs. ${WHEN_LISTED}`,
    };
  return { title: 'Every open job is on track', detail: WHEN_LISTED };
}
