/**
 * The program clock override (tests and the seed). When set, every `db.transaction` in this app
 * stamps it as `pm.now` (transaction local), and the build finish triggers (Projects 0010) read their
 * "today" from it, so the database and the program domain agree on the day. Unset in production:
 * the triggers then use `now()` as before.
 */
let override: (() => Date) | null = null;

export function setProgramClockOverride(fn: (() => Date) | null): void {
  override = fn;
}

/** The overridden "now", or null when the real clock is in use. */
export function programClockOverride(): Date | null {
  return override ? override() : null;
}
