/**
 * Server action plumbing (NOT a 'use server' file). Every action in src/server/actions/*.ts:
 *
 *   export async function updateTaskAction(input: UpdateTaskActionInput) {
 *     return runAction(updateTaskSchema, input, (data, ctx) => updateTask(ctx, data.taskId, data.patch), { permission: 'task:update' });
 *   }
 *
 * runAction validates the input with zod, reads the signed in context, checks the plan gate and the
 * permission, calls the domain function, turns a DomainError into a typed failure and revalidates
 * the app layout so server components refresh. Actions never throw to the client.
 *
 * A save slower than SLOW_ACTION_MS logs its name and duration (console.info) for the Vercel logs.
 *
 * The order and the words live in `@kitstak/auth/action-runner`. This file passes in what is
 * Projects's own: its session, plan gate, permission check, request scope, slow save log and error class.
 */
import 'server-only';
import {
  createActionRunner,
  createToActionError,
  type ActionError as SharedActionError,
  type ActionResult as SharedActionResult,
} from '@kitstak/auth/action-runner';
import { runRequest } from '@kitstak/db/request-pool';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { isDomainError, type ErrorCode } from '@/server/errors';
import { assertPlanAllows } from '@/server/plan-gate';
import { requirePermission, type Permission } from '@/server/request-permission';
import { auditDenied, requireActionContext } from '@/server/session';

export type ActionError = SharedActionError<ErrorCode>;
export type ActionResult<T> = SharedActionResult<T, ErrorCode>;

export interface RunActionOptions {
  readonly permission: Permission;
  /** Revalidate the whole app layout after success (default true). Pass false for chatty actions (timers, visits). */
  readonly revalidate?: boolean;
  /**
   * Marks an action that changes no business data: a preview, a lookup, a "seen" marker or a
   * personal preference. It keeps working while the plan is view only (docs/billing/SPEC.md
   * section 9.4). Every other action is refused in view only with code `plan.read_only`.
   */
  readonly read?: boolean;
  /** Short action name for the slow save log ("updateTask"). Never put user data here. */
  readonly name?: string;
}

/** A save slower than this is logged with console.info, so slow saves show in the Vercel logs. */
export const SLOW_ACTION_MS = 1000;

/** One line per slow save: the action name, how long it took and whether it worked. No user data. */
function logSlowAction(name: string | undefined, started: number, ok: boolean): void {
  const ms = Math.round(performance.now() - started);
  if (ms > SLOW_ACTION_MS) console.info('[projects] slow action', { action: name ?? 'unnamed', ms, ok });
}

export const toActionError: (error: unknown) => ActionError = createToActionError<ErrorCode>({
  app: 'projects',
  isDomainError,
  isValidationError: (error): error is z.ZodError => error instanceof z.ZodError,
});

type ActionContext = Awaited<ReturnType<typeof requireActionContext>>;

const runner = createActionRunner<ActionContext, DomainContext, Permission, ErrorCode, RunActionOptions>({
  toActionError,
  requireContext: () => requireActionContext(),
  assertPlanAllows: (context, kind) => assertPlanAllows(context.org.id, kind),
  toDomainContext: (context) => toDomainContext(context),
  // Projects binds the org to the request (`runRequest` below) instead of a per call scope.
  scope: (_context, work) => work(),
  requirePermission: (ctx, permission, data) => requirePermission(ctx, permission, data),
  auditDenied: (context) => auditDenied(context),
  revalidate: () => revalidatePath('/', 'layout'),
  // The whole action, bad input included, runs inside one request scope and one timer.
  around: (options, work) =>
    runRequest(async () => {
      const started = performance.now();
      let ok = false;
      try {
        const result = await work();
        ok = result.ok;
        return result;
      } finally {
        logSlowAction(options.name, started, ok);
      }
    })(),
});

export async function runAction<S extends z.ZodType, T>(
  schema: S,
  input: unknown,
  handler: (data: z.output<S>, ctx: DomainContext) => Promise<T>,
  options: RunActionOptions,
): Promise<ActionResult<T>> {
  return runner.run<z.output<S>, T>(schema, input, handler, options);
}

/** Public (no sign-in) variant for intake forms. */
export async function runPublicAction<S extends z.ZodType, T>(
  schema: S,
  input: unknown,
  handler: (data: z.output<S>) => Promise<T>,
  options: { permission: 'public-form' },
): Promise<ActionResult<T>> {
  return runner.runPublic<z.output<S>, T>(schema, input, handler, options);
}
