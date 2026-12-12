/**
 * The safety checks of the preview runner (`scripts/preview.ts`), here so they are unit tested.
 * The runner rewrites one organization's entitlement rows 98 times, so it refuses unless:
 *  - the database address passes `checkPreviewDatabaseUrl` of `deploy/preview-db.mjs` (the session
 *    pooler of the preview Supabase project; the production project is refused by name). When that
 *    check cannot be loaded or throws, the runner refuses too.
 *  - the organization is one `createMatrixOrg` made: the full slug shape, every owner at the
 *    slug's `example.test` address, and the matrix marker in its metadata.
 * It also puts the rows back when it ends, on Ctrl-C (SIGINT) and SIGTERM as well, and a failed
 * restore makes the exit code non-zero.
 */
import type pg from 'pg';
import { MATRIX_MARKER, MATRIX_SLUG, matrixOwnerEmail } from './fixtures';

export type PreviewDatabaseCheck = (
  raw: string | undefined,
) => { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** `deploy/preview-db.mjs`, from this file: src, the package, packages, the repository root. */
const PREVIEW_DB_GUARD = new URL('../../../deploy/preview-db.mjs', import.meta.url);

/** Loads `checkPreviewDatabaseUrl`. Throws when the file or the function is missing. */
export async function loadPreviewDatabaseCheck(
  href: string = PREVIEW_DB_GUARD.href,
): Promise<PreviewDatabaseCheck> {
  const guard = (await import(href)) as { checkPreviewDatabaseUrl?: unknown };
  if (typeof guard.checkPreviewDatabaseUrl !== 'function')
    throw new Error('deploy/preview-db.mjs has no checkPreviewDatabaseUrl');
  return guard.checkPreviewDatabaseUrl as PreviewDatabaseCheck;
}

/**
 * Why the runner must not use this database address, or null when it may. Fails closed: a check
 * that cannot load, throws or answers anything but `{ ok: true }` is a refusal. Never returns the
 * address itself.
 */
export async function previewDatabaseProblem(
  url: string | undefined,
  load: () => Promise<PreviewDatabaseCheck> = () => loadPreviewDatabaseCheck(),
): Promise<string | null> {
  let check: PreviewDatabaseCheck;
  try {
    check = await load();
  } catch {
    return 'the preview database check (deploy/preview-db.mjs) could not be loaded.';
  }
  try {
    const result = check(url);
    if (result && result.ok === true) return null;
    const reason = result && 'reason' in result && typeof result.reason === 'string' ? result.reason : null;
    // The guard names the variable of its own workflow; this runner reads DATABASE_URL.
    return reason
      ? reason.replace(/PREVIEW_DATABASE_URL/g, 'DATABASE_URL')
      : 'the preview database check did not pass.';
  } catch {
    return 'the preview database check failed to run.';
  }
}

/** What the runner reads about an organization before it touches it. */
export interface MatrixOrgFacts {
  readonly slug: string;
  readonly metadata: string | null;
  /** The emails of its members with the owner role. */
  readonly ownerEmails: readonly string[];
}

function hasMatrixMarker(metadata: string | null): boolean {
  if (!metadata) return false;
  try {
    const root = JSON.parse(metadata) as { kitstak?: Record<string, unknown> } | null;
    return root?.kitstak?.[MATRIX_MARKER.key] === MATRIX_MARKER.value;
  } catch {
    return false;
  }
}

/** Why this is not a matrix test org, or null when it is one `createMatrixOrg` made. */
export function matrixOrgProblem(org: MatrixOrgFacts): string | null {
  if (!MATRIX_SLUG.test(org.slug))
    return `organization ${org.slug} is not a matrix test org (its slug must be matrix-<label>-<10 hex digits>).`;
  const email = matrixOwnerEmail(org.slug);
  if (org.ownerEmails.length === 0 || org.ownerEmails.some((owner) => owner.toLowerCase() !== email))
    return `organization ${org.slug} is not a matrix test org (its only owner must be ${email}).`;
  if (!hasMatrixMarker(org.metadata))
    return `organization ${org.slug} is not a matrix test org (it has no matrix marker; make it with --create-org).`;
  return null;
}

/** The facts `matrixOrgProblem` checks, read from the database; null when there is no such org. */
export async function readMatrixOrgFacts(pool: pg.Pool, orgId: string): Promise<MatrixOrgFacts | null> {
  const org = await pool.query<{ slug: string | null; metadata: string | null }>(
    'select slug, metadata from core.organization where id = $1',
    [orgId],
  );
  const row = org.rows[0];
  if (!row) return null;
  const owners = await pool.query<{ email: string }>(
    `select u.email from core.member m join core."user" u on u.id = m.user_id
      where m.organization_id = $1 and m.role = 'owner'`,
    [orgId],
  );
  return {
    slug: row.slug ?? '',
    metadata: row.metadata,
    ownerEmails: owners.rows.map((owner) => owner.email),
  };
}

/** The process signals the runner stops on. */
export const STOP_SIGNALS = ['SIGINT', 'SIGTERM'] as const;
export type StopSignal = (typeof STOP_SIGNALS)[number];

/** The part of `process` the restore guard listens on, so a test can pass its own emitter. */
export interface SignalSource {
  on(event: StopSignal, listener: () => void): unknown;
  off(event: StopSignal, listener: () => void): unknown;
}

export interface GuardedRun<T> {
  /** The run's value; null when it threw or was stopped by a signal. */
  readonly value: T | null;
  /** What the run threw (not counting the abort of a signal). */
  readonly error: unknown;
  readonly signal: StopSignal | null;
  /** Whether the rows were put back. */
  readonly restored: boolean;
  readonly restoreError: unknown;
}

/**
 * Runs `run`, then `restore`, always once: after a normal end, after an error and after SIGINT or
 * SIGTERM. A signal aborts `run`'s AbortSignal (pending fetches and waits stop) and `restore` runs
 * after `run` has returned, so it never races a write of the run. While it restores, further
 * signals are reported, not obeyed.
 */
export async function runThenRestore<T>(options: {
  readonly run: (abort: AbortSignal) => Promise<T>;
  readonly restore: () => Promise<void>;
  readonly signals?: SignalSource;
  readonly log?: (message: string) => void;
}): Promise<GuardedRun<T>> {
  const signals = options.signals ?? process;
  const log = options.log ?? ((message: string) => console.error(`[config-matrix preview] ${message}`));
  const controller = new AbortController();
  let stoppedBy: StopSignal | null = null;
  let restoring = false;
  const listeners = STOP_SIGNALS.map((signal) => {
    const listener = () => {
      if (stoppedBy || restoring) {
        log(`${signal}: still putting the entitlement rows back, wait for it to finish.`);
        return;
      }
      stoppedBy = signal;
      log(`${signal}: stopping, then putting the entitlement rows back.`);
      controller.abort();
    };
    signals.on(signal, listener);
    return [signal, listener] as const;
  });

  let value: T | null = null;
  let error: unknown = null;
  try {
    value = await options.run(controller.signal);
  } catch (thrown) {
    // An abort error after a signal is the stop itself, not a failure of the run.
    if (!stoppedBy) error = thrown;
  }
  if (stoppedBy) value = null;

  restoring = true;
  let restored = false;
  let restoreError: unknown = null;
  try {
    await options.restore();
    restored = true;
  } catch (thrown) {
    restoreError = thrown;
  } finally {
    for (const [signal, listener] of listeners) signals.off(signal, listener);
  }
  return { value, error, signal: stoppedBy, restored, restoreError };
}

/**
 * The runner's exit code: 3 when the rows were not put back (that outranks everything), 130 or 143
 * after SIGINT or SIGTERM, 2 after an error, 1 when an answer was wrong, otherwise 0.
 */
export function previewExitCode(run: {
  readonly restored: boolean;
  readonly signal: StopSignal | null;
  readonly error: unknown;
  readonly wrong: number;
}): number {
  if (!run.restored) return 3;
  if (run.signal) return run.signal === 'SIGINT' ? 130 : 143;
  if (run.error) return 2;
  return run.wrong === 0 ? 0 : 1;
}

/** The script's arguments without the `--` that `pnpm <script> -- ...` passes on. */
export function previewArgs(argv: readonly string[]): string[] {
  return argv[0] === '--' ? argv.slice(1) : [...argv];
}
