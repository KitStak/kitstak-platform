/**
 * Server action plumbing (NOT a 'use server' file). Every action in src/server/actions/*.ts:
 *
 *   export async function claimCrewAction(input: ClaimInput) {
 *     return runAction(claimSchema, input, (data, ctx) => claimCrewOwnership(ctx, data), { permission: 'claim' });
 *   }
 *
 * runAction validates the input with zod, reads the signed in context, checks the plan gate and the
 * permission, calls the domain function, turns a DomainError into a typed failure and revalidates
 * the app layout so server components refresh. Actions never throw to the client.
 *
 * The order and the words live in `@kitstak/auth/action-runner`. This file passes in what is
 * Crew's own: its session, plan gate, permission check, org scope and error class.
 */
import 'server-only';
import {
  createActionRunner,
  createToActionError,
  type ActionError as SharedActionError,
  type ActionResult as SharedActionResult,
} from '@kitstak/auth/action-runner';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { withOrg } from '@/server/db/scope';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { isDomainError, type ErrorCode } from '@/server/errors';
import { assertPlanAllows } from '@/server/plan-gate';
import { requirePermission, type Permission } from '@/server/request-permission';
import { auditDenied, requireActionContext, type CrewContext } from '@/server/session';

export type ActionError = SharedActionError<ErrorCode>;
export type ActionResult<T> = SharedActionResult<T, ErrorCode>;

export interface RunActionOptions {
  readonly permission: Permission;
  /** Revalidate the whole app layout after success (default true). Pass false for chatty actions (autosave of a log row). */
  readonly revalidate?: boolean;
  /**
   * Marks an action that changes no business data: a preview, a lookup, a "seen" marker or a
   * personal preference. It keeps working while the plan is view only (docs/billing/SPEC.md
   * section 9.4). Every other action is refused in view only with code `plan.read_only`.
   */
  readonly read?: boolean;
}

export const toActionError: (error: unknown) => ActionError = createToActionError<ErrorCode>({
  app: 'crew',
  isDomainError,
  isValidationError: (error): error is z.ZodError => error instanceof z.ZodError,
});

const runner = createActionRunner<CrewContext, DomainContext, Permission, ErrorCode, RunActionOptions>({
  toActionError,
  requireContext: () => requireActionContext(),
  assertPlanAllows: (context, kind) => assertPlanAllows(context.org, kind),
  toDomainContext: (context) => toDomainContext(context),
  scope: (context, work) => withOrg(context.org.id, work),
  requirePermission: (ctx, permission) => requirePermission(ctx, permission),
  auditDenied: (context) => auditDenied(context),
  revalidate: () => revalidatePath('/', 'layout'),
});

export async function runAction<S extends z.ZodType, T>(
  schema: S,
  input: unknown,
  handler: (data: z.output<S>, ctx: DomainContext) => Promise<T>,
  options: RunActionOptions,
): Promise<ActionResult<T>> {
  return runner.run<z.output<S>, T>(schema, input, handler, options);
}
