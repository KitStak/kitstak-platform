/**
 * Server action plumbing (NOT a 'use server' file). Every action in src/server/actions/*.ts:
 *
 *   export async function claimLedgerAction() {
 *     return runAction(z.object({}), {}, (_data, ctx) => claimLedger(ctx), { permission: 'claim' });
 *   }
 *
 * runAction validates the input with zod, reads the signed in context, checks the plan gate and the
 * permission, calls the domain function, turns a DomainError into a typed failure and revalidates
 * the app layout so server components refresh. Actions never throw to the client.
 *
 * The order and the words live in `@kitstak/auth/action-runner`. This file passes in what is
 * Ledger's own: its session, plan gate, permission check, org scope, first setup, sync and error class.
 */
import 'server-only';
import {
  createActionRunner,
  createToActionError,
  type ActionError as SharedActionError,
  type ActionResult as SharedActionResult,
} from '@kitstak/auth/action-runner';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { z } from 'zod';
import { withOrg } from '@/server/db/scope';
import { asDomainError } from '@/server/domain/posting';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { kickSync } from '@/server/domain/sync-worker';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { isDomainError, type ErrorCode } from '@/server/errors';
import { assertPlanAllows } from '@/server/plan-gate';
import { requirePermission as checkPermission, type Permission } from '@/server/request-permission';
import { auditDenied, requireActionContext, type LedgerContext } from '@/server/session';

export type ActionError = SharedActionError<ErrorCode>;
export type ActionResult<T> = SharedActionResult<T, ErrorCode>;

export interface RunActionOptions {
  readonly permission: Permission;
  /** Revalidate the whole app layout after success (default true). */
  readonly revalidate?: boolean;
  /**
   * Marks an action that changes no business data (a lookup). It passes the plan gate in view only
   * (billing SPEC 9.4). Every other action is refused in view only with code `plan.read_only`.
   */
  readonly read?: boolean;
}

export const toActionError: (error: unknown) => ActionError = createToActionError<ErrorCode>({
  app: 'ledger',
  isDomainError,
  isValidationError: (error): error is z.ZodError => error instanceof z.ZodError,
  // A database refusal (a closed month) becomes its plain sentence before it is classified.
  mapError: asDomainError,
});

/**
 * The permission check, then the org's defaults when this action is the first thing the org does
 * in Ledger (SPEC 4). After the plan gate and the check, so a refused caller makes nothing.
 */
async function requirePermission(ctx: DomainContext, permission: Permission): Promise<void> {
  await checkPermission(ctx, permission);
  await ensureLedgerSetup(ctx.orgId);
}

const runner = createActionRunner<LedgerContext, DomainContext, Permission, ErrorCode, RunActionOptions>({
  toActionError,
  requireContext: () => requireActionContext(),
  assertPlanAllows: (context, kind) => assertPlanAllows(context.org, kind),
  toDomainContext: (context) => toDomainContext(context),
  scope: (context, work) => withOrg(context.org.id, work),
  requirePermission: (ctx, permission) => requirePermission(ctx, permission),
  auditDenied: (context) => auditDenied(context),
  revalidate: () => revalidatePath('/', 'layout'),
  // Anything this posted goes to QuickBooks right away when it is connected (SPEC 8.5). A lookup posts nothing.
  afterSuccess: (context, ctx, options) => {
    if (options.read !== true) after(() => withOrg(context.org.id, () => kickSync(ctx)));
  },
});

export async function runAction<S extends z.ZodType, T>(
  schema: S,
  input: unknown,
  handler: (data: z.output<S>, ctx: DomainContext) => Promise<T>,
  options: RunActionOptions,
): Promise<ActionResult<T>> {
  return runner.run<z.output<S>, T>(schema, input, handler, options);
}
