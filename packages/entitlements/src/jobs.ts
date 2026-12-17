/**
 * Background work (docs/architecture/SUBSCRIPTION_LIFECYCLE.md LC-2, owner decision OR-41): the one
 * rule every cron, queue worker and scheduled sweep asks before it acts for an org. A job that
 * creates records, sends mail or calls outside runs only at full access. View only, locked and an
 * access read that fails all mean "not now" (fail closed), and the check never throws, so one org
 * never stops the others. Only offline fixtures may skip the access read. A hosted billing
 * bypass still respects the organization’s app switch. Housekeeping of an app's own logs does not ask.
 *
 * The app passes its own access read (its `org<App>Access`), so its environment posture and database
 * scope stay in the app; the decision is made here, once.
 */
import { offlineEntitlements } from './dev';
import type { Module } from './modules';
import type { ModuleAccess } from './read';

/** What a job may do for one org: run at full access, or not, with the level or the failed read. */
export type JobAccess =
  | { readonly run: true; readonly access: 'full' }
  | { readonly run: false; readonly access: Exclude<ModuleAccess, 'full'> }
  | { readonly run: false; readonly access: null; readonly error: unknown };

/**
 * The decision for one org, without logging (for callers that treat a failed read apart from a
 * level below full, such as a queue that holds work). Never throws.
 */
export async function jobAccess(
  readAccess: () => Promise<ModuleAccess>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<JobAccess> {
  if (offlineEntitlements(env)) return { run: true, access: 'full' };
  try {
    const access = await readAccess();
    if (access === 'full') return { run: true, access };
    return { run: false, access: access === 'read_only' ? 'read_only' : 'locked' };
  } catch (error) {
    return { run: false, access: null, error };
  }
}

/** Where `jobMayRun` writes the line for a skipped org. `console` fits. */
export interface JobLog {
  info(message: string, fields: Readonly<Record<string, unknown>>): void;
  error(message: string, fields: Readonly<Record<string, unknown>>): void;
}

export interface JobMayRunInput {
  /** The app whose access decides, also the prefix of the log line. */
  readonly module: Module;
  readonly orgId: string;
  /** Names the job in the log line, for example "scheduler tick". */
  readonly job: string;
  /** The app's own read of the org's access to `module`. */
  readonly readAccess: () => Promise<ModuleAccess>;
  readonly log?: JobLog;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * True when the job may run for the org now (full access). A skipped org gets one log line: info
 * for a level below full, error for a failed read. Never throws.
 */
export async function jobMayRun(input: JobMayRunInput): Promise<boolean> {
  const gate = await jobAccess(input.readAccess, input.env);
  if (gate.run) return true;
  const log = input.log ?? console;
  const prefix = `[${input.module}] ${input.job} skipped`;
  if (gate.access === null) {
    log.error(`${prefix}: the access read failed`, {
      orgId: input.orgId,
      error: gate.error instanceof Error ? gate.error.message : String(gate.error),
    });
  } else {
    log.info(`${prefix}: ${input.module} is ${gate.access} for this org`, { orgId: input.orgId });
  }
  return false;
}
