import { sql } from 'drizzle-orm';
import { dbAll } from '../db/sql';
import { restrictedWarehouse } from '../db/restricted';
/**
 * In-process scheduler entry point (BUILD_PLAN F6), started by `src/instrumentation.ts`
 * in the Node.js runtime.
 *
 * - `startScheduler()` is idempotent per process: the runner lives on `globalThis`, so dev
 *   hot reloads and repeated `register()` calls never start a second timer.
 * - `runSchedulerTick()` backs `POST /api/cron/tick` (guard with `verifyCronAuthorization`).
 * - `getSchedulerHeartbeat()` is read by `/api/health`.
 * - Disabled under vitest, with `SCHEDULER_ENABLED=0`, and on Vercel (`VERCEL` set), where
 *   Vercel Cron drives `/api/cron/tick` every minute instead (vercel.json).
 */
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { getPlatformDb, getTenantDbFor } from '@/server/api/db';
import { entitlementsAllowAll, wmsAccessForOrg } from '@/server/auth/entitlements';
import { listTenantSchemas } from '@/server/tenancy/migrations';
import { orgIdForDb } from '@/server/tenancy/registry';
import { SCHEDULER_TASKS } from './registry';
import {
  createSchedulerRunner,
  TICK_INTERVAL_MS,
  type SchedulerHeartbeat,
  type SchedulerRunner,
  type TickResult,
} from './runner';
import type { SchedulerTask } from './types';

export interface SchedulerStartResult {
  readonly started: boolean;
  readonly reason?: string;
}

declare global {
  var __kitstakScheduler: SchedulerRunner | undefined;
  /** Task list the shared runner was created with (identity changes when the registry is re-evaluated). */
  var __kitstakSchedulerTasks: readonly SchedulerTask[] | undefined;
}

function createRunner(): SchedulerRunner {
  return createSchedulerRunner({
    getDb: restrictedWarehouse() ? () => getTenantDbFor('wms') : getPlatformDb,
    // One separate warehouse per organization: run every task in each active warehouse.
    listDbs: async () => {
      const platform = await getPlatformDb();
      const schemas = restrictedWarehouse()
        ? (
            await dbAll<{ schema_name: string }>(
              await getTenantDbFor('wms'),
              sql`select schema_name from core.scheduler_warehouses()`,
            )
          ).map((row) => row.schema_name)
        : await listTenantSchemas(platform, { activeOnly: true });
      const dbs = await Promise.all(
        schemas.map(async (schema) => ({
          schema,
          db: schema === 'wms' && !restrictedWarehouse() ? platform : await getTenantDbFor(schema),
        })),
      );
      // Scheduled tasks change warehouse data. A warehouse whose org is view only or has no WMS
      // in its plan gets no background writes (docs/billing/SPEC.md section 9.4); its tasks run
      // again once the plan is back to full access. Skipped while the gate is off (allow-all).
      if (entitlementsAllowAll()) return dbs;
      const open: typeof dbs = [];
      for (const entry of dbs) {
        const orgId = await orgIdForDb(entry.db);
        // The platform schema before its org is registered: nothing to check against.
        if (orgId === null || (await wmsAccessForOrg(entry.db, orgId)) === 'full') open.push(entry);
      }
      return open;
    },
    tasks: SCHEDULER_TASKS,
    ownerId: `${os.hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
  });
}

/**
 * The runner captures its task list at creation. After a dev hot reload replaces a task module
 * (e.g. a module's stub handler), the registry array is new: swap in a fresh runner with the new
 * list, keeping it running if the old one was. Production never re-evaluates, so this is a no-op there.
 */
function syncRunnerTasks(): void {
  const current = globalThis.__kitstakScheduler;
  if (!current || globalThis.__kitstakSchedulerTasks === SCHEDULER_TASKS) return;
  const wasRunning = current.heartbeat().running;
  current.stop();
  globalThis.__kitstakScheduler = createRunner();
  globalThis.__kitstakSchedulerTasks = SCHEDULER_TASKS;
  if (wasRunning) globalThis.__kitstakScheduler.start();
}

function sharedRunner(): SchedulerRunner {
  syncRunnerTasks();
  if (!globalThis.__kitstakScheduler) {
    globalThis.__kitstakScheduler = createRunner();
    globalThis.__kitstakSchedulerTasks = SCHEDULER_TASKS;
  }
  return globalThis.__kitstakScheduler;
}

syncRunnerTasks();

export function schedulerDisabledReason(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  if (env.VITEST) return 'Scheduler disabled under test';
  if (env.SCHEDULER_ENABLED === '0') return 'Scheduler disabled (SCHEDULER_ENABLED=0)';
  if (env.VERCEL) return 'Scheduler disabled on Vercel (Vercel Cron calls /api/cron/tick)';
  return null;
}

export async function startScheduler(): Promise<SchedulerStartResult> {
  const disabled = schedulerDisabledReason();
  if (disabled) return { started: false, reason: disabled };
  const runner = sharedRunner();
  if (runner.heartbeat().running) return { started: true, reason: 'Already running' };
  runner.start();
  return { started: true };
}

export function stopScheduler(): void {
  globalThis.__kitstakScheduler?.stop();
}

/** One tick on demand (external cron). Safe alongside the timer: ticks never overlap. */
export async function runSchedulerTick(): Promise<TickResult> {
  return sharedRunner().tick();
}

export function getSchedulerHeartbeat(): SchedulerHeartbeat {
  syncRunnerTasks();
  return (
    globalThis.__kitstakScheduler?.heartbeat() ?? {
      running: false,
      ownerId: '',
      startedAt: null,
      lastTickAt: null,
      lastTickStatus: null,
      tickIntervalMs: TICK_INTERVAL_MS,
      tasks: SCHEDULER_TASKS.map((task) => ({ key: task.key, configured: task.configured })),
    }
  );
}

export { verifyCronAuthorization, type CronAuthResult } from './cron-auth';
export { SCHEDULER_TASKS } from './registry';
export type { SchedulerHeartbeat, TickResult } from './runner';
export type { SchedulerTask, TaskResult } from './types';
