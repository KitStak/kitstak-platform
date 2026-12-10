/**
 * The month end close (docs/ledger/SPEC.md 4.11), pure: which month closes next, which month may
 * reopen, and whether a checklist is clear. Months are `YYYY-MM` strings. Months close in order and
 * only the latest closed month reopens, so the closed months are always one unbroken run from the
 * first month with books. A month closes only after it has ended.
 *
 * A step is `done`, `blocked`, `warning` or `na`. Blocked steps must clear. A warning clears when
 * the closer ticks "I checked this" (stored with their name). Custom close tasks clear when ticked
 * done. The accrual step is blocked until it is reviewed.
 */

export type StepStatus = 'done' | 'blocked' | 'warning' | 'na';

export const CLOSE_STEP_KEYS = [
  'bank_matched',
  'invoices_sent',
  'bills_entered',
  'expenses_done',
  'wms_billed',
  'pulse_checks',
  'accrual',
  'payroll_booked',
  'sync_clear',
] as const;
export type CloseStepKey = (typeof CLOSE_STEP_KEYS)[number];

export interface Tick {
  readonly by: string | null;
  readonly name: string;
  readonly at: string;
}

export interface StepState {
  readonly key: CloseStepKey;
  readonly status: StepStatus;
  readonly ticked: Tick | null;
}

export interface TaskState {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
}

/** True when a step lets the month close. */
export function stepClear(step: Pick<StepState, 'status' | 'ticked'>): boolean {
  if (step.status === 'done' || step.status === 'na') return true;
  if (step.status === 'warning') return step.ticked !== null;
  return false;
}

export interface Readiness {
  readonly ready: boolean;
  readonly clear: number;
  readonly total: number;
  /** Keys of the steps still in the way, in checklist order. */
  readonly waitingSteps: readonly CloseStepKey[];
  readonly waitingTasks: readonly string[];
}

export function readiness(steps: readonly StepState[], tasks: readonly TaskState[]): Readiness {
  const waitingSteps = steps.filter((step) => !stepClear(step)).map((step) => step.key);
  const waitingTasks = tasks.filter((task) => !task.done).map((task) => task.id);
  const counted = steps.filter((step) => step.status !== 'na');
  const total = counted.length + tasks.length;
  const clear = counted.filter(stepClear).length + tasks.filter((task) => task.done).length;
  return {
    ready: waitingSteps.length === 0 && waitingTasks.length === 0,
    clear,
    total,
    waitingSteps,
    waitingTasks,
  };
}

/* ------------------------------------------------------------------ months */

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isMonth(value: unknown): value is string {
  return typeof value === 'string' && MONTH_RE.test(value);
}

/** `month` moved by `n` months. */
export function addMonths(month: string, n: number): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1 + n;
  const y = year + Math.floor(index / 12);
  const m = ((index % 12) + 12) % 12;
  return `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** Every month from `from` to `to`, both included, oldest first. Empty when `from` is after `to`. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let month = from; month <= to && out.length < 1200; month = addMonths(month, 1)) out.push(month);
  return out;
}

export type MonthState = 'closed' | 'next' | 'waiting' | 'in_progress' | 'future';

export interface MonthFacts {
  /** The first month with books (the earliest entry or document), or null when there are none. */
  readonly firstMonth: string | null;
  readonly closed: ReadonlySet<string>;
  /** Today's month in the org's time zone. */
  readonly currentMonth: string;
}

/** The month that closes next: the first month from the first month with books that is not closed, if it has ended. */
export function nextToClose(facts: MonthFacts): string | null {
  const latest = latestClosed(facts.closed);
  const start = latest ? addMonths(latest, 1) : facts.firstMonth;
  if (!start) return null;
  return start < facts.currentMonth ? start : null;
}

/** The latest closed month: the only one that may reopen. */
export function latestClosed(closed: ReadonlySet<string>): string | null {
  let latest: string | null = null;
  for (const month of closed) if (!latest || month > latest) latest = month;
  return latest;
}

export function monthState(month: string, facts: MonthFacts): MonthState {
  if (facts.closed.has(month)) return 'closed';
  if (month > facts.currentMonth) return 'future';
  if (month === facts.currentMonth) return 'in_progress';
  return nextToClose(facts) === month ? 'next' : 'waiting';
}

/** The month that has to close before `month` can, or null when nothing is in the way. */
export function blockingEarlierMonth(month: string, facts: MonthFacts): string | null {
  const next = nextToClose(facts);
  if (!next || next >= month) return null;
  return next;
}
