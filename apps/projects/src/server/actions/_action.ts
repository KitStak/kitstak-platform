/**
 * Server action plumbing (NOT a 'use server' file). Every action in src/server/actions/*.ts:
 *
 *   export async function updateTaskAction(input: UpdateTaskActionInput) {
 *     return runAction(updateTaskSchema, input, (data, ctx) => updateTask(ctx, data.taskId, data.patch), { permission: 'task:update' });
 *   }
 *
 * runAction: zod-validates the input, resolves the signed-in context + plan gate, calls the
 * domain function (which checks permissions), converts DomainErrors into a typed failure and
 * revalidates the app layout so server components refresh. Actions never throw to the client.
 * A save slower than SLOW_ACTION_MS logs its name and duration (console.info) for the Vercel logs.
 */
import { runRequest } from '@kitstak/db/request-pool';
import 'server-only';
import { requirePermission, type Permission } from '@/server/request-permission';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { isDomainError, type ErrorCode } from '@/server/errors';
import { assertPlanAllows } from '@/server/plan-gate';
import { auditDenied, requireActionContext } from '@/server/session';

export interface ActionError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly fields?: Readonly<Record<string, string>>;
}

export type ActionResult<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: ActionError };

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

function zodFields(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    if (!fields[key]) fields[key] = issue.message;
  }
  return fields;
}

export function toActionError(error: unknown): ActionError {
  if (isDomainError(error)) return { code: error.code, message: error.message, fields: error.fields };
  if (error instanceof z.ZodError) {
    return { code: 'VALIDATION', message: 'Some fields need another look.', fields: zodFields(error) };
  }
  console.error('[projects] action failed', error);
  return { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' };
}

export async function runAction<S extends z.ZodType, T>(
  schema: S,
  input: unknown,
  handler: (data: z.output<S>, ctx: DomainContext) => Promise<T>,
  options: RunActionOptions,
): Promise<ActionResult<T>> {
  return runRequest(async (): Promise<ActionResult<T>> => {
    const started = performance.now();
    let ok = false;
    let verified: Parameters<typeof auditDenied>[0] | null = null;
    try {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        return {
          ok: false,
          error: {
            code: 'VALIDATION',
            message: 'Some fields need another look.',
            fields: zodFields(parsed.error),
          },
        };
      }
      const context = await requireActionContext();
      verified = context;
      await assertPlanAllows(context.org.id, { write: options.read !== true });
      const ctx = toDomainContext(context);
      await requirePermission(ctx, options.permission, parsed.data);
      const data = await handler(parsed.data, ctx);
      if (options.revalidate !== false) revalidatePath('/', 'layout');
      ok = true;
      return { ok: true, data };
    } catch (error) {
      const denial = toActionError(error);
      if (verified && denial.code === 'FORBIDDEN') await auditDenied(verified);
      return { ok: false, error: denial };
    } finally {
      logSlowAction(options.name, started, ok);
    }
  })();
}

/** Public (no sign-in) variant for intake forms. */
export async function runPublicAction<S extends z.ZodType, T>(
  schema: S,
  input: unknown,
  handler: (data: z.output<S>) => Promise<T>,
  options: { permission: 'public-form' },
): Promise<ActionResult<T>> {
  try {
    if (options.permission !== 'public-form') throw new Error('Missing public permission');
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: 'VALIDATION',
          message: 'Some answers need another look.',
          fields: zodFields(parsed.error),
        },
      };
    }
    return { ok: true, data: await handler(parsed.data) };
  } catch (error) {
    return { ok: false, error: toActionError(error) };
  }
}
